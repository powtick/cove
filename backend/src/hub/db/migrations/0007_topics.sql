-- Topics: a main session and the sessions it sent out (docs/architecture/topics.md §5). Add only.

-- The topic is written before the session it starts with, as the lock order has it: the reference is checked at commit.
create table session_topics (
  id text primary key,
  name text not null check (name <> ''),
  main_session text not null unique references sessions (id) deferrable initially deferred,
  version integer not null default 1,
  created_at timestamptz not null,
  updated_at timestamptz not null
);

alter table sessions add column topic_id text references session_topics (id) on delete set null;

-- The session that took over from this one as the main session of its topic: what is sent here goes there.
alter table sessions add column replaced_by text references sessions (id) on delete set null;

create index sessions_topic on sessions (topic_id) where topic_id is not null;

create index sessions_replaced on sessions (replaced_by) where replaced_by is not null;
