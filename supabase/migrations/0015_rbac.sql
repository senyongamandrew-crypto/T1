-- 0015 · access control and shift accountability
--
-- 0001 modelled three roles and a `pin_hash` column nobody wrote to. That was
-- enough to keep a cashier out of the settings screen and nothing else: two
-- cashiers sharing a counter phone were, as far as the database was concerned,
-- one person, and a "discount" was whatever the till said it was.
--
-- This migration turns access control into records:
--
--   · **five roles**, not three — a stock clerk who receives deliveries and
--     counts shelves without selling, and an auditor who reads everything and
--     writes nothing. Both are real jobs in a Ugandan shop, and neither is a
--     cashier with extra switches flipped.
--   · **per-person exceptions** — `permission_overrides` on `users_roles`, so a
--     trusted cashier can receive a delivery without inventing a sixth role.
--   · **a PIN that can be verified** — hash, salt, iteration count, and the
--     counters that make a four-digit PIN safe: failed attempts and a lockout
--     window. The PIN is never stored in clear; the last two digits live in the
--     client's `pin_hint` and nowhere else.
--   · **staff_sessions** — who was signed in, on which device, from when to when,
--     and how the session started (PIN, handover, restore). Every sale, void,
--     drawer movement and stock adjustment can point at one of these instead of
--     only at a phone.
--   · **audit columns** for the two facts the log was missing: which session the
--     action happened in, and which manager's PIN approved it.
--
-- Everything is additive. An existing shop keeps its rows, its roles map
-- straight across, and nobody is locked out: a role with no `pin_hash` simply
-- cannot sign in with a PIN until the owner sets one.

-- ============================================================================
--  1 · ROLES
-- ============================================================================

-- `alter type ... add value` cannot run inside a transaction block with the use
-- of the new value, so the enum grows here and is used from the next statement
-- onwards (the client ships the same five values in `lib/domain.ts`).
alter type user_role add value if not exists 'stock_clerk';
alter type user_role add value if not exists 'auditor';

comment on type user_role is
  'owner = everything · manager = shop floor · cashier = the till · '
  'stock_clerk = deliveries and shelves · auditor = read-only, including cost '
  'and profit. Which permission each role holds is defined in lib/domain.ts and '
  'asserted by scripts/check-rbac.ts.';

-- ============================================================================
--  2 · PINS AND PER-PERSON EXCEPTIONS
-- ============================================================================

alter table users_roles
  -- Salted, iterated SHA-256 of the four digits. `pin_hash` already existed from
  -- 0001 and was never written; it is now the real thing.
  add column if not exists pin_salt        text,
  add column if not exists pin_iterations  integer not null default 6000,
  add column if not exists pin_updated_at  timestamptz,
  -- Brute force is the whole risk of a four-digit PIN. The counter is per
  -- *person*, not per device: handing the phone to a colleague must not reset
  -- somebody's five free guesses.
  add column if not exists failed_pin_attempts integer not null default 0,
  add column if not exists pin_locked_until    timestamptz,
  -- {"granted": [...], "revoked": [...]} — applied on top of the role matrix by
  -- `lib/rbac.ts`. NULL means "exactly what the role says", which is the norm.
  add column if not exists permission_overrides jsonb;

alter table users_roles
  drop constraint if exists users_roles_pin_shape;
alter table users_roles
  add constraint users_roles_pin_shape check (
    pin_hash is null
    or (length(pin_hash) = 64 and pin_salt is not null and pin_iterations >= 1000)
  );

alter table users_roles
  drop constraint if exists users_roles_overrides_shape;
alter table users_roles
  add constraint users_roles_overrides_shape check (
    permission_overrides is null
    or (
      jsonb_typeof(permission_overrides) = 'object'
      and not (permission_overrides ? 'granted' and jsonb_typeof(permission_overrides -> 'granted') <> 'array')
      and not (permission_overrides ? 'revoked' and jsonb_typeof(permission_overrides -> 'revoked') <> 'array')
    )
  );

comment on column users_roles.pin_hash is
  'Hex SHA-256, iterated `pin_iterations` times over salt + pin. Never the PIN.';
comment on column users_roles.pin_locked_until is
  'Set after 5 failed attempts; the client refuses a locked PIN until this passes.';
comment on column users_roles.permission_overrides is
  '{"granted": [...], "revoked": [...]} applied on top of the role matrix. '
  'staff.manage and settings.manage can never be granted this way.';

-- ============================================================================
--  3 · STAFF SESSIONS
-- ============================================================================

do $$
begin
  if not exists (select 1 from pg_type where typname = 'session_start_source') then
    create type session_start_source as enum ('pin', 'switch', 'auto');
  end if;
end
$$;

create table if not exists staff_sessions (
  id            uuid primary key default gen_random_uuid(),
  business_id   uuid not null references businesses (id) on delete cascade,
  branch_id     uuid references branches (id) on delete set null,
  staff_id      uuid not null references users_roles (id) on delete cascade,
  -- Denormalised on purpose: the trail must still read "Okello Brian, cashier"
  -- after that person's role changes or the row is archived.
  staff_name    text not null,
  role          user_role not null,
  device_id     text,
  started_by    session_start_source not null default 'pin',
  started_at    timestamptz not null default now(),
  ended_at      timestamptz,
  ended_reason  text check (ended_reason in ('signed_out', 'switched', 'inactive', 'closed', 'timeout')),
  -- The manager who approved a PIN sign-in on a shared device, when applicable.
  approved_by   uuid references users_roles (id) on delete set null,
  note          text,
  sync_status   sync_status not null default 'pending',
  version       integer not null default 1,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  deleted_at    timestamptz,
  last_device_id text,
  constraint staff_sessions_time_order check (ended_at is null or ended_at >= started_at),
  constraint staff_sessions_end_shape check (
    (ended_at is null and ended_reason is null) or (ended_at is not null and ended_reason is not null)
  )
);

-- A device has at most one open session: two people cannot both be "at the till"
-- on the same phone, and the till's drawer belongs to exactly one of them.
create unique index if not exists staff_sessions_one_open_per_device
  on staff_sessions (business_id, device_id)
  where ended_at is null and deleted_at is null and device_id is not null;

create index if not exists staff_sessions_business_idx
  on staff_sessions (business_id, started_at desc);
create index if not exists staff_sessions_staff_idx
  on staff_sessions (staff_id, started_at desc);
create index if not exists staff_sessions_device_idx
  on staff_sessions (device_id, started_at desc);

comment on table staff_sessions is
  'Who was signed in on which device, from when to when, and how the session '
  'started. Sessions are never deleted; a correction is a new row.';

alter table staff_sessions enable row level security;

create policy staff_sessions_tenant_read on staff_sessions
  for select using (public.is_member(business_id));
create policy staff_sessions_tenant_insert on staff_sessions
  for insert with check (public.is_member(business_id));
create policy staff_sessions_tenant_update on staff_sessions
  for update using (public.is_member(business_id));
-- Deliberately no delete policy: a shift that happened does not stop existing.

-- ============================================================================
--  4 · THE TRAIL GAINS ITS SESSION AND ITS APPROVER
-- ============================================================================

alter table audit_logs
  add column if not exists session_id       uuid references staff_sessions (id) on delete set null,
  add column if not exists approved_by      uuid references users_roles (id) on delete set null,
  add column if not exists approved_by_name text;

create index if not exists audit_session_idx on audit_logs (session_id);
create index if not exists audit_approved_idx on audit_logs (approved_by) where approved_by is not null;

comment on column audit_logs.session_id is
  'The staff session the action happened in. A device id says "this phone"; '
  'the session says "this person, from 09:12 until 17:40".';
comment on column audit_logs.approved_by_name is
  'Name of the manager whose PIN allowed it, denormalised so the trail reads '
  'correctly even after that person leaves the shop.';

-- The log stays append-only. 0002 already put `fn_immutable()` on audit_logs;
-- this repeats it so a database built from 0001 straight to 0015 cannot miss it.
drop trigger if exists trg_immutable_audit on audit_logs;
create trigger trg_immutable_audit
  before update or delete on audit_logs
  for each row execute function public.fn_immutable();

-- ============================================================================
--  5 · SHIFTS NAME THEIR SESSIONS
-- ============================================================================

alter table shifts
  add column if not exists session_id        uuid references staff_sessions (id) on delete set null,
  add column if not exists opened_session_id uuid references staff_sessions (id) on delete set null,
  add column if not exists closed_session_id uuid references staff_sessions (id) on delete set null;

comment on column shifts.opened_session_id is
  'The session that opened the drawer. Kept separate from closed_session_id so a '
  'shift handed over between two people shows both names.';

-- ============================================================================
--  6 · SALES NAME THEIR APPROVER
-- ============================================================================

-- A discount above the cashier's limit is legal only if somebody senior said so.
-- The sale carries the amount; the audit row carries the approver. Both are
-- needed, so the column also exists on the sale for reporting.
alter table sales
  add column if not exists approved_by      uuid references users_roles (id) on delete set null,
  add column if not exists approved_by_name text,
  add column if not exists session_id       uuid references staff_sessions (id) on delete set null;

comment on column sales.approved_by is
  'The manager whose PIN authorised this sale (discount above the limit, void, '
  'override). NULL when no approval was required — which is the usual case.';

-- ============================================================================
--  7 · THE SETTINGS THE CLIENT READS
-- ============================================================================
--
-- `businesses.settings` is JSONB, so these need no columns. They are documented
-- here because they change what the till does:
--
--   settings.shared_device         boolean  — lock the counter behind a PIN pad
--   settings.discount_limit        integer  — UGX a cashier may take off unaided
--   settings.require_void_approval boolean  — force a manager PIN on every void
