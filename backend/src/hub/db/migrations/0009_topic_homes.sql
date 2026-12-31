-- Ordered snapshots survive project removal. The main session selects the active copy.
alter table session_topics add column repos jsonb not null default '[]';

create table topic_homes (
  topic text not null,
  name text not null,
  active boolean not null default false,
  device text not null references devices (id),
  workspace text not null,
  path text not null,
  primary key (topic, device),
  unique (device, workspace)
);

create unique index topic_homes_active on topic_homes (topic) where active;

-- One delegation per input. A report itself is an input whose destination comes from
-- the dispatching turn. Its immutable ancestry shortens at each delivery.
alter table sessions add column report_default boolean;

create table delegations (
  session_id text not null,
  input_id text not null,
  sender text not null,
  sender_turn text,
  route jsonb not null,
  turn_id text,
  wake_epoch integer,
  wait_until timestamptz,
  finished boolean not null default false,
  primary key (session_id, input_id)
);

create index delegations_turn on delegations (session_id, turn_id);
create index delegations_sender on delegations (sender, sender_turn) where not finished;

create table turn_reports (
  seq_id bigserial not null,
  session_id text not null,
  turn_id text not null,
  recipient text not null,
  phase text not null,
  owner_id text not null,
  input_id text unique,
  target text,
  body text not null,
  sent boolean not null default false,
  primary key (session_id, turn_id, recipient, phase)
);
create index turn_reports_pending on turn_reports (session_id,owner_id,seq_id) where not sent;
