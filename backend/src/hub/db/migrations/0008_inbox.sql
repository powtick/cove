-- The inbox: what waits for the person, one row each (docs/architecture/inbox.md). Add only.

-- Whether a run that went well is told. One that failed always is.
alter table tasks add column report boolean not null default true;

create table inbox_entries (
  id text primary key,
  -- One matter, one entry: what comes again finds it.
  key text not null unique,
  kind text not null check (kind in ('pending', 'error', 'done')),
  session_id text references sessions (id) on delete cascade,
  task_id text references tasks (id) on delete cascade,
  request_id text not null,
  occurrence text not null,
  revision bigint not null,
  interaction_kind text,
  -- The agent stands still until it is answered.
  waits boolean not null,
  background jsonb,
  reason text,
  preview text,
  state text not null check (state in ('open', 'later', 'done', 'gone')),
  version integer not null default 1,
  event_at timestamptz not null,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  check (session_id is not null or task_id is not null)
);

create index inbox_entries_listed on inbox_entries (event_at desc, id desc) where state in ('open', 'later');

create index inbox_entries_session on inbox_entries (session_id) where session_id is not null;

create index inbox_entries_task on inbox_entries (task_id) where task_id is not null;

create index inbox_entries_cleanup on inbox_entries (updated_at) where state in ('done', 'gone');

-- How far the inbox has read a session. Null: it has not begun with it, so what is there already is history.
alter table sessions add column inbox_epoch bigint, add column inbox_seq bigint, add column inbox_since timestamptz;

alter table sessions alter column inbox_epoch set default 0, alter column inbox_seq set default 0;
