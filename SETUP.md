# Kaarbon setup guide

> Kaarbon is the internal name for this tool inside your firm. If you ever offer it outside the firm, rename it first: set `NEXT_PUBLIC_APP_NAME` and redeploy.

Kaarbon is a shared email inbox and work tracker for your firm, built around Gmail (Google Workspace). The whole team works from the same Triage inbox: each email can be assigned, labelled, snoozed, commented on, replied to, linked to a client and turned into a work item with a checklist.

This guide sets it up on **your company's own** Supabase, Google Cloud and Vercel accounts. It takes about 45 minutes the first time. You need:

- Google Workspace **super admin** access (you have this)
- A company **Supabase** account: https://supabase.com
- A company **Vercel** account: https://vercel.com
- A **GitHub** account to hold the code (Vercel deploys from it)
- Optional: a domain such as `app.yourfirm.com`

Throughout this guide, replace:
- `yourfirm.com` with your company email domain
- `APP_URL` with the address the app will run at. Start with the Vercel address you get in step 4 (for example `https://kaarbon-yourfirm.vercel.app`), then switch to your own domain later if you want one.

---

## Step 1: Create the database (Supabase)

1. Sign in to Supabase with the **company** account and click **New project**.
   - Name: `kaarbon`
   - Region: **South Asia (Mumbai)**
   - Set a strong database password and save it somewhere safe.
2. When the project is ready, open **SQL Editor → New query**, paste the whole of `supabase/migrations/0001_init.sql` and click **Run**. It should finish with "Success. No rows returned". Then run, each in a new query and in this order:
   - `supabase/migrations/20261217062055_contacts_directory.sql` (Contacts directory, client groups and saved segments)
   - `supabase/migrations/20261217100000_mailbox_groups.sql` (per-mailbox on/off switch and counts)
   - `supabase/migrations/20261217120000_mailbox_clients.sql` (link a client's email IDs to the client)
   - `supabase/migrations/20261217140000_client_sorting.sql` (sort shared mailboxes like accounting@ into clients)
   - `supabase/migrations/20261217150000_person_aware_triage_groups.sql` (show actual group people and their matching emails)
   - `supabase/migrations/20261217160000_team_pending_members.sql` (pre-register company teammates in Settings)
   - `supabase/migrations/20261217180000_reply_forward_assign.sql` (reply from any email ID, forwarded mail sorted to the real client, Assigned to me)
   - `supabase/migrations/20261218100000_scheduled_requests.sql` (new emails, send later, document requests with reminders, monthly requests)
   - `supabase/migrations/20261218120000_email_templates.sql` (saved templates the whole team can reuse)
   - `supabase/migrations/20261221100000_live_sync.sql` (live mail: progress and "last checked" in Settings, Mail choices). It ends with `live_sync_done = true`.

   Every migration is safe to run again. **Already live?** Just run the newest file you haven't run yet.
3. In a new query, run this with **your** domain:
   ```sql
   insert into public.app_settings (key, value) values ('allowed_domain', 'yourfirm.com');
   ```
   Only people with an `@yourfirm.com` Google account can join. **The first person to sign in becomes the admin**, so sign in yourself first (step 6).
4. Open **Project Settings → API** and copy these three values for later:
   - Project URL → `NEXT_PUBLIC_SUPABASE_URL`
   - `anon` `public` key → `NEXT_PUBLIC_SUPABASE_ANON_KEY`
   - `service_role` key → `SUPABASE_SERVICE_ROLE_KEY` (secret: never share it or put it in the browser)

## Step 2: Create the Google app (Google Cloud)

Do this while signed in with your **Workspace admin** account.

1. Go to https://console.cloud.google.com, click the project picker → **New project** → name it `Kaarbon` → **Create**, then select it.
2. **APIs & Services → Library**: search **Gmail API** and click **Enable**.
3. **APIs & Services → OAuth consent screen** (also called **Google Auth Platform → Branding / Audience**):
   - User type / Audience: **Internal**. This limits the app to your Workspace users and means Google does not need to review it.
   - App name `Kaarbon`, support email: your email. Save.
   - **Data access / Scopes → Add or remove scopes**, add:
     - `.../auth/gmail.modify`
     - `openid`, `.../auth/userinfo.email`, `.../auth/userinfo.profile`
   - Save.
4. **APIs & Services → Credentials → Create credentials → OAuth client ID**:
   - Application type: **Web application**, name `Kaarbon web`
   - **Authorized redirect URIs**, add both:
     - `https://YOUR-PROJECT.supabase.co/auth/v1/callback` (your Supabase project URL + `/auth/v1/callback`)
     - `APP_URL/api/gmail/callback`, for example `https://kaarbon-yourfirm.vercel.app/api/gmail/callback`
     - For running on your own computer, also add `http://localhost:3000/api/gmail/callback`
   - Click **Create** and copy the **Client ID** and **Client secret**.

> You can come back and add the final redirect URI after step 4, once you know your Vercel address.

## Step 3: Turn on Google sign-in (Supabase)

1. Supabase → **Authentication → Sign In / Providers → Google** → enable it, paste the Google **Client ID** and **Client secret**, then save.
2. Supabase → **Authentication → URL Configuration**:
   - Site URL: `APP_URL`
   - Redirect URLs: add `APP_URL/auth/callback` (and `http://localhost:3000/auth/callback` for local use)

## Step 4: Put the app online (GitHub + Vercel)

1. Create a **private** GitHub repository (for example `kaarbon`) and upload this folder's contents to it. Do **not** upload `.env.local` or `node_modules`.
2. In Vercel: **Add New → Project → Import** the repository. Framework: Next.js (auto-detected).
3. Before clicking Deploy, open **Environment Variables** and add every line from `.env.example` with your real values:

   | Name | Value |
   |---|---|
   | `NEXT_PUBLIC_SUPABASE_URL` | from step 1 |
   | `NEXT_PUBLIC_SUPABASE_ANON_KEY` | from step 1 |
   | `SUPABASE_SERVICE_ROLE_KEY` | from step 1 |
   | `GOOGLE_CLIENT_ID` | from step 2 |
   | `GOOGLE_CLIENT_SECRET` | from step 2 |
   | `ALLOWED_DOMAIN` | `yourfirm.com` |
   | `NEXT_PUBLIC_ALLOWED_DOMAIN` | `yourfirm.com` |
   | `AUTO_LOW_PRIORITY` | optional, only a first default. Once the app runs, choose this in **Settings → Mail** instead |
   | `ALLOWED_MAILBOX_DOMAINS` | optional: other domains whose mailboxes may be connected, comma separated (see below) |
   | `APP_URL` | your Vercel address, no trailing slash |
   | `CRON_SECRET` | a long random string (40+ characters) |
   | `INITIAL_SYNC_DAYS` | `30`. Raise it later (for example `90`) and redeploy to bring in older mail; imported conversations appear in Triage |
   | `SYNC_ALERT_EMAIL` | optional: who gets an email when a mailbox stops syncing, comma separated |
| `NEXT_PUBLIC_APP_NAME` | `Kaarbon` (change here to rename the app) |
| `NEXT_PUBLIC_FIRM_NAME` | `Gatp Solutions` (shown under the app name and on the sign-in page) |

4. Click **Deploy**. When it finishes, note the address (for example `https://kaarbon-yourfirm.vercel.app`).
5. If that address differs from what you used, update `APP_URL` in Vercel, the redirect URI in Google (step 2.4) and the URLs in Supabase (step 3.2), then **Redeploy**.

**Your own domain (optional):** Vercel → Project → Settings → Domains → add `app.yourfirm.com` and add the DNS record Vercel shows at your domain provider. Then update `APP_URL`, the Google redirect URI and the Supabase URLs to the new address and redeploy.

## Step 5: Turn on background syncing

Every minute the app fetches new mail, sends scheduled emails and document-request reminders, starts monthly requests, and returns snoozed emails to Triage. This runs through `/api/cron`. **Without it, nothing scheduled goes out**, so make sure one of the two options below is set up.

- **Vercel Pro plan:** nothing to do. `vercel.json` already schedules it every minute, and Vercel sends the `CRON_SECRET` automatically.
- **Vercel Hobby (free) plan:** Hobby only allows daily cron jobs, so **delete `vercel.json`** before deploying. Then let Supabase call the app instead. In Supabase → SQL Editor, run (with your address and secret):
  ```sql
  create extension if not exists pg_cron;
  create extension if not exists pg_net;
  select cron.schedule('kaarbon-tick', '* * * * *', $$
    select net.http_get(
      url := 'https://APP_URL_HERE/api/cron',
      headers := jsonb_build_object('Authorization', 'Bearer YOUR_CRON_SECRET'),
      timeout_milliseconds := 60000
    );
  $$);
  ```

The **Sync now** button in Settings runs the same job on demand.

## Step 6: First sign-in and connecting Gmail

1. Open `APP_URL` and click **Sign in with Google** using **your** company account. You become the admin.
2. Go to **Settings → Connect a Gmail mailbox**. Google asks you to pick an account: choose the mailbox the team should share (for example `accounts@yourfirm.com` or Ma'am's mailbox) and allow access. The mailbox owner, or you as admin, needs to sign in as that mailbox.
3. The newest emails show within a minute. In the background, the last 30 days are imported, newest first. Google lets an app download about 100 emails a minute from a mailbox, so Kaarbon paces itself at about 75 a minute (faster while someone has Triage open), keeping the rest for the newest mail and your sending. A busy mailbox like accounting@ takes roughly an hour for 30 days. Settings shows the progress, for example *Importing recent mail · 4,820 imported so far*, then **OK · live**. Nothing is ever imported twice, and a busy mailbox keeps getting its new mail while the import runs. Connect more mailboxes the same way.
4. Ask team members to open `APP_URL` and sign in with their own company Google accounts. They appear in **Settings → Team**, where you can set their role (admin, partner, manager or associate). Only admins and partners can connect mailboxes or change roles.
5. Go to **Contacts → Add contact** and add your clients **with their email addresses**. New emails from those addresses are linked to the client automatically.

### Keep a busy mailbox (like accounting@) under control

Kaarbon sorts every email into a client automatically, so one shared mailbox doesn't become one big pile:

- **Sidebar:** **Triage** opens to your mailboxes, and the chosen mailbox shows its own folders (Later, Low priority, Scheduled, Sent, Cleared). When you go to Work, Contacts or another page, Triage closes by itself. The small arrow opens or closes it by hand. **Groups** work the same way: one group is open at a time. Pin a group with its star to keep it on top (saved in your own browser). Groups with no mail in Triage are tucked away at the end of the list.
- **Clients in the sidebar:** each client with mail in Triage is listed with its own count. Click it to see only that client's mail, from any mailbox.
- **Client groups in the sidebar:** groups you create in **Contacts → Client groups** appear at the top of the Clients section, with one total. Click a group to see the mail of all its clients together, or expand it to open one client. A person in a group counts for the client they work at. In Contacts, an open group also has an **Open emails in Triage** link.
- **Find client or group:** with more than a few clients, a search box appears above the list, and the list scrolls on its own so the sidebar stays tidy.
- **How an email is matched to a client:** the sender is one of the client's people in Contacts, or the sender uses the client's own email address, or the sender's domain is one of the client's **email domains** (for example `eldersberg.com`). Free providers like gmail.com are never used as domains; add the person instead.
- **Unsorted:** mail that matches no client waits here, so nothing is lost. Open an email, choose a client under **Client** in the right panel, then pick **Just this email**, **This and all future emails from this sender**, or **Everything from @domain**. Matching unsorted mail is sorted at the same time. **Sort into clients** at the top of Unsorted re-checks everything after you add domains or people in Contacts.
- **Automatic mail (like Karbon):** newsletters, alerts, receipts and no-reply mail stay in Triage with an **FYI** tag. To hide them, use the **Hide FYI** filter in Triage, or in **Settings → Mail** choose **Move to Low priority**.

**Contacts → open a client → Email sorting:**
- **Email domains:** add domains such as `eldersberg.com`. Existing unsorted mail from them is sorted straight away.
- **Email IDs:** link the client's own mailboxes (for example AP, AR, Payroll). They show under the client in the sidebar with their own counts.

**Settings → Mailboxes:** use **Show in Triage** to switch a mailbox off. It then stops syncing and its mail is hidden.

### Live mail (like Karbon)

- **Triage loads from Supabase immediately and checks Gmail on entry or explicit Refresh.** New conversations are announced in a non-blocking banner; existing conversations continue updating live. The browser no longer polls Gmail or automatically reloads the inbox. A refresh is offered after five minutes or a realtime connection failure. The line next to the assignee filter says **Live · checked 1 minute ago**. If it turns red (*Not synced for …*), click it to see the problem in Settings.
- **Settings → Mailboxes** shows **Last checked** for each mailbox (red after 15 minutes without a check) and the import progress.
- **Latest mail first:** every check (the one-minute job, Triage's on-entry/manual check and Gmail push) starts with the newest 100 emails in Gmail and brings in any that are missing, before anything else. So the newest email always shows, even while a big first import is still running.
- **Daily check for missed mail:** once a day Kaarbon compares the last 7 days of Gmail with what it has saved and imports anything missing. Settings shows *Checking for missed mail* while it runs. The first check covers the whole import period (`INITIAL_SYNC_DAYS`).
- **Not spam:** an email moved out of Spam or Trash in Gmail is imported at that point.
- **Alert email (optional):** set `SYNC_ALERT_EMAIL` in Vercel and redeploy. If a mailbox has not reached Gmail for about 30 minutes, those people get an email, repeated once a day until it is fixed. It is sent from another connected mailbox that still works, so it needs at least two. It cannot warn you if the background job itself is not running.
- **Settings → Mail** (admins), for everyone:
  - **Automatic mail:** *Show in Triage with an FYI tag* (like Karbon) or *Move to Low priority*. **Move automatic mail already in Low priority back to Triage** fixes older mail in one click.
  - **Mail sent straight from Gmail** (not from Kaarbon): *Show in Triage (read)* (like Karbon) or *Sent only*.
- **Instant mail (optional):** for mail to appear within seconds even when nobody has Triage open, set up Gmail push (below).

### How emails look

Emails open as the sender designed them: logos, images, tables, buttons and links. **Plain text** at the top of an email shows only its text. Earlier emails repeated at the end of a reply are folded behind **Show earlier emails**. Links open in a new tab. Scripts, forms and invisible one-pixel tracking images are removed, but other images load from the sender's server, as in most mail apps. Web pages and other unusual attachments are downloaded instead of opened, for safety.

### Optional: instant mail with Gmail push

Gmail can tell the app the moment mail arrives. This uses Google Cloud Pub/Sub, which costs nothing at this volume.

1. Google Cloud (same project as step 2) → **APIs & Services → Enable APIs** → enable **Cloud Pub/Sub API**.
2. **Pub/Sub → Topics → Create topic**, name it `kaarbon-gmail`. Copy its full name (`projects/YOUR-PROJECT/topics/kaarbon-gmail`).
3. Open the topic → **Permissions → Add principal**: `gmail-api-push@system.gserviceaccount.com`, role **Pub/Sub Publisher**.
4. Make up a long random string (40+ characters) for the push token.
5. **Pub/Sub → Subscriptions → Create subscription** on that topic: delivery type **Push**, endpoint `https://APP_URL_HERE/api/gmail/push?token=YOUR_PUSH_TOKEN`, acknowledgement deadline **60 seconds**.
6. In Vercel, add `GMAIL_PUBSUB_TOPIC` (the full topic name) and `GMAIL_PUSH_TOKEN` (your string), then redeploy.

Within an hour the background job asks Gmail to watch every connected mailbox and renews each watch daily. If a watch fails, the background sync remains the fallback. Google may still revoke OAuth authorization; if Settings says Gmail reconnect required, connect the same mailbox again (no existing mail is deleted). Reconnection tests the new refresh token directly before saving it; a failure displays the safe Google error code, and a verified token tells the next leased sync to resume the existing checkpoint without the old non-quota retry delay. To turn it off, remove the two variables. Everything else keeps working without push.

### Replying from another email ID (for example nikhar@ instead of accounting@)

- In any reply, **From** lists every connected email ID: the conversation's own mailbox first, then yours. Pick the one to send from.
- To send from a person's ID, that ID must be connected once in **Settings → Connect a Gmail mailbox** (signed in as that person). It can stay switched off in Triage if you only want to send from it.
- When you reply from a different ID, **Cc accounting@… so the reply comes back to this conversation** is ticked by default. The client's answer then lands back in the same conversation. If that ID is also switched on, its replies are linked back to the conversation automatically.
- Every sent email shows **Sent by <person> from <ID>**, so the team can always see who replied and from which address. The next reply in that conversation starts from the same ID.
- The same email sent to two connected IDs (say accounting@ and nikhar@) appears in Triage once.

### Forwarded mail

When a teammate forwards a client's email to a shared mailbox (Nikhar forwards Ravi's email to accounting@), Kaarbon reads the original sender inside the forward:
- The email is sorted to Ravi's client, and the list shows **Ravi Sharma via Nikhar**.
- The email shows **Forwarded by Nikhar · from client Ravi Sharma**.
- **Reply** goes to the client. A **Reply to** choice lets you answer Nikhar instead.
- Forwards that were already in Kaarbon are fixed when you run the `20261217180000` database update.
- Your firm's own domain is never used as a client's email domain, so the team's own mail is never sorted into a client.

### New email and Send later

- Click **New email** (top right) or press **c**. Pick **From** (any connected ID), the **Client** (fills in **To** with the client's email or first contact), subject and message.
- **Send now**, or **Send later**: Tomorrow morning, Tomorrow afternoon, Monday morning, or any date and time (India time). It goes out within 5 minutes of that time, even if nobody has Kaarbon open.
- Scheduled emails are in **Triage → Scheduled**. Open one to **Send now**, **Change time**, **Edit** or **Cancel**. Replies can also be sent later: **Send later** in the reply box.
- If Gmail refuses an email, it is **not** retried by itself. It shows **Not sent** with the reason, and appears under **Requests → Problems**, with **Try again**.
- An email is never sent twice: each one is recorded before it goes to Gmail, and the copy in Gmail's Sent is recognised.

### Help for the team

**Help** (bottom of the sidebar) explains everyday tasks in short steps: read and sort mail, reply, assign, write a new email, ask for documents, tick what arrived, monthly requests, templates, and what to do if something goes wrong. Share it with new staff on their first day.

### Document requests (like Karbon's Client Requests)

The **Request documents** window has four simple steps: **which client**, **what documents** (tap a template or type them), **when you need them** (In 3 days, In 1 week, In 2 weeks, or pick a date), and a short **message**. One sentence explains the reminders; **Change** shows the settings. Buttons such as **+ Client name** and **+ Last month** add details that are filled in for each client, and the window shows what the client will see.

**Save as template** (bottom left) saves the email or request for the whole team. Saved templates show as chips next to the built-in ones. Rename or delete them in **Requests → Templates**.

When the client replies, a green box under their email asks **Which documents did they send?** Tick them and click **Mark as received**, or **Everything received**. If something is still missing, **Keep reminding them about these** makes Kaarbon chase only the rest.

- **Requests** in the sidebar → **New request**, or **Request documents** on a client's page in Contacts.
- Start from a template (GST monthly, bookkeeping, TDS, ITR, or blank), list the documents, set a **due date**, and check the **preview**: it is exactly what the client receives. `{client}`, `{contact}`, `{month}`, `{last_month}`, `{year}` and `{due_date}` are filled in.
- **Reminders** (at 10:00 India time, 5 at most by default):
  - **Gentle:** 7 days before the due date, on the due date, then daily while overdue (every 3 days if there is no due date).
  - **Every day**, or **every few days**, or off.
  - Each reminder is a reply in the same conversation and lists **only the documents still missing**.
- **When the client replies**, reminders stop and the conversation is assigned to you (or the person you chose). Untick **Stop reminders when the client replies** to keep chasing until every item is ticked. Replies from teammates don't count.
- Tick each document as it arrives (in the conversation or on the Requests page). When everything is ticked, the request is **complete** and reminders stop.
- **No reply** after the last reminder: the request moves to **No reply** and the conversation is assigned to the person you picked, with a notice.
- If the client sends the documents in a **new email** instead of replying, Kaarbon assigns that email to the request's owner and notes it on the client's timeline, so someone ticks the items.
- Requests must be sent from an email ID that is switched on in **Settings → Mailboxes**, because Kaarbon needs to see the client's reply.
- **Requests** page tabs: Waiting on client, Client replied, No reply, Scheduled, Problems, Done, Monthly. Each request has **Send reminder now**, **Stop/Resume reminders**, **Mark complete** and **Cancel**.

### Monthly requests

- In a request, tick **Send this every month** and pick the day (1–28) and time. Send it to **one client** or **a client group** from Contacts: each client in the group gets their own email (to the client's email, or its first contact with an email). Clients with no email address are skipped and listed on the **Monthly** tab.
- The due date is set a number of days after sending. Placeholders like `{last_month}` make "GST documents for November 2026 – Eldersberg Pvt Ltd" automatically.
- **Requests → Monthly** shows the next run and the last result. **Pause**, **Resume** or **Delete** there. Each month runs once, even if the timer runs twice.

### Assigning mail to a person

- Open an email and click the **person icon** in the toolbar (or **Assignment** in the right panel), then pick a teammate. You can also tick several emails in the list and use **Assign…**.
- The email stays in the shared Triage and also appears in that person's **Assigned to me** (in the sidebar, with a count). Their avatar shows on the email in the list.
- If they have Kaarbon open, they get a notice right away: "Anjali Saluja assigned you: …", with **Open**.
- The right panel shows who assigned it and when. Use the **Assignee** filter at the top of Triage to see Unassigned mail or one teammate's mail.

### Mailboxes on another domain (for example a client's own email IDs)

The Google app from step 2 is set to **Internal**, so it can only connect `@yourfirm.com` mailboxes. For IDs on another domain, choose one of these:

1. **Forward into a firm mailbox (simplest):** in the client's mailbox, set Gmail to forward all mail to a firm address such as `eldersberg.ap@yourfirm.com`, and connect that address. Replies then go out from the firm address.
2. **Connect the client's mailbox directly:** change the Google app's audience to **External**, add the client's addresses as **test users**, and set `ALLOWED_MAILBOX_DOMAINS=clientdomain.com` in Vercel. Note: while an External app is in **Testing**, Google expires its access every 7 days, and a mailbox must then be reconnected. For permanent access, the app must pass Google's verification for Gmail access, which can take weeks. Option 1 avoids this.

### If Workspace blocks the app

If sign-in shows "This app is blocked" or "Access denied", go to **admin.google.com → Security → Access and data control → API controls → Manage third-party app access → Configure new app**, search for your OAuth Client ID and set it to **Trusted**.

---

## What the app does

- **Triage** with folders: Triage, Later, Low priority, Scheduled, Sent, Cleared, Drafts. List and split views, filters (unread, high priority, needs reply, FYI, attachments, bookmarked), an Assignee filter (me, unassigned or any teammate), select-all and bulk actions.
- **Email actions:** reply from any connected email ID with Cc, reply, reply to all, forward (sent from the real Gmail mailbox, threaded correctly), send and clear, send tomorrow 9:00, save draft, internal comments with @mentions, snooze, low priority, clear, mark unread, bookmark, add to My Week, notification setting, labels, assignment, linking to a client timeline, and attachment download. The **Original** button shows the HTML email in a safe sandbox.
- **Live updates:** when a teammate assigns or clears an email, everyone's screen updates.
- **Create work from an email:** pick a template (GST return, bookkeeping, TDS, ITR, audit). The checklist is added and the email is linked to the work.
- **Work board:** columns from Planned to Completed, drag and drop, checklists, recurring jobs (completing a monthly job creates next month's).
- **Contacts:** people and organizations, each client's emails, work and timeline.
- **My week:** your work due in the next 7 days and the emails you planned.

### Smooth, live inbox

- Emails open instantly: the subject and preview show at once while the full message loads, and the next email is preloaded.
- New mail and teammates' changes slot into the list in place. The open email never resets, and the list never blanks or flashes.
- Clear, snooze and other actions update the screen immediately and save in the background. If saving fails, the change is undone and a message explains why.
- Large mailboxes load 100 conversations at a time, with **Load more** at the bottom.

### Not included yet (good next steps)

- A client upload page (portal). Clients reply by email with attachments instead.
- Attaching files to new emails and requests.

- Two-way Gmail state: clearing or reading an email in Kaarbon does not archive it or mark it read in Gmail.
- Attaching files when replying.
- AI summaries and suggested replies (can be added with the Claude API).
- Client portal for document uploads, and WhatsApp reminders.
- Time tracking and billing (removed on request).

## Run it on your own computer (optional)

```bash
npm install
cp .env.example .env.local     # then fill in the values, with APP_URL=http://localhost:3000
npm run dev                    # opens on http://localhost:3000
```

## Troubleshooting

| Problem | Fix |
|---|---|
| "This Google account is not part of the firm" | The email is not on `allowed_domain`, or step 1.3 was skipped. Check `select * from app_settings;` |
| `redirect_uri_mismatch` from Google | The redirect URI in Google Cloud must match exactly: `APP_URL/api/gmail/callback` and `https://YOUR-PROJECT.supabase.co/auth/v1/callback` |
| "Google did not grant offline access" | Open https://myaccount.google.com/permissions with that mailbox, remove Kaarbon, then connect again |
| No new emails arriving | Settings shows **Last checked** and any error. Click **Sync now**. Check step 5 is set up |
| Settings says *Gmail rate limit* | Google allows 6,000 units per mailbox per minute (a full email costs 60). Kaarbon stays under this by itself; this message only appears if something else (another app, or a big Gmail search) used the same mailbox heavily. It carries on after a minute. To go faster, ask Google for a higher per-user limit (Google Cloud → APIs & Services → Gmail API → Quotas) and then set `GMAIL_SYNC_UNITS_PER_MINUTE` |
| A mailbox shows *Importing recent mail* for a long time | Normal for a very busy mailbox the first time; new mail still arrives meanwhile. The count goes up every few minutes. Gmail rate limits pause it briefly and it carries on by itself, so don't reconnect |
| Triage line is red: *Not synced for …* | Open Settings: the mailbox row shows the error. Usually the background job (step 5) isn't running, or the mailbox needs connecting again |
| Someone signed in before the domain was set | Delete them in Supabase → Authentication → Users and ask them to sign in again |

## Security notes

- Mailbox access tokens are stored in a table that only the server can read. The browser never sees them.
- Every table has row-level security: only signed-in team members on your domain can read or change data.
- Keep `SUPABASE_SERVICE_ROLE_KEY`, `GOOGLE_CLIENT_SECRET` and `CRON_SECRET` secret. If one leaks, rotate it in Supabase, Google or Vercel and redeploy.
- To disconnect a mailbox, remove the app at https://myaccount.google.com/permissions for that mailbox and delete its row in **Supabase → Table editor → mailboxes**.
