-- Reply from any team mailbox, forwarded mail from teammates, and assignment.
-- Safe to run more than once. Needs the earlier migrations (client sorting and
-- person-aware Triage groups) to have run first.

-- 1. New columns ------------------------------------------------------------
alter table public.messages
  add column if not exists fwd_from_email  text,   -- the client inside a teammate's forward
  add column if not exists fwd_from_name   text,
  add column if not exists send_mailbox_id uuid references public.mailboxes(id) on delete set null; -- mailbox a reply was sent from
alter table public.threads
  add column if not exists assigned_by uuid references public.profiles(id) on delete set null,
  add column if not exists assigned_at timestamptz;

create index if not exists threads_assignee_idx on public.threads (assignee, folder, last_message_at desc) where assignee is not null;
create index if not exists messages_rfc_idx on public.messages (rfc_message_id) where rfc_message_id is not null;

-- 2. Who assigned it and when (set automatically, cannot be faked by the app)
create or replace function public.stamp_thread_assignment()
returns trigger language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  if new.assignee is distinct from old.assignee then
    new.assigned_at := case when new.assignee is null then null else now() end;
    new.assigned_by := case when new.assignee is null then null else auth.uid() end;
  else
    new.assigned_at := old.assigned_at;
    new.assigned_by := old.assigned_by;
  end if;
  return new;
end $$;
drop trigger if exists stamp_thread_assignment on public.threads;
create trigger stamp_thread_assignment before update on public.threads
  for each row execute function public.stamp_thread_assignment();

-- 3. Forwarded mail: the original sender inside a teammate's forward ---------
-- Same rules as lib/forward.ts: the first quoted "From:" line outside the firm.
create or replace function public.forwarded_sender_of(p_text text, p_internal text[])
returns table(email text, name text) language plpgsql immutable set search_path = public, pg_temp as $$
declare v text; e text; n text;
begin
  if p_text is null then return; end if;
  for v in select (regexp_matches(p_text, '^[ \t>*]*From:[ \t*]*(.+)$', 'gin'))[1] loop
    e := lower((regexp_match(v, '[A-Za-z0-9._%+''-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}'))[1]);
    continue when e is null;
    e := regexp_replace(e, '[.''-]+$', '');
    continue when split_part(e, '@', 2) = any(p_internal);
    n := regexp_replace(v, '<[^>]*>|\[mailto:[^\]]*\]|\(mailto:[^)]*\)', ' ', 'gi');
    n := regexp_replace(n, '[A-Za-z0-9._%+''-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}', ' ');
    n := btrim(regexp_replace(regexp_replace(n, '[*"''<>\[\]()]', ' ', 'g'), '\s+', ' ', 'g'));
    email := e; name := coalesce(nullif(n, ''), e);
    return next; return;
  end loop;
end $$;

-- 4. Group matching also knows the client inside a forward -------------------
do $$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'threads' and column_name = 'participant_emails') then
    execute $f$
    create or replace function public.refresh_thread_participant_emails()
    returns trigger language plpgsql security invoker set search_path=public,pg_temp as $b$
    declare previous_id uuid; current_id uuid; target uuid; emails text[];
    begin
      if tg_op <> 'INSERT' then previous_id := old.thread_id; end if;
      if tg_op <> 'DELETE' then current_id := new.thread_id; end if;
      for target in select distinct x from unnest(array[previous_id,current_id]) x where x is not null order by x loop
        perform 1 from public.threads where id=target for no key update;
        if not found then continue; end if;
        select coalesce(array_agg(distinct lower(trim(a)) order by lower(trim(a))),'{}'::text[]) into emails
        from public.messages m
        cross join lateral unnest(array[m.from_email, m.fwd_from_email] || coalesce(m.to_emails,'{}') || coalesce(m.cc_emails,'{}')) a
        where m.thread_id=target and nullif(trim(a),'') is not null;
        update public.threads set participant_emails=emails where id=target and participant_emails is distinct from emails;
      end loop;
      return null;
    end $b$;
    $f$;
    execute 'drop trigger if exists refresh_thread_participant_emails on public.messages';
    execute 'create trigger refresh_thread_participant_emails after insert or delete or update of thread_id,from_email,fwd_from_email,to_emails,cc_emails on public.messages for each row execute function public.refresh_thread_participant_emails()';
  end if;
end $$;

-- 5. Fill in forwards already in the database --------------------------------
with internal as (
  select coalesce(array_agg(distinct lower(split_part(email, '@', 2))), '{}') as d from public.mailboxes
)
, found as (
  select x.id, f.email, f.name
  from public.messages x
  join public.threads t on t.id = x.thread_id
  cross join internal i
  cross join lateral public.forwarded_sender_of(x.body_text, i.d) f
  where x.fwd_from_email is null and not x.is_outbound
    and lower(split_part(x.from_email, '@', 2)) = any(i.d)
    and (t.subject ~* '^\s*((re|aw):\s*)*(fwd?|fw|tr|wg):'
         or x.body_text ~* '-{2,}\s*(forwarded message|original message)\s*-{2,}'
         or x.body_text ~* '(^|\n)\s*begin forwarded message:')
)
update public.messages m set fwd_from_email = found.email, fwd_from_name = found.name
from found where m.id = found.id;

-- Show "Client via Teammate" in the list for those conversations.
update public.threads t set participants = x.p
from (
  select thread_id, array_agg(distinct who) as p from (
    select m.thread_id,
      case when m.is_outbound then 'Me'
           when m.fwd_from_email is not null then coalesce(m.fwd_from_name, m.fwd_from_email) || ' via ' || split_part(coalesce(nullif(m.from_name, ''), m.from_email), ' ', 1)
           else coalesce(nullif(m.from_name, ''), m.from_email) end as who
    from public.messages m where m.status <> 'scheduled'
  ) y group by thread_id
) x
where t.id = x.thread_id and exists (select 1 from public.messages m where m.thread_id = t.id and m.fwd_from_email is not null);

-- 6. Sorting uses the client inside a forward ---------------------------------
create or replace function public.sort_unsorted_threads(p_client uuid default null)
returns integer language plpgsql security invoker set search_path = public, pg_temp as $$
declare n integer;
begin
  with senders as (
    select distinct m.thread_id, lower(coalesce(m.fwd_from_email, m.from_email)) as e,
           lower(split_part(coalesce(m.fwd_from_email, m.from_email), '@', 2)) as d
    from public.messages m
    join public.threads t on t.id = m.thread_id
    where t.client_id is null and not m.is_outbound and coalesce(m.fwd_from_email, m.from_email, '') like '%@%'
  ), matched as (
    select s.thread_id, coalesce(
      (select ct.client_id from public.contacts ct
        where lower(ct.email) = s.e and ct.client_id is not null and (p_client is null or ct.client_id = p_client) limit 1),
      (select c.id from public.clients c
        where lower(c.email) = s.e and (p_client is null or c.id = p_client) limit 1),
      (select c.id from public.clients c
        where s.d = any (c.email_domains) and (p_client is null or c.id = p_client)
          and not exists (select 1 from public.mailboxes mb where lower(split_part(mb.email, '@', 2)) = s.d) -- never the firm's own domain
        order by c.name limit 1)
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

select public.sort_unsorted_threads(null);

-- 7. Sidebar counts: adds "Assigned to me" ------------------------------------
create or replace function public.folder_counts() returns json
language sql stable security invoker set search_path = public, pg_temp as $$
  with t as (
    select th.folder, th.unread, th.draft, th.mailbox_id, th.assignee,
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
    'assigned',  (select count(*) from t where folder = 'inbox' and assignee = auth.uid()),
    'assigned_unread', (select count(*) from t where folder = 'inbox' and assignee = auth.uid() and unread),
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
grant execute on function public.folder_counts() to authenticated, service_role;

select true as reply_forward_assign_done;
