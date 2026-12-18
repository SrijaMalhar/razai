import { defineBackend } from '@aws-amplify/backend';
import { Duration, Names, RemovalPolicy, Stack } from 'aws-cdk-lib';
import { AttributeType, BillingMode, ProjectionType, StreamViewType, Table } from 'aws-cdk-lib/aws-dynamodb';
import { PolicyStatement, Role, ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import { FilterCriteria, FilterRule, FunctionUrl, FunctionUrlAuthType, StartingPosition } from 'aws-cdk-lib/aws-lambda';
import { BlockPublicAccess, Bucket, BucketEncryption } from 'aws-cdk-lib/aws-s3';
import { Secret } from 'aws-cdk-lib/aws-secretsmanager';
import { DynamoEventSource } from 'aws-cdk-lib/aws-lambda-event-sources';
import { CfnScheduleGroup } from 'aws-cdk-lib/aws-scheduler';
import { Topic } from 'aws-cdk-lib/aws-sns';
import { auth } from './auth/resource';
import { data } from './data/resource';
import { rpc } from './functions/rpc/resource';
import { stream } from './functions/stream/resource';
import { expire } from './functions/expire/resource';
import { telegram } from './functions/telegram/resource';
import { voice } from './functions/voice/resource';

const backend = defineBackend({ auth, data, rpc, stream, expire, telegram, voice });

// Everything below lives in the data stack, next to the API and the three functions.
const stack = backend.data.stack;
const rpcFn = backend.rpc.resources.lambda;
const streamFn = backend.stream.resources.lambda;
const expireFn = backend.expire.resources.lambda;
const telegramFn = backend.telegram.resources.lambda;
const voiceFn = backend.voice.resources.lambda;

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

for (const fn of [rpcFn, streamFn, expireFn, telegramFn, voiceFn]) table.grantReadWriteData(fn);
for (const f of [backend.rpc, backend.stream, backend.expire, backend.telegram, backend.voice]) f.addEnvironment('RAZAI_TABLE', table.tableName);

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
for (const [fn, f] of [[telegramFn, backend.telegram], [voiceFn, backend.voice], [rpcFn, backend.rpc]] as const) {
  botSecret.grantRead(fn);
  f.addEnvironment('TELEGRAM_SECRET_ARN', botSecret.secretArn);
}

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

// ------------------------------------------------------------------ for the seed and Telegram setup scripts
backend.addOutput({
  custom: {
    ledgerTable: table.tableName,
    region: Stack.of(table).region,
    telegramWebhookUrl: webhook.url,
    telegramSecretArn: botSecret.secretArn,
    // Read by scripts/check-cloud.ts to report on hold timers and receipt subscriptions.
    holdScheduleGroup: holdGroup.ref,
    receiptsTopicArn: receipts.topicArn,
  },
});
