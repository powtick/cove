-- The all-device update rounds (docs/architecture/tables.md §3.6). Part of the current full schema, like
-- every file in this directory: `create` statements only.

-- One round of "update everything": only one round may run at a time.
create table updates (
  id text primary key,
  version text not null,
  state text not null check (state in ('running', 'done', 'failed')),
  started_at timestamptz not null,
  finished_at timestamptz,
  created_at timestamptz not null,
  updated_at timestamptz not null
);

create unique index updates_running_key on updates (state) where state = 'running';

create index updates_started on updates (started_at desc);

-- Each hub or node target inside an update round. The hub's own device can have both a `hub` row and a `node` row.
create table update_targets (
  update_id text not null references updates (id) on delete cascade,
  device_id text not null references devices (id) on delete restrict,
  role text not null check (role in ('hub', 'node')),
  state text not null check (state in ('pending', 'updating', 'done', 'failed')),
  error_name text,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  primary key (update_id, device_id, role)
);

create index update_targets_device on update_targets (device_id);
