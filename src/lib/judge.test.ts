import { describe, expect, it } from 'vitest';
import { JUDGE_DOORS, judgeHref, judgeRoleFrom, openJudgeDoor } from './judge';

const reply = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe('judge pass links', () => {
  it('reads the role from the hash', () => {
    expect(judgeRoleFrom('#/app/as/coordinator')).toBe('coordinator');
    expect(judgeRoleFrom('#/app/as/volunteer/')).toBe('volunteer');
    expect(judgeRoleFrom('#app/as/caretaker')).toBe('caretaker');
  });

  it('ignores anything else', () => {
    for (const h of ['', '#/', '#/app', '#/app/as/', '#/app/as/admin', '#/app/as/coordinator/x', '#/lab', '#/app/as/Coordinator']) {
      expect(judgeRoleFrom(h)).toBeUndefined();
    }
  });

  it('builds a link for every door that reads back to the same role', () => {
    expect(JUDGE_DOORS.map((d) => d.role)).toEqual(['coordinator', 'volunteer', 'caretaker']);
    for (const d of JUDGE_DOORS) expect(judgeRoleFrom(judgeHref(d.role))).toBe(d.role);
  });
});

describe('opening the door', () => {
  it('posts the role and returns the account', async () => {
    let asked = '';
    const fetcher = (async (u: string, init?: RequestInit) => {
      asked = `${init?.method} ${u}`;
      return new Response(JSON.stringify({ ok: true, result: { username: 'razai-judge+volunteer@example.com', password: 'pw', role: 'volunteer' } }));
    }) as unknown as typeof fetch;
    await expect(openJudgeDoor('https://door.example', 'volunteer', fetcher)).resolves.toEqual({ username: 'razai-judge+volunteer@example.com', password: 'pw' });
    expect(asked).toBe('POST https://door.example?as=volunteer');
  });

  it('passes on the server\'s reason when the door is shut', async () => {
    const shut = reply(409, { ok: false, error: { code: 'NOT_HOLDER', message: 'A real drive is running on Razai right now, so the demo is closed.' } });
    await expect(openJudgeDoor('https://door.example', 'coordinator', shut)).rejects.toThrow(/real drive/);
  });

  it('says something plain when the network or the body fails', async () => {
    const down = (async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    await expect(openJudgeDoor('https://door.example', 'caretaker', down)).rejects.toThrow(/Could not reach Razai/);
    const junk = (async () => new Response('<html>', { status: 502 })) as unknown as typeof fetch;
    await expect(openJudgeDoor('https://door.example', 'caretaker', junk)).rejects.toThrow(/could not be opened/);
  });
});
