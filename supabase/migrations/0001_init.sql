-- Kaarbon: email-first practice management
-- Run this once in Supabase: SQL Editor → New query → paste → Run.


-- Settings (only the server can read these)
create table public.app_settings (
  key   text primary key,
  value text not null
);

-- Team members. A row is created automatically when someone signs in with Google
-- and their email belongs to the allowed domain. The first person becomes admin.
create table public.profiles (
  id         uuid primary key references auth.users(id) on delete cascade,
  email      text not null unique,
  full_name  text,
  role       text not null default 'associate' check (role in ('admin','partner','manager','associate')),
  created_at timestamptz not null default now()
);

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare dom text;
begin
  select value into dom from public.app_settings where key = 'allowed_domain';
  if dom is not null and lower(split_part(new.email, '@', 2)) = lower(dom) then
    insert into public.profiles (id, email, full_name, role)
    values (
      new.id, lower(new.email),
      coalesce(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'name', new.email),
      case when not exists (select 1 from public.profiles) then 'admin' else 'associate' end
    )
    on conflict (id) do nothing;
  end if;
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.is_member() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid())
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role in ('admin','partner'))
$$;

-- Clients (organizations or individuals) and the people at them
create table public.clients (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  kind       text not null default 'Private company',
  gstin      text,
  email      text,
  phone      text,
  created_at timestamptz not null default now()
);

create table public.contacts (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  email      text,
  phone      text,
  client_id  uuid references public.clients(id) on delete set null,
  created_at timestamptz not null default now()
);
create index contacts_email_idx on public.contacts (lower(email));
create index clients_email_idx on public.clients (lower(email));

-- Connected Gmail mailboxes. Tokens live in a separate table nobody but the server can read.
create table public.mailboxes (
  id             uuid primary key default gen_random_uuid(),
  email          text not null unique,
  display_name   text,
  history_id     text,
  last_synced_at timestamptz,
  last_error     text,
  connected_by   uuid references public.profiles(id) on delete set null,
  created_at     timestamptz not null default now()
);

create table public.mailbox_tokens (
  mailbox_id    uuid primary key references public.mailboxes(id) on delete cascade,
  refresh_token text not null,
  updated_at    timestamptz not null default now()
);

-- Work items (jobs) with checklists
create table public.work_items (
  id         uuid primary key default gen_random_uuid(),
  title      text not null,
  client_id  uuid references public.clients(id) on delete set null,
  template   text,
  status     text not null default 'planned' check (status in ('planned','progress','waiting','review','done')),
  assignee   uuid references public.profiles(id) on delete set null,
  due_date   date,
  recurrence text not null default 'None',
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

create table public.work_tasks (
  id       uuid primary key default gen_random_uuid(),
  work_id  uuid not null references public.work_items(id) on delete cascade,
  title    text not null,
  done     boolean not null default false,
  position int not null default 0
);

-- Email conversations (one per Gmail thread) and their messages
create table public.threads (
  id              uuid primary key default gen_random_uuid(),
  mailbox_id      uuid not null references public.mailboxes(id) on delete cascade,
  gmail_thread_id text not null,
  subject         text,
  client_id       uuid references public.clients(id) on delete set null,
  work_id         uuid references public.work_items(id) on delete set null,
  folder          text not null default 'inbox' check (folder in ('inbox','later','low','scheduled','cleared')),
  unread          boolean not null default true,
  labels          text[] not null default '{}',
  assignee        uuid references public.profiles(id) on delete set null,
  snooze_until    timestamptz,
  pinned          boolean not null default false,
  my_week         date,
  notify          text not null default 'all',
  draft           text not null default '',
  last_message_at timestamptz,
  snippet         text,
  participants    text[] not null default '{}',
  has_attachments boolean not null default false,
  has_outbound    boolean not null default false,
  message_count   int not null default 0,
  created_at      timestamptz not null default now(),
  unique (mailbox_id, gmail_thread_id)
);
create index threads_folder_idx on public.threads (folder, last_message_at desc);
create index threads_client_idx on public.threads (client_id);

create table public.messages (
  id               uuid primary key default gen_random_uuid(),
  thread_id        uuid not null references public.threads(id) on delete cascade,
  gmail_message_id text unique,
  from_name        text,
  from_email       text,
  to_emails        text[] not null default '{}',
  cc_emails        text[] not null default '{}',
  sent_at          timestamptz not null default now(),
  body_text        text,
  body_html        text,
  snippet          text,
  rfc_message_id   text,
  is_outbound      boolean not null default false,
  status           text not null default 'sent' check (status in ('sent','scheduled','failed')),
  mode             text,
  attachments      jsonb not null default '[]',
  created_by       uuid references public.profiles(id) on delete set null
);
create index messages_thread_idx on public.messages (thread_id, sent_at);
create index messages_scheduled_idx on public.messages (status, sent_at) where status = 'scheduled';

create table public.thread_comments (
  id         uuid primary key default gen_random_uuid(),
  thread_id  uuid not null references public.threads(id) on delete cascade,
  author     uuid references public.profiles(id) on delete set null,
  body       text not null,
  created_at timestamptz not null default now()
);

create table public.activity (
  id         uuid primary key default gen_random_uuid(),
  client_id  uuid references public.clients(id) on delete cascade,
  thread_id  uuid references public.threads(id) on delete set null,
  work_id    uuid references public.work_items(id) on delete set null,
  actor      uuid references public.profiles(id) on delete set null,
  text       text not null,
  created_at timestamptz not null default now()
);

-- Sidebar counts
create or replace function public.folder_counts() returns json
language sql stable security invoker as $$
  select json_build_object(
    'inbox',     (select count(*) from public.threads where folder = 'inbox'),
    'unread',    (select count(*) from public.threads where folder = 'inbox' and unread),
    'later',     (select count(*) from public.threads where folder = 'later'),
    'scheduled', (select count(*) from public.threads where folder = 'scheduled'),
    'drafts',    (select count(*) from public.threads where draft <> '')
  )
$$;

-- Row level security: only signed-in team members can see or change firm data.
alter table public.app_settings    enable row level security;
alter table public.profiles        enable row level security;
alter table public.clients         enable row level security;
alter table public.contacts        enable row level security;
alter table public.mailboxes       enable row level security;
alter table public.mailbox_tokens  enable row level security;
alter table public.work_items      enable row level security;
alter table public.work_tasks      enable row level security;
alter table public.threads         enable row level security;
alter table public.messages        enable row level security;
alter table public.thread_comments enable row level security;
alter table public.activity        enable row level security;

create policy "members read profiles" on public.profiles for select using (public.is_member());
create policy "admins update profiles" on public.profiles for update using (public.is_admin()) with check (public.is_admin());

do $$
declare t text;
begin
  foreach t in array array['clients','contacts','work_items','work_tasks','threads','messages','thread_comments','activity'] loop
    execute format('create policy "members full access" on public.%I for all using (public.is_member()) with check (public.is_member())', t);
  end loop;
end $$;

create policy "members read mailboxes" on public.mailboxes for select using (public.is_member());
create policy "admins update mailboxes" on public.mailboxes for update using (public.is_admin()) with check (public.is_admin());
-- app_settings and mailbox_tokens: no policies on purpose (server only).

-- Live updates in the inbox
alter publication supabase_realtime add table public.threads, public.messages, public.thread_comments;
