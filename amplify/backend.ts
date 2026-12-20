import { defineBackend } from '@aws-amplify/backend';
import { Duration, Names, RemovalPolicy, Stack } from 'aws-cdk-lib';
import { AttributeType, BillingMode, ProjectionType, StreamViewType, Table } from 'aws-cdk-lib/aws-dynamodb';
import { PolicyStatement, Role, ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import { FilterCriteria, FilterRule, FunctionUrl, FunctionUrlAuthType, HttpMethod, StartingPosition } from 'aws-cdk-lib/aws-lambda';
import { BlockPublicAccess, Bucket, BucketEncryption } from 'aws-cdk-lib/aws-s3';
import { Secret } from 'aws-cdk-lib/aws-secretsmanager';
import { DynamoEventSource } from 'aws-cdk-lib/aws-lambda-event-sources';
import { CfnScheduleGroup } from 'aws-cdk-lib/aws-scheduler';
import { Topic } from 'aws-cdk-lib/aws-sns';
import { Dashboard, GraphWidget, MathExpression, Metric, TextWidget } from 'aws-cdk-lib/aws-cloudwatch';
import { auth } from './auth/resource';
import { data } from './data/resource';
import { rpc } from './functions/rpc/resource';
import { stream } from './functions/stream/resource';
import { expire } from './functions/expire/resource';
import { telegram } from './functions/telegram/resource';
import { voice } from './functions/voice/resource';
import { track } from './functions/track/resource';
import { lab } from './functions/lab/resource';
import { judge } from './functions/judge/resource';

const backend = defineBackend({ auth, data, rpc, stream, expire, telegram, voice, track, lab, judge });

// Everything below lives in the data stack, next to the API and the three functions.
const stack = backend.data.stack;
const rpcFn = backend.rpc.resources.lambda;
const streamFn = backend.stream.resources.lambda;
const expireFn = backend.expire.resources.lambda;
const telegramFn = backend.telegram.resources.lambda;
const voiceFn = backend.voice.resources.lambda;
const trackFn = backend.track.resources.lambda;
const labFn = backend.lab.resources.lambda;
const judgeFn = backend.judge.resources.lambda;

// ------------------------------------------------------------------ sign-in that lasts a drive night
// A volunteer can be out of signal for a long stretch. With Cognito's default 1-hour tokens the app would
// open to the sign-in form once that hour passed offline, so access and ID tokens last 8 hours instead.
// Refresh tokens keep the default 30 days.
const { cfnUserPoolClient } = backend.auth.resources.cfnResources;
cfnUserPoolClient.accessTokenValidity = 8;
cfnUserPoolClient.idTokenValidity = 8;
cfnUserPoolClient.tokenValidityUnits = { accessToken: 'hours', idToken: 'hours' };

// ------------------------------------------------------------------ the ledger table
// Same layout as packages/core/src/table.ts (used locally and in tests).
const table = new Table(stack, 'Ledger', {
  partitionKey: { name: 'PK', type: AttributeType.STRING },
  sortKey: { name: 'SK', type: AttributeType.STRING },
  billingMode: BillingMode.PAY_PER_REQUEST,
  stream: StreamViewType.NEW_AND_OLD_IMAGES,
  timeToLiveAttribute: 'ttl',
  pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
  removalPolicy: RemovalPolicy.DESTROY,
});
table.addGlobalSecondaryIndex({
  indexName: 'GSI1',
  partitionKey: { name: 'GSI1PK', type: AttributeType.STRING },
  sortKey: { name: 'GSI1SK', type: AttributeType.STRING },
  projectionType: ProjectionType.ALL,
});

for (const fn of [rpcFn, streamFn, expireFn, telegramFn, voiceFn, labFn, judgeFn]) table.grantReadWriteData(fn);
// The donor page's lookup is public, so its function can only read.
table.grantReadData(trackFn);
for (const f of [backend.rpc, backend.stream, backend.expire, backend.telegram, backend.voice, backend.track, backend.lab, backend.judge]) f.addEnvironment('RAZAI_TABLE', table.tableName);

// ------------------------------------------------------------------ 20-minute holds: one EventBridge schedule per claim
const groupName = `razai-holds-${Names.uniqueResourceName(stack, { maxLength: 40 }).toLowerCase()}`.slice(0, 64);
const holdGroup = new CfnScheduleGroup(stack, 'HoldSchedules', { name: groupName });

const schedulerRole = new Role(stack, 'HoldSchedulerRole', {
  assumedBy: new ServicePrincipal('scheduler.amazonaws.com'),
  description: 'Lets EventBridge Scheduler release an expired Razai hold',
});
expireFn.grantInvoke(schedulerRole);

rpcFn.addToRolePolicy(
  new PolicyStatement({
    actions: ['scheduler:CreateSchedule', 'scheduler:UpdateSchedule', 'scheduler:DeleteSchedule'],
    resources: [`arn:${stack.partition}:scheduler:${stack.region}:${stack.account}:schedule/${groupName}/hold-*`],
  }),
);
rpcFn.addToRolePolicy(new PolicyStatement({ actions: ['iam:PassRole'], resources: [schedulerRole.roleArn] }));
backend.rpc.addEnvironment('HOLD_SCHEDULE_GROUP', holdGroup.ref);
backend.rpc.addEnvironment('HOLD_SCHEDULER_ROLE_ARN', schedulerRole.roleArn);
backend.rpc.addEnvironment('EXPIRE_FUNCTION_ARN', expireFn.functionArn);

// ------------------------------------------------------------------ stream: re-route suggestions and donor receipts
streamFn.addEventSource(
  new DynamoEventSource(table, {
    startingPosition: StartingPosition.LATEST,
    batchSize: 50,
    maxBatchingWindow: Duration.seconds(1),
    retryAttempts: 3,
    bisectBatchOnError: true,
    // Only needs and bundles matter; events, holds and profiles never wake the function.
    filters: [FilterCriteria.filter({ dynamodb: { NewImage: { kind: { S: FilterRule.or('need', 'bundle') } } } })],
  }),
);

// ------------------------------------------------------------------ donor receipts by email (Amazon SNS)
const receipts = new Topic(stack, 'DonorReceipts', { displayName: 'Razai' });
receipts.grantPublish(streamFn);
rpcFn.addToRolePolicy(new PolicyStatement({ actions: ['sns:Subscribe'], resources: [receipts.topicArn] }));

// Road distances and scooter ride times between collection points and shelters (Amazon Location Service, Routes).
// The default provider needs no resource of its own; one matrix call per drive, kept for 6 hours.
rpcFn.addToRolePolicy(
  new PolicyStatement({
    actions: ['geo-routes:CalculateRouteMatrix'],
    resources: [`arn:${stack.partition}:geo-routes:${stack.region}::provider/default`],
  }),
);
backend.rpc.addEnvironment('RECEIPTS_TOPIC_ARN', receipts.topicArn);
backend.stream.addEnvironment('RECEIPTS_TOPIC_ARN', receipts.topicArn);

// ------------------------------------------------------------------ Hindi voice notes over Telegram
// Bot token: created empty here, filled in by `npm run telegram:setup` on your own machine. Never in the repo.
const botSecret = new Secret(stack, 'TelegramBot', {
  description: 'Razai Telegram bot: botToken (set by scripts/telegram-setup.ts) and webhookSecret (generated)',
  generateSecretString: {
    secretStringTemplate: JSON.stringify({ botToken: '' }),
    generateStringKey: 'webhookSecret',
    excludePunctuation: true,
    passwordLength: 40,
  },
});
// stream and expire read it too, to send volunteers their re-route and hold reminders.
for (const [fn, f] of [[telegramFn, backend.telegram], [voiceFn, backend.voice], [rpcFn, backend.rpc], [streamFn, backend.stream], [expireFn, backend.expire]] as const) {
  botSecret.grantRead(fn);
  f.addEnvironment('TELEGRAM_SECRET_ARN', botSecret.secretArn);
}

// ------------------------------------------------------------------ donor page: where did my donation go?
// No sign-in: a donor only has the code from the desk. Read-only, GET only, and the answer names no person.
const donorLookup = new FunctionUrl(stack, 'DonorLookup', {
  function: trackFn,
  authType: FunctionUrlAuthType.NONE,
  cors: { allowedOrigins: ['*'], allowedMethods: [HttpMethod.GET], maxAge: Duration.hours(1) },
});

// ------------------------------------------------------------------ public lab: "Try to break it"
// No sign-in, POST only. Each run writes a throwaway drive under its own keys, races it, and deletes it again;
// labGate (one conditional write) lets one run at a time through, 15 seconds apart and 60 an hour.
const labUrl = new FunctionUrl(stack, 'Lab', {
  function: labFn,
  authType: FunctionUrlAuthType.NONE,
  cors: { allowedOrigins: ['*'], allowedMethods: [HttpMethod.POST], allowedHeaders: ['content-type'], maxAge: Duration.hours(1) },
});

// ------------------------------------------------------------------ judge pass: open the demo drive in one tap
// No sign-in, POST only. Gives one of three shared demo accounts a fresh password and hands it to the browser.
// It can only manage users in this pool, it opens only while the drive is the demo, and 30 passes a minute at most.
const judgeUrl = new FunctionUrl(stack, 'JudgePass', {
  function: judgeFn,
  authType: FunctionUrlAuthType.NONE,
  cors: { allowedOrigins: ['*'], allowedMethods: [HttpMethod.POST], allowedHeaders: ['content-type'], maxAge: Duration.hours(1) },
});
const userPool = backend.auth.resources.userPool;
judgeFn.addToRolePolicy(
  new PolicyStatement({
    actions: ['cognito-idp:AdminCreateUser', 'cognito-idp:AdminEnableUser', 'cognito-idp:AdminSetUserPassword', 'cognito-idp:AdminAddUserToGroup', 'cognito-idp:AdminGetUser'],
    resources: [userPool.userPoolArn],
  }),
);
backend.judge.addEnvironment('USER_POOL_ID', userPool.userPoolId);

const webhook = new FunctionUrl(stack, 'TelegramWebhook', { function: telegramFn, authType: FunctionUrlAuthType.NONE });
voiceFn.grantInvoke(telegramFn);
backend.telegram.addEnvironment('VOICE_FUNCTION_NAME', voiceFn.functionName);

// Voice notes sit here only while Transcribe reads them; the function deletes them, and anything left expires in a day.
const voiceBucket = new Bucket(stack, 'VoiceNotes', {
  blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
  encryption: BucketEncryption.S3_MANAGED,
  enforceSSL: true,
  lifecycleRules: [{ expiration: Duration.days(1) }],
  removalPolicy: RemovalPolicy.DESTROY,
  autoDeleteObjects: true,
});
voiceBucket.grantReadWrite(voiceFn);
backend.voice.addEnvironment('VOICE_BUCKET', voiceBucket.bucketName);
voiceFn.addToRolePolicy(new PolicyStatement({ actions: ['transcribe:StartTranscriptionJob', 'transcribe:GetTranscriptionJob'], resources: ['*'] }));
voiceFn.addToRolePolicy(
  new PolicyStatement({
    actions: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'],
    resources: [
      `arn:${stack.partition}:bedrock:${stack.region}:${stack.account}:inference-profile/global.amazon.nova-2-lite-v1:0`,
      `arn:${stack.partition}:bedrock:*::foundation-model/amazon.nova-2-lite-v1:0`,
      `arn:${stack.partition}:bedrock:::foundation-model/amazon.nova-2-lite-v1:0`,
    ],
  }),
);

// ------------------------------------------------------------------ CloudWatch dashboard
// What happened tonight, on one page: claims won and lost, how long they took, deliveries, and anything failing.
// The Razai/* metrics come from Embedded Metric Format log lines in the rpc function (functions/shared/metrics.ts).
const op = (name: string, outcome: string, metric = 'Requests', statistic = 'Sum', label?: string) =>
  new Metric({ namespace: 'Razai', metricName: metric, dimensionsMap: { Op: name, Outcome: outcome }, statistic, period: Duration.minutes(1), label: label ?? `${name} ${outcome}` });
// Its own stack, so it can read from both the function and the data stacks without a circular reference.
const dashboard = new Dashboard(backend.createStack('monitoring'), 'Dashboard', { defaultInterval: Duration.hours(6) });
dashboard.addWidgets(
  new TextWidget({
    markdown: '## Razai tonight\nClaims, deliveries and errors from the live stack. Lost races are expected: they are the transaction saying no.',
    width: 24,
    height: 2,
  }),
);
dashboard.addWidgets(
  new GraphWidget({
    title: 'Claims: won vs someone got there first',
    left: [op('claim', 'ok', 'Requests', 'Sum', 'won'), op('claim', 'BUNDLE_TAKEN', 'Requests', 'Sum', 'someone got there first'), op('claim', 'NEED_FILLED', 'Requests', 'Sum', 'shelter already covered')],
    width: 8,
  }),
  new GraphWidget({
    title: 'Claim time inside the API (ms)',
    left: [op('claim', 'ok', 'Ms', 'p50', 'p50'), op('claim', 'ok', 'Ms', 'p99', 'p99')],
    width: 8,
  }),
  new GraphWidget({
    title: 'Deliveries confirmed',
    left: [
      new MathExpression({
        expression: 'v + c',
        usingMetrics: { v: op('verify', 'ok').with({ period: Duration.minutes(5) }), c: op('caretakerConfirm', 'ok').with({ period: Duration.minutes(5) }) },
        label: 'confirmed (code or caretaker)',
        period: Duration.minutes(5),
      }),
      op('verify', 'BAD_CODE', 'Requests', 'Sum', 'wrong code typed'),
    ],
    width: 8,
  }),
);
dashboard.addWidgets(
  new GraphWidget({
    title: 'Lambda errors',
    left: [
      rpcFn.metricErrors({ label: 'rpc', period: Duration.minutes(5) }),
      streamFn.metricErrors({ label: 'stream', period: Duration.minutes(5) }),
      expireFn.metricErrors({ label: 'expire', period: Duration.minutes(5) }),
      telegramFn.metricErrors({ label: 'telegram', period: Duration.minutes(5) }),
      voiceFn.metricErrors({ label: 'voice', period: Duration.minutes(5) }),
    ],
    width: 8,
  }),
  new GraphWidget({
    title: 'DynamoDB: transaction conflicts and refused conditions',
    left: [
      table.metric('TransactionConflict', { statistic: 'Sum', period: Duration.minutes(5), label: 'transaction conflicts' }),
      table.metricConditionalCheckFailedRequests({ period: Duration.minutes(5), label: 'conditions refused' }),
    ],
    width: 8,
  }),
  new GraphWidget({
    title: 'Live updates: stream lag (ms)',
    left: [streamFn.metric('IteratorAge', { statistic: 'Maximum', period: Duration.minutes(5), label: 'oldest change waiting' })],
    width: 8,
  }),
);

// ------------------------------------------------------------------ for the seed and Telegram setup scripts
backend.addOutput({
  custom: {
    ledgerTable: table.tableName,
    region: Stack.of(table).region,
    telegramWebhookUrl: webhook.url,
    // Read by the web app's donor page (#/track).
    donorLookupUrl: donorLookup.url,
    // Read by the web app's lab page (#/lab).
    labUrl: labUrl.url,
    // Read by the web app's judge pass (#/app/as/<role>).
    judgeUrl: judgeUrl.url,
    telegramSecretArn: botSecret.secretArn,
    // Read by scripts/check-cloud.ts to report on hold timers and receipt subscriptions.
    holdScheduleGroup: holdGroup.ref,
    receiptsTopicArn: receipts.topicArn,
    dashboardName: dashboard.dashboardName,
  },
});
