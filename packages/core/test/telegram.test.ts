import { describe, expect, it } from 'vitest';
import { freshLedger } from './fixture';

describe('telegram link and voice confirmations', () => {
  it('links a chat with a one-time code', async () => {
    const { ledger } = await freshLedger();
    await ledger.putProfile({ userId: 'care-1', role: 'caretaker', name: 'Caretaker', shelterId: 'S-1' });
    const { code } = await ledger.createLinkCode('care-1');
    expect(code).toMatch(/^[2-9A-Z]{6}$/);
    expect((await ledger.redeemLinkCode(code.toLowerCase(), 'chat-9'))?.userId).toBe('care-1');
    expect(await ledger.redeemLinkCode(code, 'chat-other')).toBeUndefined();
    expect((await ledger.profileForChat('chat-9'))?.shelterId).toBe('S-1');
    expect(await ledger.profileForChat('chat-other')).toBeUndefined();
  });

  it('applies a pending change once, and only from the chat that heard it', async () => {
    const { ledger } = await freshLedger();
    const pending = { id: 'v1', chatId: 'chat-9', userId: 'care-1', shelterId: 'S-1', changes: [{ item: 'BLANKET' as const, mode: 'add' as const, quantity: 20 }], transcript: 'बीस और कंबल', source: 'keywords' as const };
    await ledger.savePendingVoice(pending);
    expect(await ledger.takePendingVoice('v1', 'chat-other')).toBeUndefined();
    const taps = await Promise.all([ledger.takePendingVoice('v1', 'chat-9'), ledger.takePendingVoice('v1', 'chat-9')]);
    expect(taps.filter(Boolean)).toHaveLength(1);
    expect(taps.find(Boolean)?.changes).toEqual(pending.changes);
  });
});
