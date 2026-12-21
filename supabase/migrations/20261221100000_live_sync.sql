-- Live mail sync: what Settings shows while a mailbox imports, Gmail push watches,
-- and Karbon-like defaults for automatic mail and mail sent straight from Gmail.
-- Safe to run more than once.

alter table public.mailboxes
  add column if not exists last_checked_at  timestamptz,  -- last time Kaarbon reached Gmail for this mailbox
  add column if not exists sync_note        text,         -- "Importing recent mail · 2,340 imported so far"
  add column if not exists watch_expires_at timestamptz;  -- Gmail push watch (optional)

-- Karbon-like Triage: automatic mail stays in Triage with an FYI tag, and mail the team
-- sends straight from Gmail shows in Triage (already read). Both can be changed in
-- Settings → Mail. Existing choices are kept.
insert into public.app_settings (key, value) values
  ('mail:automated', 'triage'),
  ('mail:sent_from_gmail', 'triage')
on conflict (key) do nothing;

select true as live_sync_done;
