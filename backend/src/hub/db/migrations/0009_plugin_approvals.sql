-- A plugin request belongs to the hub, even when a terminal outside a session made it.
alter table inbox_entries drop constraint inbox_entries_check;
alter table inbox_entries add constraint inbox_entries_subject
  check (session_id is not null or task_id is not null or interaction_kind is not distinct from 'plugin');
alter table notifications drop constraint notifications_subject;
alter table notifications add constraint notifications_subject
  check (session_id is not null or task_id is not null or interaction_kind is not distinct from 'plugin');

-- Keep the snapshot independent of the installation, so removal can be explained at decision time.
create table plugin_approvals (
  id text primary key,
  snapshot jsonb not null,
  state text not null check (state in ('pending', 'running')),
  expires_at timestamptz not null,
  created_at timestamptz not null,
  updated_at timestamptz not null
);
create index plugin_approvals_expiry on plugin_approvals (expires_at) where state = 'pending';
