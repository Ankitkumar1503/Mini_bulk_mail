# Outreach Sequencing Platform

## 1. Overview

A single-operator email outreach and reply-tracking application built with Express, MongoDB (Mongoose), a dedicated Node.js send worker, Nylas v3, and Next.js (App Router). An operator logs in, connects one or more email accounts through Nylas Hosted OAuth, authors multi-step email sequences with template placeholders, imports prospects from CSV, and activates campaigns; a background worker sends step 1 and schedules threaded follow-ups while enforcing per-mailbox daily quotas, and Nylas webhooks ingest inbound replies to stop active sequences, cancel queued jobs, classify reply intent, and update the Dashboard and Inbox.

## 2. Architecture

```mermaid
flowchart LR
  web["web (Next.js :3000)"] -->|REST + Bearer JWT| api["api (Express :4000)"]
  api --> mongo[("MongoDB 7")]
  worker["worker (Node.js)"] --> mongo
  worker -->|POST /v3/grants/.../messages/send| nylas["Nylas v3"]
  nylas -->|POST /api/webhooks/nylas| api
```

- **`web` (`./web`)**: Next.js 15 App Router + Tailwind CSS frontend serving Login, Dashboard (`/`), Mailboxes, Campaigns, and Inbox. Stores the operator JWT in `localStorage` and talks to `api` over CORS.
- **`api` (`./server/src/api.js`)**: Express HTTP API handling authentication, Nylas v3 OAuth connect/disconnect, campaign CRUD/CSV import/activation, Nylas webhook ingestion (`GET` challenge + `POST` HMAC-verified events), and read APIs for the Dashboard and Inbox.
- **`worker` (`./server/src/worker.js`)**: Separate Node.js process polling MongoDB for due `SendJob` records, enforcing daily send quotas, rendering templates, calling Nylas v3 send APIs, handling retries/backoff, and scheduling follow-up steps.
- **`mongo`**: MongoDB 7 storing mailboxes, campaigns, prospects, send jobs, daily quotas, and matched replies.

## 3. Data Model & Indexes

| Collection | Key Fields | Indexes & Purpose |
| --- | --- | --- |
| `mailboxes` (`Mailbox`) | `email`, `grantId`, `provider`, `status` (`connected`/`disconnected`), `dailyLimit`, `connectedAt` | `{ email: 1 }` (**unique**): prevents duplicate mailbox records and supports safe upsert-by-email on OAuth reconnect. |
| `campaigns` (`Campaign`) | `name`, `mailboxId`, `status` (`draft`/`active`/`completed`), `steps[{ order, subject, body, delayMinutes }]`, `activatedAt`, `completedAt` | Default `_id` index. |
| `prospects` (`Prospect`) | `campaignId`, `firstName`, `lastName`, `email`, `company`, `title`, `status` (`active`/`replied`/`completed`/`failed`), `currentStep`, `lastSentAt`, `threadId`, `lastMessageId`, `repliedAt` | `{ campaignId: 1, email: 1 }` (**unique**): prevents duplicate prospects within the same campaign during CSV import (`insertMany` with `ordered: false`). |
| `sendjobs` (`SendJob`) | `campaignId`, `prospectId`, `mailboxId`, `stepIndex`, `status` (`queued`/`processing`/`sent`/`failed`/`cancelled`), `dueAt`, `attempts`, `lockedAt`, `lockedBy`, `sendStartedAt`, `providerMessageId`, `providerThreadId`, `simulated`, `lastError`, `sentAt` | `{ prospectId: 1, stepIndex: 1 }` (**unique**): guarantees idempotent job creation on campaign activation and next-step scheduling.<br>`{ status: 1, dueAt: 1 }` (**compound**): accelerates worker polling/claiming of due `queued` jobs sorted by `dueAt`. |
| `dailyquotas` (`DailyQuota`) | `mailboxId`, `dateKey` (UTC `YYYY-MM-DD`), `simulated`, `count` | `{ mailboxId: 1, dateKey: 1, simulated: 1 }` (**unique**): enforces atomic daily quota reservations per mailbox and isolates `DRY_RUN` (`simulated: true`) counts from real send quota. |
| `replies` (`Reply`) | `campaignId`, `prospectId`, `mailboxId`, `providerMessageId`, `providerThreadId`, `fromEmail`, `subject`, `body`, `receivedAt`, `classification` (`INTERESTED`/`NOT_INTERESTED`/`OOO_AUTOMATED`/`OTHER`), `classificationError` | `{ providerMessageId: 1 }` (**unique**): makes webhook processing idempotent so duplicate deliveries never create duplicate replies or re-run cancellations.<br>`{ campaignId: 1, receivedAt: -1 }` and `{ receivedAt: -1 }`: support newest-first Inbox queries with optional campaign filtering. |

## 4. Setup

### (a) Docker Compose

1. Create environment files from the templates (note `DRY_RUN=true` by default):
   ```bash
   cp server/.env.example server/.env
   cp web/.env.example web/.env.local
   ```
2. Fill in `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `JWT_SECRET`, and your Nylas credentials in `server/.env`.
3. Build and start all 4 services (`mongo`, `api`, `worker`, `web`):
   ```bash
   docker compose up --build
   ```
4. Verify URLs and inspect logs:
   - Web UI: `http://localhost:3000`
   - API health: `http://localhost:4000/health`
   - Logs: `docker compose logs -f api worker`

### (b) Local Development (Three Terminals)

Prerequisites: Node.js 20+ (verified on v22.14.0) and a running MongoDB instance on `127.0.0.1:27017`.

1. Install dependencies and copy env files:
   ```bash
   cp server/.env.example server/.env
   cp web/.env.example web/.env.local
   npm --prefix server install
   npm --prefix web install
   ```
2. Start the three processes in separate terminals:
   - **Terminal 1 (API):** `cd server && npm run dev`
   - **Terminal 2 (Worker):** `cd server && npm run worker:dev`
   - **Terminal 3 (Web):** `cd web && npm run dev`

### Environment Variables

| Variable | Required | Description |
| --- | --- | --- |
| `NODE_ENV` | No | `development` or `production`; non-production adds `localhost:3000` and `127.0.0.1:3000` to CORS. |
| `PORT` | No | API listening port (default `4000`). |
| `MONGODB_URI` | Yes | MongoDB connection URI (default `mongodb://127.0.0.1:27017/outreach_task`; overridden in `docker-compose.yml` to `mongodb://mongo:27017/outreach_task`). |
| `APP_URL` | Yes | Public HTTPS base URL of the API (used in Nylas setup/docs). |
| `FRONTEND_URL` | Yes | Allowed frontend origin for CORS and OAuth callback redirects (e.g. `http://localhost:3000`). |
| `CORS_EXTRA_ORIGINS` | No | Optional comma-separated additional allowed CORS origins. |
| `JWT_SECRET` | Yes | HS256 secret for operator login tokens (`12h`) and OAuth `state` tokens (`10m`). |
| `ADMIN_EMAIL` | Yes | Single-operator login email. |
| `ADMIN_PASSWORD` | Yes | Single-operator login password. |
| `ADMIN_API_KEY` | No | Optional legacy/admin key placeholder from env template. |
| `WORKER_POLL_MS` | No | Worker poll interval in ms (default `3000`). |
| `STALE_LOCK_MS` | No | Processing lock timeout in ms before recovery (default `300000` / 5 min). |
| `MAX_SEND_ATTEMPTS` | No | Max attempts before terminal failure (default `3`). |
| `DAILY_SEND_LIMIT` | No | Default per-mailbox daily send cap (default `20`). |
| `DRY_RUN` | No | `true` simulates sends without calling Nylas (default `true` in `.env.example`). |
| `NYLAS_API_KEY` | Yes | Nylas v3 API key (Bearer token for Nylas APIs and fallback `client_secret` for `/v3/connect/token`). |
| `NYLAS_CLIENT_ID` | Yes | Nylas application client ID. |
| `NYLAS_CLIENT_SECRET` | No | Optional Nylas client secret (in v3, `NYLAS_API_KEY` is used if empty). |
| `NYLAS_API_URI` | Yes | Regional Nylas API base URI (`https://api.us.nylas.com` or `https://api.eu.nylas.com`). |
| `NYLAS_REDIRECT_URI` | Yes | OAuth callback URL (`<APP_URL>/api/mailboxes/nylas/callback`). |
| `NYLAS_WEBHOOK_SECRET` | Yes | Secret returned by Nylas when registering the webhook destination. |
| `WEBHOOK_DEBUG` | No | When `true`, logs only webhook payload shape/keys and signature header presence (default `false`). |
| `OPENAI_API_KEY` | No | Optional OpenAI API key for AI reply classification (rules run as fallback). |
| `OPENAI_MODEL` | No | OpenAI model name when `OPENAI_API_KEY` is set (default `gpt-4o-mini`). |
| `NEXT_PUBLIC_API_URL` | Yes | Backend API base URL baked into the Next.js client (`http://localhost:4000`). |

## 5. Nylas v3 Setup

1. Create a Nylas v3 application in the [Nylas Dashboard](https://dashboard.nylas.com) and configure your Google/Microsoft connector.
2. Copy the **API Key** (`NYLAS_API_KEY`) and **Client ID** (`NYLAS_CLIENT_ID`), and set `NYLAS_API_URI` to your app region (`https://api.us.nylas.com` or `https://api.eu.nylas.com`).
3. Expose your local API over HTTPS with a tunnel:
   ```bash
   ngrok http 4000
   ```
4. Set `APP_URL` to your `ngrok` HTTPS URL and set `NYLAS_REDIRECT_URI=<APP_URL>/api/mailboxes/nylas/callback` in `server/.env`.
5. Add `<APP_URL>/api/mailboxes/nylas/callback` to **Callback URIs** in the Nylas Dashboard, start the API and web UI, log in, go to **Mailboxes**, and click **Connect mailbox** to authorize a test account.
6. In the Nylas Dashboard (Webhooks), create a webhook destination pointing to `<APP_URL>/api/webhooks/nylas` subscribed to `message.created` (Nylas automatically verifies `GET ?challenge=...` and also uses `message.created.truncated` for large messages).
7. Copy the generated webhook secret into `NYLAS_WEBHOOK_SECRET` in `server/.env` and restart the API.

## 6. Demo Walkthroughs

### Happy Path

1. Log in at `http://localhost:3000/login` with `ADMIN_EMAIL` / `ADMIN_PASSWORD`.
2. Open **Mailboxes** and connect a sender mailbox via Nylas.
3. Open **Campaigns → New campaign**, select the connected mailbox, and enter a 2+ step sequence (e.g., `samples/sequence.json`) with short delays (`0` min for step 1, `1` min for step 2) and `DRY_RUN=false`.
4. Copy `samples/prospects.template.csv` to `samples/prospects.local.csv`, replace the placeholder email with a real secondary inbox you control, and upload it on the campaign detail page.
5. Click **Activate**; watch the worker send step 1 (`currentStep: 1`) and schedule step 2.
6. Reply from that secondary inbox to the received email; Nylas delivers `message.created` to `/api/webhooks/nylas`.
7. Verify on **Inbox**, **Dashboard**, and `/campaigns/[id]` that the reply appears with its classification badge, the prospect status is `replied`, queued step-2 jobs are `cancelled`, and the campaign transitions to `completed` once no active prospects or queued/processing jobs remain.

### Reliability Demos

- **Safe dry run (`DRY_RUN=true`)**: Worker logs `job_sent` with `simulated: true` and updates `DailyQuota` with `simulated: true`; Dashboard shows `Simulated sends` separately from `Sent emails`.
- **Duplicate webhook idempotency**:
  ```bash
  node server/scripts/send-test-webhook.js --grant <grantId> --from <prospectEmail> --thread <threadId> --repeat 3
  ```
  All 3 requests return `200`, while MongoDB stores only one `Reply`.
- **Concurrent workers**: Start two `node src/worker.js` processes; atomic `findOneAndUpdate` ensures each due job is claimed by only one worker.
- **Daily quota & retry**: Set `DAILY_SEND_LIMIT=1` (or `dailyLimit: 1` on a mailbox) to see subsequent jobs deferred to next UTC midnight without consuming attempts; simulate a `429`/`5xx` to observe exponential backoff (`30s`, `60s`, ...) up to `MAX_SEND_ATTEMPTS`.

## 7. Design Decisions

- **Atomic job claim**: Each worker iteration claims one due job using a single atomic query (no find-then-update):
  ```js
  SendJob.findOneAndUpdate(
    { status: 'queued', dueAt: { $lte: now } },
    { $set: { status: 'processing', lockedAt: now, lockedBy: workerId } },
    { sort: { dueAt: 1 }, new: true }
  )
  ```
- **Stale-lock recovery**: Before polling, `recoverStaleLocks` inspects `processing` jobs with `lockedAt` older than `STALE_LOCK_MS` (default 5 min). Jobs without `sendStartedAt` are returned to `queued`; jobs with `sendStartedAt` set are marked `failed` with `needs_review: worker crashed after send started`.
- **Idempotent scheduling & webhooks**: `SendJob` has a unique index on `{ prospectId, stepIndex }` (`E11000` ignored on activation/follow-up insert), and `Reply` has a unique index on `{ providerMessageId }` (`E11000` stops duplicate webhook handling cleanly).
- **Retry/backoff & terminal failures**: `sendNylasMessage` classifies network errors, timeouts (`AbortSignal.timeout`), `429`, and `5xx` as `retryable: true` and other `4xx` responses as `retryable: false`. Retryable failures requeue with `30_000 * 2^(attempts - 1)` ms backoff while `attempts < MAX_SEND_ATTEMPTS`; non-retryable or exhausted failures mark both the `SendJob` and active `Prospect` as `failed` and store `lastError`.
- **Daily quota (UTC day boundary)**: `DailyQuota.findOneAndUpdate({ mailboxId, dateKey, simulated, count: { $lt: limit } }, { $inc: { count: 1 } }, { upsert: true, new: true })` reserves a slot atomically against `mailbox.dailyLimit` using UTC `YYYY-MM-DD` (`dateKey`). On `E11000` (limit reached), the job is returned to `queued` with `dueAt` set to the next UTC midnight without incrementing `attempts`.
- **`DRY_RUN` separation**: Simulated sends (`DRY_RUN=true`) increment `DailyQuota` with `simulated: true`, record `SendJob.simulated = true`, and are excluded from `sentEmails` in `GET /api/dashboard/stats`.
- **Threaded follow-ups**: Step 1 sends a fresh message; steps > 1 pass `replyToMessageId = prospect.lastMessageId` so Nylas sets `In-Reply-To`/`References` headers and keeps the conversation in the original thread.
- **Reply matching order & filtering**: Webhooks ignore unknown grants and messages where `fromEmail === mailbox.email`, then match by `Prospect.threadId` within the mailbox's campaigns first and fall back to sender email within the mailbox's campaigns. Unrelated mail is ignored with `200`.
- **Stopping on any inbound reply & classification**: Any matched inbound reply (including automated OOO replies) updates active prospects to `replied` and cancels `queued` `SendJob`s **before** classification runs in a `try/catch`. `classifier.js` strips HTML and quoted text (`>` lines, `On ... wrote:`, `-----Original Message-----`), then matches `OOO_AUTOMATED` → `NOT_INTERESTED` → `INTERESTED` → `OTHER` (with optional OpenAI hook falling back to rules).
- **Webhook signature verification**: `express.json` saves raw wire bytes onto `req.rawBody`; `POST /api/webhooks/nylas` checks HMAC-SHA256 of `req.rawBody` against `x-nylas-signature` using `crypto.timingSafeEqual` and returns `401` on mismatch.

## 8. Reliability & Failure-Mode Notes

- **In-flight send race (reply arrives during send)**: Before calling Nylas, the worker reloads `Prospect`, `Campaign`, and `Mailbox` and cancels the job if the prospect is no longer `active`. After sending, `Prospect.updateOne({ _id, status: 'active' }, ...)` only updates if the prospect is still `active`, preventing a late send completion from overwriting `replied` or scheduling a follow-up step. Once the HTTP request to Nylas is already in flight, however, one extra email can still go out before the reply stops the sequence.
- **Crash after provider accepts send**: Delivery semantics are **at-least-once / fail-closed after send start**—not exactly-once. The worker writes `sendStartedAt` to MongoDB immediately before calling `sendNylasMessage`. If the worker crashes after `sendStartedAt` is recorded and before saving `status: 'sent'`, stale-lock recovery refuses to resend and marks the job `failed` with `needs_review: worker crashed after send started` because Nylas may have already accepted and delivered the message.

## 9. Testing

Run the server test suite (`node --test`, requires a running local MongoDB on `127.0.0.1:27017` for worker/webhook tests, using isolated test databases `outreach_task_worker_test` and `outreach_task_webhook_test`):

```bash
cd server
npm test
```

What is covered:
- `server/test/template.test.js`: `renderTemplate` substitutions, missing/nullish/prototype keys, and non-execution of expressions.
- `server/test/classifier.test.js`: rule-based classification across all 4 categories, HTML/quote stripping, mixed-case `Not Interested` vs `interested`, and AI error fallback.
- `server/test/classifier.fixture.test.js`: loads `server/test/fixtures/sample_classify_replies.json` if present (skips with a message if absent).
- `server/test/worker.test.js`: 10 concurrent atomic claims, daily quota cap + `simulated` isolation, backoff math, stale-lock recovery (`sendStartedAt` set vs unset), step 1→2 scheduling, non-retryable 4xx failure, UTC midnight deferral, retryable backoff + terminal failure, and campaign completion timing.
- `server/test/webhook.test.js`: `GET` challenge, invalid signature `401`, reply matching + sequence stop + campaign completion, duplicate delivery idempotency, own-mailbox and unrelated sender ignoring, OOO cancellation, truncated message fetch + classifier error isolation, `DELETE /api/campaigns/:id` draft-only check, and `/api/replies`, `/api/dashboard/stats`, `/api/campaigns/:id/jobs-summary`.

Simulate Nylas webhooks locally with `server/scripts/send-test-webhook.js`:
```bash
node server/scripts/send-test-webhook.js --grant <grantId> --from prospect@domain.com --thread <threadId> --body "Interested in a demo" --repeat 2
```

## 10. Security Notes & Trade-Offs

- **Single-operator auth**: Credentials come from `ADMIN_EMAIL` / `ADMIN_PASSWORD` and are compared via SHA-256 + `crypto.timingSafeEqual`; `requireAuth` rejects tokens with a `purpose` claim and requires `role === 'operator'`.
- **JWT in `localStorage`**: Chosen for cross-origin simplicity between `:3000` and `:4000`, trading off exposure to client-side JS (XSS) compared with `HttpOnly` cookies.
- **Stateless OAuth `state`**: Signed `10m` JWT (`purpose: 'nylas_oauth'`) avoids server-side session storage for CSRF validation during OAuth.
- **Webhook & secret hygiene**: Signature verification runs on raw request bytes via `crypto.timingSafeEqual`; `.env` is excluded from Git and Docker contexts; passwords, tokens, codes, full reply bodies, and API keys are never logged (and `WEBHOOK_DEBUG=true` logs payload key shapes only).

## 11. Known Limitations & Next Steps

- **Single-operator only**: No multi-tenancy, user management, or per-user RBAC.
- **Polling worker**: Jobs are polled every `WORKER_POLL_MS` rather than dispatched via a push queue.
- **No pause/resume or bounce handling**: Active campaigns cannot be paused/resumed in place, and DSN/bounce webhooks are not processed.
- **Reply email fallback scope**: When `threadId` does not match, fallback matching by `fromEmail` selects the newest prospect record for that email within the mailbox's campaigns.
- **Dev `test-send` route**: `POST /api/mailboxes/:id/test-send` remains mounted under `requireAuth` for manual Nylas send testing and should be removed or gated before production use.

## 12. AI Tools Note

This project was built with AI coding assistance for scaffolding, implementation, and tests; the author has reviewed the architecture, reliability trade-offs, and implementation and can explain every component.
