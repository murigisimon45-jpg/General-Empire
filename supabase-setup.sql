-- =====================================================================
--  GENERAL EMPIRE · Supabase backend setup
--  Paste this whole script into Supabase -> SQL Editor -> New query -> Run.
--  Safe to run more than once.
-- =====================================================================

-- 1) Tables --------------------------------------------------------------
create table if not exists public.profiles (
  id          uuid primary key references auth.users (id) on delete cascade,
  username    text not null,
  full_name   text not null default '',
  email       text not null,
  created_at  timestamptz not null default now()
);
create unique index if not exists profiles_username_key on public.profiles (lower(username));
create unique index if not exists profiles_email_key    on public.profiles (lower(email));

create table if not exists public.progress (
  user_id     uuid primary key references auth.users (id) on delete cascade,
  data        jsonb not null default '{}'::jsonb,
  updated_at  timestamptz not null default now(),
  constraint progress_size_ok check (octet_length(data::text) < 1500000)
);

-- 2) Row Level Security: every player can only touch their own rows ------
alter table public.profiles enable row level security;
alter table public.progress enable row level security;

drop policy if exists "profiles read own"    on public.profiles;
create policy "profiles read own" on public.profiles
  for select to authenticated using (id = auth.uid());

drop policy if exists "progress read own"    on public.progress;
drop policy if exists "progress insert own"  on public.progress;
drop policy if exists "progress update own"  on public.progress;
drop policy if exists "progress delete own"  on public.progress;
create policy "progress read own"   on public.progress for select to authenticated using (user_id = auth.uid());
create policy "progress insert own" on public.progress for insert to authenticated with check (user_id = auth.uid());
create policy "progress update own" on public.progress for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "progress delete own" on public.progress for delete to authenticated using (user_id = auth.uid());

-- 3) Create a profile automatically when someone signs up ----------------
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, username, full_name, email)
  values (
    new.id,
    coalesce(nullif(trim(new.raw_user_meta_data->>'username'), ''), split_part(new.email, '@', 1)),
    coalesce(new.raw_user_meta_data->>'full_name', ''),
    new.email
  );
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- 4) Small helper functions the game calls -------------------------------
-- Is this username / email free? (used by the Create Account form)
create or replace function public.account_available(p_username text, p_email text)
returns json language sql stable security definer set search_path = public as $$
  select json_build_object(
    'username_taken', exists (select 1 from public.profiles where lower(username) = lower(trim(p_username))),
    'email_taken',    exists (select 1 from public.profiles where lower(email)    = lower(trim(p_email)))
  );
$$;

-- Lets players log in with a username OR an email.
create or replace function public.login_email(p_identifier text)
returns text language sql stable security definer set search_path = public as $$
  select email from public.profiles
  where lower(username) = lower(trim(p_identifier)) or lower(email) = lower(trim(p_identifier))
  limit 1;
$$;

-- Lets a signed-in player delete their own account (and, by cascade, their progress).
create or replace function public.delete_my_account()
returns void language plpgsql security definer set search_path = public, auth as $$
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  delete from auth.users where id = auth.uid();
end $$;

revoke all on function public.account_available(text, text) from public;
revoke all on function public.login_email(text)             from public;
revoke all on function public.delete_my_account()           from public;
grant execute on function public.account_available(text, text) to anon, authenticated;
grant execute on function public.login_email(text)             to anon, authenticated;
grant execute on function public.delete_my_account()           to authenticated;
