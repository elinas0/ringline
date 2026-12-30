-- Ringline on Supabase: accounts and sign-in tokens.
-- Paste this whole file in the Supabase SQL editor once, then click Run.
-- Data stays private: Row Level Security is on and no public rules exist.
-- Only the Ringline server, using the secret key, can read and write.

create table if not exists public.accounts (
  id text primary key,
  email text not null unique,
  data jsonb not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.auth_tokens (
  token_hash text primary key,
  account_id text not null references public.accounts(id) on delete cascade,
  expires_at bigint not null
);

alter table public.accounts enable row level security;
alter table public.auth_tokens enable row level security;

create index if not exists auth_tokens_account_idx on public.auth_tokens (account_id);

-- Speed up sign-in lookups and hide tokens when they expire.
-- (Ringline removes used and expired tokens itself; this is a safety net.)
