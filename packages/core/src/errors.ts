export type RazaiErrorCode =
  | 'BUNDLE_TAKEN'
  | 'NEED_FILLED'
  | 'VOLUNTEER_BUSY'
  | 'NOT_FOUND'
  | 'BAD_STATE'
  | 'NOT_HOLDER'
  | 'BAD_CODE'
  | 'TOO_MANY_ATTEMPTS'
  | 'STALE_WRITE'
  | 'INVALID_INPUT'
  | 'BUSY_RETRY';

export class RazaiError extends Error {
  constructor(
    public readonly code: RazaiErrorCode,
    message: string,
    public readonly detail?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'RazaiError';
  }
}

/** DynamoDB names for "too much at once on this item, try again shortly". */
const BUSY_NAMES = new Set([
  'ThrottlingException',
  'ProvisionedThroughputExceededException',
  'RequestLimitExceeded',
  'TransactionConflictException',
  'TransactionInProgressException',
]);

/**
 * True when DynamoDB turned a request away only because too much was happening on the same item at once (a hot
 * bundle with hundreds of taps). The right answer to the phone is "tap again", not "something went wrong".
 */
export function isBusyError(e: unknown): boolean {
  const err = e as { name?: string; CancellationReasons?: { Code?: string }[] } | undefined;
  if (!err?.name) return false;
  if (BUSY_NAMES.has(err.name)) return true;
  return err.name === 'TransactionCanceledException' && (err.CancellationReasons ?? []).some((r) => r?.Code === 'ThrottlingError' || r?.Code === 'TransactionConflict');
}
