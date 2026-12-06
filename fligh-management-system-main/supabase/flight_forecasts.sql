-- Add shared, editable annual flight forecasts without changing flight records.
-- Run once in Supabase Dashboard > SQL Editor after deploying the matching UI.

create table if not exists public.flight_forecasts (
  forecast_year integer primary key check (forecast_year between 2000 and 2200),
  base_year integer not null check (base_year between 2000 and 2200),
  growth_rate numeric(10, 6) not null,
  forecast_method text not null,
  created_by text not null,
  updated_by text not null,
  updated_at timestamptz not null default now(),
  check (forecast_year > base_year)
);

create table if not exists public.flight_forecast_months (
  forecast_year integer not null references public.flight_forecasts(forecast_year) on delete cascade,
  month smallint not null check (month between 1 and 12),
  flight_count integer not null check (flight_count >= 0),
  primary key (forecast_year, month)
);

alter table public.flight_forecasts enable row level security;
alter table public.flight_forecast_months enable row level security;

revoke all on table public.flight_forecasts from anon, authenticated;
revoke all on table public.flight_forecast_months from anon, authenticated;

create or replace function public.list_flight_forecasts(p_session_id uuid)
returns table (
  forecast_year integer,
  base_year integer,
  growth_rate numeric,
  forecast_method text,
  updated_by text,
  updated_at timestamptz,
  month smallint,
  flight_count integer
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1
    from public.app_sessions s
    join public.app_users u on u.user_id = s.user_id
    where s.session_id = p_session_id
      and s.expires_at > pg_catalog.now()
      and u.is_active = true
  ) then
    raise exception 'A valid application session is required.';
  end if;

  return query
  select f.forecast_year, f.base_year, f.growth_rate, f.forecast_method,
         f.updated_by, f.updated_at, m.month, m.flight_count
  from public.flight_forecasts f
  join public.flight_forecast_months m on m.forecast_year = f.forecast_year
  order by f.forecast_year desc, m.month;
end;
$$;

create or replace function public.save_flight_forecast(
  p_session_id uuid,
  p_forecast_year integer,
  p_base_year integer,
  p_growth_rate numeric,
  p_forecast_method text,
  p_months jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor text;
  v_row_count integer;
  v_month_count integer;
  v_min_month integer;
  v_max_month integer;
  v_counts_valid boolean;
begin
  select s.username into v_actor
  from public.app_sessions s
  join public.app_users u on u.user_id = s.user_id
  where s.session_id = p_session_id
    and s.expires_at > pg_catalog.now()
    and u.is_active = true
    and u.role = 'admin';

  if v_actor is null then
    raise exception 'Administrator access is required to save a forecast.';
  end if;

  if p_forecast_year is null or p_base_year is null or p_forecast_year <= p_base_year then
    raise exception 'Forecast year must be later than its historical base year.';
  end if;
  if p_forecast_method is null or pg_catalog.length(pg_catalog.btrim(p_forecast_method)) = 0 then
    raise exception 'A forecast method is required.';
  end if;
  if p_growth_rate is null or p_growth_rate <= -1 then
    raise exception 'Growth rate must be greater than -100 percent.';
  end if;
  if pg_catalog.jsonb_typeof(p_months) is distinct from 'array'
     or pg_catalog.jsonb_array_length(p_months) <> 12 then
    raise exception 'A forecast must include all 12 months.';
  end if;

  select pg_catalog.count(*), pg_catalog.count(distinct x.month),
         pg_catalog.min(x.month), pg_catalog.max(x.month),
         pg_catalog.bool_and(x.flight_count is not null and x.flight_count >= 0)
  into v_row_count, v_month_count, v_min_month, v_max_month, v_counts_valid
  from pg_catalog.jsonb_to_recordset(p_months) as x(month integer, flight_count integer);

  if v_row_count <> 12 or v_month_count <> 12 or v_min_month <> 1 or v_max_month <> 12
     or v_counts_valid is distinct from true then
    raise exception 'Forecast months must be unique, numbered 1 through 12, with nonnegative flight counts.';
  end if;

  insert into public.flight_forecasts (
    forecast_year, base_year, growth_rate, forecast_method, created_by, updated_by
  ) values (
    p_forecast_year, p_base_year, p_growth_rate, p_forecast_method, v_actor, v_actor
  )
  on conflict (forecast_year) do update set
    base_year = excluded.base_year,
    growth_rate = excluded.growth_rate,
    forecast_method = excluded.forecast_method,
    updated_by = excluded.updated_by,
    updated_at = pg_catalog.now();

  delete from public.flight_forecast_months where forecast_year = p_forecast_year;
  insert into public.flight_forecast_months (forecast_year, month, flight_count)
  select p_forecast_year, x.month::smallint, x.flight_count
  from pg_catalog.jsonb_to_recordset(p_months) as x(month integer, flight_count integer);

  insert into public.audit_log (actor_username, action, entity_type, entity_id, summary, details)
  values (
    v_actor,
    'forecast.save',
    'flight_forecast',
    p_forecast_year::text,
    'Saved flight forecast for ' || p_forecast_year::text,
    pg_catalog.jsonb_build_object(
      'base_year', p_base_year,
      'growth_rate', p_growth_rate,
      'forecast_method', p_forecast_method
    )
  );
end;
$$;

revoke execute on function public.list_flight_forecasts(uuid) from public;
revoke execute on function public.save_flight_forecast(uuid, integer, integer, numeric, text, jsonb) from public;
grant execute on function public.list_flight_forecasts(uuid) to anon, authenticated;
grant execute on function public.save_flight_forecast(uuid, integer, integer, numeric, text, jsonb) to anon, authenticated;
