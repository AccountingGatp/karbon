-- Link each mailbox directly to a client from Contacts (e.g. Eldersberg's three
-- email IDs). The sidebar groups mailboxes by this client. Additive and re-runnable.
alter table public.mailboxes
  add column if not exists client_id uuid references public.clients(id) on delete set null;
create index if not exists mailboxes_client_idx on public.mailboxes (client_id);

-- Keep any links made with the earlier mailbox groups.
update public.mailboxes m
   set client_id = g.client_id
  from public.mailbox_groups g
 where m.group_id = g.id and g.client_id is not null and m.client_id is null;
