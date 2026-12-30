-- Read-only Workflow integration. Never delete local client data, SOPs, history or linked mail.
alter table public.clients add column if not exists workflow_project_id text unique;
alter table public.clients add column if not exists workflow_project_name text;
alter table public.clients add column if not exists work_project_hidden boolean not null default false;
alter table public.work_items add column if not exists workflow_master_id text unique;
alter table public.work_items add column if not exists workflow_archived boolean not null default false;
alter table public.work_items add column if not exists workflow_frequency text;
alter table public.work_items add column if not exists workflow_hours text;

create or replace function public.workflow_name_key(value text) returns text
language sql immutable strict set search_path = '' as $$
  select regexp_replace(lower(value), '[^a-z0-9]', '', 'g')
$$;

create or replace function public.sync_workflow_master(snapshot jsonb) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  p jsonb; t jsonb; cid uuid; wid uuid; n integer; projects_count integer := 0; tasks_count integer := 0;
  ids text[] := '{}'; project_ids text[] := '{}'; candidates uuid[];
  pkey text; taskkey text;
begin
  perform pg_advisory_xact_lock(267143019);
  if snapshot->>'version' is distinct from '1' or snapshot->>'complete' is distinct from 'true'
     or jsonb_typeof(snapshot->'projects') is distinct from 'array' then
    raise exception 'Invalid master snapshot';
  end if;
  for p in select value from jsonb_array_elements(snapshot->'projects') loop
    if coalesce(p->>'id','') !~ '^[0-9a-f]{24}$' or coalesce(p->>'name','') = ''
       or jsonb_typeof(p->'tasks') is distinct from 'array' or jsonb_array_length(p->'tasks') = 0
       or p->>'id' = any(project_ids) then raise exception 'Invalid project'; end if;
    project_ids := array_append(project_ids,p->>'id');
    pkey := public.workflow_name_key(p->>'name');
    -- Explicit alias for the existing Eldersburg board card (including the legacy spelling).
    if pkey in ('eldersberg','eldersburg','eldersburgarthritis','eldersbergarthritis','eldersburgarthritisllc','eldersbergarthritisllc') then
      pkey := 'eldersburgarthritisllc';
    end if;
    if pkey in ('solislabs','') then continue; end if;
    cid := null;
    select id into cid from public.clients where workflow_project_id = p->>'id';
    if cid is null then
      select array_agg(id) into candidates from public.clients where workflow_project_id is null
        and (public.workflow_name_key(name) = pkey or
          regexp_replace(public.workflow_name_key(name),'(llc|pllc|inc|ltd)$','') =
          regexp_replace(pkey,'(llc|pllc|inc|ltd)$',''));
      if coalesce(cardinality(candidates),0) > 1 then raise exception 'Ambiguous client mapping for %',p->>'name'; end if;
      cid := candidates[1];
      if cid is null then
        insert into public.clients(name,workflow_project_id) values(p->>'name',p->>'id') returning id into cid;
      else
        update public.clients set workflow_project_id=p->>'id' where id=cid;
      end if;
    end if;
    update public.clients set workflow_project_name=p->>'name' where id=cid and workflow_project_name is distinct from p->>'name';
    projects_count := projects_count+1;
    for t in select value from jsonb_array_elements(p->'tasks') loop
      if coalesce(t->>'id','') !~ '^[0-9a-f]{24}$' or coalesce(t->>'title','')='' or t->>'id'=any(ids) then
        raise exception 'Invalid task';
      end if;
      if lower(regexp_replace(t->>'title','[^a-zA-Z0-9]+',' ','g')) ~ '^(other tasks?|other$|others$|client specific|miscellaneous tasks?)( |$)' then continue; end if;
      ids:=array_append(ids,t->>'id');
      wid:=null;
      select id into wid from public.work_items where workflow_master_id=t->>'id';
      if wid is null then
        taskkey:=public.workflow_name_key(t->>'title');
        select array_agg(id) into candidates from public.work_items where client_id=cid and workflow_master_id is null and
          public.workflow_name_key(regexp_replace(title,' — (Daily|Weekly|Monthly|Quarterly|Yearly|As needed)( · .*)?$','','i'))=taskkey;
        if coalesce(cardinality(candidates),0)>1 then raise exception 'Ambiguous existing task for %',t->>'title'; end if;
        wid:=candidates[1];
      end if;
      if wid is null then
        insert into public.work_items(client_id,title,workflow_master_id,workflow_frequency,workflow_hours)
        values(cid,t->>'title',t->>'id',t->>'frequency',t->>'hours');
      else
        update public.work_items set title=t->>'title', workflow_master_id=t->>'id',
          workflow_frequency=t->>'frequency', workflow_hours=t->>'hours', workflow_archived=false, client_id=cid
          where id=wid and (title,workflow_master_id,workflow_frequency,workflow_hours,workflow_archived,client_id)
          is distinct from (t->>'title',t->>'id',t->>'frequency',t->>'hours',false,cid);
      end if;
      tasks_count:=tasks_count+1;
    end loop;
  end loop;
  -- A failed or partial HTTP request never calls this transaction. Empty unexpected snapshots fail closed.
  if tasks_count=0 and exists(select 1 from public.work_items where workflow_master_id is not null and not workflow_archived) then
    raise exception 'Refusing unexpected empty snapshot';
  end if;
  update public.work_items set workflow_archived=true
    where workflow_master_id is not null and not workflow_archived and not(workflow_master_id=any(ids));
  return jsonb_build_object('projects',projects_count,'tasks',tasks_count);
end $$;

revoke execute on function public.sync_workflow_master(jsonb) from public, anon, authenticated;
grant execute on function public.sync_workflow_master(jsonb) to service_role;
-- Remove only the requested board card: keep its contact, six checklist rows and linked mail recoverable.
update public.clients set work_project_hidden=true where public.workflow_name_key(name)='solislabs';
