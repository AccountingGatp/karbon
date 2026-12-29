-- Non-destructive project grouping and task SOPs. Existing work IDs, links and history remain unchanged.
alter table public.clients add column if not exists project_status text
  check (project_status in ('planned','progress','waiting','review','done'));
alter table public.work_items add column if not exists sop text not null default '';
alter table public.work_tasks add column if not exists sop text not null default '';
