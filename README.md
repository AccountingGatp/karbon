# Kaarbon

A shared Gmail inbox and work tracker for accounting firms, built with Next.js 14, Supabase and the Gmail API.

**Start with [SETUP.md](SETUP.md)**: it walks through Supabase, Google Cloud, Google Workspace and Vercel step by step.

## Project layout

```
app/
  login/                 Google sign-in page
  auth/callback/         Finishes sign-in and checks the user is on the company domain
  (app)/triage/          Shared inbox: folders, list/split view, bulk actions
  (app)/work/            Work board with checklists and recurring jobs
  (app)/contacts/        People, organizations, client detail with emails and timeline
  (app)/week/            Your week: work due and emails you planned
  (app)/settings/        Connect Gmail mailboxes, sync, team roles
  api/gmail/connect      Starts Google consent for a mailbox (admins only)
  api/gmail/callback     Saves the mailbox and imports recent mail
  api/threads/[id]/send  Reply, reply all, forward, schedule
  api/attachments        Streams an attachment from Gmail
  api/sync               "Sync now" button
  api/cron               Runs every minute: new mail, scheduled sends, snoozes
components/              Shell (sidebar, header), ThreadPane, CreateWork, icons
lib/
  gmail.ts               Google OAuth client and email parsing
  sync.ts                Imports Gmail messages into threads; the one-minute job
  send.ts                Builds and sends emails through Gmail
  templates.ts           Work templates (GST, TDS, ITR, bookkeeping, audit) and labels
supabase/migrations/     Database tables, security rules and live updates
```

## Commands

```bash
npm install
npm run dev     # http://localhost:3000
npm run build
node --test tests/gmail-sync.test.mjs  # Node.js 22.18+ or 24+
```

### Gmail sync reliability

`lib/sync-engine.ts` starts every run, including quick checks, with **newest**: one Gmail list call for the 100 newest messages, minus those already saved, imported straight away. Then it runs separate jobs per mailbox: **live** (Gmail history since a cursor captured before the first import, so new mail never waits behind the backfill), **main** (the first import, newest first, then plain history), **gap** (a search when Gmail history has expired, and a daily check of the last 7 days that imports anything missing). History also reads `labelRemoved`, so mail rescued from Spam or Trash is imported. An email that keeps failing, including with server errors, moves to the retry queue instead of blocking the mail behind it. Emails deliberately not saved (already shown from another mailbox) are remembered in `gmail_sync:skipped:<id>` so they are not downloaded again, and `lockMessage` stops two mailboxes saving the same email at once. `lib/sync-alerts.ts` sends the optional `SYNC_ALERT_EMAIL` warning. Already-saved messages are skipped before fetching; imports run 4 at a time. **Pacing:** Gmail allows 6,000 quota units per mailbox per minute and a full `messages.get` costs 60, so the engine keeps a per-mailbox one-minute usage log in its state and stays under `GMAIL_SYNC_UNITS_PER_MINUTE` (default 5,000), with 600 reserved for the newest mail; a run that has used its share ends quietly and the next one carries on. A message that repeatedly fails is retained in a durable retry queue, so other emails continue without silently losing the failed message. Quota reservations are saved before requests and survive completed history passes. Each mailbox has its own lease (`gmail_sync:lock:<id>`), so the one-minute job, Triage's quick checks (`/api/sync/kick`) and Gmail push (`/api/gmail/push`) never collide. State older than this version resumes automatically. Tests: `tests/gmail-sync.test.mjs` (engine) and `tests/live-sync.test.mjs` (end to end against a fake Gmail). Do not delete `gmail_sync:*` settings while imports are in progress.

### Contact directory

Apply `supabase/migrations/20261217062055_contacts_directory.sql` after the initial database migration. The Contacts workspace provides database-side search, sorting and 25/50/100-row pagination, separate people and organization views, owner/manager assignment filters, shared client groups, dynamic contact-type segments and reusable saved segments. The new tables use the existing team-member RLS model.

Run `node --test tests/*.test.mjs` (Node.js 22.18+ or 24+) for synchronization and directory regression tests.

### Mailbox groups and the live inbox

Apply `supabase/migrations/20261217100000_mailbox_groups.sql` and `20261217120000_mailbox_clients.sql`. Together they add a per-mailbox on/off switch (`sync_enabled`), per-mailbox Triage counts in `folder_counts()`, and `mailboxes.client_id`, which links a client's email IDs to the client (managed in Contacts → client → Email IDs; the sidebar groups by it). Mailboxes that are switched off are skipped by the sync and hidden from Triage. The `mailbox_groups` table from the first file is no longer used by the app.

The Triage list updates in place: realtime changes are batched, re-read by id and merged (`lib/thread-list.ts`). Opened conversations are cached and the next one is prefetched (`lib/thread-cache.ts`). Moves are optimistic and roll back on error. `ALLOWED_MAILBOX_DOMAINS` lets mailboxes on other domains be connected (`lib/domains.ts`).

### Sorting shared mailboxes into clients

Apply `supabase/migrations/20261217140000_client_sorting.sql`. It adds `clients.email_domains`, the `sort_unsorted_threads(p_client)` function and per-client and unsorted counts in `folder_counts()`. The sync matches each new conversation to a client by a person in Contacts, the client's email address, or the client's domains (`lib/sync.ts`, `matchClient`); automated mail follows **Settings → Mail** (Triage with an FYI tag by default). Triage supports `?cl=<client id>` and `?cl=none` (Unsorted) views (`lib/thread-list.ts`, `buildScope`).

Client groups from Contacts (`client_groups` / `client_group_members`) also appear in the sidebar. Triage `?grp=<group id>` shows the mail of every client in the group (`buildScope` with `groupClientIds`). No migration is needed for this.

### Person-aware Triage groups

Apply `supabase/migrations/20261217150000_person_aware_triage_groups.sql` after the earlier mailbox and client sorting migrations. Groups display direct people and organization memberships. Individual addresses are matched exactly against a thread’s normalized sender, To and Cc addresses; explicitly-added client records also match assigned threads and linked mailboxes. Counts deduplicate conversations. The migration preserves existing membership and message data, uses an indexed derived participant list, and preserves team RLS.

Reply, forward and assignment (migration `20261217180000_reply_forward_assign.sql`):
- `POST /api/threads/:id/send` accepts `from` (a mailbox id), `cc` and `ccShared`. `lib/send.ts` sends through that mailbox's Gmail with `In-Reply-To`/`References`, stores the Gmail Message-ID and `send_mailbox_id`, and keeps the conversation's mailbox in Cc when asked.
- `lib/forward.ts` finds the client inside a teammate's forward (`messages.fwd_from_email`/`fwd_from_name`). The SQL `forwarded_sender_of()` uses the same rules for the backfill, and `sort_unsorted_threads` uses the forwarded sender.
- `lib/sync.ts` links a client's answer to a reply we sent from another mailbox back to the original conversation, skips copies already shown (same Message-ID), and never matches the firm's own domain.
- `threads.assigned_by`/`assigned_at` are stamped by a trigger. Triage `?as=me|none|<profile id>` filters by assignee, and `folder_counts()` returns `assigned`.
- Sync and send keep working before the migration runs: missing columns are skipped.
- Tests: `tests/forward.test.mjs`, `tests/reply-forward.test.mjs` (an in-memory database and fake Gmail through `tests/helpers/loader.mjs`; test-only).

New email, send later, document requests (migration `20261218100000_scheduled_requests.sql`):
- `lib/requests.ts`: pure rules for India time, send-later presets, reminder timing (`nextReminder`), placeholders, request and reminder text, monthly runs and address parsing.
- `lib/outbox.ts`: `composeEmail` (a new conversation with a `pending:` Gmail thread id until sent), `createRequest`, `createSeries`, plus the timer's `sendDue`, `sendReminders` and `runDueSeries`, `clientReplied` / `clientSentElsewhere`, and the team actions `messageAction` / `requestAction`.
- `lib/send.ts` `deliver` writes the message row first (status `sending`), sends with an `X-Kaarbon-Message` header, then records the result. The sync skips Gmail's copy by that header. Scheduled rows are claimed `scheduled → sending`, so an email is never sent twice, and rows stuck in `sending` for 15 minutes become `failed` with a warning. Before the migration it falls back to the old flow.
- API: `POST /api/compose` (`kind: email | request | series`), `POST /api/outbox/:messageId` (cancel, send_now, retry, reschedule, edit), `POST /api/requests/:id` (remind_now, stop, resume, complete, reopen, cancel, retry).
- UI: `components/Compose.tsx`, `components/RequestCard.tsx`, `components/ClientRequests.tsx`, `app/(app)/requests/page.tsx`. Scheduled and failed controls and the request card are in `ThreadPane`.
- Tests: `tests/requests.test.mjs` (timing and wording), `tests/outbox.test.mjs` (end to end, with an in-memory database and fake Gmail).

Ease of use (migration `20261218120000_email_templates.sql`): step-by-step `Compose` (who, what, when, message) with a plain-language reminder summary and the settings behind **Change**, click-to-insert placeholders, quick due dates, saved team templates (`email_templates`), `ReceivedBox` under the client's reply in `ThreadPane` (tick what arrived, keep reminding for the rest), a compact request header while a reply waits, the Requests **Templates** tab and tips, and the `/help` page.

### Showing emails

`components/EmailBody.tsx` shows `messages.body_html` in a frame without scripts, after `lib/email-html.ts` has removed everything active. Images inside an email (`cid:`) come from `/api/attachments?m=&cid=`; for emails imported before `attachments[].cid` was saved, a `POST` to the same route looks them up in Gmail once. `inline: true` marks images the HTML shows, so they are not listed as files (`lib/attachments.ts`). No migration is needed.
