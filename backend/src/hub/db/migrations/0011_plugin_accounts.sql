-- The original installation remains the first runtime for rollback.
create table plugin_accounts (
  id text primary key,
  plugin_id text not null references plugins(id) on delete cascade,
  account jsonb,
  settings jsonb not null default '{}',
  secrets_ciphertext bytea,
  secrets_nonce bytea,
  login_expired boolean not null default false,
  enabled boolean not null default true,
  cursor text,
  version int not null default 1,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  check (num_nonnulls(secrets_ciphertext, secrets_nonce) in (0,2))
);
create unique index plugin_accounts_identity on plugin_accounts(plugin_id,(account->>'id'));
create unique index plugin_accounts_signing_in on plugin_accounts(plugin_id) where account is null;

alter table plugin_events add column account_id text, add column account_name text, add column provider_event_id text;
create index plugin_events_account on plugin_events(plugin_id,account_id,type,id desc);
alter table inbox_entries add column plugin_account text;

-- A folder-free first-account rule must still look unrestricted to 0.1.28.
alter table plugin_inbox_types add column account_id text;
