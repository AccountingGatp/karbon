-- New emails, send later, document requests with automatic reminders, and
-- monthly repeating requests. Safe to run more than once.

-- 1. Safer scheduled sending ----------------------------------------------------
-- 'sending' marks an email the timer has picked up, so it can never go out twice;
-- 'cancelled' keeps a record of emails the team called off.
alter table public.messages drop constraint if exists messages_status_check;
alter table public.messages add constraint messages_status_check
  check (status in ('sent', 'scheduled', 'sending', 'failed', 'cancelled'));
alter table public.messages
  add column if not exists last_error text,
  add column if not exists sending_at timestamptz,
  add column if not exists request_id uuid;   -- set on a document request's first email
create index if not exists messages_due_idx on public.messages (sent_at) where status = 'scheduled';

-- 2. Repeating requests (monthly) --------------------------------------------------
create table if not exists public.request_series (
  id            uuid primary key default gen_random_uuid(),
  name          text not null,
  client_id     uuid references public.clients(id) on delete cascade,        -- one client ...
  group_id      uuid references public.client_groups(id) on delete cascade,  -- ... or every client in a group
  mailbox_id    uuid references public.mailboxes(id) on delete set null,     -- sent from
  to_emails     text[] not null default '{}',   -- only for one client; groups use each client's email
  cc_emails     text[] not null default '{}',
  subject       text not null,
  message       text not null,
  items         text[] not null default '{}',
  day_of_month  int  not null default 1 check (day_of_month between 1 and 28),
  send_time     text not null default '10:00' check (send_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  due_days      int  not null default 7 check (due_days between 0 and 60),
  reminder_mode text not null default 'gentle' check (reminder_mode in ('off', 'gentle', 'urgent', 'custom')),
  reminder_every int check (reminder_every between 1 and 30),
  max_reminders int  not null default 5 check (max_reminders between 0 and 10),
  stop_on_reply boolean not null default true,
  follow_up     uuid references public.profiles(id) on delete set null,
  active        boolean not null default true,
  next_run_at   timestamptz,
  last_run_at   timestamptz,
  last_result   text,
  created_by    uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at    timestamptz not null default now(),
  check ((client_id is null) <> (group_id is null))
);

-- 3. Document requests ---------------------------------------------------------------
create table if not exists public.client_requests (
  id             uuid primary key default gen_random_uuid(),
  client_id      uuid references public.clients(id) on delete set null,
  thread_id      uuid references public.threads(id) on delete set null,     -- the email conversation
  series_id      uuid references public.request_series(id) on delete set null,
  mailbox_id     uuid references public.mailboxes(id) on delete set null,   -- sent from
  to_emails      text[] not null,
  cc_emails      text[] not null default '{}',
  subject        text not null,
  message        text not null,
  due_date       date,
  reminder_mode  text not null default 'gentle' check (reminder_mode in ('off', 'gentle', 'urgent', 'custom')),
  reminder_every int check (reminder_every between 1 and 30),
  reminder_note  text,
  max_reminders  int  not null default 5 check (max_reminders between 0 and 10),
  reminders_sent int  not null default 0,
  next_reminder_at timestamptz,
  send_at        timestamptz not null default now(),
  sent_at        timestamptz,
  last_sent_at   timestamptz,
  status         text not null default 'scheduled'
                 check (status in ('scheduled', 'waiting', 'replied', 'complete', 'no_response', 'cancelled', 'failed')),
  stop_on_reply  boolean not null default true,
  replied_at     timestamptz,
  follow_up      uuid references public.profiles(id) on delete set null,
  last_error     text,
  failures       int  not null default 0,
  created_by     uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
alter table public.client_requests add column if not exists failures int not null default 0;
create index if not exists client_requests_status_idx on public.client_requests (status, next_reminder_at);
create index if not exists client_requests_thread_idx on public.client_requests (thread_id);
create index if not exists client_requests_client_idx on public.client_requests (client_id, created_at desc);

create table if not exists public.client_request_items (
  id         uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.client_requests(id) on delete cascade,
  position   int  not null default 0,
  title      text not null check (length(trim(title)) > 0),
  done       boolean not null default false,
  done_at    timestamptz,
  done_by    uuid references public.profiles(id) on delete set null
);
create index if not exists client_request_items_req_idx on public.client_request_items (request_id, position);

do $$ begin
  alter table public.messages add constraint messages_request_fk
    foreign key (request_id) references public.client_requests(id) on delete set null;
exception when duplicate_object then null; end $$;

-- updated_at, and "who ticked it" stamped by the database
create or replace function public.touch_request() returns trigger
language plpgsql security invoker set search_path = public, pg_temp as $$
begin new.updated_at := now(); return new; end $$;
drop trigger if exists touch_request on public.client_requests;
create trigger touch_request before update on public.client_requests for each row execute function public.touch_request();

create or replace function public.stamp_request_item() returns trigger
language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  if new.done and not coalesce(old.done, false) then new.done_at := now(); new.done_by := auth.uid();
  elsif not new.done then new.done_at := null; new.done_by := null; end if;
  return new;
end $$;
drop trigger if exists stamp_request_item on public.client_request_items;
create trigger stamp_request_item before insert or update on public.client_request_items for each row execute function public.stamp_request_item();

-- 4. Access: every team member can see and manage requests --------------------------
alter table public.request_series       enable row level security;
alter table public.client_requests      enable row level security;
alter table public.client_request_items enable row level security;
do $$
declare t text;
begin
  foreach t in array array['request_series', 'client_requests', 'client_request_items'] loop
    execute format('drop policy if exists "members full access" on public.%I', t);
    execute format('create policy "members full access" on public.%I for all using (public.is_member()) with check (public.is_member())', t);
  end loop;
end $$;
grant select, insert, update, delete on public.request_series, public.client_requests, public.client_request_items to authenticated;

-- Live updates on the Requests page
do $$ begin
  alter publication supabase_realtime add table public.client_requests, public.client_request_items;
exception when duplicate_object then null; when undefined_object then null; end $$;

-- 5. Sidebar count: requests waiting on clients ---------------------------------------
create or replace function public.request_counts() returns json
language sql stable security invoker set search_path = public, pg_temp as $$
  select json_build_object(
    'waiting',     (select count(*) from public.client_requests where status = 'waiting'),
    'replied',     (select count(*) from public.client_requests where status = 'replied'),
    'no_response', (select count(*) from public.client_requests where status = 'no_response'),
    'scheduled',   (select count(*) from public.client_requests where status = 'scheduled'),
    'failed',      (select count(*) from public.messages where status = 'failed')
                 + (select count(*) from public.client_requests where status = 'failed')
  )
$$;
grant execute on function public.request_counts() to authenticated, service_role;

select true as scheduled_requests_done;
