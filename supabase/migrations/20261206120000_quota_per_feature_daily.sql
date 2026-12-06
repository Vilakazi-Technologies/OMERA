-- Per-feature daily request quotas: chat and spreadsheet analyses get
-- separate counters, counters reset at midnight UTC, and rejected
-- attempts do not burn quota. Service-role-only, as before.

alter table public.omera_request_counts
  add column if not exists feature text not null default 'chat';

alter table public.omera_request_counts
  drop constraint if exists omera_request_counts_pkey;
alter table public.omera_request_counts
  add primary key (user_id, feature);

drop function if exists public.omera_consume_request_quota(uuid, integer);

create or replace function public.omera_consume_request_quota(
  p_user_id uuid,
  p_limit integer,
  p_feature text
)
returns table (allowed boolean, remaining integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
  v_updated_at timestamptz;
  v_today date;
  v_new_count integer;
begin
  if p_limit is null or p_limit < 1 then
    raise exception 'INVALID_QUOTA_LIMIT';
  end if;
  if p_feature is null or p_feature not in ('chat', 'csv') then
    raise exception 'INVALID_QUOTA_FEATURE';
  end if;

  v_today := (now() at time zone 'utc')::date;

  insert into public.omera_request_counts (user_id, feature, request_count, updated_at)
  values (p_user_id, p_feature, 0, now())
  on conflict (user_id, feature) do nothing;

  select request_count, updated_at
    into v_count, v_updated_at
    from public.omera_request_counts
   where user_id = p_user_id and feature = p_feature
   for update;

  -- Daily reset (UTC). Persisted by the increment below, or by the
  -- deny-path update; a reset count can never deny (0 < p_limit).
  if (v_updated_at at time zone 'utc')::date < v_today then
    v_count := 0;
  end if;

  if v_count >= p_limit then
    update public.omera_request_counts
       set request_count = v_count, updated_at = now()
     where user_id = p_user_id and feature = p_feature;
    return query select false, 0;
    return;
  end if;

  update public.omera_request_counts
     set request_count = v_count + 1, updated_at = now()
   where user_id = p_user_id and feature = p_feature
   returning request_count into v_new_count;

  return query select true, p_limit - v_new_count;
end;
$$;

revoke all on function public.omera_consume_request_quota(uuid, integer, text) from public, anon, authenticated;
grant execute on function public.omera_consume_request_quota(uuid, integer, text) to service_role;
