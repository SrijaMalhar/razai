# Razai

Winter relief that reaches the right shelter.

Every December, blanket drives run on WhatsApp groups and spreadsheets. Two volunteers ride to the same shelter
while another goes without. Nobody can say where 300 donated blankets actually ended up.
Razai treats each bundle like money in a bank ledger: it is always in exactly one place, it can only be
promised to one volunteer at a time, and it only counts as delivered when the shelter confirms it.

## How a bundle moves

```
 logged at a collection point ──► AVAILABLE
        volunteer taps "Claim" ──► RESERVED      (held for 20 min, then released automatically)
     volunteer scans QR label ──► IN_TRANSIT
   shelter reads out its code ──► VERIFIED       (or HANDED_OVER, then the caretaker taps "We received")
```

- **No double-booking.** A claim is one DynamoDB transaction: the bundle must be available, the shelter must
  still need that many, and the volunteer must be free. Fifty people pressing Claim at once produce one winner
  and forty-nine clear "Ravi reserved this a moment ago" messages. There is a test for exactly that.
- **The stock always balances.** Donated = Available + Reserved + On the way + Handed over + Verified,
  shown live at the top of the coordinator screen.
- **Needs change, runs follow.** When a caretaker lowers a need below what is already on the way, a
  DynamoDB Stream handler suggests a redirect to the volunteers involved. Nothing moves until a volunteer accepts.
- **Priority you can read.** Each shelter's score comes with its reasons: shortage, tonight's low
  (Open-Meteo), children or elderly residents, how full it is, distance, and how recently the need was confirmed.
  Needs older than 3 hours frost over and count for less until the caretaker taps "Still accurate".
- **Donors hear back.** A donor who leaves an email gets "your blankets reached Kashmere Gate shelter" once
  the shelter confirms, through Amazon SNS.

Razai stores nothing about the people staying in shelters. It tracks shelters, needs and bundles only.

## Built on AWS

| Piece | Service |
| --- | --- |
| Sign-in, roles (coordinator, volunteer, caretaker) | Amazon Cognito |
| API and live updates to every open screen | AWS AppSync (GraphQL query, mutation, subscription) |
| Business logic | AWS Lambda (Node.js 22): `razai-rpc`, `razai-stream`, `razai-expire` |
| Ledger, transactions, change feed | Amazon DynamoDB with transactions and Streams |
| 20-minute hold timers | Amazon EventBridge Scheduler (one schedule per claim, plus a 5-minute sweep) |
| Donor receipts | Amazon SNS email |
| Infrastructure as code, hosting | AWS Amplify Gen 2 (CDK), region ap-south-1 (Mumbai) |

All of it is defined in [`amplify/`](amplify/). The domain logic lives in [`packages/core`](packages/core)
and runs unchanged in Lambda, in tests, and in local mode.

