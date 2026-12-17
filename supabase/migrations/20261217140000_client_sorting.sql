-- Sort a busy shared mailbox (e.g. accounting@) into clients automatically.
-- A client owns the emails of its people (Contacts), its own email address,
-- any of its email domains (e.g. eldersberg.com) and its linked mailboxes.
-- Additive and re-runnable.

alter table public.clients
  add column if not exists email_domains text[] not null default '{}';
create index if not exists clients_email_domains_idx on public.clients using gin (email_domains);
create index if not exists messages_from_email_idx on public.messages (lower(from_email));
create index if not exists threads_unsorted_idx on public.threads (mailbox_id, folder) where client_id is null;

-- Assign unsorted conversations to clients from their senders.
-- p_client limits the run to one client (used right after adding a rule).
-- Returns how many conversations were sorted.
create or replace function public.sort_unsorted_threads(p_client uuid default null)
returns integer language plpgsql security invoker set search_path = public, pg_temp as $$
declare n integer;
begin
  with senders as (
    select distinct m.thread_id, lower(m.from_email) as e, lower(split_part(m.from_email, '@', 2)) as d
    from public.messages m
    join public.threads t on t.id = m.thread_id
    where t.client_id is null and not m.is_outbound and coalesce(m.from_email, '') like '%@%'
  ), matched as (
    select s.thread_id, coalesce(
      (select ct.client_id from public.contacts ct
        where lower(ct.email) = s.e and ct.client_id is not null and (p_client is null or ct.client_id = p_client) limit 1),
      (select c.id from public.clients c
        where lower(c.email) = s.e and (p_client is null or c.id = p_client) limit 1),
      (select c.id from public.clients c
        where s.d = any (c.email_domains) and (p_client is null or c.id = p_client) order by c.name limit 1)
    ) as cid
    from senders s
  ), picked as (
    select distinct on (thread_id) thread_id, cid from matched where cid is not null order by thread_id, cid
  )
  update public.threads t set client_id = p.cid
    from picked p
   where t.id = p.thread_id and t.client_id is null;
  get diagnostics n = row_count;
  return n;
end $$;
grant execute on function public.sort_unsorted_threads(uuid) to authenticated, service_role;

-- Sidebar counts: per mailbox, per client (own client or the mailbox's client) and unsorted.
create or replace function public.folder_counts() returns json
language sql stable security invoker set search_path = public, pg_temp as $$
  with t as (
    select th.folder, th.unread, th.draft, th.mailbox_id,
           coalesce(th.client_id, mb.client_id) as cid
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
    'unsorted',  (select count(*) from t where folder = 'inbox' and cid is null),
    'mailboxes', coalesce((
      select json_object_agg(mailbox_id::text, json_build_object('inbox', n, 'unread', u))
      from (select mailbox_id, count(*) as n, count(*) filter (where unread) as u
            from t where folder = 'inbox' group by mailbox_id) x
    ), '{}'::json),
    'clients', coalesce((
      select json_object_agg(cid::text, n)
      from (select cid, count(*) as n from t where folder = 'inbox' and cid is not null group by cid) y
    ), '{}'::json)
  )
$$;
