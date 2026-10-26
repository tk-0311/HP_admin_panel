begin;

create table if not exists public.app_telemetry_events (
  id bigint generated always as identity primary key,
  route text not null check (char_length(route) between 1 and 100),
  method text not null check (method in ('GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'SERVER_ACTION')),
  success boolean not null,
  duration_ms integer not null check (duration_ms between 0 and 120000),
  error_category text check (error_category is null or char_length(error_category) <= 80),
  provider_status integer check (provider_status is null or provider_status between 100 and 599),
  model text check (model is null or char_length(model) <= 100),
  created_at timestamptz not null default now()
);

create index if not exists app_telemetry_events_created_route_idx
  on public.app_telemetry_events (created_at desc, route, method);

alter table public.app_telemetry_events enable row level security;
revoke all on public.app_telemetry_events from public, anon, authenticated;

create or replace function public.record_app_telemetry(
  p_route text,
  p_method text,
  p_success boolean,
  p_duration_ms integer,
  p_error_category text default null,
  p_provider_status integer default null,
  p_model text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_route is null or char_length(p_route) not between 1 and 100
    or p_method is null or p_method not in ('GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'SERVER_ACTION')
    or p_success is null
    or p_duration_ms is null or p_duration_ms not between 0 and 120000
    or (p_error_category is not null and char_length(p_error_category) > 80)
    or (p_provider_status is not null and p_provider_status not between 100 and 599)
    or (p_model is not null and char_length(p_model) > 100)
  then
    raise exception 'Invalid telemetry event' using errcode = '22023';
  end if;

  insert into public.app_telemetry_events (
    route, method, success, duration_ms, error_category, provider_status, model
  ) values (
    p_route, p_method, p_success, p_duration_ms, p_error_category, p_provider_status, p_model
  );

  if random() < 0.01 then
    delete from public.app_telemetry_events where created_at < now() - interval '30 days';
  end if;
end;
$$;

revoke all on function public.record_app_telemetry(text, text, boolean, integer, text, integer, text) from public, anon;
grant execute on function public.record_app_telemetry(text, text, boolean, integer, text, integer, text) to authenticated;

create or replace function public.get_admin_operations_metrics(p_window_hours integer default 24)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  result jsonb;
  window_start timestamptz;
begin
  if not public.is_admin() then
    raise exception 'Admin access required' using errcode = '42501';
  end if;
  if p_window_hours not in (24, 168) then
    raise exception 'Invalid metrics window' using errcode = '22023';
  end if;
  window_start := now() - make_interval(hours => p_window_hours);

  with filtered as (
    select * from public.app_telemetry_events where created_at >= window_start
  ),
  route_stats as (
    select route, method, count(*) as requests,
      count(*) filter (where not success) as failures,
      round(100.0 * count(*) filter (where not success) / nullif(count(*), 0), 1) as error_rate,
      percentile_cont(0.50) within group (order by duration_ms) as p50_ms,
      percentile_cont(0.95) within group (order by duration_ms) as p95_ms,
      percentile_cont(0.99) within group (order by duration_ms) as p99_ms
    from filtered group by route, method
  ),
  generation_stats as (
    select model, count(*) as requests,
      count(*) filter (where success) as successes,
      count(*) filter (where not success) as failures,
      round(100.0 * count(*) filter (where not success) / nullif(count(*), 0), 1) as failure_rate,
      percentile_cont(0.50) within group (order by duration_ms) as p50_ms,
      percentile_cont(0.95) within group (order by duration_ms) as p95_ms,
      percentile_cont(0.99) within group (order by duration_ms) as p99_ms
    from filtered where route = 'caption.generate'
    group by model
  ),
  common_errors as (
    select coalesce(error_category, 'Uncategorized') as category, provider_status, count(*) as occurrences
    from filtered where not success
    group by coalesce(error_category, 'Uncategorized'), provider_status
  )
  select jsonb_build_object(
    'windowHours', p_window_hours,
    'since', window_start,
    'totals', jsonb_build_object(
      'requests', (select count(*) from filtered),
      'failures', (select count(*) from filtered where not success),
      'errorRate', coalesce((select round(100.0 * count(*) filter (where not success) / nullif(count(*), 0), 1) from filtered), 0),
      'p50Ms', coalesce((select percentile_cont(0.50) within group (order by duration_ms) from filtered), 0),
      'p95Ms', coalesce((select percentile_cont(0.95) within group (order by duration_ms) from filtered), 0),
      'p99Ms', coalesce((select percentile_cont(0.99) within group (order by duration_ms) from filtered), 0)
    ),
    'routes', coalesce((select jsonb_agg(to_jsonb(route_stats) order by requests desc) from route_stats), '[]'::jsonb),
    'generations', coalesce((select jsonb_agg(to_jsonb(generation_stats) order by requests desc) from generation_stats), '[]'::jsonb),
    'errors', coalesce((select jsonb_agg(to_jsonb(common_errors) order by occurrences desc) from common_errors), '[]'::jsonb)
  ) into result;

  return result;
end;
$$;

revoke all on function public.get_admin_operations_metrics(integer) from public, anon;
grant execute on function public.get_admin_operations_metrics(integer) to authenticated;

commit;
