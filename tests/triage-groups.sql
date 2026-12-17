-- LOCAL synthetic database regression test; all changes are rolled back.
begin;
select set_config('request.jwt.claims',json_build_object('sub',id,'role','authenticated')::text,true)
from public.profiles where role='admin' limit 1;
insert into public.mailboxes(email,display_name,sync_enabled) values
 ('group-test-enabled@example.invalid','Group test enabled',true),
 ('group-test-disabled@example.invalid','Group test disabled',false);
set local role authenticated;
do $$
declare
  gid uuid; other_gid uuid; org uuid; p1 uuid; p2 uuid; m1 uuid; m2 uuid;
  enabled_box uuid; disabled_box uuid; t1 uuid; t2 uuid; t3 uuid; t4 uuid; t5 uuid; t6 uuid;
  msg2 uuid; summary jsonb;
begin
  if not public.is_member() then raise exception 'Test requires authenticated team role'; end if;
  select id into enabled_box from mailboxes where email='group-test-enabled@example.invalid';
  select id into disabled_box from mailboxes where email='group-test-disabled@example.invalid';
  insert into clients(name) values('Temporary group test organization') returning id into org;
  insert into contacts(name,email) values('Temporary test person 1','Person1@Example.Invalid') returning id into p1;
  insert into contacts(name,email,client_id) values('Temporary test person 2','person2@example.invalid',org) returning id into p2;
  insert into client_groups(name) values('Temporary person-group regression test') returning id into gid;
  insert into client_groups(name) values('Temporary unrelated group') returning id into other_gid;
  insert into client_group_members(group_id,contact_id) values(gid,p1) returning id into m1;
  insert into client_group_members(group_id,contact_id) values(gid,p2) returning id into m2;
  insert into threads(mailbox_id,gmail_thread_id,subject) values(enabled_box,'group-test-1','Test sender and recipient') returning id into t1;
  insert into threads(mailbox_id,gmail_thread_id,subject) values(enabled_box,'group-test-2','Test cc recipient') returning id into t2;
  insert into threads(mailbox_id,gmail_thread_id,client_id,subject) values(enabled_box,'group-test-3',org,'Test parent org only') returning id into t3;
  insert into threads(mailbox_id,gmail_thread_id,subject) values(enabled_box,'group-test-4','Test unrelated address') returning id into t4;
  insert into threads(mailbox_id,gmail_thread_id,subject) values(disabled_box,'group-test-5','Test disabled mailbox') returning id into t5;
  insert into threads(mailbox_id,gmail_thread_id,subject,folder) values(enabled_box,'group-test-6','Test cleared folder','cleared') returning id into t6;
  insert into messages(thread_id,from_email,to_emails) values(t1,' PERSON1@EXAMPLE.INVALID ',array['Person2@Example.Invalid']);
  insert into messages(thread_id,from_email,cc_emails,is_outbound) values(t2,'sender@example.invalid',array['PERSON2@EXAMPLE.INVALID'],true) returning id into msg2;
  insert into messages(thread_id,from_email) values(t3,'not-a-member@example.invalid'),(t4,'person1+other@example.invalid'),(t5,'person1@example.invalid'),(t6,'person1@example.invalid');
  if not (select participant_emails @> array['person1@example.invalid','person2@example.invalid'] from threads where id=t1) then raise exception 'normalized participant trigger failed'; end if;
  if (select count(*) from triage_group_members(gid,null))<>2 then raise exception 'actual people missing'; end if;
  if (select count(*) from triage_group_threads(gid,null))<>3 then raise exception 'expected two inbox threads and one cleared, no parent or disabled mail'; end if;
  if (select count(*) from triage_group_threads(gid,m1))<>2 then raise exception 'person 1 thread scope'; end if;
  if (select count(*) from triage_group_threads(gid,m2))<>2 then raise exception 'person 2 recipient scope'; end if;
  if exists(select 1 from triage_group_threads(other_gid,m1)) then raise exception 'member from other group leaked'; end if;
  select value into summary from jsonb_array_elements(triage_group_sidebar()) where value->>'id'=gid::text;
  if (summary->>'inbox_count')::int<>2 then raise exception 'group count not deduplicated'; end if;
  if (select (value->>'inbox_count')::int from jsonb_array_elements(summary->'members') where value->>'id'=m2::text)<>2 then raise exception 'member count mismatch'; end if;
  insert into client_group_members(group_id,client_id) values(gid,org);
  if not exists(select 1 from triage_group_threads(gid,null) where id=t3) then raise exception 'explicit organization must retain previous matching'; end if;
  update messages set cc_emails='{}' where id=msg2;
  if exists(select 1 from triage_group_threads(gid,m2) where id=t2) then raise exception 'recipient update not reflected'; end if;
  delete from messages where thread_id=t1;
  if exists(select 1 from triage_group_threads(gid,m1) where id=t1) then raise exception 'deleted participant not removed'; end if;
  if has_function_privilege('anon','public.triage_group_sidebar()','execute') then raise exception 'anon grant'; end if;
  if has_function_privilege('anon','public.triage_group_threads(uuid,uuid)','execute') then raise exception 'anon group threads grant'; end if;
end $$;
-- A signed-in non-team user is still denied via the existing RLS.
select set_config('request.jwt.claims','{"sub":"00000000-0000-4000-8000-000000009999","role":"authenticated"}',true);
do $$ begin
 if public.triage_group_sidebar() <> '[]'::jsonb then raise exception 'non-member can read group records'; end if;
 if exists(select 1 from public.triage_group_threads(null,null)) then raise exception 'null group can read mail'; end if;
end $$;
rollback;
