import { defineBackend } from '@aws-amplify/backend';
import { Duration, Names, RemovalPolicy, Stack } from 'aws-cdk-lib';
import { AttributeType, BillingMode, ProjectionType, StreamViewType, Table } from 'aws-cdk-lib/aws-dynamodb';
import { PolicyStatement, Role, ServicePrincipal } from 'aws-cdk-lib/aws-iam';
import { FilterCriteria, FilterRule, StartingPosition } from 'aws-cdk-lib/aws-lambda';
import { DynamoEventSource } from 'aws-cdk-lib/aws-lambda-event-sources';
import { CfnScheduleGroup } from 'aws-cdk-lib/aws-scheduler';
import { Topic } from 'aws-cdk-lib/aws-sns';
import { auth } from './auth/resource';
import { data } from './data/resource';
import { rpc } from './functions/rpc/resource';
import { stream } from './functions/stream/resource';
import { expire } from './functions/expire/resource';

const backend = defineBackend({ auth, data, rpc, stream, expire });

// Everything below lives in the data stack, next to the API and the three functions.
const stack = backend.data.stack;
const rpcFn = backend.rpc.resources.lambda;
const streamFn = backend.stream.resources.lambda;
const expireFn = backend.expire.resources.lambda;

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

for (const fn of [rpcFn, streamFn, expireFn]) table.grantReadWriteData(fn);
for (const f of [backend.rpc, backend.stream, backend.expire]) f.addEnvironment('RAZAI_TABLE', table.tableName);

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
backend.rpc.addEnvironment('RECEIPTS_TOPIC_ARN', receipts.topicArn);
backend.stream.addEnvironment('RECEIPTS_TOPIC_ARN', receipts.topicArn);

// ------------------------------------------------------------------ for the seed script
backend.addOutput({
  custom: {
    ledgerTable: table.tableName,
    region: Stack.of(table).region,
  },
});
