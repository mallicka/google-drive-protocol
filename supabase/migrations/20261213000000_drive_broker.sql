-- Only the trusted Edge Function accesses encrypted records. Users never read rows.
create table public.drive_broker (
  owner_id uuid not null references auth.users(id) on delete cascade,
  slot text not null,
  ciphertext text not null,
  version uuid not null default gen_random_uuid(),
  expires_at timestamptz not null,
  primary key (owner_id, slot)
);
alter table public.drive_broker enable row level security;
revoke all on public.drive_broker from public, anon, authenticated;
grant select, insert, update, delete on public.drive_broker to service_role;
create index drive_broker_expiry_idx on public.drive_broker(expires_at);
