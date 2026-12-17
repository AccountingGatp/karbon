-- Additive contact directory, saved segments and client groups.
-- Existing client/contact IDs, work, messages and security policies are retained.
alter table public.clients
  add column if not exists contact_type text,
  add column if not exists owner_email text,
  add column if not exists manager_email text;
alter table public.contacts
  add column if not exists contact_type text,
  add column if not exists owner_email text,
  add column if not exists manager_email text;

create table if not exists public.client_groups (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 200),
  description text not null default '',
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create unique index if not exists client_groups_name_unique on public.client_groups(lower(trim(name)));

create table if not exists public.client_group_members (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.client_groups(id) on delete cascade,
  client_id uuid references public.clients(id) on delete cascade,
  contact_id uuid references public.contacts(id) on delete cascade,
  created_at timestamptz not null default now(),
  check (num_nonnulls(client_id,contact_id)=1),
  unique(group_id,client_id),
  unique(group_id,contact_id)
);
create index if not exists client_group_members_client_idx on public.client_group_members(client_id) where client_id is not null;
create index if not exists client_group_members_contact_idx on public.client_group_members(contact_id) where contact_id is not null;

create table if not exists public.contact_segments (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 200),
  scope text not null default 'all' check (scope in ('all','people','orgs')),
  contact_type text,
  search_text text not null default '',
  mine boolean not null default false,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create unique index if not exists contact_segments_name_unique on public.contact_segments(lower(trim(name)));

alter table public.client_groups enable row level security;
alter table public.client_group_members enable row level security;
alter table public.contact_segments enable row level security;
-- Same shared-team access model as the existing contacts and clients tables.
create policy "Team manages client groups" on public.client_groups for all to authenticated
  using ((select public.is_member())) with check ((select public.is_member()));
create policy "Team manages client group members" on public.client_group_members for all to authenticated
  using ((select public.is_member())) with check ((select public.is_member()));
create policy "Team manages contact segments" on public.contact_segments for all to authenticated
  using ((select public.is_member())) with check ((select public.is_member()));
revoke all on public.client_groups,public.client_group_members,public.contact_segments from anon,public;
grant select,insert,update,delete on public.client_groups,public.client_group_members,public.contact_segments to authenticated,service_role;

-- SECURITY INVOKER: selection remains subject to the existing team RLS rules.
create or replace function public.contact_directory(
  p_scope text default 'all', p_query text default '', p_contact_type text default null,
  p_group_id uuid default null, p_mine boolean default false, p_page integer default 1,
  p_page_size integer default 50, p_sort text default 'name', p_desc boolean default false,
  p_base_query text default ''
) returns jsonb language sql stable security invoker set search_path=public,pg_temp as $$
with directory as (
  select 'client'::text as record_type,c.id,c.id as client_id,
    case when c.kind='Individual' then 'people' else 'orgs' end as scope,
    c.name,c.email,c.phone,c.kind,null::text as organization,
    c.contact_type,c.owner_email,c.manager_email
  from public.clients c
  union all
  select 'contact'::text,p.id,p.client_id,'people',p.name,p.email,p.phone,'Person',c.name,
    p.contact_type,p.owner_email,p.manager_email
  from public.contacts p left join public.clients c on c.id=p.client_id
), filtered as (
  select d.* from directory d
  where (p_scope='all' or d.scope=p_scope)
    and (p_contact_type is null or coalesce(nullif(trim(d.contact_type),''),'__unclassified__')=p_contact_type)
    and (not coalesce(p_mine,false) or (
      nullif(lower(auth.jwt()->>'email'),'') is not null and
      lower(auth.jwt()->>'email') in (lower(d.owner_email),lower(d.manager_email))
    ))
    and (p_group_id is null or exists (
      select 1 from public.client_group_members m where m.group_id=p_group_id
        and ((d.record_type='client' and m.client_id=d.id) or (d.record_type='contact' and m.contact_id=d.id))
    ))
    and strpos(lower(concat_ws(' ',d.name,d.email,d.phone,d.kind,d.organization,d.contact_type,d.owner_email,d.manager_email)), lower(trim(coalesce(p_query,''))))>0
    and strpos(lower(concat_ws(' ',d.name,d.email,d.phone,d.kind,d.organization,d.contact_type,d.owner_email,d.manager_email)), lower(trim(coalesce(p_base_query,''))))>0
), totals as (
  select count(*)::integer as total, case when p_page_size in (25,50,100) then p_page_size else 50 end as page_size
  from filtered
), bounds as (
  select total,page_size, greatest(1,least(coalesce(p_page,1),greatest(1,ceil(total::numeric/page_size)::integer))) as page
  from totals
), ordered as (
  select f.*, row_number() over (order by
    case when p_sort='email' and not p_desc then lower(f.email) end asc nulls last,
    case when p_sort='email' and p_desc then lower(f.email) end desc nulls last,
    case when p_sort='phone' and not p_desc then lower(f.phone) end asc nulls last,
    case when p_sort='phone' and p_desc then lower(f.phone) end desc nulls last,
    case when p_sort='category' and not p_desc then lower(f.contact_type) end asc nulls last,
    case when p_sort='category' and p_desc then lower(f.contact_type) end desc nulls last,
    case when (p_sort='name' or p_sort not in ('email','phone','category')) and p_desc then lower(f.name) end desc,
    lower(f.name) asc,f.record_type,f.id) as row_order
  from filtered f
), paged as (
  select * from ordered order by row_order
  limit (select page_size from bounds) offset (select (page-1)*page_size from bounds)
), result_rows as (
  select paged.row_order, (to_jsonb(paged)-'row_order') || jsonb_build_object(
    'planned',case when paged.record_type='client' then w.planned else null end,
    'in_progress',case when paged.record_type='client' then w.in_progress else null end,
    'waiting',case when paged.record_type='client' then w.waiting else null end,
    'review',case when paged.record_type='client' then w.review else null end
  ) as item
  from paged
  left join lateral (
    select count(*) filter (where status='planned') as planned,
      count(*) filter (where status='progress') as in_progress,
      count(*) filter (where status='waiting') as waiting,
      count(*) filter (where status='review') as review
    from public.work_items w where paged.record_type='client' and w.client_id=paged.id
  ) w on true
)
select jsonb_build_object('total',b.total,'page',b.page,'pageSize',b.page_size,
 'rows',coalesce((select jsonb_agg(r.item order by r.row_order) from result_rows r),'[]'::jsonb))
from bounds b
$$;

create or replace function public.contact_directory_facets()
returns jsonb language sql stable security invoker set search_path=public,pg_temp as $$
with d as (
  select case when kind='Individual' then 'people' else 'orgs' end as scope,contact_type,owner_email,manager_email from public.clients
  union all select 'people',contact_type,owner_email,manager_email from public.contacts
), categories as (
  select coalesce(nullif(trim(contact_type),''),'__unclassified__') as category,count(*)::integer as count
  from d group by 1
)
select jsonb_build_object(
  'all',(select count(*) from d),
  'people',(select count(*) from d where scope='people'),
  'orgs',(select count(*) from d where scope='orgs'),
  'mine',(select count(*) from d where nullif(lower(auth.jwt()->>'email'),'') is not null and lower(auth.jwt()->>'email') in (lower(owner_email),lower(manager_email))),
  'categories',coalesce((select jsonb_agg(jsonb_build_object('category',category,'count',count) order by category) from categories),'[]'::jsonb)
)
$$;

create or replace function public.client_group_directory()
returns table(id uuid,name text,description text,member_count bigint)
language sql stable security invoker set search_path=public,pg_temp as $$
  select g.id,g.name,g.description,count(m.id)
  from public.client_groups g left join public.client_group_members m on m.group_id=g.id
  group by g.id,g.name,g.description order by lower(g.name),g.id
$$;

-- Atomic bulk selection actions; only group-membership rows are modified.
create or replace function public.add_client_group_members(p_group_id uuid,p_members jsonb)
returns integer language plpgsql security invoker set search_path=public,pg_temp as $$
declare affected integer;
begin
  if not public.is_member() then raise exception 'Not a team member' using errcode='42501'; end if;
  if jsonb_typeof(p_members) <> 'array' or jsonb_array_length(p_members)>500 then
    raise exception 'Select up to 500 contacts at a time';
  end if;
  if exists(select 1 from jsonb_to_recordset(p_members) as x(record_type text,id uuid) where x.record_type not in ('client','contact') or x.record_type is null or x.id is null) then
    raise exception 'Invalid contact selection';
  end if;
  insert into public.client_group_members(group_id,client_id,contact_id)
  select p_group_id,case when x.record_type='client' then x.id end,case when x.record_type='contact' then x.id end
  from jsonb_to_recordset(p_members) as x(record_type text,id uuid)
  on conflict do nothing;
  get diagnostics affected=row_count;
  return affected;
end $$;

create or replace function public.remove_client_group_members(p_group_id uuid,p_members jsonb)
returns integer language plpgsql security invoker set search_path=public,pg_temp as $$
declare affected integer;
begin
  if not public.is_member() then raise exception 'Not a team member' using errcode='42501'; end if;
  if jsonb_typeof(p_members) <> 'array' or jsonb_array_length(p_members)>500 then
    raise exception 'Select up to 500 contacts at a time';
  end if;
  delete from public.client_group_members m using jsonb_to_recordset(p_members) as x(record_type text,id uuid)
  where m.group_id=p_group_id and ((x.record_type='client' and x.id=m.client_id) or (x.record_type='contact' and x.id=m.contact_id));
  get diagnostics affected=row_count;
  return affected;
end $$;

revoke all on function public.contact_directory(text,text,text,uuid,boolean,integer,integer,text,boolean,text) from public,anon;
revoke all on function public.contact_directory_facets() from public,anon;
revoke all on function public.client_group_directory() from public,anon;
revoke all on function public.add_client_group_members(uuid,jsonb) from public,anon;
revoke all on function public.remove_client_group_members(uuid,jsonb) from public,anon;
grant execute on function public.contact_directory(text,text,text,uuid,boolean,integer,integer,text,boolean,text) to authenticated,service_role;
grant execute on function public.contact_directory_facets() to authenticated,service_role;
grant execute on function public.client_group_directory() to authenticated,service_role;
grant execute on function public.add_client_group_members(uuid,jsonb) to authenticated,service_role;
grant execute on function public.remove_client_group_members(uuid,jsonb) to authenticated,service_role;

create index if not exists work_items_client_status_idx on public.work_items(client_id,status);
