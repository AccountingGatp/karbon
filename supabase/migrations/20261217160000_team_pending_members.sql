-- Register a team member ahead of their first Google sign-in.
-- A pending registration is not an authentication account or permission grant.
create table if not exists public.team_pending_members (
  email text primary key check (email = lower(btrim(email)) and email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'),
  full_name text not null check (length(btrim(full_name)) between 1 and 200),
  created_by uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.team_pending_members enable row level security;
revoke all on public.team_pending_members from public,anon;
grant select,insert,delete on public.team_pending_members to authenticated,service_role;
drop policy if exists "Members read pending teammates" on public.team_pending_members;
create policy "Members read pending teammates" on public.team_pending_members for select to authenticated using ((select public.is_member()));
drop policy if exists "Admins register company teammates" on public.team_pending_members;
create policy "Admins register company teammates" on public.team_pending_members for insert to authenticated with check (
  (select public.is_admin())
  and created_by = (select auth.uid())
  and split_part(email,'@',2) = (select split_part(lower(p.email),'@',2) from public.profiles p where p.id=(select auth.uid()))
);
drop policy if exists "Admins remove pending teammates" on public.team_pending_members;
create policy "Admins remove pending teammates" on public.team_pending_members for delete to authenticated using ((select public.is_admin()));
