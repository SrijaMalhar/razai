import './landing.css';
import { JUDGE_DOORS, judgeHref } from '../lib/judge';

/**
 * The first thing anyone sees, before signing in: the problem in one look (a group chat next to Razai at the
 * same moment), then a way to watch a whole drive night without an account.
 */
export function Landing({ onOpenApp }: { onOpenApp: () => void }) {
  return (
    <div className="lp">
      <header className="lp-top">
        <a className="lp-brand" href="#/">
          <span className="lp-logo" aria-hidden />
          <b>Razai</b>
          <span className="lp-hi" lang="hi">रज़ाई</span>
        </a>
        <nav>
          <a href="#/lab">Try to break it</a>
          <a href="#/demo">Watch a night</a>
          <a href="#/track">Track a donation</a>
          <a href="#/report">Tonight's report</a>
          <button className="lp-link" onClick={onOpenApp}>Open Razai</button>
        </nav>
      </header>

      <main className="lp-hero">
        <section className="lp-pitch">
          <p className="lp-temp">
            <strong>4°C</strong> before dawn, on a December night in Delhi.
          </p>
          <h1>Tonight's blankets shouldn't depend on who read the group chat first.</h1>
          <p className="lede">
            A college drive has 245 blankets and jackets, five night shelters and six volunteers on scooters. On WhatsApp, two of
            them ride off with the same bundle while a shelter full of children gets nothing. Razai gives every bundle exactly one
            rider and one destination, and counts it only when the shelter confirms it arrived.
          </p>
          <div className="lp-cta">
            <a className="lp-btn main" href="#/lab">Try to break it</a>
            <a className="lp-btn alt" href="#/demo">Watch a drive night</a>
          </div>
          <p className="lp-note">
            Neither needs a sign-in. The first throws up to 1,000 claims at the live AWS backend; the replay was recorded through the real
            app on demo data.
          </p>
          <div className="lp-judge">
            <p id="lp-judge-h">Or step inside the live app, no sign-up, as</p>
            <ul className="lp-doors" aria-labelledby="lp-judge-h">
              {JUDGE_DOORS.map((d) => (
                <li key={d.role}>
                  <a className="lp-door" href={judgeHref(d.role)}>
                    <b>{d.label[0]!.toUpperCase() + d.label.slice(1)}</b>
                    <small>{d.sees}</small>
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className="lp-duel" aria-label="The same moment in a group chat and in Razai">
          <figure className="lp-phone chat">
            <div className="scr">
              <div className="chat-bar">
                NSS Blanket Drive
                <small>Neha, Ravi, Aisha, Kabir, +38</small>
              </div>
              <div className="msgs">
                <div className="m k"><b>Kashmere Gate caretaker</b>Need 40 blankets tonight, many kids here<time>7:02</time></div>
                <div className="m"><b>Neha</b>Gurudwara desk has 10-blanket bundles, who can go?<time>7:03</time></div>
                <div className="m p x"><b>Ravi</b>Taking the gurudwara bundle to Kashmere Gate 🛵<time>7:05</time></div>
                <div className="m x">
                  <b>Aisha</b>On my way with gurudwara blankets!!<time>7:05</time>
                  <span className="tag">Same bundle, two riders</span>
                </div>
                <div className="m"><b>Kabir</b>Yamuna Pushta still needs?? no one replied<time>7:18</time></div>
                <div className="m k"><b>Kashmere Gate caretaker</b>Govt truck came, we are full now 🙏<time>7:31</time></div>
                <div className="m me"><b>You</b>Ravi Aisha both of you??<time>7:32</time></div>
              </div>
            </div>
            <figcaption><b>The group chat</b>, 7:32 PM</figcaption>
          </figure>
          <figure className="lp-phone razai">
            <div className="scr">
              <div className="t">Aisha, at the gurudwara desk</div>
              <p className="run-head">Best run for you now</p>
              <div className="card-run">
                <div className="where">
                  <div>
                    <b>Yamuna Pushta shelter</b>
                    <div className="t">10 blankets, 2.2 km by road</div>
                  </div>
                  <div className="ring" style={{ ['--p' as string]: '73%' }}><i>73</i></div>
                </div>
                <div className="why">
                  <div>Needs 60 more, nobody is on the way</div>
                  <div>Drops to 4°C by 5 AM</div>
                  <div>118 of 120 beds taken</div>
                </div>
                <span className="claim">Claim this run</span>
              </div>
              <div className="taken">
                <b>Ravi reserved the Kashmere Gate bundle a moment ago.</b> This is your next best run, and it's yours alone once you tap.
              </div>
              <div className="hold"><span className="mini" />Held for you for 20 minutes once claimed</div>
            </div>
            <figcaption><b>Razai</b>, the same moment</figcaption>
          </figure>
        </section>
      </main>

      <section className="lp-proofs" id="how" aria-labelledby="lp-proofs-h">
        <h2 id="lp-proofs-h">Three things you can check for yourself</h2>
        <ol>
          <li>
            <span className="lp-proof-k">It can't promise a bundle twice</span>
            <b className="lp-proof-n">1 of 1,000</b>
            <p>
              1,000 volunteers tap Claim on one bundle on live AWS, and exactly one gets it. The same taps without the transaction tell all
              1,000 the bundle is theirs.
            </p>
            <a href="#/lab">Run it yourself</a>
          </li>
          <li>
            <span className="lp-proof-k">It races the coldest hour</span>
            <b className="lp-proof-n">61%</b>
            <p>
              of the night's cold covered on the demo drive with one rider, planned all at once with min-cost flow and proven best. One run
              at a time covers 44 to 46%, a group chat 29 to 36%.
            </p>
            <a href="#/demo">See a drive night</a>
          </li>
          <li>
            <span className="lp-proof-k">Nobody can quietly rewrite it</span>
            <b className="lp-proof-n">SHA-256</b>
            <p>
              A donor's own phone recomputes every seal on their blankets' journey and follows it to one root for the whole drive. Change one
              letter and every seal after it breaks.
            </p>
            <a href="#/track/D-DEMO-2026">Check a donation</a>
          </li>
        </ol>
      </section>

      <section className="lp-why" aria-labelledby="lp-why-h">
        <h2 id="lp-why-h">Every winter, people die of cold on Delhi's streets.</h2>
        <ul className="lp-register">
          <li>
            <span className="n">474</span>
            <p>
              homeless people died in 56 days, from 15 December 2024 to 10 January 2025, by the count of the Centre for Holistic
              Development. The National Human Rights Commission took the case up and named the missing blankets, warm clothes and
              shelter beds.
              <cite><a href="https://nhrc.nic.in/media/press-release/nhrc-india-takes-suo-motu-cognisance-the-reported-death-474-homeless-persons-within-a-span-56-days-during-this-winter-season-in-delhi" target="_blank" rel="noreferrer">NHRC press release, 30 January 2025</a></cite>
            </p>
          </li>
          <li>
            <span className="n">204</span>
            <p>
              unidentified bodies were found in Delhi between 1 December 2025 and 6 January 2026, in the police's own records. The same
              NGO believes nearly 80% of unidentified bodies in Delhi are homeless people.
              <cite><a href="https://thepatriot.in/delhi-ncr/delhi-homeless-deaths-decline-but-winter-toll-remains-grim-80553" target="_blank" rel="noreferrer">The Patriot, 12 January 2026, from ZIPNET</a></cite>
            </p>
          </li>
          <li>
            <span className="n">19,984</span>
            <p>
              beds in Delhi's night shelters last winter, for a homeless population estimated at over three lakh.
              <cite><a href="https://thepatriot.in/delhi-ncr/delhi-homeless-deaths-decline-but-winter-toll-remains-grim-80553" target="_blank" rel="noreferrer">The Patriot, 12 January 2026, from DUSIB</a></cite>
            </p>
          </li>
        </ul>
        <p className="lp-why-turn">
          Blankets get collected every December. What fails is the last kilometre: which bundle, carried by whom, to which shelter,
          before its coldest hour. Most drives still run that on a group chat. Razai is for that part.
        </p>
      </section>

      <section className="lp-rows" aria-labelledby="lp-rows-h">
        <h2 id="lp-rows-h">Four things a group chat gets wrong on a drive night</h2>
        <ol>
          <li>
            <span className="lp-glyph two" aria-hidden />
            <div>
              <h3>Two riders, one bundle</h3>
              <p>
                Every claim is one DynamoDB transaction. When 50 people tap at once, exactly one gets each bundle and everyone else is
                shown their next best run.
              </p>
            </div>
          </li>
          <li>
            <span className="lp-glyph turn" aria-hidden />
            <div>
              <h3>Plans change mid-ride</h3>
              <p>
                When a shelter fills up, riders already heading there get a suggestion for the nearest place that still needs it. They
                decide. Nothing moves without their yes.
              </p>
            </div>
          </li>
          <li>
            <span className="lp-glyph frost" aria-hidden />
            <div>
              <h3>Old asks look like new ones</h3>
              <p>A need nobody has confirmed for hours frosts over and counts for less, until the caretaker says it still stands.</p>
            </div>
          </li>
          <li>
            <span className="lp-glyph code" aria-hidden />
            <div>
              <h3>"Delivered" proves nothing</h3>
              <p>
                The caretaker reads a one-time code to the rider. Only then does a bundle count as delivered, and the donor gets a receipt.
              </p>
            </div>
          </li>
        </ol>
        <div className="lp-cta center">
          <a className="lp-btn main" href="#/demo">Watch it happen</a>
          <button className="lp-btn alt" onClick={onOpenApp}>Open Razai</button>
        </div>
      </section>

      <footer className="lp-foot">
        Built on AWS: AppSync, Lambda, DynamoDB, EventBridge Scheduler, Amazon Location, Transcribe, Bedrock and SNS. Razai stores counts
        for shelters, never anything about the people sleeping in them. Demo shelters, people and needs are made up and labelled so.
      </footer>
    </div>
  );
}
