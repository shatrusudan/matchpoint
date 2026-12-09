# MatchPoint: cross-border invoice and receipt matcher (GDG hackathon MVP)

Gemini 3.8 Flash reads invoices and receipts (PDF or photo). An FX-aware fuzzy matcher pairs them with bank or card charges in another currency. Exceptions go to WhatsApp (Twilio) and email (Resend).

```
web/        Vite + React + Tailwind dashboard (Firebase Hosting)
functions/  Cloud Functions: Gemini extraction, Firestore-triggered matching, alerts
shared/     Matching engine, FX service, alert templates, seeded demo story (+ tests)
samples/    A bank CSV and a sample invoice PDF for live demo uploads
```

## 1. Run the demo (no keys, works offline)

```bash
cd web && npm install && npm run dev      # http://localhost:5173
```
Click **Load sample cross-border data**. Everything runs in the browser using pinned demo FX rates, and the alert panel shows simulated WhatsApp and email messages.

Tests for the matching engine and CSV parser (13 tests): `cd shared && node --test`

The **Export CSV** button downloads the reconciliation report (FX rate, expected amount, fee, flags) for the accountant.

## 2. Go live on Firebase (needs your accounts)

Already wired to the dedicated project **gdg-hackathon-2f351**: `web/.env` holds its web config and `.firebaserc` points at it. `npm run dev` now runs in LIVE mode, and `npm run dev:demo` keeps the offline demo for bad Wi-Fi. Functions deploy to `asia-south1` (Mumbai), so create Firestore and Storage in that region too.

1. Create a Firebase project and switch it to the **Blaze** plan, which Cloud Functions require. Enable Firestore and Storage. Put the project id in `.firebaserc`.
2. Get a Gemini API key from Google AI Studio, then run `firebase functions:secrets:set GEMINI_API_KEY`.
3. `cp functions/.env.example functions/.env` and fill in `DASHBOARD_URL`, plus Twilio/Resend if you want real alerts. Without them, alerts run in dry-run mode and are only logged and shown on the dashboard.
4. `cp web/.env.example web/.env` and paste the web app config. Setting `VITE_FIREBASE_PROJECT_ID` switches the UI to LIVE mode.
5. `cd functions && npm install && cd .. && firebase deploy`

**Local emulator:** `firebase emulators:start --only functions,firestore,storage --project demo-matchpoint`, with `VITE_FIREBASE_PROJECT_ID=demo-matchpoint` and `VITE_USE_EMULATORS=true` in `web/.env`. To seed and check matching from the CLI: `FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 node functions/scripts/seed-emulator.mjs` (run `npm run sync-shared` in `functions` first).

**Reply-with-photo on WhatsApp:** in the Twilio console under Messaging, then Try it out, then WhatsApp sandbox settings, set "When a message comes in" to the `twilioInbound` function URL (POST). Put the same URL in `TWILIO_WEBHOOK_URL` so the signature check passes. Any photo or PDF sent to the sandbox number is read by Gemini, stored and matched, and the bot replies with what it read.

**Weekly summary:** `weeklySummary` emails the KPIs and the biggest FX markups every Monday at 09:00 IST. Open the `sendSummaryNow` URL to trigger it live during the pitch.

**Twilio WhatsApp sandbox:** join the sandbox from your phone first. Only joined numbers receive messages. **Resend:** without a verified domain, `onboarding@resend.dev` can only send to your own Resend account email.

## 3. Matching algorithm (`shared/matcher.js`)

| Signal | Points | Rule |
|---|---|---|
| Amount | 50 | Convert the invoice to the charge currency at the ECB mid-market rate for the invoice date. Full points within 1% of the expected amount, falling linearly to 0 at 6%. |
| Vendor | 30 | Normalize names (strip LLC/Inc, reference codes, `*`, domains), apply an alias table (AMZN→amazon, MSFT→microsoft, AWS EMEA→aws), then take the best of token overlap, edit distance and leading-brand match. |
| Date | 20 | No penalty when the charge settles 0 to 3 days after the invoice. After that, −4 per day. Candidates must fall between 5 days before and 8 days after. |

**Learning:** when someone approves a match by hand, that vendor/descriptor pair counts as a perfect vendor match from then on, so next month's charge auto-matches. **Gemini tie-break (live mode):** when the amount and date fit but the names look different (for example `PAYPAL *XYZSOFT` vs `Acme Digital GmbH`), Gemini is asked in one batched call whether they are the same merchant. Answers are cached in `vendorHints/*`. Turn this off with `GEMINI_TIEBREAK=false`.

≥85 is **MATCHED**, 50 to 84 is **REVIEW**, and anything lower is **UNMATCHED**. Assignment is one-to-one (best score first), and manual Approve/Reject always wins. Flags: `HIGH_FX_FEE` (implied markup above 4%), `MISSING_DOCUMENT`, `POSSIBLE_DUPLICATE_CHARGE` and `NO_PAYMENT_FOUND`.

The **implied FX fee** is settled ÷ (invoice × mid-market rate) − 1. It drives the "Hidden FX fees found" KPI.

## 4. Suggested 3-minute demo script

1. Load the sample data. KPIs fill in, 7 of 12 charges auto-match, and about $38 of hidden FX fees show up.
2. Open **Amazon**: `AMZN MKTP US*2K4LP9` matched `Amazon.com Services LLC` across USD→INR.
3. Open **Figma**: a 5.2% markup sends it to Review with the score breakdown. Click Approve.
4. Point at the alert panel: missing Slack invoice and duplicate Linear charge on WhatsApp.
5. **The wow moment:** on your phone, reply to the "missing invoice" WhatsApp with `samples/invoice-slack-sample.pdf`. Gemini reads it, the bot answers, and the Slack row on the projector flips to MATCHED live. If Wi-Fi is bad, drop the same PDF onto the dashboard instead.
6. Drop `samples/bank-statement-hdfc-style.csv`. The Zoom invoice that had no payment gets matched.

## 5. Guesses to verify (marked `GUESS` in code)

- The account currency for the demo story is **INR**. Change `ACCOUNT_CCY` in `shared/sampleData.js`.
- The fallback/demo FX rates in `shared/fx.js` are illustrative, not live.
- The Frankfurter endpoint is `api.frankfurter.dev/v1`. It covers only around 30 ECB currencies.
- CSV dates with slashes are read as DD/MM/YYYY.
- Functions, Firestore and Storage are all in `asia-south1`.
- Firestore and Storage rules are **open for the hackathon**. Add Firebase Auth before using real data.

## 6. Status

Tested locally: the matching engine and CSV parser (unit tests), the dashboard flows (browser tests), and functions in the Firebase emulator (matching, alerts dedupe, overrides, summary, the WhatsApp webhook without media, Twilio signature check).

**Not tested yet, because there are no keys:** real Gemini calls (extraction and tie-break), Twilio sending and media download, Resend, and Cloud Scheduler.

Stretch, written but untested: the `inboundEmail` function (Postmark inbound JSON).
