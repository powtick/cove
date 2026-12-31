-- Add only. Approvals of plugin tools, plugin entries in the inbox, and events as triggers and messages. One file, because
-- the release before can fall back only onto the structure one migration ahead of its own.

-- Retain the display name and installation identity for a receipt after removal.
alter table inbox_entries add column plugin_id text, add column plugin_name text;
create index inbox_entries_plugin on inbox_entries(plugin_id) where plugin_id is not null;

-- A plugin request belongs to the hub, even when a terminal outside a session made it. A group of events belongs to its plugin.
alter table inbox_entries drop constraint inbox_entries_check;
alter table inbox_entries add constraint inbox_entries_subject
  check (session_id is not null or task_id is not null or interaction_kind is not distinct from 'plugin'
    or (plugin_id is not null and interaction_kind is not distinct from 'plugin_event'));
alter table notifications drop constraint notifications_subject;
alter table notifications add constraint notifications_subject
  check (session_id is not null or task_id is not null or interaction_kind is not distinct from 'plugin'
    or interaction_kind is not distinct from 'plugin_event');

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

-- The event payload can expire without erasing a message's identity or its titles.
alter table plugin_events add column blocks jsonb;
create table plugin_event_messages (
  input_id text primary key,
  scope text not null,
  request_id text not null,
  run_id text,
  session_id text,
  topic_id text,
  request_hash text,
  marker text,
  target_session text,
  resume boolean,
  digest text not null,
  caption text not null,
  cards jsonb not null,
  created_at timestamptz not null,
  unique (scope, request_id)
);
create index plugin_event_messages_session on plugin_event_messages(session_id);
create table plugin_event_links (
  event_id text not null references plugin_events(id) on delete cascade,
  input_id text not null references plugin_event_messages(input_id) on delete cascade,
  manual boolean not null,
  prior_input text,
  primary key(event_id,input_id)
);
-- Each event has one initial manual hand-off and at most one successor per observed receipt.
create unique index plugin_event_one_manual on plugin_event_links(event_id,coalesce(prior_input,'')) where manual;
create index plugin_event_links_input on plugin_event_links(input_id);

-- Membership belongs to a particular open group, so completing a group starts a fresh history.
create table plugin_inbox_types (
  plugin_id text not null references plugins(id) on delete cascade,
  type text not null,
  sources jsonb,
  primary key(plugin_id,type)
);
alter table plugin_events add column inbox_entry text references inbox_entries(id) on delete set null;
create index plugin_events_inbox on plugin_events(inbox_entry, happened_at, id) where inbox_entry is not null;

-- Only open groups may collect additional events. Notice ids can span multiple groups.
alter table inbox_entries add column event_group text, add column event_notice text, add column event_details jsonb;
create index inbox_event_group on inbox_entries(event_group) where event_group is not null;
create index inbox_event_notice on inbox_entries(event_notice) where event_notice is not null;

-- Source ids and thread keys are external text of unbounded length. Keep the index entries fixed size.
create index plugin_events_source on plugin_events(plugin_id,hashtext(source->>'id'),type,id desc);
create index plugin_events_thread on plugin_events(plugin_id,hashtext(key),id desc) where key is not null;

-- A trigger belongs to the installation id, even after removal. Queued runs keep their event ids and titles.
alter table task_runs drop constraint task_runs_trigger_check;
alter table task_runs add constraint task_runs_trigger_check check (trigger in ('schedule','manual','event'));
alter table tasks drop constraint tasks_paused_reason_check;
alter table tasks add constraint tasks_paused_reason_check check (paused_reason in ('user','once_done','restored','event_limit'));
alter table task_runs add column event_data jsonb, add column event_input jsonb;
create index task_event_trigger on tasks ((triggers->0->>'plugin')) where triggers->0->>'kind'='event';
create index task_event_window on task_runs(task_id,created_at) where trigger='event';
create index tasks_by_topic on tasks ((action->>'topic')) where action->>'topic' is not null;
