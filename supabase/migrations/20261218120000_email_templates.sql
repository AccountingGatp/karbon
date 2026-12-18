-- Saved templates for new emails and document requests, shared by the whole team.
-- Safe to run more than once. Run after 20261218100000_scheduled_requests.sql.

create table if not exists public.email_templates (
  id          uuid primary key default gen_random_uuid(),
  kind        text not null default 'request' check (kind in ('email', 'request')),
  name        text not null check (length(trim(name)) between 1 and 120),
  subject     text not null default '',
  message     text not null default '',
  items       text[] not null default '{}',
  created_by  uuid references public.profiles(id) on delete set null default auth.uid(),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create unique index if not exists email_templates_name_unique on public.email_templates (kind, lower(trim(name)));

alter table public.email_templates enable row level security;
drop policy if exists "members full access" on public.email_templates;
create policy "members full access" on public.email_templates for all using (public.is_member()) with check (public.is_member());
grant select, insert, update, delete on public.email_templates to authenticated;

create or replace function public.touch_email_template() returns trigger
language plpgsql security invoker set search_path = public, pg_temp as $$
begin new.updated_at := now(); return new; end $$;
drop trigger if exists touch_email_template on public.email_templates;
create trigger touch_email_template before update on public.email_templates for each row execute function public.touch_email_template();

select true as email_templates_done;
