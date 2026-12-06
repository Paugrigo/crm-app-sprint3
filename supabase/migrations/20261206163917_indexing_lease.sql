-- One indexing job at a time per user.
--
-- Every chat question can start indexing (before the reply, and in the background after it).
-- Without coordination, several quick questions after a big import start several jobs that
-- fetch the same stale meetings and embed them again, spending the shared OpenRouter quota.
-- A job now runs only while it holds its user's lease: a row with an expiry time and a random
-- holder token. The lease expires on its own, so a job that crashes can't block indexing.

create table public.indexing_leases (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  -- A random token from the job holding the lease, so it releases only its own lease.
  holder uuid not null,
  expires_at timestamptz not null
);

comment on table public.indexing_leases is 'Which indexing job (holder) may index a user''s meetings, until expires_at. One row per user.';

alter table public.indexing_leases enable row level security;

create policy "Users read own indexing lease" on public.indexing_leases
  for select to authenticated
  using ((select auth.uid()) = user_id);

create policy "Users insert own indexing lease" on public.indexing_leases
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

create policy "Users update own indexing lease" on public.indexing_leases
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "Users delete own indexing lease" on public.indexing_leases
  for delete to authenticated
  using ((select auth.uid()) = user_id);

-- Same privileges as the other user-data tables: no anon access, and nothing beyond
-- select/insert/update/delete for authenticated (TRUNCATE would ignore RLS).
revoke all on public.indexing_leases from anon, authenticated;
grant select, insert, update, delete on public.indexing_leases to authenticated;

-- Takes the signed-in user's lease for `seconds` if no other job holds an unexpired one.
-- Returns true if `holder` now holds it. Two concurrent claims can't both win: the second
-- waits on the row the first inserted, then finds it unexpired and changes nothing.
create function public.claim_indexing_lease(holder uuid, seconds integer)
returns boolean
language sql
security invoker
set search_path = ''
as $$
  with claimed as (
    insert into public.indexing_leases as lease (user_id, holder, expires_at)
    values ((select auth.uid()), claim_indexing_lease.holder, now() + make_interval(secs => greatest(seconds, 1)))
    on conflict (user_id) do update
      set holder = excluded.holder, expires_at = excluded.expires_at
      where lease.expires_at < now()
    returning 1
  )
  select exists (select 1 from claimed);
$$;

-- Gives the lease back, if `holder` still holds it (an expired lease may have been taken over).
create function public.release_indexing_lease(holder uuid)
returns void
language sql
security invoker
set search_path = ''
as $$
  delete from public.indexing_leases as lease
  where lease.user_id = (select auth.uid()) and lease.holder = release_indexing_lease.holder;
$$;

revoke execute on function public.claim_indexing_lease(uuid, integer) from public, anon;
revoke execute on function public.release_indexing_lease(uuid) from public, anon;
grant execute on function public.claim_indexing_lease(uuid, integer) to authenticated;
grant execute on function public.release_indexing_lease(uuid) to authenticated;
