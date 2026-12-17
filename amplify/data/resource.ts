import { a, defineData, type ClientSchema } from '@aws-amplify/backend';
import { rpc } from '../functions/rpc/resource';
import { stream } from '../functions/stream/resource';
import { expire } from '../functions/expire/resource';
import { telegram } from '../functions/telegram/resource';

/**
 * The ledger lives in its own DynamoDB table (see backend.ts), not in Amplify models,
 * because every claim is a multi-item transaction with conditions.
 *
 *  view / act     one Lambda behind both; the operation name picks the handler (reads vs writes)
 *  publishChange  called by our Lambdas after a write; carries no data, only "something changed"
 *  onChange       every open screen listens and reloads what it shows
 */
const schema = a
  .schema({
    Change: a.customType({
      driveId: a.string().required(),
      kind: a.string().required(),
      at: a.string().required(),
      bundleId: a.string(),
      shelterId: a.string(),
    }),

    view: a
      .query()
      .arguments({ op: a.string().required(), input: a.json() })
      .returns(a.json())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(rpc)),

    act: a
      .mutation()
      .arguments({ op: a.string().required(), input: a.json() })
      .returns(a.json())
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.function(rpc)),

    publishChange: a
      .mutation()
      .arguments({
        driveId: a.string().required(),
        kind: a.string().required(),
        at: a.string().required(),
        bundleId: a.string(),
        shelterId: a.string(),
      })
      .returns(a.ref('Change'))
      // Users never call this; our Lambdas do, with IAM (schema-level rule below).
      .authorization((allow) => [allow.group('coordinator')])
      .handler(a.handler.custom({ entry: './publish.js' })),

    onChange: a
      .subscription()
      .for(a.ref('publishChange'))
      .authorization((allow) => [allow.authenticated()])
      .handler(a.handler.custom({ entry: './receive.js' })),
  })
  .authorization((allow) => [
    allow.resource(rpc).to(['mutate']),
    allow.resource(stream).to(['mutate']),
    allow.resource(expire).to(['mutate']),
    allow.resource(telegram).to(['mutate']),
  ]);

export type Schema = ClientSchema<typeof schema>;

export const data = defineData({
  schema,
  authorizationModes: { defaultAuthorizationMode: 'userPool' },
});
