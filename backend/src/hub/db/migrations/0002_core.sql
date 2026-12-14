-- The hub's business tables (docs/architecture/tables.md §三): the domain and its settings, devices, nodes,
-- clients, credentials, one-time tokens, model providers and models, sessions, request ids, the audit log, attachments,
-- what a node reported, backups and the job table. One domain has one user: nothing here names a member.
-- Every file in this directory is `create` statements only: this is the whole current schema.
--
-- Ids are `text` (UUIDv7, injected by the caller). Times are `timestamptz` and are written from the
-- injected clock, so no column defaults to `now()`. `created_at` and `updated_at` are on every table
-- except `audit_log`, whose `at` is the only time an entry has.

create extension if not exists pg_trgm;

-- One row per kind of domain setting, each with its own `version` for optimistic locking.
create table domain_settings (
  key text primary key check (key in ('name', 'backup', 'connection', 'recovery')),
  value jsonb not null,
  version int not null,
  created_at timestamptz not null,
  updated_at timestamptz not null
);

-- A physical machine. Rows stay for ever: old sessions show the device name.
create table devices (
  id text primary key,
  hardware_id text,
  name text not null,
  platform text not null check (platform in ('macos', 'linux', 'windows', 'ios', 'ipados')),
  arch text,
  os_version text,
  model text,
  is_hub boolean not null default false,
  last_seen_at timestamptz,
  removed_at timestamptz,
  version int not null,
  created_at timestamptz not null,
  updated_at timestamptz not null
);

-- A removed device gives its hardware id and its name back.
create unique index devices_hardware_key on devices (hardware_id) where hardware_id is not null and removed_at is null;

create unique index devices_name_key on devices (lower(name)) where removed_at is null;

create unique index devices_hub_key on devices (is_hub) where is_hub;

-- The node role on a device. Whether it is online, and what it reported live, is only in hub memory.
create table nodes (
  device_id text primary key references devices (id) on delete restrict,
  host_id text not null unique,
  version text not null,
  protocol int not null,
  install text not null check (install in ('docker', 'direct')),
  joined_at timestamptz not null,
  last_connected_at timestamptz,
  removed_at timestamptz,
  created_at timestamptz not null,
  updated_at timestamptz not null
);

-- A paired client: the desktop app or the phone.
create table clients (
  id text primary key,
  device_id text not null references devices (id) on delete restrict,
  kind text not null check (kind in ('desktop', 'ios')),
  app_version text not null,
  notify_pending boolean not null default true,
  notify_done boolean not null default true,
  notify_error boolean not null default true,
  notify_sound boolean not null default true,
  last_seen_at timestamptz,
  revoked_at timestamptz,
  revoke_reason text check (revoke_reason in ('logout', 'revoked', 'restored')),
  created_at timestamptz not null,
  updated_at timestamptz not null,
  constraint clients_revoke_reason_matches check ((revoked_at is null) = (revoke_reason is null))
);

create index clients_device on clients (device_id);

-- Credentials, stored as a SHA-256 of the token and nothing else.
create table credentials (
  id text primary key,
  kind text not null check (kind in ('client', 'node')),
  token_hash bytea not null unique,
  client_id text references clients (id) on delete cascade,
  node_device_id text references nodes (device_id) on delete cascade,
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  constraint credentials_fields_per_kind check (
    case kind
      when 'client' then client_id is not null and node_device_id is null
      when 'node' then node_device_id is not null and client_id is null
    end
  )
);

create index credentials_client on credentials (client_id);

create index credentials_node on credentials (node_device_id);

-- One-time tokens: a pairing code for a new client, and a node joining.
create table one_time_tokens (
  id text primary key,
  kind text not null check (kind in ('pairing', 'node_join')),
  issued_by text references clients (id) on delete cascade,
  request_id text,
  constraint one_time_tokens_issuer check ((issued_by is null) = (request_id is null)),
  secret_hash bytea not null unique,
  state text not null check (state in ('pending', 'used')),
  credential_id text references credentials (id) on delete set null,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null,
  updated_at timestamptz not null
);

create index one_time_tokens_expiry on one_time_tokens (kind, expires_at);

create index one_time_tokens_request on one_time_tokens (issued_by, request_id, expires_at);

create index one_time_tokens_credential on one_time_tokens (credential_id);

-- Third-party model providers. Archived sessions retain their provider reference after removal.
create table providers (
  id text primary key,
  agent text not null,
  name text not null,
  config_text text not null,
  secrets_ciphertext bytea,
  secrets_nonce bytea,
  key_last4 text,
  version integer not null check (version >= 1),
  created_at timestamptz not null,
  updated_at timestamptz not null,
  removed_at timestamptz,
  check (
    (removed_at is null and secrets_ciphertext is not null and secrets_nonce is not null and octet_length(secrets_nonce) = 12)
    or (removed_at is not null and secrets_ciphertext is null and secrets_nonce is null and key_last4 is null)
  )
);

create unique index providers_active_name on providers (agent, name) where removed_at is null;

create index providers_active_page on providers (id) where removed_at is null;

-- A model belongs to exactly one provider. A renamed registration retains its id.
create table provider_models (
  id text primary key,
  provider_id text not null references providers(id) on delete restrict,
  name text not null,
  identity text not null,
  context_window bigint not null check (context_window > 0),
  efforts jsonb not null,
  default_effort text,
  image_input boolean not null,
  other text,
  version integer not null check (version >= 1),
  removed_at timestamptz
);
create unique index provider_models_active_identity on provider_models(provider_id, identity) where removed_at is null;
create index provider_models_page on provider_models(provider_id, id) where removed_at is null;

-- What Cove itself knows about a session. The title, state, repository and branch come from the ABP
-- summary and are not copied here; `search_text` is what the hub searches on.
create table sessions (
  id text primary key,
  node_device_id text not null references nodes (device_id) on delete restrict,
  created_by jsonb not null,
  name text check (name ~ '^[a-z0-9_-]{1,32}$'),
  request_id text,
  workspace_id text,
  worktree_id text,
  subdir text,
  purpose text check (purpose in ('agent_setup')),
  service_id text references providers (id) on delete restrict,
  model_id text references provider_models (id) on delete restrict,
  model_effort text,
  pending_switch jsonb,
  opened_at timestamptz not null,
  archive_close jsonb,
  archived_at timestamptz,
  seen_at timestamptz,
  notify_epoch bigint not null default 0,
  notify_seq bigint not null default 0,
  search_text text not null default '',
  created_at timestamptz not null,
  updated_at timestamptz not null
);

-- The list pages by (opened_at, id), so a session's state changing never moves it.
create index sessions_active on sessions (opened_at, id) where archived_at is null and purpose is null;

create index sessions_archived on sessions (archived_at desc, id desc) where archived_at is not null and purpose is null;

create index sessions_creator on sessions ((created_by ->> 'session'), opened_at, id) where created_by ->> 'kind' = 'agent' and purpose is null;

create unique index sessions_active_name on sessions (name) where name is not null and archived_at is null;
create index sessions_archived_name on sessions (name) where name is not null and archived_at is not null;

create index sessions_node on sessions (node_device_id);

create index sessions_service on sessions (service_id);

create unique index sessions_request_key on sessions (request_id) where request_id is not null;

create index sessions_search on sessions using gin (search_text gin_trgm_ops);

-- The switch and its triggering prompt have one outcome even if the client loses the reply.
create table session_switches (
  id text primary key,
  session_id text not null references sessions (id) on delete cascade,
  input_id text not null,
  result jsonb not null,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  unique (session_id, input_id)
);

create index session_switches_page on session_switches (session_id, id desc);

-- Request ids of writes that may be retried. `unknown` is never replayed by itself.
create table requests (
  scope text not null,
  session_name text,
  request_id text not null,
  op text not null,
  params_hash bytea not null,
  state text not null check (state in ('pending', 'dispatched', 'done', 'failed', 'unknown')),
  node_device_id text,
  result jsonb,
  error_name text,
  expires_at timestamptz not null,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  primary key (scope, request_id)
);
create unique index requests_launch_name on requests (session_name) where session_name is not null and state in ('pending', 'dispatched', 'unknown');

create index requests_expiry on requests (expires_at);

create index requests_unknown on requests (node_device_id) where state = 'unknown';

-- The audit log: append-only, no foreign keys (it outlives what it points at), no message bodies.
create table audit_log (
  id text primary key,
  at timestamptz not null,
  actor jsonb not null,
  op text not null,
  category text,
  session_id text,
  target text,
  outcome text not null check (outcome in ('ok', 'error')),
  error_name text,
  request_id text
);

create index audit_log_session on audit_log (session_id, id) where session_id is not null;

create index audit_log_target on audit_log (target, id) where target is not null;

-- Attachment content, one row per hash.
create table files (
  ref text primary key,
  size bigint not null,
  mime text not null,
  kind text not null check (kind in ('image', 'file')),
  created_at timestamptz not null,
  updated_at timestamptz not null
);

-- One owner's profile in this domain. An active avatar pins its content.
create table domain_profiles (
  only_row boolean primary key default true check (only_row),
  name text not null check (length(trim(name)) > 0),
  avatar_ref text references files (ref) on delete restrict,
  created_at timestamptz not null,
  updated_at timestamptz not null
);

-- One upload, resumable: `received` is the offset a `HEAD` answers with.
create table uploads (
  id text primary key,
  name text not null,
  mime text not null,
  size bigint not null,
  received bigint not null default 0,
  ref text references files (ref) on delete restrict,
  expires_at timestamptz,
  created_at timestamptz not null,
  updated_at timestamptz not null
);

create index uploads_ref on uploads (ref);

create index uploads_expiry on uploads (expires_at) where expires_at is not null;

-- Who uses an attachment: it decides who may download it, and when the file can go.
create table file_uses (
  id text primary key,
  ref text not null references files (ref) on delete restrict,
  session_id text references sessions (id) on delete cascade,
  created_at timestamptz not null,
  updated_at timestamptz not null
);

create unique index file_uses_session_key on file_uses (ref, session_id) where session_id is not null;

create index file_uses_session on file_uses (session_id);

create index file_uses_ref on file_uses (ref);

-- What a node probed about the agents on its device, so the device card still shows them when it is offline.
create table device_agents (
  device_id text not null references devices (id) on delete restrict,
  agent text not null,
  name text not null,
  installed boolean not null,
  installable boolean not null,
  version text,
  login_state text not null check (login_state in ('ok', 'required', 'expired', 'unknown')),
  models jsonb,
  login_method text,
  login_account text,
  login_expires_at timestamptz,
  checked_at timestamptz not null,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  primary key (device_id, agent)
);

-- The directories and worktrees a node reported, cached for when it is offline.
create table device_workspaces (
  device_id text not null references devices (id) on delete restrict,
  id text not null,
  data jsonb not null,
  path text generated always as (data ->> 'path') stored not null,
  position integer not null check (position >= 0),
  created_at timestamptz not null,
  updated_at timestamptz not null,
  primary key (device_id, id)
);
create index device_workspaces_order on device_workspaces (device_id, position);
create index device_workspaces_path on device_workspaces (device_id, path);

create table backups (
  id text primary key,
  trigger text not null check (trigger in ('auto', 'manual', 'pre_upgrade')),
  state text not null check (state in ('running', 'ok', 'failed')),
  path text not null,
  size_bytes bigint,
  error_name text,
  started_at timestamptz not null,
  finished_at timestamptz,
  created_at timestamptz not null,
  updated_at timestamptz not null
);

-- Only one backup runs at a time.
create unique index backups_running_key on backups (state) where state = 'running';

create index backups_started on backups (started_at desc);

-- Everything the hub owes itself later: pushes, due tasks, clean-ups, backfills. One table for all of them; a
-- job is deleted once it is done.
create table jobs (
  id text primary key,
  kind text not null,
  dedupe_key text not null,
  params jsonb not null,
  run_at timestamptz not null,
  deadline_at timestamptz,
  attempts int not null default 0,
  last_error text,
  state text not null check (state in ('pending', 'failed')),
  created_at timestamptz not null,
  updated_at timestamptz not null,
  unique (kind, dedupe_key)
);

create index jobs_due on jobs (state, run_at);
