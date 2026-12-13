# lend-tracker (貸し借り管理)

> 日本語版は [README.ja.md](README.ja.md) です。 / The Japanese version is [README.ja.md](README.ja.md). This English file is the primary one; keep both in sync.

A LINE mini app that keeps track of money you lent or borrowed, and **sends the reminder for you**, so you never have to ask for it back yourself.

It is a portfolio project: TypeScript from the browser to the database, built task by task with tests, CI and written design decisions. It runs for free on Cloudflare, for 2–5 people (the author and friends).

## The problem

Asking someone to pay you back is awkward. If an app does it automatically, the awkwardness is gone. You record who you lent what to and when it is due; on the due date the app takes over.

## Features

- **Log in with LINE** (LIFF). No new account, no password.
- **Record** a loan: amount (yen), the other person's name, lent or borrowed, the date, an optional due date and memo.
- **List** open and returned loans, grouped by person, direction and due date. Overdue loans are marked with a symbol and words, not only a colour. Filter by person. Mark as returned, edit, delete.
- **Reminders at 9:00 JST, once a day per recipient**: the day before the due date, then 1, 3 and 7 days after, then every 7 days until it is returned. Loans without a due date are never notified.
- **Who gets the reminder**
  - You lent, and the other person **linked** with an invitation → the official LINE account sends it **to them directly**.
  - You lent, and they have not linked → **you** get a polite message you can forward, with an invitation link.
  - You borrowed → you get the reminder.
- **Linking by invitation**: you issue a link (valid 14 days, single use); the other person opens it, adds the official account as a friend and agrees to receive notifications. They can **read** the loans addressed to them, **pause** notifications, **unlink**, or **leave** at any time. They cannot edit anything.
- **Privacy**: a privacy policy screen readable without logging in; leaving the service (退会) deletes all of a user's data; unlinking removes the counterpart's identifying data.
- Japanese UI, mobile first, WCAG 2.2 AA as a target (contrast, tap size, labels, focus handling).

Not in the MVP, but the data model leaves room for them: partial repayment, items (not only money), shared loans, image attachments.

## Screenshots

Screenshots are not added yet. They will be put in `docs/images/` and shown here (made from the demo data: `npm run db:seed`).

## Architecture

One Cloudflare Worker serves the React app (static assets), the Hono API, the LINE webhook and the scheduled job. The same origin means no CORS and one deploy.

```mermaid
flowchart LR
  subgraph LINE
    LIFF[LIFF / LINE app]
    MAPI[Messaging API]
    VERIFY[ID token verification]
  end
  subgraph Cloudflare["Cloudflare Worker (one)"]
    SPA[React SPA<br/>static assets]
    API[Hono API]
    CRON[scheduled<br/>09:00 / 09:30 / 10:30 JST]
    WH[Webhook<br/>follow / unfollow]
  end
  D1[(D1 / SQLite)]
  LIFF --> SPA
  LIFF -->|ID token| API --> VERIFY
  API --> D1
  CRON --> D1
  CRON -->|push + Retry-Key| MAPI
  MAPI -->|follow / unfollow| WH --> D1
```

### Data model

```mermaid
erDiagram
  users ||--o{ sessions : has
  users ||--o{ contacts : owns
  users |o--o{ contacts : "linked as counterpart"
  contacts ||--o{ invites : has
  contacts ||--o{ loans : has
  users ||--o{ loans : owns
  users ||--o{ notification_deliveries : receives
  notification_runs ||..o{ notification_deliveries : "fixes the plan for a date"
  notification_deliveries ||--o{ notification_items : contains
  loans ||--o{ notification_items : "notified by"
```

The other person of a loan is a **contact** owned by the lender. Linking attaches a LINE user to that contact; the lender's memo and their name for the contact are never sent to the counterpart. Full diagram and constraints: [docs/DESIGN.md](docs/DESIGN.md).

### How a reminder is sent

Three Crons a day (UTC `0 0`, `30 0`, `30 1` = 09:00, 09:30, 10:30 JST):

1. **Plan once.** The first run of the day stores the plan (who gets which loans) in one D1 batch whose last statement marks the date as planned. Database triggers then refuse any new delivery for that date, so later runs and late loans cannot add or duplicate anything.
2. **Check right before sending.** Returned, edited, deleted, muted, unlinked or no-longer-friend items are cancelled.
3. **Claim, then push.** A delivery is moved to `sending` by one run only, then pushed with its own **Retry-Key**, so LINE answers `409` instead of sending a second copy.
4. **Record the result.** Retryable failures (5xx, timeout, 429 rate limit) are retried at 09:30 and 10:30; the 10:30 run is the last. A monthly-limit 429 is not retried. Nothing is resent the next day.

Dates are always JST, computed in pure functions that take "now" as an argument, tested at the boundaries (UTC 14:59:59 / 15:00:00, month end, year end, leap day).

### Authorization

Every repository function takes the owner (or counterpart) user ID as a required argument and puts it in the `WHERE` clause. Someone else's data answers `404`, the same as data that does not exist. This is covered by integration tests and by an end-to-end test.

## Tech stack

| Area | Choice | Why |
|---|---|---|
| Runtime / hosting | Cloudflare Workers + static assets, D1, Cron Triggers | Free, no sleeping (unlike Supabase's pause), Cron at a fixed time, one deploy, no CORS |
| API | [Hono](https://hono.dev) | Small, typed, runs on Workers |
| Database access | [Drizzle ORM](https://orm.drizzle.team) + SQL migrations | Typed queries; schema changes only through committed migration files |
| Validation | [Zod](https://zod.dev) | One schema for the type and the check |
| Frontend | React + Vite, hash routing | No router library for a handful of screens; LIFF keeps the query string for itself |
| Login | LINE Login (LIFF), ID token verified on the server, then a cookie session stored hashed in D1 | No call to LINE on every request; leaving the service deletes the session at once |
| Tests | Vitest (unit, jsdom, and the Worker inside workerd with a local D1), Playwright | Real D1 behaviour in tests; a real browser for the main flow |
| Lint / format | Biome | One fast tool |
| CI/CD | GitHub Actions, commitlint, Dependabot | Lint, typecheck, tests, build and E2E on every PR; deploy after CI on `main` |
| Language | TypeScript, `strict` | One language from the page to the database |

Each choice, its alternatives and trade-offs are in [docs/DECISIONS.md](docs/DECISIONS.md) and [docs/DESIGN.md](docs/DESIGN.md).

## Quality

- Unit tests for every date and notification rule, with boundary values; integration tests for the API including authorization; component tests for the screens; an end-to-end test of *log in → register → list → mark returned*.
- Mutation checks were done by hand on each task: break the code on purpose and confirm that a test fails.
- LINE is mocked in tests. Sending for real is checked by hand with a test channel.
- The production build is checked in CI: the test-only login must not be in the Worker settings or in the page.
- Personal data (names, LINE IDs, memos) never goes into logs.

## Local development

You need Node.js **24.22.2** (`.nvmrc`) and npm.

```sh
npm install          # install exactly what the lockfile says
npm run dev          # the app and the API on http://localhost:5173
npm test             # unit and integration tests (Vitest)
npm run e2e          # end-to-end tests (Playwright; uses your installed Google Chrome)
npm run lint         # Biome
npm run format       # Biome, with fixes
npm run typecheck    # wrangler types + tsc -b
npm run build        # production build
npm run db:migrate:local   # apply migrations to the local D1
npm run db:seed            # fill the local D1 with fictional demo data
```

### Without LINE

For local work you do not need LINE. Put this in `.dev.vars` (gitignored; copy `.dev.vars.example`):

```
LINE_LOGIN_CHANNEL_ID=dummy
LINE_CHANNEL_SECRET=dummy
AUTH_TEST_MODE=1
```

Run `npm run dev`, then open `http://localhost:5173/?testUser=alice`. You are logged in as the test user "alice" (a development-only login that is removed from the production build, and that makes the server refuse every request if it is ever switched on in production).

### With LINE

Create a development LINE provider (Login channel, LIFF app, Messaging API channel) by following [docs/LINE_SETUP.md](docs/LINE_SETUP.md), and copy `.env.example` to `.env.local` and `.dev.vars.example` to `.dev.vars` with your development values. Never use production values locally.

## Project layout

```
src/client/    React screens (loans, invitations, shared view, settings, privacy)
src/server/    Hono API, auth, repositories, LINE webhook, notification Cron
src/shared/    Pure functions used by both sides (dates, notification rules, messages)
migrations/    SQL migrations (committed; the database is never edited by hand)
e2e/           Playwright tests and the Worker settings they use
scripts/       Seed data, production checks, the E2E server
docs/          Design, decisions, task list, LINE setup, deploy steps
```

## Deploying

Deployment is a separate GitHub Actions workflow that runs after CI succeeds on `main`, and only when the repository variable `DEPLOY_ENABLED` is `true`. Setup (Cloudflare, secrets, LINE production channel) is step by step in [docs/DEPLOY.md](docs/DEPLOY.md).

## Limits to know

- The LINE official account's free plan allows **200 push messages a month** (shared by everyone). Messages are grouped to one per recipient per day, and sending stops when 5 or fewer are left.
- A person must add the official account as a friend to get notifications.

## Documents

- [docs/DESIGN.md](docs/DESIGN.md): free-tier checks, architecture options, ER diagram, authorization, API list, notification logic, trade-offs
- [docs/DECISIONS.md](docs/DECISIONS.md): important decisions, with what was rejected and when to revisit
- [docs/TASKS.md](docs/TASKS.md): the task list and progress
- [docs/LINE_SETUP.md](docs/LINE_SETUP.md): LINE side setup
- [docs/DEPLOY.md](docs/DEPLOY.md): first production deploy

## License

[MIT](LICENSE)
