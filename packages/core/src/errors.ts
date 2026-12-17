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
