/**
 * Donor receipts over Amazon SNS email.
 * A donor who leaves an email is subscribed to the receipts topic with a filter policy on a hash of
 * their address, so each donor only gets their own receipts. SNS sends them a confirmation link first;
 * nothing arrives until they click it.
 */
import { createHash } from 'node:crypto';
import { PublishCommand, SNSClient, SubscribeCommand } from '@aws-sdk/client-sns';
import { receiptText, type Bundle } from '@razai/core';
import { env, fastFail } from './runtime';

const sns = new SNSClient({ region: process.env.AWS_REGION ?? 'ap-south-1', ...fastFail });

const donorKey = (email: string) => createHash('sha256').update(email.trim().toLowerCase()).digest('hex').slice(0, 32);

export async function subscribeDonor(email: string): Promise<void> {
  try {
    await sns.send(
      new SubscribeCommand({
        TopicArn: env('RECEIPTS_TOPIC_ARN'),
        Protocol: 'email',
        Endpoint: email.trim(),
        Attributes: { FilterPolicy: JSON.stringify({ donor: [donorKey(email)] }) },
      }),
    );
  } catch (e) {
    // The bundle is already logged; a failed subscription only means no receipt.
    console.warn('[receipts] subscribe failed', (e as Error).name);
  }
}

export async function sendReceipt(bundle: Bundle & { donorEmail: string }, shelterName: string, tempC?: number): Promise<void> {
  const { subject, body } = receiptText(bundle, shelterName, tempC);
  await sns.send(
    new PublishCommand({
      TopicArn: env('RECEIPTS_TOPIC_ARN'),
      Subject: subject.slice(0, 99),
      Message: body,
      MessageAttributes: { donor: { DataType: 'String', StringValue: donorKey(bundle.donorEmail) } },
    }),
  );
}
