/**
 * Turn the night report of a real drive into the README's pilot section, so the numbers there are the app's own.
 *
 *   npm run pilot:readme                    prints the section from the live report (amplify_outputs.json)
 *   npm run pilot:readme -- --write         also puts it in README.md between the pilot markers
 *   npm run pilot:readme -- --url http://localhost:8787/api/track    reads a local stack instead
 *
 * It refuses a report that holds any demo data: run it after the drive and before seed:cloud brings the demo back.
 * The report only carries counts, times and shelter names, so nothing here names a volunteer, caretaker or donor.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { NightReport } from '@razai/core';

const args = process.argv.slice(2);
const START = '<!-- pilot:start -->';
const END = '<!-- pilot:end -->';

function lookupUrl(): string {
  const i = args.indexOf('--url');
  if (i >= 0 && args[i + 1]) return args[i + 1]!;
  if (!existsSync('amplify_outputs.json')) throw new Error('No amplify_outputs.json here. Run from the repo root, or pass --url.');
  const outputs = JSON.parse(readFileSync('amplify_outputs.json', 'utf8')) as { custom?: { donorLookupUrl?: string } };
  if (!outputs.custom?.donorLookupUrl) throw new Error('No donorLookupUrl in amplify_outputs.json: deploy the latest backend.');
  return outputs.custom.donorLookupUrl;
}

const ist = (iso: string, o: Intl.DateTimeFormatOptions) => new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', ...o });
const clock = (iso: string) => ist(iso, { hour: 'numeric', minute: '2-digit' });
const day = (iso: string) => ist(iso, { day: 'numeric', month: 'long', year: 'numeric' });
const n = (x: number, one: string, many = `${one}s`) => `${x.toLocaleString('en-IN')} ${x === 1 ? one : many}`;

function render(r: NightReport, site: string): string {
  const reached = r.shelters.filter((s) => s.received > 0);
  const times = r.shelters.flatMap((s) => s.deliveries.map((d) => d.at)).sort();
  const first = times[0];
  const last = times[times.length - 1];
  const lines: string[] = [START, '## The first real drive', ''];
  lines.push(
    `On ${day(first ?? r.generatedAt)}, ${n(r.totals.verified, 'item')} reached ${n(reached.length, 'shelter')}` +
      (first && last ? `, the first confirmed at ${clock(first)} and the last at ${clock(last)} IST` : '') +
      `. Each one counts only because the shelter typed the code on the bundle at its gate.`,
  );
  lines.push('');
  const facts = [
    r.beforeColdest.of > 0 ? `${r.beforeColdest.items} of ${r.beforeColdest.of} arrived before the coldest hour of the night at their shelter.` : '',
    `${r.needs.met} of ${r.needs.total} asks were fully met.`,
    r.totals.onTheWay || r.totals.atDesks ? `${r.totals.onTheWay} were still on the road and ${r.totals.atDesks} at the desk when this was read.` : '',
  ].filter(Boolean);
  lines.push(facts.join(' '), '');
  lines.push('| Shelter | Asked | Received | Before the coldest hour | Coldest |', '| --- | ---: | ---: | ---: | --- |');
  for (const s of r.shelters) {
    const cold = s.forecast ? `${s.forecast.coldestC}°C at ${clock(s.forecast.coldestAt)}` : 'no forecast';
    lines.push(`| ${s.name}, ${s.area} | ${s.asked} | ${s.received} | ${s.forecast ? (s.beforeColdest ?? 0) : '-'} | ${cold} |`);
  }
  lines.push('');
  lines.push(
    r.custody.broken
      ? `${r.custody.broken} of ${r.custody.bundles} bundles had a history changed after the fact.`
      : `All ${r.custody.steps} custody steps of the ${r.custody.bundles} bundles are sealed, each to the one before, and none was changed.`,
  );
  if (r.custody.root) lines.push(`The night's root is \`${r.custody.root}\`. Any donor's page recomputes it on their own phone.`);
  lines.push('', `The full report, with each shelter's cold curve: [${site.replace(/^https?:\/\//, '')}/#/report](${site}/#/report).`);
  if (existsSync('docs/media/pilot')) lines.push('Photos from the night are in [docs/media/pilot](docs/media/pilot).');
  lines.push(END);
  return lines.join('\n');
}

async function main() {
  const url = lookupUrl();
  const res = await fetch(`${url}?report=night`);
  const body = (await res.json()) as { ok: boolean; result?: NightReport; error?: { message: string } };
  if (!body.ok || !body.result) throw new Error(`The report did not load: ${body.error?.message ?? res.status}`);
  const r = body.result;
  if (r.seeded && !args.includes('--allow-demo')) {
    throw new Error('This report holds demo data, so it is not the pilot. Run this after the real drive, before seed:cloud --reset.');
  }
  if (r.totals.verified === 0) throw new Error('Nothing has been confirmed at a shelter yet, so there is nothing to report.');
  const site = 'https://main.d243ocix5njrac.amplifyapp.com';
  const block = render(r, site);
  console.log(block);
  if (!args.includes('--write')) return;
  const readme = readFileSync('README.md', 'utf8');
  const a = readme.indexOf(START);
  const b = readme.indexOf(END);
  if (a < 0 || b < a) throw new Error(`README.md has no ${START} ... ${END} markers. Add them where the section should go.`);
  writeFileSync('README.md', readme.slice(0, a) + block + readme.slice(b + END.length));
  console.log('\nREADME.md updated. Read it over, add the photos to docs/media/pilot, then commit.');
}

main().catch((e: Error) => {
  console.error(e.message);
  process.exit(1);
});
