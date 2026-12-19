/** What both cloud setup scripts need: the deployed table and user pool, and the admin steps they share. */
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import {
  AdminAddUserToGroupCommand,
  AdminCreateUserCommand,
  AdminGetUserCommand,
  AdminSetUserPasswordCommand,
  CognitoIdentityProviderClient,
  UsernameExistsException,
} from '@aws-sdk/client-cognito-identity-provider';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { BatchWriteCommand, DynamoDBDocumentClient, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { Ledger } from '@razai/core';

const outputs = JSON.parse(readFileSync('amplify_outputs.json', 'utf8')) as {
  auth: { user_pool_id: string; aws_region: string };
  custom?: { ledgerTable?: string; region?: string };
};
const tableName = outputs.custom?.ledgerTable;
if (!tableName) throw new Error('amplify_outputs.json has no custom.ledgerTable. Deploy the latest backend first.');
export const table: string = tableName;
export const region = outputs.custom?.region ?? outputs.auth.aws_region;
export const poolId = outputs.auth.user_pool_id;

const doc = DynamoDBDocumentClient.from(new DynamoDBClient({ region }), { marshallOptions: { removeUndefinedValues: true } });
const cognito = new CognitoIdentityProviderClient({ region });
export const ledger = new Ledger({ doc, table });

export function password(): string {
  // Meets the default Cognito policy: upper, lower, digit, symbol, 8+.
  return `Rz-${randomBytes(9).toString('base64url')}a7!`;
}

export async function wipeDrive() {
  let removed = 0;
  let start: Record<string, unknown> | undefined;
  do {
    const page = await doc.send(new ScanCommand({ TableName: table, ProjectionExpression: 'PK, SK', ExclusiveStartKey: start }));
    const keys = (page.Items ?? []).filter((i) => !String(i.PK).startsWith('USER#'));
    for (let i = 0; i < keys.length; i += 25) {
      const chunk = keys.slice(i, i + 25);
      await doc.send(new BatchWriteCommand({ RequestItems: { [table!]: chunk.map((k) => ({ DeleteRequest: { Key: { PK: k.PK, SK: k.SK } } })) } }));
      removed += chunk.length;
    }
    start = page.LastEvaluatedKey;
  } while (start);
  console.log(`Removed ${removed} drive items (accounts kept).`);
}

export async function ensureUser(email: string, pw: string, group: string): Promise<string> {
  try {
    await cognito.send(
      new AdminCreateUserCommand({
        UserPoolId: poolId,
        Username: email,
        MessageAction: 'SUPPRESS',
        UserAttributes: [
          { Name: 'email', Value: email },
          { Name: 'email_verified', Value: 'true' },
        ],
      }),
    );
  } catch (e) {
    if (!(e instanceof UsernameExistsException)) throw e;
  }
  await cognito.send(new AdminSetUserPasswordCommand({ UserPoolId: poolId, Username: email, Password: pw, Permanent: true }));
  await cognito.send(new AdminAddUserToGroupCommand({ UserPoolId: poolId, Username: email, GroupName: group }));
  const user = await cognito.send(new AdminGetUserCommand({ UserPoolId: poolId, Username: email }));
  const sub = user.UserAttributes?.find((a) => a.Name === 'sub')?.Value;
  if (!sub) throw new Error(`No sub for ${email}`);
  return sub;
}

