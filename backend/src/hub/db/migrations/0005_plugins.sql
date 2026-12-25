-- Plugins, the libraries they come from and the events they receive (docs/architecture/tables.md §3.10). Additive: the
-- previous release still runs on it.

create table plugin_libraries (
  id text primary key,
  url text not null unique,
  name text not null,
  single boolean not null,
  commit_id text not null,
  offers jsonb not null,
  skipped jsonb not null,
  checked_at timestamptz not null,
  created_at timestamptz not null,
  updated_at timestamptz not null
);

create table plugins (
  id text primary key,
  library_id text references plugin_libraries (id) on delete set null,
  library_path text,
  key text not null unique,
  folder text not null,
  manifest jsonb not null,
  icon text,
  account jsonb,
  secrets_ciphertext bytea,
  secrets_nonce bytea,
  settings jsonb not null,
  login_expired boolean not null,
  enabled boolean not null,
  cursor text,
  version int not null,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  check (num_nonnulls(secrets_ciphertext, secrets_nonce) in (0, 2))
);

create index plugins_library on plugins (library_id) where library_id is not null;

create table plugin_events (
  id text primary key,
  plugin_id text not null references plugins (id) on delete cascade,
  event_id text not null,
  type text not null,
  happened_at timestamptz not null,
  received_at timestamptz not null,
  source jsonb,
  key text,
  title text not null,
  summary text,
  body text,
  link jsonb,
  actor jsonb,
  test boolean not null
);

-- The same event is kept once, however often the plugin sends it.
create unique index plugin_events_once on plugin_events (plugin_id, event_id);

create index plugin_events_list on plugin_events (plugin_id, id desc);

create index plugin_events_type on plugin_events (plugin_id, type, id desc);

create index plugin_events_age on plugin_events (received_at);
