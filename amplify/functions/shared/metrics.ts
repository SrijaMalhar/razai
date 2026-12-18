/**
 * Business metrics for the CloudWatch dashboard, written as CloudWatch Embedded Metric Format log lines:
 * CloudWatch turns each line into metrics, so there is no extra API call and nothing to fail.
 * Only the operation, its outcome and its time go in. Never names, codes or emails.
 */
const TRACKED = new Set(['claim', 'release', 'pickup', 'verify', 'handOver', 'caretakerConfirm', 'setNeed', 'acceptRedirect', 'declineRedirect']);

export function recordOp(op: string, outcome: string, ms: number): void {
  if (!TRACKED.has(op)) return;
  console.log(
    JSON.stringify({
      _aws: {
        Timestamp: Date.now(),
        CloudWatchMetrics: [
          {
            Namespace: 'Razai',
            Dimensions: [['Op', 'Outcome']],
            Metrics: [
              { Name: 'Requests', Unit: 'Count' },
              { Name: 'Ms', Unit: 'Milliseconds' },
            ],
          },
        ],
      },
      Op: op,
      Outcome: outcome,
      Requests: 1,
      Ms: Math.round(ms),
    }),
  );
}
