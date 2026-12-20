<p align="center"><img src="docs/media/razzu.svg" width="150" alt="Razzu, a folded quilt wearing a QR label"></p>

<h1 align="center">Razai</h1>

<p align="center"><b>Every blanket counted, claimed once, and confirmed at the shelter.</b><br>
Winter relief that reaches the right shelter.</p>

<p align="center"><a href="https://main.d243ocix5njrac.amplifyapp.com">Live on AWS</a> ·
<a href="https://main.d243ocix5njrac.amplifyapp.com/#/lab">Try to break it</a> ·
<a href="https://main.d243ocix5njrac.amplifyapp.com/#/demo">Watch a drive night</a> ·
<a href="https://main.d243ocix5njrac.amplifyapp.com/#/track/D-DEMO-2026">Follow a donation</a> ·
<a href="https://main.d243ocix5njrac.amplifyapp.com/#/report">Tonight's report</a> ·
<a href="#how-a-bundle-moves">How it works</a> ·
<a href="#built-on-aws">Architecture</a> ·
<a href="#run-it-locally">Run it locally</a></p>

Every December, blanket drives run on WhatsApp groups and spreadsheets. Two volunteers ride to the same shelter
while another goes without. Nobody can say where 300 donated blankets actually ended up.
Razai treats each bundle like money in a bank ledger: it is always in exactly one place, it can only be
promised to one volunteer at a time, and it only counts as delivered when the shelter confirms it.

<img src="docs/media/shots/landing.png" alt="Razai's landing page: a WhatsApp group chat where Ravi and Aisha both ride off with the same bundle, next to Razai at the same moment showing Aisha her next best run because Ravi already reserved that bundle">

## Why it matters

- **474** homeless people died in Delhi in 56 days, 15 December 2024 to 10 January 2025, by the count of the Centre for Holistic
  Development. The National Human Rights Commission took it up and named the missing blankets, warm clothes and shelter beds.
  ([NHRC, 30 Jan 2025](https://nhrc.nic.in/media/press-release/nhrc-india-takes-suo-motu-cognisance-the-reported-death-474-homeless-persons-within-a-span-56-days-during-this-winter-season-in-delhi))
- **204** unidentified bodies were found in Delhi from 1 December 2025 to 6 January 2026 (Delhi Police ZIPNET records). The same NGO
  believes nearly 80% of unidentified bodies in Delhi are homeless people.
  ([The Patriot, 12 Jan 2026](https://thepatriot.in/delhi-ncr/delhi-homeless-deaths-decline-but-winter-toll-remains-grim-80553))
- **19,984** night-shelter beds in Delhi last winter, for a homeless population estimated at over three lakh. (Same source, from DUSIB.)

Blankets get collected every December. What fails is the last kilometre: which bundle, carried by whom, to which shelter, before
its coldest hour. That is the part Razai does.

<!-- pilot:start -->
<!-- pilot:end -->

## Try to break it

The hard part of a drive night is keeping the count right while many people act at once: two volunteers tapping the same
bundle, a shelter getting more promises than it asked for, a need dropping while riders are already on the road.
[`#/lab`](https://main.d243ocix5njrac.amplifyapp.com/#/lab) lets anyone throw that at the live backend, with no sign-in. One press:

1. **250, 500 or 1,000 volunteers tap Claim on the same bundle at the same instant.** Exactly one gets it; every other phone is
   told who did, and the page shows which ones had read the bundle as free and were stopped by the transaction's condition itself.
   The same taps then run the simple way (read, see it free, write) on a throwaway copy, and most phones are told the bundle is theirs.
2. **One in ten of them grab different bundles for a shelter that needs only two more.** Two get them, the rest are refused by
   `remaining >= :q`, and the first winner trying to take a second run is refused by `attribute_not_exists(activeBundleId)`.
3. **The shelter lowers its need while three riders are on the way.** The DynamoDB Streams handler notices the need is now
   over-pledged and offers two riders the next shelter; they accept, and the third hands over with the caretaker's code.
4. **The books after each step:** logged = at the desk + claimed + on the way + handed over + delivered, every need against
   the bundles pointed at it, and every custody seal re-checked.

It runs in a drive of its own (`LAB-<id>`, its own keys) through the same `Ledger.claim` the volunteer app calls, and deletes
every record it wrote afterwards. A conditional write lets one run at a time through, 15 seconds apart and 60 an hour.
Code: [`packages/core/src/lab.ts`](packages/core/src/lab.ts), [`amplify/functions/lab`](amplify/functions/lab).

On the live stack (Lambda and DynamoDB in ap-southeast-2), 19 December 2026:

| Volunteers | Got the bundle | Told who got it | Without a transaction, told "yours" | Re-route from Streams | Books after each step | Whole run |
|---|---|---|---|---|---|---|
| 250 | 1 | 249 (all stopped by the transaction's condition) | 250 of 250 | 1.3 s | balanced | 9.5 s |
| 500 | 1 | 499 (173 stopped by the condition, 326 told to tap again first) | 500 of 500 | 0.9 s | balanced | 11.1 s |
| 1,000 | 1 | 999 (303 stopped by the condition, 696 told to tap again first) | 1,000 of 1,000 | 0.6 s | balanced | 21.1 s |

Every run sealed every custody step with none changed, and deleted its sandbox afterwards (1,227 records at 1,000). At 500 and
more, DynamoDB turns some taps on that one hot item away for a moment; the phone says "Lots of claims at once. Tap again." and
the second tap gets its answer. Running the lab live found three things that are now fixed: the cooldown let a second press
straight through, throttling on the hot item reached the phone as "Something went wrong", and the books check read the
eventually consistent drive index right after a write (it now reads every record with strongly consistent reads).

| 250 taps, and the claim's three conditions | The need drops mid-ride, and the books |
|---|---|
| <img src="docs/media/shots/lab-race.png" width="440" alt="250 volunteer dots: one gold winner, 249 stopped by the transaction; next to it, the same taps without a transaction where many phones are told the bundle is theirs; below, the three conditions of the claim transaction with how many taps each stopped"> | <img src="docs/media/shots/lab-reroute-books.png" width="440" alt="A sketch of three riders heading to Kashmere Gate, two re-routed to Jama Masjid after the need dropped, one delivered; below, the stock equation balanced after the claims and after the re-route"> |

## The night map

| The coordinator's night map | Watch a drive night, no sign-in |
|---|---|
| <img src="docs/media/shots/coordinator-night-map.png" width="440" alt="Coordinator screen: the stock equation across the top, tonight's cold curve, shelters as quilt patches whose rings fill as items arrive, runs drawn as stitched threads from the desks, riders as dots, and cards for what needs the coordinator now"> | <img src="docs/media/shots/demo-night.png" width="440" alt="The recorded drive night at 7:31 PM: Kashmere Gate is full, and Razai suggests Ravi take his 10 blankets on to Yamuna Pushta; his phone shows Go there instead"> |
| Shelters are quilt patches: the ring fills solid as items arrive and stitched while they're on the way. Runs are threads from the desk, dashed until the shelter confirms. The red glow is how much a shelter is still missing tonight. | 14 steps of an evening recorded through the real API on the demo data (`npm run record:night`): the race, a shelter filling up mid-ride, the re-route, delivery codes, the frost. Every frame is the dashboard as the API returned it. |

## Frostline: the night planned against the cold

Ranking runs one phone at a time leaves a question unasked: by the time a blanket arrives, how much of the night's cold
is still ahead of it? A bundle that reaches Yamuna Pushta at 9 PM covers the whole stretch down to 4°C at 5 AM. The same
bundle at 4 AM covers almost none of it.

The coordinator's **Frostline** tab plans every bundle at every desk against every shelter still short, at once
([`frostline.ts`](packages/core/src/frostline.ts)):

- **What a run is worth.** Items × the shelter's weight × the *cold still ahead* when it arrives: degree-hours below 10°C
  left in that shelter's night, read off the hourly Open-Meteo forecast. Children add 0.3 to the weight, elderly residents
  0.2, and a need nobody has confirmed lately counts for less, the same freshness rule the priority score uses.
- **Where each bundle goes.** Per item, a transportation problem solved with min-cost flow. The flow's value is a bound
  no plan of whole bundles can beat. When every bundle of an item is the same size, as when a desk logs "20 bags of 10",
  the flow is already the best plan. With mixed sizes, the flow is rounded to whole bundles, improved with moves and
  swaps, and then a depth-first search over every split proves it best or reports the gap to the bound.
- **When each run leaves.** The runs with the most cold at stake go first, to whichever rider is free soonest, back to
  the desk after each hand-over.
- **On the phones.** Each free volunteer's planned run sits at the top of their list as *Tonight's plan*, with
  "Gets there by 11:35 pm, before the coldest hour." Free volunteers are lined up by id and given different runs, so they
  don't all race for one bundle. Claiming it is the same three-condition transaction as any other run.

The tab then plays the same night three ways with the same riders and the same bundles: a group chat, one run at a
time, and Frostline. On the demo drive with its seeded forecast, over five runs of the test suite (the other two move
a few points between runs because bundle ids are random; Frostline's plan doesn't):

| Riders | Group chat | One run at a time | Frostline | Plan |
|---|---|---|---|---|
| 1 | 29 to 36% of the cold covered | 44 to 46% | **61%** | proven best |
| 3 | 54 to 56% | 80 to 83% | **88%** | proven best |
| 6 | 60 to 61% | 89 to 90% | **92%** | proven best |

With one rider, Frostline gets 160 items in before the coldest hour, against 115 to 120 one run at a time and 80 to 95
from the chat. The fewer the riders, the more the order matters. Group chat and one run at a time are models of those
ways of working, labelled as such on the screen, not field measurements.

## See it work

| Two volunteers tap the same run | A shelter lowers its need mid-route |
|---|---|
| <img src="docs/media/claim-race.gif" width="420" alt="Two phones tap Claim on the same run at the same moment; one gets the run, the other is told Ravi reserved it a moment ago and sees the next best run"> | <img src="docs/media/mid-route-redirect.gif" width="440" alt="The coordinator lowers Kashmere Gate's blanket need to 0; the volunteer already carrying 10 blankets there is offered Yamuna Pushta instead"> |
| One transaction, one winner. The other phone is told who got there first and shown the next best run. | The volunteer already carrying blankets is offered a better shelter. Nothing moves until they tap *Go there instead*. |

Recorded in local mode on the seeded demo drive.

## Where did my donation go?

<img src="docs/media/shots/donor-page.png" alt="The donor page for demo donation D-DEMO-2026: 30 of the 60 blankets have reached a shelter. Six patches, three filled in for bundles Kashmere Gate and Yamuna Pushta confirmed, two stitched for bundles on the way, one empty for the bundle still at the gurudwara desk">

When the desk logs a donation, Razai gives it a code like `D-7KQ2-M9XA` and shows a QR the donor can scan on the spot.
The donor page (`#/track/<code>`, no sign-in) draws the donation as a small quilt, one patch per bundle, and a patch fills in
only when a shelter confirms it. It names the shelter, never the volunteer who carried it or the caretaker who received it.
Codes are 8 characters from 31, so nobody finds someone else's donation by guessing. In the cloud the lookup is its own
read-only Lambda behind a function URL, so the public page never touches the signed-in API.

## A history nobody can quietly rewrite

Every step that moves a bundle (logged, claimed, released, picked up, handed over, confirmed, re-routed) is sealed: its
seal is a SHA-256 of the step and the seal before it, and the bundle keeps the latest one. The step and the new seal are
written in the same DynamoDB transaction, which only goes through if the bundle's seal is still the one that was read,
so two steps can never claim the same place in the chain ([`custody.ts`](packages/core/src/custody.ts)).

If someone later edits a step straight in the database, say to make it look like the blankets went somewhere else, every
seal after it stops matching. The coordinator's **Check every seal** button re-checks the whole drive and opens the
bundle whose history was changed, with the bad step marked. The check also compares each bundle with where its steps say
it should be, so marking a bundle delivered by hand shows up too. Donors see a small knot on each patch whose history
checks out, and the property test re-checks every chain after six random nights of races and retries.

**Check it on your own phone.** The donor page doesn't ask anyone to trust that knot. It receives each bundle's sealed
steps (shelter ids and opaque account ids, never a name) and recomputes every seal with the phone's own Web Crypto
([`verify.ts`](src/lib/verify.ts)), lighting each step as it matches. Then it walks the bundle up to the **drive root**:
one SHA-256 Merkle root over every bundle's latest seal ([`proof.ts`](packages/core/src/proof.ts)), printed on the morning
report. A donation of 6 bundles in a drive of 300 needs 9 hashes per bundle to reach it. *Change one letter* edits a copy
of one step on the phone, and that seal and every one after it turn red. No blockchain: one hash function, and a root
small enough to print.

## The morning after

<img src="docs/media/shots/night-report.png" alt="Night report: 185 items reached 4 shelters tonight, each confirmed by the shelter that got it. One line per shelter with the forecast cold as a band, the coldest hour marked, and a knot for each delivery. All 98 custody steps sealed, none changed">

`#/report` is the page a drive shares the next morning, no sign-in: what reached each shelter and whether it got there
before that shelter's coldest hour. Each shelter's night is one line: the forecast cold as a band, the coldest hour marked,
and a knot for every confirmed delivery. It names shelters and nothing else, and it re-checks every seal before it says
none was changed.

## Screens

| Volunteer | Lost the race | On a run | Caretaker (हिंदी) |
|---|---|---|---|
| <img src="docs/media/shots/volunteer-runs.png" width="200" alt="Volunteer's best runs, each with a priority score and reasons"> | <img src="docs/media/shots/volunteer-lost-race.png" width="200" alt="Ravi reserved this a moment ago. Pick your next best run below."> | <img src="docs/media/shots/volunteer-active.png" width="200" alt="Your run: 20 minute hold, pickup desk, directions, scan the QR label"> | <img src="docs/media/shots/caretaker-hindi.png" width="200" alt="Caretaker screen in Hindi with the 4-digit delivery code"> |

| Who needs help most | Needs attention | Rush test | Group chat vs Razai |
|---|---|---|---|
| <img src="docs/media/shots/coordinator-priority.png" width="200" alt="Shelters ranked by priority with their reasons"> | <img src="docs/media/shots/coordinator-attention.png" width="200" alt="Coordinator watchlist: nobody taking blankets to Yamuna Pushta, a frosted need at Roshanara"> | <img src="docs/media/shots/coordinator-rush.png" width="200" alt="140 taps in 1.5 s, 0 bundles promised to two people, and the same taps without the transaction promising one bundle to many"> | <img src="docs/media/shots/coordinator-compare.png" width="200" alt="Group chat covers 51% of tonight's need, Razai 83%, on the same demo drive"> |

<img src="docs/media/shots/coordinator-strip.png" alt="The stock strip: 245 donated = 235 available + 10 reserved + 0 on the way + 0 handed over + 0 verified. Every item accounted for.">

Screenshots are from local mode on the seeded demo drive. The group chat figure is a model of chat behaviour, not a field measurement.

## How a bundle moves

```mermaid
stateDiagram-v2
    direction LR
    [*] --> AVAILABLE: logged at a collection point
    AVAILABLE --> RESERVED: volunteer taps Claim
    RESERVED --> AVAILABLE: 20 minutes pass, or "Can't go"
    RESERVED --> IN_TRANSIT: QR label scanned at the desk
    IN_TRANSIT --> VERIFIED: shelter reads out its code
    IN_TRANSIT --> HANDED_OVER: no code to hand
    HANDED_OVER --> VERIFIED: caretaker taps "We received"
    VERIFIED --> [*]
```

Only **VERIFIED** counts as delivered. A redirect changes where a RESERVED or IN_TRANSIT bundle is going, never its state.

- **No double-booking.** A claim is one DynamoDB transaction: the bundle must be available, the shelter must
  still need that many, and the volunteer must be free. Fifty people pressing Claim at once produce one winner
  and forty-nine clear "Ravi reserved this a moment ago" messages. There is a test for exactly that.
- **Labels for a whole desk at once.** A coordinator logs a stack of identical bundles in one go ("20 bags of
  10 blankets") and prints their QR labels on A4, 24 to a page, in English and Hindi. Each bundle is logged with
  its own request id, so pressing the button again after a dropped connection never logs one twice. Labels for
  everything still at a desk can be printed again at any time.
- **The stock always balances.** Donated = Available + Reserved + On the way + Handed over + Verified,
  shown live at the top of the coordinator screen.
- **Needs change, runs follow.** When a caretaker lowers a need below what is already on the way, a
  DynamoDB Stream handler suggests a redirect to the volunteers involved. Nothing moves until a volunteer accepts.
  A shelter without a smartphone can phone the coordinator instead: the *Shelters* tab makes the same change,
  warns when it drops below what is already on the way, and the log marks it "phoned in".
- **Priority you can read.** Each shelter's score comes with its reasons: shortage, tonight's low
  (Open-Meteo), children or elderly residents, how full it is, distance, and how recently the need was confirmed.
  Needs older than 3 hours frost over and count for less until the caretaker taps "Still accurate".
- **Donors hear back.** A donor who leaves an email gets "your blankets reached Kashmere Gate shelter" once
  the shelter confirms, through Amazon SNS.
- **Caretakers can just speak.** A Hindi voice note on Telegram ("बीस और कंबल चाहिए") is transcribed by
  Amazon Transcribe, read by a Strands agent on Amazon Bedrock (Nova 2 Lite), and turned into
  "कंबल (Blankets): 40 → 60 · Yes / No". Nothing changes until the caretaker taps Yes. If the model is
  unavailable, a keyword parser takes over and says so. On the caretaker's web screen there is also a
  **Speak** button that needs no Paid Plan: the phone's own speech recognition turns Hindi or English into
  text on the device, and the same keyword parser proposes the change — the same 40 → 60 confirmation, free,
  and working offline where the browser offers speech recognition.
- **Volunteers hear about changes on the road.** A volunteer who connects Telegram gets a message when a shelter
  on their route no longer needs what they carry ("Kashmere Gate no longer needs your 10 blankets. Jama Masjid
  does."), and one reminder before a hold ends. The choice is still made in the app; a chat never moves a run.
- **हिंदी or English.** Volunteers and caretakers can switch their phone screen to Hindi with one tap, including
  the priority reasons and the server's messages ("Ravi ने अभी-अभी यह ले लिया"). The coordinator screen is English.
- **Works on a weak signal.** A volunteer who loses signal can still record the pickup scan, the shelter's
  code or a hand-over. The phone keeps each step with the request id it was first tried with and sends it when
  the connection returns; the ledger recognises a repeated request id, so nothing is applied twice. Claims are
  the exception: a bundle is only promised once the server says so, so the Claim button waits for signal.
  Razai can be added to the home screen and opens with no signal at all: a service worker keeps the app's own
  files, and each volunteer and caretaker screen keeps the last thing it loaded, shown with its time
  ("Last updated 9:42 pm"). A caretaker can still read out delivery codes. Sign-in tokens last 8 hours so a
  long stretch offline doesn't end at the sign-in form.
- **Proof under pressure.** The coordinator's *Rush test* makes 50 test volunteers claim at once against the
  live table and reports double-bookings (always 0), over-promised shelters (0) and whether the stock balanced.
  It only runs on demo data and gives every test hold back.
- **Why not a group chat?** A side-by-side replay on the drive's own numbers: the same volunteers and bundles,
  coordinated by a group chat versus by Razai. It is a model of chat behaviour and is labelled as one.

Razai stores nothing about the people staying in shelters. It tracks shelters, needs and bundles only.

## Legend

<img src="docs/media/legend.svg" alt="Map: dark square collection point with items ready; shelter circles red high, amber medium, green met, pale frosted when not confirmed for 3 hours; dashed blue reserved run; solid amber on the way. Bundle states: AVAILABLE, RESERVED (20-minute hold), IN_TRANSIT, HANDED_OVER, VERIFIED.">

On the night map: a white square is a collection desk, a ring is a shelter (green arrived, amber stitched on the way, red stitched nothing yet), a dotted blue thread is a reserved run, a moving amber stitch is a run on the road, a faint green line is a delivered one, and a frosted halo is a need nobody has confirmed lately.

| Tag | Meaning |
|---|---|
| **High priority** / **Medium** | From the shelter's score: shortage, tonight's low, children or elderly residents, how full it is, distance, freshness. |
| **Verified need** | The caretaker confirmed this number in the last 3 hours. |
| **Needs reconfirmation** | Older than 3 hours. It frosts over and counts for less until someone taps *Still accurate*. |
| **Demo data** | Seeded for the demo drive. Real records never carry it. |
| **Local mode** / **Live on AWS** | Which backend the screen is talking to. Local mode never claims to be AWS. |

## Under the hood

**Two phones, one bundle.** The claim is a single DynamoDB transaction with three conditions. Whoever's write lands
second fails the condition and is told who won.

```mermaid
sequenceDiagram
    autonumber
    participant R as Ravi's phone
    participant A as Aisha's phone
    participant L as AppSync + rpc Lambda
    participant D as DynamoDB
    participant S as EventBridge Scheduler
    participant T as stream Lambda
    par same moment
        R->>L: claim B-4GK3 for Kashmere Gate
    and
        A->>L: claim B-4GK3 for Kashmere Gate
    end
    L->>D: TransactWrite: bundle AVAILABLE? need still short? Ravi free?
    D-->>L: committed
    L->>D: TransactWrite for Aisha, same conditions
    D-->>L: ConditionalCheckFailed (bundle is RESERVED)
    L->>S: one-off schedule hold-B-4GK3, 20 minutes from now
    L-->>R: Yours for 20 minutes
    L-->>A: Ravi reserved this a moment ago, plus the next best run
    D-)T: table stream
    T-)R: AppSync pushes the change to every open screen
```

**A need drops while blankets are on the road.** The table stream notices the shelter is now over-pledged and
looks for a better home for the extra. It only ever suggests.

```mermaid
flowchart LR
    A["Caretaker, or coordinator on a phone call,<br/>lowers a need"] --> B[("Need row<br/>in DynamoDB")]
    B -- stream --> C{"More on the way<br/>than now needed?"}
    C -- no --> D[Nothing to do]
    C -- yes --> E["Runs still at the desk first,<br/>then ones already on the road"]
    E --> F["Score other shelters that<br/>have room for the bundle"]
    F --> G["Suggestion on the<br/>volunteer's phone"]
    G -- "Go there instead" --> H["Bundle re-pointed,<br/>new code to the new caretaker"]
    G -- "Keep my route" --> I[Nothing changes]
```

## Built on AWS

![How Razai runs on AWS: web app through AppSync to Lambda and DynamoDB, holds timed by EventBridge Scheduler, live updates from the table stream, and a Telegram voice-note lane through Transcribe and Bedrock](docs/architecture.svg)

| Piece | Service |
| --- | --- |
| Sign-in, roles (coordinator, volunteer, caretaker) | Amazon Cognito |
| API and live updates to every open screen | AWS AppSync (GraphQL query, mutation, subscription) |
| Business logic | AWS Lambda (Node.js 22): `razai-rpc`, `razai-stream`, `razai-expire`, `razai-telegram`, `razai-voice`, `razai-track`, `razai-lab` |
| Ledger, transactions, change feed | Amazon DynamoDB with transactions and Streams |
| 20-minute hold timers | Amazon EventBridge Scheduler (one schedule per claim, plus a 5-minute sweep) |
| Donor receipts | Amazon SNS email |
| Road distances and scooter ride times | Amazon Location Service (Routes): one route matrix from every collection point to every shelter, kept 6 hours. If it can't be reached, distances fall back to an estimate and the dashboard says so |
| Hindi voice notes | Amazon Transcribe (hi-IN), Amazon Bedrock (Nova 2 Lite) through the Strands Agents SDK, Amazon S3 (notes deleted after transcription) |
| Telegram webhook and bot token | Lambda function URL, AWS Secrets Manager |
| Public lab (`#/lab`), no sign-in | Lambda function URL on `razai-lab`: POST only; a conditional write lets one run at a time through, 15 s apart and 60 an hour. Each run writes a sandbox drive, races it, and deletes it |
| Donor page and night report, no sign-in | Lambda function URL on `razai-track`: GET only, read-only access to the table; the report is kept a minute |
| Monitoring | Amazon CloudWatch: one dashboard (claims won and lost, claim time p50 and p99, deliveries confirmed, Lambda errors, DynamoDB transaction conflicts, stream lag), fed by Embedded Metric Format log lines from the API. `npm run check:cloud` prints its link |
| Infrastructure as code, hosting | AWS Amplify Gen 2 (CDK), region ap-southeast-2 (Sydney) |

All of it is defined in [`amplify/`](amplify/). The domain logic lives in [`packages/core`](packages/core)
and runs unchanged in Lambda, in tests, and in local mode.

## Where things live

| Path | What it is |
| --- | --- |
| [`packages/core`](packages/core) | The ledger, priority, redirects, voice parsing, rush test and group chat model, with their tests |
| [`amplify/`](amplify/) | The AWS backend: auth, data schema, the six Lambda functions, and `backend.ts` for everything else |
| [`src/`](src/) | The React web app: coordinator, volunteer and caretaker screens |
| [`pwa/sw.js`](pwa/sw.js) | The service worker that lets the app open with no signal (its file list is filled in by `vite.config.ts`) |
| [`packages/local`](packages/local) | A small HTTP server that runs the same core against DynamoDB Local, for development |
| [`scripts/`](scripts/) | Cloud seeding, Telegram setup, the deployment check, and the voice flow end-to-end check |

## What it costs to run

An estimate for one city drive that runs **8 nights a month**. Each night is 4 hours with 1 coordinator,
30 volunteers and 10 caretakers online; 300 bundles logged and delivered; 60 need updates; 30 voice notes of
about 30 seconds; 100 donor emails.

| Service | Per month | What drives it |
| --- | --- | --- |
| AWS AppSync | $3.30 | About 76,000 queries and mutations and 53,000 live updates a night: every open screen refreshes on each change and every 30 s |
| Amazon DynamoDB (on-demand) | $1.75 | About 20 read units per screen refresh for a 300-bundle drive (measured on DynamoDB Local); writes cost pennies |
| AWS Amplify Hosting | $1.05 | About 20 five-minute builds |
| Amazon Transcribe | $0.72 | 30 half-minute notes a night |
| AWS Secrets Manager | $0.40 | One secret, the bot token |
| Amazon Bedrock (Nova 2 Lite) | $0.31 | About 2,000 tokens in and 200 out per note |
| AWS Lambda | $0 | About 620,000 invocations and 45,000 GB-seconds, inside the monthly free 1M requests and 400,000 GB-seconds |
| SNS, EventBridge Scheduler, Cognito, S3, logs | about $0.10 | Inside their free tiers: 1,000 emails, 14 million schedules and 10,000 monthly users |
| **Total** | **about $7.60 (about ₹700)** | |

Prices are for ap-south-1 (Mumbai) from the AWS Price List API on 17 December 2026, converted at about ₹92 to the dollar.
The live demo runs in ap-southeast-2 (Sydney), where several of these prices are slightly higher.
They are estimates, not a bill: a busier drive mostly adds AppSync and DynamoDB reads.

## Run it locally

Needs Node.js 22 and Java 17+ (for DynamoDB Local).

```bash
npm install
# DynamoDB Local: https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/DynamoDBLocal.DownloadingAndRunning.html
java -Djava.library.path=./DynamoDBLocal_lib -jar DynamoDBLocal.jar -inMemory -port 8000

npm run dev:api     # local API on :8787, seeds a demo drive
npm run dev         # web app on :5173
```

Open three tabs and pick a coordinator, a volunteer and a caretaker. Local mode shows a **Local mode** badge;
it never claims to be AWS. `npm run seed` resets the demo drive.

## Deploy to AWS

**Option A: Amplify Hosting (gives a public URL, redeploys on every push).**
In the AWS console, open **Amplify Hosting** (`/amplify/apps`), choose *Create new app*, connect this GitHub
repository and the `main` branch. [`amplify.yml`](amplify.yml) builds the backend and the web app. The newer
*AWS Amplify (Gen 3)* console (`/amplifygen3`) does not read `amplify.yml` and would ship the web app without its
backend, so don't create the app there.

Any region with Bedrock cross-region inference works. AWS accounts made with the new sign-up flow are placed in
a region by country (India goes to Sydney, `ap-southeast-2`); ours runs there.

If the first build stops with `BootstrapNotDetectedError`, the account has never used CDK in this region. Open
CloudShell, run `npx aws-cdk@latest bootstrap aws://<account id>/<region>`, then choose *Redeploy this version*.

**Option B: a personal sandbox from your laptop.**

```bash
npx ampx sandbox     # uses your AWS profile; writes amplify_outputs.json
npm run dev          # the web app now talks to AWS and shows "Live on AWS"
```

Then create the demo drive and demo accounts:

```bash
npx ampx generate outputs --app-id <app id> --branch main   # Option A only: fetch amplify_outputs.json
npm run seed:cloud                                          # add -- --reset to start the drive over
```

Passwords for the demo accounts are written to `.demo-accounts.local.json`, which git ignores.

To turn on voice notes, create a bot with @BotFather in Telegram, then run `npm run telegram:setup` and paste
the token when asked. It goes straight into AWS Secrets Manager. Caretakers then tap **Connect Telegram** on
their shelter page, and volunteers tap **Connect Telegram** under their runs for alerts.

Then check the whole deployment in one go, with the same AWS credentials:

```bash
npm run check:cloud              # table and stream, stock balance, frost, hold timers, receipt emails, Telegram
npm run check:cloud -- --rush    # also 50 simultaneous claims against the real table (demo data only)
```

Each line says what was checked and what was found. It never prints a password, token or donor email.

`check:cloud` reads the table directly. To test the path a phone takes, `npm run check:live` signs in through Cognito as the
demo coordinator, a volunteer and a caretaker, and carries one 1-blanket bundle through AppSync the way the screens do: log it,
claim it, scan the label, read the code off the caretaker's screen, type it at the gate, then check the seals, the books and the
donor page. It also listens on the live subscription while it works, checks the EventBridge hold timer is set at claim and
removed at pickup, lowers a shelter's need mid-ride to see the stream offer a re-route, gives a bundle back, and sends an
unsigned message to the Telegram webhook to make sure it is refused. Last, it runs the public lab with 1,000 volunteers and
checks a second press straight after is turned away. On the live stack on 19 December 2026 all 39 steps passed: the claim
notice reached the other phone in 2.5 s, the re-route was offered 0.5 s after the need changed, the custody audit found 62 steps
with none changed, each call took 270 to 790 ms from a laptop in India to Sydney, and the lab had 1 winner out of 1,000. It adds
a few demo bundles; `npm run seed:cloud -- --reset` puts the demo drive back.

## Running a real drive

The live app starts with the labelled demo drive. To run a real one (your desk, a real shelter, your team):

```bash
cp pilot.example.json pilot.local.json     # your desk, shelter(s), needs and team; git ignores this file
npm run pilot:setup -- --reset             # replaces the demo drive; nothing it writes is marked as demo
```

The file is checked whole before anything is written (ids, coordinates in India, whole-number needs, every caretaker tied to a
listed shelter). Sign-ins go to `.pilot-accounts.local.json`, never to the screen. Bundles are logged at the desk on the night,
like any drive. When the night is done, `npm run pilot:readme -- --write` reads the public night report and writes the section at
the top of this file from it, so the numbers there are the app's own; it refuses a report that holds any demo data. Then
`npm run seed:cloud -- --reset` brings the demo back.

## Tests

```bash
npm test
```

2,499 tests: 2,094 in the core (most against DynamoDB Local, so start it first) and 405 for the web screens. About 2,250 of them are
table-driven: one check run over a long list of real inputs, each case its own line in the output. What they cover:

| Area | Tests | What each case checks |
|---|---:|---|
| Every action × every bundle state × every account | 150 | Claim, release, pickup, code, hand-over and confirm from all 5 states by the holder, another volunteer, the coordinator, this shelter's caretaker and another shelter's, through the real transactions. The outcome matches the lifecycle, and the books still balance and the custody chain still checks out afterwards, whether the action went through or not. |
| Who may call what, and bad input | 149 | Every operation for every role, every read/write split, and inputs that must be refused before they reach DynamoDB. |
| Voice fallback | 406 | Every Hindi, Hinglish and English number word, every item word, add/reduce/set phrasing, Devanagari digits, two items in one note, and notes with nothing to change. |
| Priority | 485 | Each part (shortage, cold, people, crowding, distance) and freshness on its own, then a 320-case grid checking the score is bounded, adds up, and never ranks a colder or closer shelter lower. |
| Chain of custody | 179 | 13 real paths a bundle takes, each read back in any order; an edit to any of 9 fields at any step; steps removed, copied, forged or borrowed from another bundle; a bundle record that disagrees with its steps. |
| Real-drive setup file | 40 | Every way the pilot file can be wrong is caught, all at once, before anything is written. |
| Codes and distances | 210 | Donation codes as people retype them, label and handover codes, and distances between real Delhi places against independently worked values. |
| Hindi and English text | 270 | Every priority reason the scoring code can write has Hindi with no English left, every server message, times and quantities. |
| Frostline | 369 | The plan against every split of whole bundles on 300 seeded random nights: the best there is, and never past what a shelter needs. Cold ahead to the part-hour, the demo night with 1, 3 and 6 riders, each volunteer offered a different planned run, and a planned run claimed through the same transaction. |
| Seals on the donor's phone | 104 | The browser's SHA-256 against Node's; every real path a bundle takes recomputed in the browser; an edit to any of 9 fields at any step caught there, with every seal after it failing; the drive root for drives of 1 to 1,000 bundles, and a path that misses once anything under it changes. |

Plus the scenario tests: 50 simultaneous claims on one bundle, 40 volunteers racing for 12 bundles, hold expiry, wrong QR label,
code lockout after 5 tries, redirect suggestions, a donor following a donation without ever seeing who carried it, the chain of custody
catching a step edited straight in the database, the night report naming nobody, a property test that plays six seeded random nights and
checks every ledger rule after each round, the rush test (including the same taps done read-then-write, which double-books), the volunteer's
offline outbox and the screens kept on the phone, and the public lab: 250 volunteers on one bundle with exactly one winner, a throttled
claim retried instead of failing, and every lab record deleted afterwards. `npm run test:web` runs the web tests on their own. `npm run test:voice` runs the Telegram
voice flow and the volunteer alerts end to end against local stand-ins.

Writing these found three real bugs, now fixed: "कम्बल" (another spelling of blanket) was read as "कम" (less), "12 aur child jacket" was split
into a bare number and an item and read as nothing, and an operation named `constructor` reached a built-in instead of being refused.

## What is real and what is demo

- Shelters, needs and bundles in the demo drive are made up and marked **Demo data** in the app.
  So is the demo donation `D-DEMO-2026` on the donor page.
  They are not reports from real shelters.
- "Seeded forecast" next to the weather means the local run used fixed lows instead of Open-Meteo.
- No NGO partnership, delivery count or impact figure in this repository is real unless it says where it came from.
- The group chat replay is a model of how volunteers act in a chat, run on demo data.
- Rush test volunteers are named "Test volunteer N" and every hold they take is released at the end.

## Limitations

- One drive at a time. Multi-city drives would need a drive picker.
- Routing is one pickup and one drop per run; no multi-stop planning.
- SMS is not used: sending SMS in India needs DLT registration. Receipts go by email.
- Telegram voice notes need Amazon Transcribe, which accounts made with AWS's newer sign-up only get on the
  Paid Plan. On the Free plan the caretaker's web **Speak** button still works (the phone transcribes), and a
  Telegram voice note is answered by asking the caretaker to type it instead.
- SNS asks each donor to confirm their email once before receipts arrive.
- A screen opened offline shows what the phone last saw. It can be out of date (it says how old), and
  anything tapped there is checked by the server when the signal returns.
- An offline pickup is judged when it syncs. If the 20-minute hold ran out in between, the volunteer sees it as
  needing attention and the coordinator sorts it out.

## License

MIT
