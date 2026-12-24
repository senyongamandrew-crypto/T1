-- Hub Control Panel — reference schema
--
-- This is the shape a real backend needs in order to serve the endpoints in
-- `hub/README.md`. It is written for Postgres (Supabase), and deliberately
-- mirrors the names the shop app's Addendum F already uses for the rows it
-- shares: `tenants`, `plans`, `subscriptions`, `feature_flags`,
-- `maintenance_windows`, `platform_maintenance`.
--
-- Two rules are enforced here rather than in the Hub's TypeScript:
--
--   1. The audit log is append-only. A trigger refuses UPDATE and DELETE, so
--      "immutable" survives a mistake in a route handler.
--   2. Commands are the only write path. Every mutation route inserts its audit
--      row in the same transaction as the change; a failed audit insert rolls
--      the change back.

create table if not exists plans (
  id            text primary key,
  tier          text not null check (tier in ('starter', 'growth', 'pro', 'custom')),
  name          text not null unique,
  price_ugx     bigint not null check (price_ugx >= 0),
  interval      text not null check (interval in ('monthly', 'yearly')),
  branch_limit  int not null check (branch_limit >= 1),
  seat_limit    int not null check (seat_limit >= 1),
  trial_days    int not null default 14 check (trial_days between 0 and 90),
  features      text[] not null default '{}',
  notes         text not null default '',
  version       int not null default 1,
  updated_at    timestamptz not null default now()
);

create table if not exists tenants (
  id                  text primary key,
  account_no          text not null unique check (account_no ~ '^HAX-[0-9]{4}$'),
  name                text not null,
  category            text not null,
  district            text not null default 'Kampala',
  owner_name          text not null,
  owner_phone         text not null,
  owner_email         text not null default '',
  plan_id             text not null references plans (id),
  status              text not null check (status in
                        ('active', 'trial', 'grace_period', 'suspended', 'expired', 'cancelled')),
  billing_started_at  timestamptz not null default now(),
  renewal_at          timestamptz not null,
  trial_ends_at       timestamptz,
  grace_until         timestamptz,
  suspended_at        timestamptz,
  suspended_reason    text,
  seats_used          int not null default 1 check (seats_used >= 0),
  branches_used       int not null default 1 check (branches_used >= 1),
  notes               text not null default '',
  last_active_at      timestamptz not null default now(),
  last_sync_at        timestamptz not null default now(),
  sync_latency_ms     int not null default 0,
  health              text not null default 'degraded' check (health in ('healthy', 'degraded', 'down')),
  created_at          timestamptz not null default now()
);

-- Per-client exceptions on top of the plan. `kind` is 'grant' or 'revoke'; the
-- same feature cannot be both, which the unique index enforces.
create table if not exists feature_overrides (
  tenant_id   text not null references tenants (id) on delete cascade,
  feature     text not null,
  kind        text not null check (kind in ('grant', 'revoke')),
  created_at  timestamptz not null default now(),
  primary key (tenant_id, feature)
);

create table if not exists maintenance_windows (
  tenant_id            text primary key references tenants (id) on delete cascade,
  enabled              boolean not null default false,
  title                text not null,
  message              text not null,
  starts_at            timestamptz not null default now(),
  ends_at              timestamptz,
  scope                text not null default 'tenant' check (scope in ('tenant', 'feature')),
  features             text[] not null default '{}',
  allow_admin_preview  boolean not null default true,
  read_only            boolean not null default true,
  updated_by           text not null,
  updated_at           timestamptz not null default now(),
  check (ends_at is null or ends_at > starts_at),
  check (not enabled or (length(title) > 0 and length(message) > 0))
);

create table if not exists platform_maintenance (
  id                   boolean primary key default true check (id),
  active               boolean not null default false,
  title                text not null default '',
  message              text not null default '',
  starts_at            timestamptz not null default now(),
  ends_at              timestamptz,
  allow_admin_preview  boolean not null default true,
  read_only            boolean not null default true,
  updated_by           text not null default '',
  updated_at           timestamptz not null default now()
);
insert into platform_maintenance (id) values (true) on conflict do nothing;

create table if not exists operators (
  id            text primary key,
  name          text not null,
  email         text not null unique,
  role          text not null check (role in ('founder', 'support', 'auditor')),
  pin_hash      text not null,             -- argon2id, never the PIN
  last_seen_at  timestamptz,
  disabled_at   timestamptz
);

create table if not exists hub_sessions (
  id           uuid primary key default gen_random_uuid(),
  operator_id  text not null references operators (id),
  started_at   timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  revoked_at   timestamptz,
  user_agent   text
);

-- Append-only. `before`/`after` hold the smallest useful diff, not whole rows.
create table if not exists audit_log (
  id             text primary key,
  at             timestamptz not null default now(),
  operator_id    text not null,
  operator_name  text not null,
  operator_role  text not null,
  action         text not null,
  scope          text not null check (scope in ('platform', 'tenant')),
  tenant_id      text,
  tenant_name    text,
  entity         text not null,
  summary        text not null,
  before         jsonb,
  after          jsonb
);
create index if not exists audit_log_at_idx on audit_log (at desc);
create index if not exists audit_log_tenant_idx on audit_log (tenant_id, at desc);
create index if not exists audit_log_action_idx on audit_log (action);

create or replace function refuse_audit_mutation() returns trigger
language plpgsql as $$
begin
  raise exception 'audit_log is append-only: % is not permitted', tg_op;
end;
$$;

drop trigger if exists audit_log_no_update on audit_log;
create trigger audit_log_no_update
  before update or delete on audit_log
  for each row execute function refuse_audit_mutation();

-- The Hub's database role gets read and insert on the log, and nothing else.
-- (Adjust the role name to your deployment.)
-- grant select, insert on audit_log to hub_api;
-- revoke update, delete on audit_log from hub_api;

create table if not exists health_samples (
  id          text primary key,
  tenant_id   text not null references tenants (id) on delete cascade,
  at          timestamptz not null default now(),
  latency_ms  int not null default 0,
  pending_ops int not null default 0,
  conflicts   int not null default 0,
  ok          boolean not null default true,
  note        text
);
create index if not exists health_samples_tenant_at_idx on health_samples (tenant_id, at desc);

create table if not exists release_notes (
  version  text primary key,
  at       timestamptz not null,
  summary  text not null,
  changes  text[] not null default '{}'
);

-- The one row a spoke asks for. Kept as a function so the derived values
-- (features, maintenance, digest) are computed in one place on the server, the
-- same way `buildSyncPayload` computes them in the Hub.
-- create or replace function hub_payload(p_tenant text) returns jsonb ...
