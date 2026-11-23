-- Credenciais do Painel do Lojista e suporte a código de recuperação (HMAC-SHA256)
create table if not exists public.admin_credentials (
  id text primary key check (id = 'merchant'),
  pin_digest text not null check (pin_digest ~ '^[a-f0-9]{64}$'),
  recovery_digest text check (recovery_digest is null or recovery_digest ~ '^[a-f0-9]{64}$'),
  updated_at timestamptz not null default now()
);

alter table public.admin_credentials enable row level security;
revoke all on public.admin_credentials from public, anon, authenticated;
grant select, insert, update, delete on public.admin_credentials to service_role;

alter table if exists public.master2_credentials
  add column if not exists recovery_digest text check (recovery_digest is null or recovery_digest ~ '^[a-f0-9]{64}$'),
  add column if not exists updated_at timestamptz not null default now();

revoke all on public.master2_credentials from public, anon, authenticated;
grant select, insert, update, delete on public.master2_credentials to service_role;
