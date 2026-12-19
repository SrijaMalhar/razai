import { describe, expect, it } from 'vitest';
import { RazaiService } from '@razai/core';
import { READ_OPS } from './ops';

// The server refuses a write sent as a query and a read sent as a mutation, so the two lists must agree exactly.
const service = new RazaiService({
  ledger: {} as never,
  forecasts: { get: async () => ({}), cached: () => ({}) },
  publish: async () => undefined,
});

describe('each operation goes to AppSync the way the server expects', () => {
  it.each(service.operations)('%s', (op) => {
    expect(READ_OPS.has(op)).toBe(service.isWrite(op) === false);
  });
  it('lists no read the server does not have', () => {
    for (const op of READ_OPS) expect(service.isWrite(op)).toBe(false);
  });
});
