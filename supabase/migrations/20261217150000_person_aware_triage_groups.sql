-- Person-aware Triage groups: retain explicit memberships and match email
-- addresses (sender, To and Cc), not an inferred parent organization.
alter table public.threads add column if not exists participant_emails text[] not null default '{}';

-- Backfill only the derived address list, not messages or their assignments.
with addresses as (
  select m.thread_id, array_agg(distinct lower(trim(a)) order by lower(trim(a))) as emails
  from public.messages m
  cross join lateral unnest(array[m.from_email] || coalesce(m.to_emails,'{}') || coalesce(m.cc_emails,'{}')) a
  where nullif(trim(a),'') is not null
  group by m.thread_id
)
update public.threads t set participant_emails = a.emails
from addresses a where t.id = a.thread_id and t.participant_emails is distinct from a.emails;

create index if not exists threads_participant_emails_idx on public.threads using gin(participant_emails);

-- Keep addresses current as messages arrive, recipient lists change or messages
-- are deleted. Lock the parent row before recomputing so concurrent imports
-- cannot overwrite each other's participant lists. No elevated privileges.
create or replace function public.refresh_thread_participant_emails()
returns trigger language plpgsql security invoker set search_path=public,pg_temp as $$
declare
  previous_id uuid;
  current_id uuid;
  target uuid;
  emails text[];
begin
  if tg_op <> 'INSERT' then previous_id := old.thread_id; end if;
  if tg_op <> 'DELETE' then current_id := new.thread_id; end if;
  for target in select distinct x from unnest(array[previous_id,current_id]) x
                where x is not null order by x loop
    perform 1 from public.threads where id=target for no key update;
    if not found then continue; end if;
    select coalesce(array_agg(distinct lower(trim(a)) order by lower(trim(a))),'{}'::text[])
      into emails
    from public.messages m
    cross join lateral unnest(array[m.from_email] || coalesce(m.to_emails,'{}') || coalesce(m.cc_emails,'{}')) a
    where m.thread_id=target and nullif(trim(a),'') is not null;
    update public.threads set participant_emails=emails
      where id=target and participant_emails is distinct from emails;
  end loop;
  return null;
end
$$;
revoke all on function public.refresh_thread_participant_emails() from public,anon,authenticated;
grant execute on function public.refresh_thread_participant_emails() to service_role;
drop trigger if exists refresh_thread_participant_emails on public.messages;
create trigger refresh_thread_participant_emails
after insert or delete or update of thread_id,from_email,to_emails,cc_emails
on public.messages for each row execute function public.refresh_thread_participant_emails();

-- Direct membership, with a contact's own address even when not linked to an
-- organization. The parent client of a person is deliberately NOT inferred.
create or replace function public.triage_group_members(p_group_id uuid default null,p_member_id uuid default null)
returns table(group_id uuid,id uuid,record_type text,client_id uuid,contact_id uuid,name text,email text,kind text)
language sql stable security invoker set search_path=public,pg_temp as $$
  select m.group_id,m.id,
    case when m.contact_id is not null then 'contact' else 'client' end,
    m.client_id,m.contact_id,coalesce(p.name,c.name),
    nullif(lower(trim(coalesce(p.email,c.email))),''),
    case when m.contact_id is not null or c.kind='Individual' then 'Person' else 'Organization' end
  from public.client_group_members m
  join public.client_groups g on g.id=m.group_id
  left join public.contacts p on p.id=m.contact_id
  left join public.clients c on c.id=m.client_id
  where (p_group_id is null or m.group_id=p_group_id)
    and (p_member_id is null or m.id=p_member_id)
    and (p.id is not null or c.id is not null)
$$;

-- Shared matching logic for the sidebar counts and paginated Triage query.
-- The UNION deduplicates a thread that matches both the sender and recipient,
-- or both the person's address and their explicitly-added client record.
create or replace function public.triage_group_matches(p_group_id uuid default null,p_member_id uuid default null,p_inbox_only boolean default false)
returns table(group_id uuid,member_id uuid,thread_id uuid)
language sql stable security invoker set search_path=public,pg_temp as $$
  with members as (select * from public.triage_group_members(p_group_id,p_member_id))
  select m.group_id,m.id,t.id
    from members m join public.threads t on t.client_id=m.client_id
    join public.mailboxes b on b.id=t.mailbox_id and b.sync_enabled
    where not p_inbox_only or t.folder='inbox'
  union
  select m.group_id,m.id,t.id
    from members m join public.mailboxes b on b.client_id=m.client_id and b.sync_enabled
    join public.threads t on t.mailbox_id=b.id
    where not p_inbox_only or t.folder='inbox'
  union
  select m.group_id,m.id,t.id
    from members m join public.threads t on m.email is not null and t.participant_emails @> array[m.email]
    join public.mailboxes b on b.id=t.mailbox_id and b.sync_enabled
    where not p_inbox_only or t.folder='inbox'
$$;

create or replace function public.triage_group_threads(p_group_id uuid,p_member_id uuid default null)
returns setof public.threads language sql stable security invoker set search_path=public,pg_temp as $$
  select t.* from public.threads t
  join (select distinct thread_id from public.triage_group_matches(p_group_id,p_member_id,false)
        where p_group_id is not null) m on m.thread_id=t.id
$$;

create or replace function public.triage_group_sidebar()
returns jsonb language sql stable security invoker set search_path=public,pg_temp as $$
  with members as (select * from public.triage_group_members()),
  matches as (select * from public.triage_group_matches(null,null,true)),
  member_counts as (select member_id,count(*) as inbox_count from matches group by member_id),
  group_counts as (select group_id,count(distinct thread_id) as inbox_count from matches group by group_id)
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',g.id,'name',g.name,'inbox_count',coalesce(gc.inbox_count,0),
    'members',coalesce((select jsonb_agg(to_jsonb(m) || jsonb_build_object('inbox_count',coalesce(mc.inbox_count,0)) order by lower(m.name),m.id)
      from members m left join member_counts mc on mc.member_id=m.id where m.group_id=g.id),'[]'::jsonb)
  ) order by lower(g.name),g.id),'[]'::jsonb)
  from public.client_groups g left join group_counts gc on gc.group_id=g.id
$$;

revoke all on function public.triage_group_members(uuid,uuid) from public,anon;
revoke all on function public.triage_group_matches(uuid,uuid,boolean) from public,anon;
revoke all on function public.triage_group_threads(uuid,uuid) from public,anon;
revoke all on function public.triage_group_sidebar() from public,anon;
grant execute on function public.triage_group_members(uuid,uuid) to authenticated,service_role;
grant execute on function public.triage_group_matches(uuid,uuid,boolean) to authenticated,service_role;
grant execute on function public.triage_group_threads(uuid,uuid) to authenticated,service_role;
grant execute on function public.triage_group_sidebar() to authenticated,service_role;
