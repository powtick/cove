-- The tables behind ABP's `Store` interface, so the hub keeps every session, event, projection and
-- terminal log (docs/architecture/tables.md §二). They are part of the current full schema; the hub's
-- start-up code checks one fingerprint of all the files in this directory and rebuilds an empty database.
--
-- Payload columns are `text`, never `jsonb`: the store suite wants records back byte for byte, and `jsonb`
-- reorders keys and rewrites numbers. `last_activity_at` is `text` for the same reason: ABP's paging token
-- carries the string as it is. `seq_id` takes over from SQLite's `rowid`, so rows with the same position
-- keep the order they first arrived in; updating a row never touches it.

create table abp_meta (
  key text primary key,
  value text not null
);

-- The schema the store code expects. A store that knows an older version refuses a newer database.
insert into abp_meta (key, value) values ('schema_version', '1');

-- Sessions with anything stored, and the epoch they are on.
create table abp_sessions (
  session text primary key,
  epoch integer not null default 0
);

-- Raw records: append-only, `seq` strictly increasing per session.
create table abp_raw (
  session text not null,
  seq bigint not null,
  record text not null,
  primary key (session, seq)
);

-- The terminal log: the entry as JSON, its bytes apart.
create table abp_term (
  session text not null,
  seq bigint not null,
  entry text not null,
  bytes bytea,
  primary key (session, seq)
);

-- Epochs and the decoder that made each.
create table abp_epochs (
  session text not null,
  epoch integer not null,
  decoder text not null,
  primary key (session, epoch)
);

-- Only the indexed projection needs PostgreSQL-compatible strings. JSON.stringify can emit
-- escaped NUL and lone surrogates, which json field operators reject even in unrelated fields.
-- Consume escaped backslash pairs first so literal \u sequences survive. Keep stored text intact.
create function abp_projection(payload text) returns json language sql immutable strict parallel safe
  return (case when strpos(payload, '\u')=0 then payload
          else regexp_replace(payload, '(\\\\)|\\u(?:0000|d[89a-f][0-9a-f]{2})', '\1', 'g') end)::json;

-- Event envelopes per epoch.
create table abp_events (
  session text not null,
  epoch integer not null,
  seq bigint not null,
  envelope text not null,
  primary key (session, epoch, seq)
);

-- Reconstruct the state and capabilities in effect at a notification page boundary.
create index abp_events_state on abp_events (session, epoch, seq)
  where abp_projection(envelope)#>'{event,patch,state}' is not null;
create index abp_events_capabilities on abp_events (session, epoch, seq)
  where abp_projection(envelope)#>'{event,patch,capabilities}' is not null;

-- Where reading each session record file stands.
create table abp_cursors (
  session text not null,
  path text not null,
  cursor text not null,
  primary key (session, path)
);

-- The timeline projection: the newest version of each turn, item and interaction by (session, epoch, id).
create table abp_turns (
  seq_id bigserial primary key,
  session text not null,
  epoch integer not null,
  id text not null,
  pos bigint not null,
  turn text not null,
  unique (session, epoch, id)
);

create index abp_turns_pos on abp_turns (session, epoch, pos, seq_id);

create table abp_items (
  seq_id bigserial primary key,
  session text not null,
  epoch integer not null,
  id text not null,
  turn text not null,
  pos bigint not null,
  item text not null,
  unique (session, epoch, id)
);

create index abp_items_turn on abp_items (session, epoch, turn, pos, seq_id);

create index abp_items_monitor on abp_items (session, epoch, (abp_projection(item)#>>'{body,task}'), pos, seq_id)
  where abp_projection(item)#>>'{body,type}'='background_event' and abp_projection(item)#>>'{body,kind}'='monitor'
    and abp_projection(item)#>>'{body,seq}' is not null;

create table abp_interactions (
  seq_id bigserial primary key,
  session text not null,
  epoch integer not null,
  id text not null,
  turn text,
  interaction text not null,
  unique (session, epoch, id)
);

create index abp_interactions_agent_pending on abp_interactions (session, epoch)
  where abp_projection(interaction)->>'state'='pending' and abp_projection(interaction)#>>'{subagent,id}' is not null;

create index abp_interactions_turn on abp_interactions (session, epoch, turn, seq_id);

-- Summaries, with the columns they are filtered and ordered by.
create table abp_summaries (
  session text primary key,
  host text,
  workspace text,
  archived boolean not null,
  last_activity_at text not null,
  summary text not null
);

create index abp_summaries_activity on abp_summaries (last_activity_at desc, session desc);

create index abp_summaries_host on abp_summaries (host);
