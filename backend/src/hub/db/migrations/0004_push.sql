create table push_registrations (
  client_id text primary key references clients(id) on delete cascade,
  generation text not null,
  token_hash bytea not null,
  token_ciphertext bytea not null,
  token_nonce bytea not null check (octet_length(token_nonce) = 12),
  environment text not null check (environment in ('production', 'sandbox')),
  public_key bytea not null check (octet_length(public_key) = 32),
  key_id text not null,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  unique(environment, token_hash)
);

create table notifications (
  key text primary key,
  id text not null unique,
  session_id text not null references sessions(id) on delete cascade,
  request_id text not null,
  occurrence text not null,
  revision bigint not null,
  kind text not null check (kind in ('pending','done','error')),
  interaction_kind text,
  background jsonb,
  preview text,
  state text not null check (state in ('posted','withdrawn')),
  event_at timestamptz not null,
  posted_at timestamptz not null,
  withdrawn_at timestamptz,
  created_at timestamptz not null,
  updated_at timestamptz not null
);
create index notifications_session on notifications(session_id, state, event_at);
create index notifications_cleanup on notifications(withdrawn_at) where state = 'withdrawn';

create table notification_deliveries (
  notification_key text not null references notifications(key) on delete cascade,
  client_id text not null references clients(id) on delete cascade,
  previous_id text,
  attempted_id text,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  primary key (notification_key, client_id)
);
create index notification_deliveries_client on notification_deliveries(client_id, notification_key);

-- Remember superseded occurrence ids and retired logical keys without retaining notification contents.
create table notification_receipts (
  key text primary key,
  session_id text not null references sessions(id) on delete cascade
);
create index notification_receipts_session on notification_receipts(session_id);
