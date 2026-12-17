-- Client mailbox groups (e.g. "Eldersberg" with its three email IDs) and a
-- per-mailbox switch that controls whether a mailbox syncs and shows in Triage.
-- Additive and safe to run on a live database.

create table if not exists public.mailbox_groups (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (length(trim(name)) between 1 and 120),
  client_id  uuid references public.clients(id) on delete set null,
  position   int  not null default 0,
  created_at timestamptz not null default now()
);
create unique index if not exists mailbox_groups_name_unique on public.mailbox_groups (lower(trim(name)));

alter table public.mailboxes
  add column if not exists group_id     uuid references public.mailbox_groups(id) on delete set null,
  add column if not exists sync_enabled boolean not null default true,
  add column if not exists label        text,
  add column if not exists position     int not null default 0;
create index if not exists mailboxes_group_idx on public.mailboxes (group_id);
create index if not exists threads_mailbox_folder_idx on public.threads (mailbox_id, folder, last_message_at desc);

alter table public.mailbox_groups enable row level security;
drop policy if exists "members read mailbox groups" on public.mailbox_groups;
drop policy if exists "admins manage mailbox groups" on public.mailbox_groups;
create policy "members read mailbox groups" on public.mailbox_groups
  for select to authenticated using ((select public.is_member()));
create policy "admins manage mailbox groups" on public.mailbox_groups
  for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
revoke all on public.mailbox_groups from anon, public;
grant select, insert, update, delete on public.mailbox_groups to authenticated, service_role;

-- Sidebar counts now cover only mailboxes that are switched on, plus a
-- per-mailbox Triage count for the client groups in the sidebar.
create or replace function public.folder_counts() returns json
language sql stable security invoker set search_path = public, pg_temp as $$
  with t as (
    select th.folder, th.unread, th.draft, th.mailbox_id
    from public.threads th
    join public.mailboxes mb on mb.id = th.mailbox_id
    where mb.sync_enabled
  )
  select json_build_object(
    'inbox',     (select count(*) from t where folder = 'inbox'),
    'unread',    (select count(*) from t where folder = 'inbox' and unread),
    'later',     (select count(*) from t where folder = 'later'),
    'scheduled', (select count(*) from t where folder = 'scheduled'),
    'drafts',    (select count(*) from t where draft <> ''),
    'mailboxes', coalesce((
      select json_object_agg(mailbox_id::text, json_build_object('inbox', n, 'unread', u))
      from (select mailbox_id, count(*) as n, count(*) filter (where unread) as u
            from t where folder = 'inbox' group by mailbox_id) x
    ), '{}'::json)
  )
$$;
