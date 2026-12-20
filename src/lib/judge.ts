/** The judge pass in the browser: #/app/as/<role> opens the live app as that role's shared demo account. */
export type JudgeRole = 'coordinator' | 'volunteer' | 'caretaker';

export const JUDGE_DOORS: { role: JudgeRole; label: string; hi: string; sees: string }[] = [
  { role: 'coordinator', label: 'the coordinator', hi: 'कोऑर्डिनेटर', sees: 'Night map, Frostline, every bundle' },
  { role: 'volunteer', label: 'a volunteer', hi: 'वॉलंटियर', sees: 'Best run now, claim, scan, deliver' },
  { role: 'caretaker', label: 'a caretaker', hi: 'केयरटेकर', sees: 'One shelter’s needs, in Hindi too' },
];

export function judgeRoleFrom(hash: string): JudgeRole | undefined {
  const m = /^#\/?app\/as\/([a-z]+)\/?$/.exec(hash);
  const role = m?.[1];
  return role === 'coordinator' || role === 'volunteer' || role === 'caretaker' ? role : undefined;
}

export const judgeHref = (role: JudgeRole) => `#/app/as/${role}`;

/** Asks the judge door for this role's account. The password is fresh, used once by the caller, and never stored. */
export async function openJudgeDoor(url: string, role: JudgeRole, fetcher: typeof fetch = fetch): Promise<{ username: string; password: string }> {
  let res: Response;
  try {
    res = await fetcher(`${url}?as=${role}`, { method: 'POST' });
  } catch {
    throw new Error('Could not reach Razai. Check your connection and try again.');
  }
  const body = (await res.json().catch(() => undefined)) as { ok?: boolean; result?: { username: string; password: string }; error?: { message?: string } } | undefined;
  if (!body?.ok || !body.result) throw new Error(body?.error?.message ?? 'The demo could not be opened. Try again in a moment.');
  return { username: body.result.username, password: body.result.password };
}
