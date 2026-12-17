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
  api/cron               Runs every 5 minutes: new mail, scheduled sends, snoozes
components/              Shell (sidebar, header), ThreadPane, CreateWork, icons
lib/
  gmail.ts               Google OAuth client and email parsing
  sync.ts                Imports Gmail messages into threads; the 5-minute job
  send.ts                Builds and sends emails through Gmail
  templates.ts           Work templates (GST, TDS, ITR, bookkeeping, audit) and labels
supabase/migrations/     Database tables, security rules and live updates
```

## Commands

```bash
npm install
npm run dev     # http://localhost:3000
npm run build
```
