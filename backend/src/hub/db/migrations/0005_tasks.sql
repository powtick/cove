-- Scheduled tasks and their runs (docs/architecture/tables.md §3.4). Additive: the previous release still runs on it.

create table tasks (
  id text primary key,
  name text not null,
  triggers jsonb not null,
  action jsonb not null,
  max_running int not null check (max_running between 1 and 10),
  paused_reason text check (paused_reason in ('user', 'once_done', 'restored')),
  next_at timestamptz,
  failure_seen_at timestamptz,
  created_by jsonb not null,
  updated_by jsonb not null,
  version int not null,
  created_at timestamptz not null,
  updated_at timestamptz not null
);

create table task_runs (
  id text primary key,
  task_id text not null references tasks (id) on delete cascade,
  planned_at timestamptz not null,
  trigger text not null check (trigger in ('schedule', 'manual')),
  state text not null check (state in ('queued', 'running', 'ok', 'failed', 'stopped', 'skipped')),
  reason text,
  session_id text references sessions (id) on delete set null,
  turn_id text,
  summary text,
  exit_code int,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null,
  updated_at timestamptz not null
);

-- One due time never runs twice.
create unique index task_runs_planned on task_runs (task_id, planned_at) where trigger = 'schedule';

create index task_runs_task on task_runs (task_id, created_at desc, id desc);

create index task_runs_open on task_runs (task_id, created_at, id) where state in ('queued', 'running');

create index task_runs_session on task_runs (session_id) where session_id is not null;

-- An attachment stays while a task uses it.
alter table file_uses add column task_id text references tasks (id) on delete cascade;

-- The domain's logo is kept by one row of its own, which belongs to neither.
alter table file_uses add constraint file_uses_owner check (num_nonnulls(session_id, task_id) = 1 or id = 'domain_logo');

create unique index file_uses_task_key on file_uses (ref, task_id) where task_id is not null;

create index file_uses_task on file_uses (task_id) where task_id is not null;

alter table domain_settings drop constraint domain_settings_key_check;

alter table domain_settings add constraint domain_settings_key_check check (key in ('name', 'backup', 'connection', 'recovery', 'automations'));

insert into domain_settings (key, value, version, created_at, updated_at)
  select 'automations', '{"paused": false}', 1, created_at, updated_at from domain_settings where key = 'name';

-- A run without a session (its device was offline) is still told about.
alter table notifications alter column session_id drop not null;

alter table notifications add column task_id text references tasks (id) on delete cascade;

alter table notifications add column reason text;

alter table notifications add constraint notifications_subject check (num_nonnulls(session_id, task_id) >= 1);

create index notifications_task on notifications (task_id, state, event_at) where task_id is not null;

alter table notification_receipts alter column session_id drop not null;
