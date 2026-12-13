-- SELECT-only synthetic verification. No fixtures, role changes, functions or persistent writes.
-- Aggregate/page SELECTs below are copied from the proposed migration and supplied synthetic CTE rows.
with
metrics_preprovider(result) as (
with synthetic_events(id,route,method,success,duration_ms,http_status,error_category,provider_status,model,created_at,chain_context,surface,activity,measurement_version) as (values
 (1::bigint,'caption.generate','POST',true,120000,200,null::text,null::integer,'legacy',now()-interval '23 hours',null::jsonb,null::text,null::text,1::smallint),
 (2,'source.draft.generate','POST',true,241000,200,null,null,'gemini',now()-interval '10 hours',null,'admin_panel','job',2),
 (3,'admin.media.update','PUT',false,100,400,'validation',null,null,now()-interval '9 hours',null,'admin_panel','request',2),
 (4,'studio.run.advance','POST',false,1000,200,'provider_error',429,'gemini',now()-interval '8 hours','{"surface":"prompt_studio","phase":"provider_response","stepIndex":2,"stepCount":3,"stepTitle":"Write","stepDurationMs":990}'::jsonb,'prompt_studio','ai',2),
 (5,'caption.publish','SERVER_ACTION',true,25,null,null,null,null,now()-interval '4 hours',null,null,null,1),
 (6,'image.description.generate','POST',false,0,503,'provider_error',429,'gemini',now()-interval '2 hours',null,'admin_panel','ai',2),
 (7,'source.ingest','POST',true,5000,201,null,null,null,now()-interval '1 minute',null,'admin_panel','request',2),
 (8,'expired.operation','POST',false,999999,500,'expired',null,null,now()-interval '8 days',null,'admin_panel','request',2),
 (9,'caption.generate','POST',true,20,200,null,null,null,now()-interval '6 days',null,'humor_project','request',2),
 (10,'caption.generate','POST',false,50,503,'pre_provider',null,null,now()-interval '1 hour',null,'admin_panel','job',2),
 (11,'source.generate','POST',false,50,503,'pre_provider',null,null,now()-interval '1 hour',null,'admin_panel','job',2),
 (12,'source.article.generate','POST',false,50,503,'pre_provider',null,null,now()-interval '1 hour',null,'admin_panel','job',2),
 (13,'source.event.generate','POST',false,50,503,'pre_provider',null,null,now()-interval '1 hour',null,'admin_panel','job',2),
 (14,'image.description.generate','POST',false,50,503,'pre_provider',null,null,now()-interval '1 hour',null,'admin_panel','job',2),
 (15,'source.suggestions','POST',false,50,503,'pre_provider',null,null,now()-interval '1 hour',null,'admin_panel','job',2),
 (16,'source.draft.metadata','POST',false,50,503,'pre_provider',null,null,now()-interval '1 hour',null,'admin_panel','job',2),
 (17,'source.draft.choices','POST',false,50,503,'pre_provider',null,null,now()-interval '1 hour',null,'admin_panel','job',2),
 (18,'source.draft.poll','POST',true,10,200,null,null,null,now()-interval '1 hour',null,'admin_panel','job',2),
 (19,'image.description.poll','POST',true,10,200,null,null,null,now()-interval '1 hour',null,'admin_panel','job',2),
 (20,'image.description.cached','POST',true,10,200,null,null,null,now()-interval '1 hour',null,'admin_panel','job',2)
),filtered as materialized (
    select * from synthetic_events where created_at>=(now()-interval '24 hours')
  ),route_stats as (
    select route,method,surface,activity,count(*) as requests,count(*) filter(where success) as successes,count(*) filter(where not success) as failures,
      round(100.0*count(*) filter(where not success)/nullif(count(*),0),1) as error_rate,
      percentile_cont(0.50) within group(order by duration_ms) as p50_ms,
      percentile_cont(0.95) within group(order by duration_ms) as p95_ms,
      percentile_cont(0.99) within group(order by duration_ms) as p99_ms
    from filtered group by route,method,surface,activity
  ),generation_stats as (
    select model,surface,activity,route,count(*) as requests,count(*) filter(where success) as successes,count(*) filter(where not success) as failures,
      round(100.0*count(*) filter(where not success)/nullif(count(*),0),1) as failure_rate,
      percentile_cont(0.50) within group(order by duration_ms) as p50_ms,
      percentile_cont(0.95) within group(order by duration_ms) as p95_ms,
      percentile_cont(0.99) within group(order by duration_ms) as p99_ms
    from filtered where route in ('caption.generate','source.generate','source.article.generate','source.event.generate','image.description.generate','source.suggestions','source.draft.metadata','source.draft.choices') or model is not null or activity='ai'
    group by model,surface,activity,route
  ),common_errors as (
    select coalesce(error_category,'Uncategorized') as category,provider_status,count(*) as occurrences
    from filtered where not success group by coalesce(error_category,'Uncategorized'),provider_status
  ),chain_failures as (
    select chain_context-array['stepDurationMs','stepId'] as context,model,provider_status,surface,route,count(*) as failures
    from filtered where not success and (chain_context is not null or route in ('caption.generate','source.generate','source.article.generate','source.event.generate','image.description.generate','source.suggestions','source.draft.metadata','source.draft.choices') or model is not null or activity='ai')
    group by chain_context-array['stepDurationMs','stepId'],model,provider_status,surface,route
  ),status_stats as (
    select http_status as "httpStatus",count(*) as requests,
      count(*) filter(where success) as successes,count(*) filter(where not success) as failures
    from filtered group by http_status
  ),surface_stats as (
    select surface,count(*) as requests,count(*) filter(where success) as successes,count(*) filter(where not success) as failures,
      percentile_cont(0.50) within group(order by duration_ms) as p50_ms,
      percentile_cont(0.95) within group(order by duration_ms) as p95_ms,
      percentile_cont(0.99) within group(order by duration_ms) as p99_ms
    from filtered group by surface
  ),activity_stats as (
    select activity,count(*) as requests,count(*) filter(where success) as successes,count(*) filter(where not success) as failures,
      percentile_cont(0.95) within group(order by duration_ms) as p95_ms
    from filtered group by activity
  )
  select jsonb_build_object(
    'windowHours',24,'since',(now()-interval '24 hours'),'measuredAt',now(),
    'totals',jsonb_build_object(
      'requests',(select count(*) from filtered),'successes',(select count(*) from filtered where success),'failures',(select count(*) from filtered where not success),
      'errorRate',coalesce((select round(100.0*count(*) filter(where not success)/nullif(count(*),0),1) from filtered),0),
      'p50Ms',(select percentile_cont(0.50) within group(order by duration_ms) from filtered),
      'p95Ms',(select percentile_cont(0.95) within group(order by duration_ms) from filtered),
      'p99Ms',(select percentile_cont(0.99) within group(order by duration_ms) from filtered)),
    'routes',coalesce((select jsonb_agg(to_jsonb(route_stats) order by requests desc,route,method,surface,activity) from route_stats),'[]'::jsonb),
    'generations',coalesce((select jsonb_agg(to_jsonb(generation_stats) order by requests desc,route,model,surface,activity) from generation_stats),'[]'::jsonb),
    'chainFailures',coalesce((select jsonb_agg(jsonb_build_object('context',context,'model',model,'providerStatus',provider_status,'surface',surface,'route',route,'failures',failures) order by failures desc,route,model,surface,context::text) from chain_failures),'[]'::jsonb),
    'errors',coalesce((select jsonb_agg(to_jsonb(common_errors) order by occurrences desc,category,provider_status) from common_errors),'[]'::jsonb),
    'httpStatuses',coalesce((select jsonb_agg(to_jsonb(status_stats) order by "httpStatus" nulls last) from status_stats),'[]'::jsonb),
    'surfaces',coalesce((select jsonb_agg(to_jsonb(surface_stats) order by requests desc,surface) from surface_stats),'[]'::jsonb),
    'activities',coalesce((select jsonb_agg(to_jsonb(activity_stats) order by requests desc,activity) from activity_stats),'[]'::jsonb),
    'coverage',jsonb_build_object('measurementVersion',2,'firstEventAt',(select min(created_at) from filtered),'lastEventAt',(select max(created_at) from filtered),
      'legacyEvents',(select count(*) from filtered where measurement_version=1),'legacyDurationSamples',(select count(*) from filtered where measurement_version=1 and duration_ms=120000),
      'unknownSurfaceEvents',(select count(*) from filtered where surface is null),'unknownActivityEvents',(select count(*) from filtered where activity is null)))
),
metrics_24(result) as (
with synthetic_events(id,route,method,success,duration_ms,http_status,error_category,provider_status,model,created_at,chain_context,surface,activity,measurement_version) as (values
 (1::bigint,'caption.generate','POST',true,120000,200,null::text,null::integer,'legacy',now()-interval '23 hours',null::jsonb,null::text,null::text,1::smallint),
 (2,'source.draft.generate','POST',true,241000,200,null,null,'gemini',now()-interval '10 hours',null,'admin_panel','job',2),
 (3,'admin.media.update','PUT',false,100,400,'validation',null,null,now()-interval '9 hours',null,'admin_panel','request',2),
 (4,'studio.run.advance','POST',false,1000,200,'provider_error',429,'gemini',now()-interval '8 hours','{"surface":"prompt_studio","phase":"provider_response","stepIndex":2,"stepCount":3,"stepTitle":"Write","stepDurationMs":990}'::jsonb,'prompt_studio','ai',2),
 (5,'caption.publish','SERVER_ACTION',true,25,null,null,null,null,now()-interval '4 hours',null,null,null,1),
 (6,'image.description.generate','POST',false,0,503,'provider_error',429,'gemini',now()-interval '2 hours',null,'admin_panel','ai',2),
 (7,'source.ingest','POST',true,5000,201,null,null,null,now()-interval '1 minute',null,'admin_panel','request',2),
 (8,'expired.operation','POST',false,999999,500,'expired',null,null,now()-interval '8 days',null,'admin_panel','request',2),
 (9,'caption.generate','POST',true,20,200,null,null,null,now()-interval '6 days',null,'humor_project','request',2)
),filtered as materialized (
    select * from synthetic_events where created_at>=(now()-interval '24 hours')
  ),route_stats as (
    select route,method,surface,activity,count(*) as requests,count(*) filter(where success) as successes,count(*) filter(where not success) as failures,
      round(100.0*count(*) filter(where not success)/nullif(count(*),0),1) as error_rate,
      percentile_cont(0.50) within group(order by duration_ms) as p50_ms,
      percentile_cont(0.95) within group(order by duration_ms) as p95_ms,
      percentile_cont(0.99) within group(order by duration_ms) as p99_ms
    from filtered group by route,method,surface,activity
  ),generation_stats as (
    select model,surface,activity,route,count(*) as requests,count(*) filter(where success) as successes,count(*) filter(where not success) as failures,
      round(100.0*count(*) filter(where not success)/nullif(count(*),0),1) as failure_rate,
      percentile_cont(0.50) within group(order by duration_ms) as p50_ms,
      percentile_cont(0.95) within group(order by duration_ms) as p95_ms,
      percentile_cont(0.99) within group(order by duration_ms) as p99_ms
    from filtered where route in ('caption.generate','source.generate','source.article.generate','source.event.generate','image.description.generate','source.suggestions','source.draft.metadata','source.draft.choices') or model is not null or activity='ai'
    group by model,surface,activity,route
  ),common_errors as (
    select coalesce(error_category,'Uncategorized') as category,provider_status,count(*) as occurrences
    from filtered where not success group by coalesce(error_category,'Uncategorized'),provider_status
  ),chain_failures as (
    select chain_context-array['stepDurationMs','stepId'] as context,model,provider_status,surface,route,count(*) as failures
    from filtered where not success and (chain_context is not null or route in ('caption.generate','source.generate','source.article.generate','source.event.generate','image.description.generate','source.suggestions','source.draft.metadata','source.draft.choices') or model is not null or activity='ai')
    group by chain_context-array['stepDurationMs','stepId'],model,provider_status,surface,route
  ),status_stats as (
    select http_status as "httpStatus",count(*) as requests,
      count(*) filter(where success) as successes,count(*) filter(where not success) as failures
    from filtered group by http_status
  ),surface_stats as (
    select surface,count(*) as requests,count(*) filter(where success) as successes,count(*) filter(where not success) as failures,
      percentile_cont(0.50) within group(order by duration_ms) as p50_ms,
      percentile_cont(0.95) within group(order by duration_ms) as p95_ms,
      percentile_cont(0.99) within group(order by duration_ms) as p99_ms
    from filtered group by surface
  ),activity_stats as (
    select activity,count(*) as requests,count(*) filter(where success) as successes,count(*) filter(where not success) as failures,
      percentile_cont(0.95) within group(order by duration_ms) as p95_ms
    from filtered group by activity
  )
  select jsonb_build_object(
    'windowHours',24,'since',(now()-interval '24 hours'),'measuredAt',now(),
    'totals',jsonb_build_object(
      'requests',(select count(*) from filtered),'successes',(select count(*) from filtered where success),'failures',(select count(*) from filtered where not success),
      'errorRate',coalesce((select round(100.0*count(*) filter(where not success)/nullif(count(*),0),1) from filtered),0),
      'p50Ms',(select percentile_cont(0.50) within group(order by duration_ms) from filtered),
      'p95Ms',(select percentile_cont(0.95) within group(order by duration_ms) from filtered),
      'p99Ms',(select percentile_cont(0.99) within group(order by duration_ms) from filtered)),
    'routes',coalesce((select jsonb_agg(to_jsonb(route_stats) order by requests desc,route,method,surface,activity) from route_stats),'[]'::jsonb),
    'generations',coalesce((select jsonb_agg(to_jsonb(generation_stats) order by requests desc,route,model,surface,activity) from generation_stats),'[]'::jsonb),
    'chainFailures',coalesce((select jsonb_agg(jsonb_build_object('context',context,'model',model,'providerStatus',provider_status,'surface',surface,'route',route,'failures',failures) order by failures desc,route,model,surface,context::text) from chain_failures),'[]'::jsonb),
    'errors',coalesce((select jsonb_agg(to_jsonb(common_errors) order by occurrences desc,category,provider_status) from common_errors),'[]'::jsonb),
    'httpStatuses',coalesce((select jsonb_agg(to_jsonb(status_stats) order by "httpStatus" nulls last) from status_stats),'[]'::jsonb),
    'surfaces',coalesce((select jsonb_agg(to_jsonb(surface_stats) order by requests desc,surface) from surface_stats),'[]'::jsonb),
    'activities',coalesce((select jsonb_agg(to_jsonb(activity_stats) order by requests desc,activity) from activity_stats),'[]'::jsonb),
    'coverage',jsonb_build_object('measurementVersion',2,'firstEventAt',(select min(created_at) from filtered),'lastEventAt',(select max(created_at) from filtered),
      'legacyEvents',(select count(*) from filtered where measurement_version=1),'legacyDurationSamples',(select count(*) from filtered where measurement_version=1 and duration_ms=120000),
      'unknownSurfaceEvents',(select count(*) from filtered where surface is null),'unknownActivityEvents',(select count(*) from filtered where activity is null)))
),
metrics_7d(result) as (
with synthetic_events(id,route,method,success,duration_ms,http_status,error_category,provider_status,model,created_at,chain_context,surface,activity,measurement_version) as (values
 (1::bigint,'caption.generate','POST',true,120000,200,null::text,null::integer,'legacy',now()-interval '23 hours',null::jsonb,null::text,null::text,1::smallint),
 (2,'source.draft.generate','POST',true,241000,200,null,null,'gemini',now()-interval '10 hours',null,'admin_panel','job',2),
 (3,'admin.media.update','PUT',false,100,400,'validation',null,null,now()-interval '9 hours',null,'admin_panel','request',2),
 (4,'studio.run.advance','POST',false,1000,200,'provider_error',429,'gemini',now()-interval '8 hours','{"surface":"prompt_studio","phase":"provider_response","stepIndex":2,"stepCount":3,"stepTitle":"Write","stepDurationMs":990}'::jsonb,'prompt_studio','ai',2),
 (5,'caption.publish','SERVER_ACTION',true,25,null,null,null,null,now()-interval '4 hours',null,null,null,1),
 (6,'image.description.generate','POST',false,0,503,'provider_error',429,'gemini',now()-interval '2 hours',null,'admin_panel','ai',2),
 (7,'source.ingest','POST',true,5000,201,null,null,null,now()-interval '1 minute',null,'admin_panel','request',2),
 (8,'expired.operation','POST',false,999999,500,'expired',null,null,now()-interval '8 days',null,'admin_panel','request',2),
 (9,'caption.generate','POST',true,20,200,null,null,null,now()-interval '6 days',null,'humor_project','request',2)
),filtered as materialized (
    select * from synthetic_events where created_at>=(now()-interval '168 hours')
  ),route_stats as (
    select route,method,surface,activity,count(*) as requests,count(*) filter(where success) as successes,count(*) filter(where not success) as failures,
      round(100.0*count(*) filter(where not success)/nullif(count(*),0),1) as error_rate,
      percentile_cont(0.50) within group(order by duration_ms) as p50_ms,
      percentile_cont(0.95) within group(order by duration_ms) as p95_ms,
      percentile_cont(0.99) within group(order by duration_ms) as p99_ms
    from filtered group by route,method,surface,activity
  ),generation_stats as (
    select model,surface,activity,route,count(*) as requests,count(*) filter(where success) as successes,count(*) filter(where not success) as failures,
      round(100.0*count(*) filter(where not success)/nullif(count(*),0),1) as failure_rate,
      percentile_cont(0.50) within group(order by duration_ms) as p50_ms,
      percentile_cont(0.95) within group(order by duration_ms) as p95_ms,
      percentile_cont(0.99) within group(order by duration_ms) as p99_ms
    from filtered where route in ('caption.generate','source.generate','source.article.generate','source.event.generate','image.description.generate','source.suggestions','source.draft.metadata','source.draft.choices') or model is not null or activity='ai'
    group by model,surface,activity,route
  ),common_errors as (
    select coalesce(error_category,'Uncategorized') as category,provider_status,count(*) as occurrences
    from filtered where not success group by coalesce(error_category,'Uncategorized'),provider_status
  ),chain_failures as (
    select chain_context-array['stepDurationMs','stepId'] as context,model,provider_status,surface,route,count(*) as failures
    from filtered where not success and (chain_context is not null or route in ('caption.generate','source.generate','source.article.generate','source.event.generate','image.description.generate','source.suggestions','source.draft.metadata','source.draft.choices') or model is not null or activity='ai')
    group by chain_context-array['stepDurationMs','stepId'],model,provider_status,surface,route
  ),status_stats as (
    select http_status as "httpStatus",count(*) as requests,
      count(*) filter(where success) as successes,count(*) filter(where not success) as failures
    from filtered group by http_status
  ),surface_stats as (
    select surface,count(*) as requests,count(*) filter(where success) as successes,count(*) filter(where not success) as failures,
      percentile_cont(0.50) within group(order by duration_ms) as p50_ms,
      percentile_cont(0.95) within group(order by duration_ms) as p95_ms,
      percentile_cont(0.99) within group(order by duration_ms) as p99_ms
    from filtered group by surface
  ),activity_stats as (
    select activity,count(*) as requests,count(*) filter(where success) as successes,count(*) filter(where not success) as failures,
      percentile_cont(0.95) within group(order by duration_ms) as p95_ms
    from filtered group by activity
  )
  select jsonb_build_object(
    'windowHours',168,'since',(now()-interval '168 hours'),'measuredAt',now(),
    'totals',jsonb_build_object(
      'requests',(select count(*) from filtered),'successes',(select count(*) from filtered where success),'failures',(select count(*) from filtered where not success),
      'errorRate',coalesce((select round(100.0*count(*) filter(where not success)/nullif(count(*),0),1) from filtered),0),
      'p50Ms',(select percentile_cont(0.50) within group(order by duration_ms) from filtered),
      'p95Ms',(select percentile_cont(0.95) within group(order by duration_ms) from filtered),
      'p99Ms',(select percentile_cont(0.99) within group(order by duration_ms) from filtered)),
    'routes',coalesce((select jsonb_agg(to_jsonb(route_stats) order by requests desc,route,method,surface,activity) from route_stats),'[]'::jsonb),
    'generations',coalesce((select jsonb_agg(to_jsonb(generation_stats) order by requests desc,route,model,surface,activity) from generation_stats),'[]'::jsonb),
    'chainFailures',coalesce((select jsonb_agg(jsonb_build_object('context',context,'model',model,'providerStatus',provider_status,'surface',surface,'route',route,'failures',failures) order by failures desc,route,model,surface,context::text) from chain_failures),'[]'::jsonb),
    'errors',coalesce((select jsonb_agg(to_jsonb(common_errors) order by occurrences desc,category,provider_status) from common_errors),'[]'::jsonb),
    'httpStatuses',coalesce((select jsonb_agg(to_jsonb(status_stats) order by "httpStatus" nulls last) from status_stats),'[]'::jsonb),
    'surfaces',coalesce((select jsonb_agg(to_jsonb(surface_stats) order by requests desc,surface) from surface_stats),'[]'::jsonb),
    'activities',coalesce((select jsonb_agg(to_jsonb(activity_stats) order by requests desc,activity) from activity_stats),'[]'::jsonb),
    'coverage',jsonb_build_object('measurementVersion',2,'firstEventAt',(select min(created_at) from filtered),'lastEventAt',(select max(created_at) from filtered),
      'legacyEvents',(select count(*) from filtered where measurement_version=1),'legacyDurationSamples',(select count(*) from filtered where measurement_version=1 and duration_ms=120000),
      'unknownSurfaceEvents',(select count(*) from filtered where surface is null),'unknownActivityEvents',(select count(*) from filtered where activity is null)))
),
metrics_empty(result) as (
with synthetic_events(id,route,method,success,duration_ms,http_status,error_category,provider_status,model,created_at,chain_context,surface,activity,measurement_version) as (values
 (1::bigint,'caption.generate','POST',true,120000,200,null::text,null::integer,'legacy',now()-interval '23 hours',null::jsonb,null::text,null::text,1::smallint),
 (2,'source.draft.generate','POST',true,241000,200,null,null,'gemini',now()-interval '10 hours',null,'admin_panel','job',2),
 (3,'admin.media.update','PUT',false,100,400,'validation',null,null,now()-interval '9 hours',null,'admin_panel','request',2),
 (4,'studio.run.advance','POST',false,1000,200,'provider_error',429,'gemini',now()-interval '8 hours','{"surface":"prompt_studio","phase":"provider_response","stepIndex":2,"stepCount":3,"stepTitle":"Write","stepDurationMs":990}'::jsonb,'prompt_studio','ai',2),
 (5,'caption.publish','SERVER_ACTION',true,25,null,null,null,null,now()-interval '4 hours',null,null,null,1),
 (6,'image.description.generate','POST',false,0,503,'provider_error',429,'gemini',now()-interval '2 hours',null,'admin_panel','ai',2),
 (7,'source.ingest','POST',true,5000,201,null,null,null,now()-interval '1 minute',null,'admin_panel','request',2),
 (8,'expired.operation','POST',false,999999,500,'expired',null,null,now()-interval '8 days',null,'admin_panel','request',2),
 (9,'caption.generate','POST',true,20,200,null,null,null,now()-interval '6 days',null,'humor_project','request',2)
),filtered as materialized (
    select * from synthetic_events where false and created_at>=(now()-interval '24 hours')
  ),route_stats as (
    select route,method,surface,activity,count(*) as requests,count(*) filter(where success) as successes,count(*) filter(where not success) as failures,
      round(100.0*count(*) filter(where not success)/nullif(count(*),0),1) as error_rate,
      percentile_cont(0.50) within group(order by duration_ms) as p50_ms,
      percentile_cont(0.95) within group(order by duration_ms) as p95_ms,
      percentile_cont(0.99) within group(order by duration_ms) as p99_ms
    from filtered group by route,method,surface,activity
  ),generation_stats as (
    select model,surface,activity,route,count(*) as requests,count(*) filter(where success) as successes,count(*) filter(where not success) as failures,
      round(100.0*count(*) filter(where not success)/nullif(count(*),0),1) as failure_rate,
      percentile_cont(0.50) within group(order by duration_ms) as p50_ms,
      percentile_cont(0.95) within group(order by duration_ms) as p95_ms,
      percentile_cont(0.99) within group(order by duration_ms) as p99_ms
    from filtered where route in ('caption.generate','source.generate','source.article.generate','source.event.generate','image.description.generate','source.suggestions','source.draft.metadata','source.draft.choices') or model is not null or activity='ai'
    group by model,surface,activity,route
  ),common_errors as (
    select coalesce(error_category,'Uncategorized') as category,provider_status,count(*) as occurrences
    from filtered where not success group by coalesce(error_category,'Uncategorized'),provider_status
  ),chain_failures as (
    select chain_context-array['stepDurationMs','stepId'] as context,model,provider_status,surface,route,count(*) as failures
    from filtered where not success and (chain_context is not null or route in ('caption.generate','source.generate','source.article.generate','source.event.generate','image.description.generate','source.suggestions','source.draft.metadata','source.draft.choices') or model is not null or activity='ai')
    group by chain_context-array['stepDurationMs','stepId'],model,provider_status,surface,route
  ),status_stats as (
    select http_status as "httpStatus",count(*) as requests,
      count(*) filter(where success) as successes,count(*) filter(where not success) as failures
    from filtered group by http_status
  ),surface_stats as (
    select surface,count(*) as requests,count(*) filter(where success) as successes,count(*) filter(where not success) as failures,
      percentile_cont(0.50) within group(order by duration_ms) as p50_ms,
      percentile_cont(0.95) within group(order by duration_ms) as p95_ms,
      percentile_cont(0.99) within group(order by duration_ms) as p99_ms
    from filtered group by surface
  ),activity_stats as (
    select activity,count(*) as requests,count(*) filter(where success) as successes,count(*) filter(where not success) as failures,
      percentile_cont(0.95) within group(order by duration_ms) as p95_ms
    from filtered group by activity
  )
  select jsonb_build_object(
    'windowHours',24,'since',(now()-interval '24 hours'),'measuredAt',now(),
    'totals',jsonb_build_object(
      'requests',(select count(*) from filtered),'successes',(select count(*) from filtered where success),'failures',(select count(*) from filtered where not success),
      'errorRate',coalesce((select round(100.0*count(*) filter(where not success)/nullif(count(*),0),1) from filtered),0),
      'p50Ms',(select percentile_cont(0.50) within group(order by duration_ms) from filtered),
      'p95Ms',(select percentile_cont(0.95) within group(order by duration_ms) from filtered),
      'p99Ms',(select percentile_cont(0.99) within group(order by duration_ms) from filtered)),
    'routes',coalesce((select jsonb_agg(to_jsonb(route_stats) order by requests desc,route,method,surface,activity) from route_stats),'[]'::jsonb),
    'generations',coalesce((select jsonb_agg(to_jsonb(generation_stats) order by requests desc,route,model,surface,activity) from generation_stats),'[]'::jsonb),
    'chainFailures',coalesce((select jsonb_agg(jsonb_build_object('context',context,'model',model,'providerStatus',provider_status,'surface',surface,'route',route,'failures',failures) order by failures desc,route,model,surface,context::text) from chain_failures),'[]'::jsonb),
    'errors',coalesce((select jsonb_agg(to_jsonb(common_errors) order by occurrences desc,category,provider_status) from common_errors),'[]'::jsonb),
    'httpStatuses',coalesce((select jsonb_agg(to_jsonb(status_stats) order by "httpStatus" nulls last) from status_stats),'[]'::jsonb),
    'surfaces',coalesce((select jsonb_agg(to_jsonb(surface_stats) order by requests desc,surface) from surface_stats),'[]'::jsonb),
    'activities',coalesce((select jsonb_agg(to_jsonb(activity_stats) order by requests desc,activity) from activity_stats),'[]'::jsonb),
    'coverage',jsonb_build_object('measurementVersion',2,'firstEventAt',(select min(created_at) from filtered),'lastEventAt',(select max(created_at) from filtered),
      'legacyEvents',(select count(*) from filtered where measurement_version=1),'legacyDurationSamples',(select count(*) from filtered where measurement_version=1 and duration_ms=120000),
      'unknownSurfaceEvents',(select count(*) from filtered where surface is null),'unknownActivityEvents',(select count(*) from filtered where activity is null)))
),
page_first(result) as (
with synthetic_events(id,route,method,success,duration_ms,http_status,error_category,provider_status,model,created_at,chain_context,surface,activity,measurement_version) as (values
 (1::bigint,'caption.generate','POST',true,120000,200,null::text,null::integer,'legacy',now()-interval '23 hours',null::jsonb,null::text,null::text,1::smallint),
 (2,'source.draft.generate','POST',true,241000,200,null,null,'gemini',now()-interval '10 hours',null,'admin_panel','job',2),
 (3,'admin.media.update','PUT',false,100,400,'validation',null,null,now()-interval '9 hours',null,'admin_panel','request',2),
 (4,'studio.run.advance','POST',false,1000,200,'provider_error',429,'gemini',now()-interval '8 hours','{"surface":"prompt_studio","phase":"provider_response","stepIndex":2,"stepCount":3,"stepTitle":"Write","stepDurationMs":990}'::jsonb,'prompt_studio','ai',2),
 (5,'caption.publish','SERVER_ACTION',true,25,null,null,null,null,now()-interval '4 hours',null,null,null,1),
 (6,'image.description.generate','POST',false,0,503,'provider_error',429,'gemini',now()-interval '2 hours',null,'admin_panel','ai',2),
 (7,'source.ingest','POST',true,5000,201,null,null,null,now()-interval '1 minute',null,'admin_panel','request',2),
 (8,'expired.operation','POST',false,999999,500,'expired',null,null,now()-interval '8 days',null,'admin_panel','request',2),
 (9,'caption.generate','POST',true,20,200,null,null,null,now()-interval '6 days',null,'humor_project','request',2)
),filtered as (
    select event.id, event.route, event.method, event.http_status, event.success,
      event.duration_ms, event.error_category, event.provider_status, event.model, event.created_at, event.chain_context, event.surface, event.activity, event.measurement_version
    from synthetic_events event
    where event.created_at >= (now()-interval '24 hours')
      and ('all' = 'all' or event.method = 'all')
      and ('all' = 'all' or event.route = 'all')
      and (
        'all' = 'all'
        or ('all' = 'unknown' and event.http_status is null)
        or ('all' = '2xx' and event.http_status between 200 and 299)
        or ('all' = '3xx' and event.http_status between 300 and 399)
        or ('all' = '4xx' and event.http_status between 400 and 499)
        or ('all' = '5xx' and event.http_status between 500 and 599)
      )
  ), ordered as (
    select filtered.*,
      row_number() over (
        order by
          case when 'created_at' = 'created_at' and 'desc' = 'asc' then filtered.created_at end asc nulls last,
          case when 'created_at' = 'created_at' and 'desc' = 'desc' then filtered.created_at end desc nulls last,
          case when 'created_at' = 'http_status' and 'desc' = 'asc' then filtered.http_status end asc nulls last,
          case when 'created_at' = 'http_status' and 'desc' = 'desc' then filtered.http_status end desc nulls last,
          case when 'created_at' = 'method' and 'desc' = 'asc' then filtered.method end asc nulls last,
          case when 'created_at' = 'method' and 'desc' = 'desc' then filtered.method end desc nulls last,
          case when 'created_at' = 'route' and 'desc' = 'asc' then filtered.route end asc nulls last,
          case when 'created_at' = 'route' and 'desc' = 'desc' then filtered.route end desc nulls last,
          filtered.created_at desc,
          filtered.id desc
      ) as page_order
    from filtered
  ), page as (
    select * from ordered
    where page_order > 0 and page_order <= 0 + 2
  )
  select jsonb_build_object(
    'windowHours', 24,
    'total', (select count(*) from filtered),
    'offset', 0,
    'limit', 2,
    'requests', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', page.id,
        'route', page.route,
        'method', page.method,
        'httpStatus', page.http_status,
        'success', page.success,
        'durationMs', page.duration_ms,
        'errorCategory', page.error_category,
        'providerStatus', page.provider_status,
        'model', page.model,
        'createdAt', page.created_at,
        'chainContext', page.chain_context,
        'surface', page.surface,
        'activity', page.activity,
        'measurementVersion', page.measurement_version
      ) order by page.page_order)
      from page
    ), '[]'::jsonb)
  )
),
page_second(result) as (
with synthetic_events(id,route,method,success,duration_ms,http_status,error_category,provider_status,model,created_at,chain_context,surface,activity,measurement_version) as (values
 (1::bigint,'caption.generate','POST',true,120000,200,null::text,null::integer,'legacy',now()-interval '23 hours',null::jsonb,null::text,null::text,1::smallint),
 (2,'source.draft.generate','POST',true,241000,200,null,null,'gemini',now()-interval '10 hours',null,'admin_panel','job',2),
 (3,'admin.media.update','PUT',false,100,400,'validation',null,null,now()-interval '9 hours',null,'admin_panel','request',2),
 (4,'studio.run.advance','POST',false,1000,200,'provider_error',429,'gemini',now()-interval '8 hours','{"surface":"prompt_studio","phase":"provider_response","stepIndex":2,"stepCount":3,"stepTitle":"Write","stepDurationMs":990}'::jsonb,'prompt_studio','ai',2),
 (5,'caption.publish','SERVER_ACTION',true,25,null,null,null,null,now()-interval '4 hours',null,null,null,1),
 (6,'image.description.generate','POST',false,0,503,'provider_error',429,'gemini',now()-interval '2 hours',null,'admin_panel','ai',2),
 (7,'source.ingest','POST',true,5000,201,null,null,null,now()-interval '1 minute',null,'admin_panel','request',2),
 (8,'expired.operation','POST',false,999999,500,'expired',null,null,now()-interval '8 days',null,'admin_panel','request',2),
 (9,'caption.generate','POST',true,20,200,null,null,null,now()-interval '6 days',null,'humor_project','request',2)
),filtered as (
    select event.id, event.route, event.method, event.http_status, event.success,
      event.duration_ms, event.error_category, event.provider_status, event.model, event.created_at, event.chain_context, event.surface, event.activity, event.measurement_version
    from synthetic_events event
    where event.created_at >= (now()-interval '24 hours')
      and ('all' = 'all' or event.method = 'all')
      and ('all' = 'all' or event.route = 'all')
      and (
        'all' = 'all'
        or ('all' = 'unknown' and event.http_status is null)
        or ('all' = '2xx' and event.http_status between 200 and 299)
        or ('all' = '3xx' and event.http_status between 300 and 399)
        or ('all' = '4xx' and event.http_status between 400 and 499)
        or ('all' = '5xx' and event.http_status between 500 and 599)
      )
  ), ordered as (
    select filtered.*,
      row_number() over (
        order by
          case when 'created_at' = 'created_at' and 'desc' = 'asc' then filtered.created_at end asc nulls last,
          case when 'created_at' = 'created_at' and 'desc' = 'desc' then filtered.created_at end desc nulls last,
          case when 'created_at' = 'http_status' and 'desc' = 'asc' then filtered.http_status end asc nulls last,
          case when 'created_at' = 'http_status' and 'desc' = 'desc' then filtered.http_status end desc nulls last,
          case when 'created_at' = 'method' and 'desc' = 'asc' then filtered.method end asc nulls last,
          case when 'created_at' = 'method' and 'desc' = 'desc' then filtered.method end desc nulls last,
          case when 'created_at' = 'route' and 'desc' = 'asc' then filtered.route end asc nulls last,
          case when 'created_at' = 'route' and 'desc' = 'desc' then filtered.route end desc nulls last,
          filtered.created_at desc,
          filtered.id desc
      ) as page_order
    from filtered
  ), page as (
    select * from ordered
    where page_order > 2 and page_order <= 2 + 2
  )
  select jsonb_build_object(
    'windowHours', 24,
    'total', (select count(*) from filtered),
    'offset', 2,
    'limit', 2,
    'requests', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', page.id,
        'route', page.route,
        'method', page.method,
        'httpStatus', page.http_status,
        'success', page.success,
        'durationMs', page.duration_ms,
        'errorCategory', page.error_category,
        'providerStatus', page.provider_status,
        'model', page.model,
        'createdAt', page.created_at,
        'chainContext', page.chain_context,
        'surface', page.surface,
        'activity', page.activity,
        'measurementVersion', page.measurement_version
      ) order by page.page_order)
      from page
    ), '[]'::jsonb)
  )
),
page_2xx(result) as (
with synthetic_events(id,route,method,success,duration_ms,http_status,error_category,provider_status,model,created_at,chain_context,surface,activity,measurement_version) as (values
 (1::bigint,'caption.generate','POST',true,120000,200,null::text,null::integer,'legacy',now()-interval '23 hours',null::jsonb,null::text,null::text,1::smallint),
 (2,'source.draft.generate','POST',true,241000,200,null,null,'gemini',now()-interval '10 hours',null,'admin_panel','job',2),
 (3,'admin.media.update','PUT',false,100,400,'validation',null,null,now()-interval '9 hours',null,'admin_panel','request',2),
 (4,'studio.run.advance','POST',false,1000,200,'provider_error',429,'gemini',now()-interval '8 hours','{"surface":"prompt_studio","phase":"provider_response","stepIndex":2,"stepCount":3,"stepTitle":"Write","stepDurationMs":990}'::jsonb,'prompt_studio','ai',2),
 (5,'caption.publish','SERVER_ACTION',true,25,null,null,null,null,now()-interval '4 hours',null,null,null,1),
 (6,'image.description.generate','POST',false,0,503,'provider_error',429,'gemini',now()-interval '2 hours',null,'admin_panel','ai',2),
 (7,'source.ingest','POST',true,5000,201,null,null,null,now()-interval '1 minute',null,'admin_panel','request',2),
 (8,'expired.operation','POST',false,999999,500,'expired',null,null,now()-interval '8 days',null,'admin_panel','request',2),
 (9,'caption.generate','POST',true,20,200,null,null,null,now()-interval '6 days',null,'humor_project','request',2)
),filtered as (
    select event.id, event.route, event.method, event.http_status, event.success,
      event.duration_ms, event.error_category, event.provider_status, event.model, event.created_at, event.chain_context, event.surface, event.activity, event.measurement_version
    from synthetic_events event
    where event.created_at >= (now()-interval '24 hours')
      and ('all' = 'all' or event.method = 'all')
      and ('all' = 'all' or event.route = 'all')
      and (
        '2xx' = 'all'
        or ('2xx' = 'unknown' and event.http_status is null)
        or ('2xx' = '2xx' and event.http_status between 200 and 299)
        or ('2xx' = '3xx' and event.http_status between 300 and 399)
        or ('2xx' = '4xx' and event.http_status between 400 and 499)
        or ('2xx' = '5xx' and event.http_status between 500 and 599)
      )
  ), ordered as (
    select filtered.*,
      row_number() over (
        order by
          case when 'created_at' = 'created_at' and 'desc' = 'asc' then filtered.created_at end asc nulls last,
          case when 'created_at' = 'created_at' and 'desc' = 'desc' then filtered.created_at end desc nulls last,
          case when 'created_at' = 'http_status' and 'desc' = 'asc' then filtered.http_status end asc nulls last,
          case when 'created_at' = 'http_status' and 'desc' = 'desc' then filtered.http_status end desc nulls last,
          case when 'created_at' = 'method' and 'desc' = 'asc' then filtered.method end asc nulls last,
          case when 'created_at' = 'method' and 'desc' = 'desc' then filtered.method end desc nulls last,
          case when 'created_at' = 'route' and 'desc' = 'asc' then filtered.route end asc nulls last,
          case when 'created_at' = 'route' and 'desc' = 'desc' then filtered.route end desc nulls last,
          filtered.created_at desc,
          filtered.id desc
      ) as page_order
    from filtered
  ), page as (
    select * from ordered
    where page_order > 0 and page_order <= 0 + 100
  )
  select jsonb_build_object(
    'windowHours', 24,
    'total', (select count(*) from filtered),
    'offset', 0,
    'limit', 100,
    'requests', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', page.id,
        'route', page.route,
        'method', page.method,
        'httpStatus', page.http_status,
        'success', page.success,
        'durationMs', page.duration_ms,
        'errorCategory', page.error_category,
        'providerStatus', page.provider_status,
        'model', page.model,
        'createdAt', page.created_at,
        'chainContext', page.chain_context,
        'surface', page.surface,
        'activity', page.activity,
        'measurementVersion', page.measurement_version
      ) order by page.page_order)
      from page
    ), '[]'::jsonb)
  )
),
page_unknown(result) as (
with synthetic_events(id,route,method,success,duration_ms,http_status,error_category,provider_status,model,created_at,chain_context,surface,activity,measurement_version) as (values
 (1::bigint,'caption.generate','POST',true,120000,200,null::text,null::integer,'legacy',now()-interval '23 hours',null::jsonb,null::text,null::text,1::smallint),
 (2,'source.draft.generate','POST',true,241000,200,null,null,'gemini',now()-interval '10 hours',null,'admin_panel','job',2),
 (3,'admin.media.update','PUT',false,100,400,'validation',null,null,now()-interval '9 hours',null,'admin_panel','request',2),
 (4,'studio.run.advance','POST',false,1000,200,'provider_error',429,'gemini',now()-interval '8 hours','{"surface":"prompt_studio","phase":"provider_response","stepIndex":2,"stepCount":3,"stepTitle":"Write","stepDurationMs":990}'::jsonb,'prompt_studio','ai',2),
 (5,'caption.publish','SERVER_ACTION',true,25,null,null,null,null,now()-interval '4 hours',null,null,null,1),
 (6,'image.description.generate','POST',false,0,503,'provider_error',429,'gemini',now()-interval '2 hours',null,'admin_panel','ai',2),
 (7,'source.ingest','POST',true,5000,201,null,null,null,now()-interval '1 minute',null,'admin_panel','request',2),
 (8,'expired.operation','POST',false,999999,500,'expired',null,null,now()-interval '8 days',null,'admin_panel','request',2),
 (9,'caption.generate','POST',true,20,200,null,null,null,now()-interval '6 days',null,'humor_project','request',2)
),filtered as (
    select event.id, event.route, event.method, event.http_status, event.success,
      event.duration_ms, event.error_category, event.provider_status, event.model, event.created_at, event.chain_context, event.surface, event.activity, event.measurement_version
    from synthetic_events event
    where event.created_at >= (now()-interval '24 hours')
      and ('all' = 'all' or event.method = 'all')
      and ('all' = 'all' or event.route = 'all')
      and (
        'unknown' = 'all'
        or ('unknown' = 'unknown' and event.http_status is null)
        or ('unknown' = '2xx' and event.http_status between 200 and 299)
        or ('unknown' = '3xx' and event.http_status between 300 and 399)
        or ('unknown' = '4xx' and event.http_status between 400 and 499)
        or ('unknown' = '5xx' and event.http_status between 500 and 599)
      )
  ), ordered as (
    select filtered.*,
      row_number() over (
        order by
          case when 'created_at' = 'created_at' and 'desc' = 'asc' then filtered.created_at end asc nulls last,
          case when 'created_at' = 'created_at' and 'desc' = 'desc' then filtered.created_at end desc nulls last,
          case when 'created_at' = 'http_status' and 'desc' = 'asc' then filtered.http_status end asc nulls last,
          case when 'created_at' = 'http_status' and 'desc' = 'desc' then filtered.http_status end desc nulls last,
          case when 'created_at' = 'method' and 'desc' = 'asc' then filtered.method end asc nulls last,
          case when 'created_at' = 'method' and 'desc' = 'desc' then filtered.method end desc nulls last,
          case when 'created_at' = 'route' and 'desc' = 'asc' then filtered.route end asc nulls last,
          case when 'created_at' = 'route' and 'desc' = 'desc' then filtered.route end desc nulls last,
          filtered.created_at desc,
          filtered.id desc
      ) as page_order
    from filtered
  ), page as (
    select * from ordered
    where page_order > 0 and page_order <= 0 + 100
  )
  select jsonb_build_object(
    'windowHours', 24,
    'total', (select count(*) from filtered),
    'offset', 0,
    'limit', 100,
    'requests', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', page.id,
        'route', page.route,
        'method', page.method,
        'httpStatus', page.http_status,
        'success', page.success,
        'durationMs', page.duration_ms,
        'errorCategory', page.error_category,
        'providerStatus', page.provider_status,
        'model', page.model,
        'createdAt', page.created_at,
        'chainContext', page.chain_context,
        'surface', page.surface,
        'activity', page.activity,
        'measurementVersion', page.measurement_version
      ) order by page.page_order)
      from page
    ), '[]'::jsonb)
  )
),
page_filtered(result) as (
with synthetic_events(id,route,method,success,duration_ms,http_status,error_category,provider_status,model,created_at,chain_context,surface,activity,measurement_version) as (values
 (1::bigint,'caption.generate','POST',true,120000,200,null::text,null::integer,'legacy',now()-interval '23 hours',null::jsonb,null::text,null::text,1::smallint),
 (2,'source.draft.generate','POST',true,241000,200,null,null,'gemini',now()-interval '10 hours',null,'admin_panel','job',2),
 (3,'admin.media.update','PUT',false,100,400,'validation',null,null,now()-interval '9 hours',null,'admin_panel','request',2),
 (4,'studio.run.advance','POST',false,1000,200,'provider_error',429,'gemini',now()-interval '8 hours','{"surface":"prompt_studio","phase":"provider_response","stepIndex":2,"stepCount":3,"stepTitle":"Write","stepDurationMs":990}'::jsonb,'prompt_studio','ai',2),
 (5,'caption.publish','SERVER_ACTION',true,25,null,null,null,null,now()-interval '4 hours',null,null,null,1),
 (6,'image.description.generate','POST',false,0,503,'provider_error',429,'gemini',now()-interval '2 hours',null,'admin_panel','ai',2),
 (7,'source.ingest','POST',true,5000,201,null,null,null,now()-interval '1 minute',null,'admin_panel','request',2),
 (8,'expired.operation','POST',false,999999,500,'expired',null,null,now()-interval '8 days',null,'admin_panel','request',2),
 (9,'caption.generate','POST',true,20,200,null,null,null,now()-interval '6 days',null,'humor_project','request',2)
),filtered as (
    select event.id, event.route, event.method, event.http_status, event.success,
      event.duration_ms, event.error_category, event.provider_status, event.model, event.created_at, event.chain_context, event.surface, event.activity, event.measurement_version
    from synthetic_events event
    where event.created_at >= (now()-interval '24 hours')
      and ('POST' = 'all' or event.method = 'POST')
      and ('source.draft.generate' = 'all' or event.route = 'source.draft.generate')
      and (
        'all' = 'all'
        or ('all' = 'unknown' and event.http_status is null)
        or ('all' = '2xx' and event.http_status between 200 and 299)
        or ('all' = '3xx' and event.http_status between 300 and 399)
        or ('all' = '4xx' and event.http_status between 400 and 499)
        or ('all' = '5xx' and event.http_status between 500 and 599)
      )
  ), ordered as (
    select filtered.*,
      row_number() over (
        order by
          case when 'created_at' = 'created_at' and 'desc' = 'asc' then filtered.created_at end asc nulls last,
          case when 'created_at' = 'created_at' and 'desc' = 'desc' then filtered.created_at end desc nulls last,
          case when 'created_at' = 'http_status' and 'desc' = 'asc' then filtered.http_status end asc nulls last,
          case when 'created_at' = 'http_status' and 'desc' = 'desc' then filtered.http_status end desc nulls last,
          case when 'created_at' = 'method' and 'desc' = 'asc' then filtered.method end asc nulls last,
          case when 'created_at' = 'method' and 'desc' = 'desc' then filtered.method end desc nulls last,
          case when 'created_at' = 'route' and 'desc' = 'asc' then filtered.route end asc nulls last,
          case when 'created_at' = 'route' and 'desc' = 'desc' then filtered.route end desc nulls last,
          filtered.created_at desc,
          filtered.id desc
      ) as page_order
    from filtered
  ), page as (
    select * from ordered
    where page_order > 0 and page_order <= 0 + 100
  )
  select jsonb_build_object(
    'windowHours', 24,
    'total', (select count(*) from filtered),
    'offset', 0,
    'limit', 100,
    'requests', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', page.id,
        'route', page.route,
        'method', page.method,
        'httpStatus', page.http_status,
        'success', page.success,
        'durationMs', page.duration_ms,
        'errorCategory', page.error_category,
        'providerStatus', page.provider_status,
        'model', page.model,
        'createdAt', page.created_at,
        'chainContext', page.chain_context,
        'surface', page.surface,
        'activity', page.activity,
        'measurementVersion', page.measurement_version
      ) order by page.page_order)
      from page
    ), '[]'::jsonb)
  )
),
page_sorted(result) as (
with synthetic_events(id,route,method,success,duration_ms,http_status,error_category,provider_status,model,created_at,chain_context,surface,activity,measurement_version) as (values
 (1::bigint,'caption.generate','POST',true,120000,200,null::text,null::integer,'legacy',now()-interval '23 hours',null::jsonb,null::text,null::text,1::smallint),
 (2,'source.draft.generate','POST',true,241000,200,null,null,'gemini',now()-interval '10 hours',null,'admin_panel','job',2),
 (3,'admin.media.update','PUT',false,100,400,'validation',null,null,now()-interval '9 hours',null,'admin_panel','request',2),
 (4,'studio.run.advance','POST',false,1000,200,'provider_error',429,'gemini',now()-interval '8 hours','{"surface":"prompt_studio","phase":"provider_response","stepIndex":2,"stepCount":3,"stepTitle":"Write","stepDurationMs":990}'::jsonb,'prompt_studio','ai',2),
 (5,'caption.publish','SERVER_ACTION',true,25,null,null,null,null,now()-interval '4 hours',null,null,null,1),
 (6,'image.description.generate','POST',false,0,503,'provider_error',429,'gemini',now()-interval '2 hours',null,'admin_panel','ai',2),
 (7,'source.ingest','POST',true,5000,201,null,null,null,now()-interval '1 minute',null,'admin_panel','request',2),
 (8,'expired.operation','POST',false,999999,500,'expired',null,null,now()-interval '8 days',null,'admin_panel','request',2),
 (9,'caption.generate','POST',true,20,200,null,null,null,now()-interval '6 days',null,'humor_project','request',2)
),filtered as (
    select event.id, event.route, event.method, event.http_status, event.success,
      event.duration_ms, event.error_category, event.provider_status, event.model, event.created_at, event.chain_context, event.surface, event.activity, event.measurement_version
    from synthetic_events event
    where event.created_at >= (now()-interval '24 hours')
      and ('all' = 'all' or event.method = 'all')
      and ('all' = 'all' or event.route = 'all')
      and (
        'all' = 'all'
        or ('all' = 'unknown' and event.http_status is null)
        or ('all' = '2xx' and event.http_status between 200 and 299)
        or ('all' = '3xx' and event.http_status between 300 and 399)
        or ('all' = '4xx' and event.http_status between 400 and 499)
        or ('all' = '5xx' and event.http_status between 500 and 599)
      )
  ), ordered as (
    select filtered.*,
      row_number() over (
        order by
          case when 'http_status' = 'created_at' and 'asc' = 'asc' then filtered.created_at end asc nulls last,
          case when 'http_status' = 'created_at' and 'asc' = 'desc' then filtered.created_at end desc nulls last,
          case when 'http_status' = 'http_status' and 'asc' = 'asc' then filtered.http_status end asc nulls last,
          case when 'http_status' = 'http_status' and 'asc' = 'desc' then filtered.http_status end desc nulls last,
          case when 'http_status' = 'method' and 'asc' = 'asc' then filtered.method end asc nulls last,
          case when 'http_status' = 'method' and 'asc' = 'desc' then filtered.method end desc nulls last,
          case when 'http_status' = 'route' and 'asc' = 'asc' then filtered.route end asc nulls last,
          case when 'http_status' = 'route' and 'asc' = 'desc' then filtered.route end desc nulls last,
          filtered.created_at desc,
          filtered.id desc
      ) as page_order
    from filtered
  ), page as (
    select * from ordered
    where page_order > 0 and page_order <= 0 + 100
  )
  select jsonb_build_object(
    'windowHours', 24,
    'total', (select count(*) from filtered),
    'offset', 0,
    'limit', 100,
    'requests', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', page.id,
        'route', page.route,
        'method', page.method,
        'httpStatus', page.http_status,
        'success', page.success,
        'durationMs', page.duration_ms,
        'errorCategory', page.error_category,
        'providerStatus', page.provider_status,
        'model', page.model,
        'createdAt', page.created_at,
        'chainContext', page.chain_context,
        'surface', page.surface,
        'activity', page.activity,
        'measurementVersion', page.measurement_version
      ) order by page.page_order)
      from page
    ), '[]'::jsonb)
  )
)
select check_name,passed from (values
 ('all eight pre-provider model-null AI job routes are measured',(select (select count(*) from jsonb_array_elements(result->'generations') g where g->>'activity'='job' and g->>'model' is null)=8 from metrics_preprovider)),
 ('pre-provider model-null AI job failures are included',(select (select count(*) from jsonb_array_elements(result->'chainFailures') f where f->>'model' is null and f->>'failures'='1')=8 from metrics_preprovider)),
 ('polling and cached work are not AI operations',(select not exists(select 1 from jsonb_array_elements(result->'generations') g where g->>'route' in ('source.draft.poll','image.description.poll','image.description.cached')) from metrics_preprovider)),
 ('route groups retain app and activity dimensions',(select (select count(*) from jsonb_array_elements(result->'routes') r where r->>'route'='caption.generate')=2 and exists(select 1 from jsonb_array_elements(result->'routes') r where r->>'route'='caption.generate' and r->>'surface'='humor_project' and r->>'activity'='request') from metrics_7d)),
 ('24-hour window excludes old events',(select result#>>'{totals,requests}'='7' from metrics_24)),
 ('7-day window includes previous-week events',(select result#>>'{totals,requests}'='8' from metrics_7d)),
 ('outcome counts include HTTP200 business failures',(select result#>>'{totals,successes}'='4' and result#>>'{totals,failures}'='3' and result#>>'{totals,errorRate}'='42.9' from metrics_24)),
 ('slow operation is not clipped at two minutes',(select result#>>'{totals,p50Ms}'='1000' and abs((result#>>'{totals,p95Ms}')::numeric-204700)<0.001 from metrics_24)),
 ('all four AI operation groups are included',(select jsonb_array_length(result->'generations')=4 from metrics_24)),
 ('background draft model latency stays 241000ms',(select exists(select 1 from jsonb_array_elements(result->'generations') g where g->>'route'='source.draft.generate' and g->>'surface'='admin_panel' and g->>'activity'='job' and (g->>'p95_ms')::numeric=241000) from metrics_24)),
 ('all distinct apps and unknown historical app retained',(select jsonb_array_length(result->'surfaces')=3 and exists(select 1 from jsonb_array_elements(result->'surfaces') a where a->>'surface' is null and a->>'requests'='2') from metrics_24)),
 ('all activities and unknown historical activity retained',(select jsonb_array_length(result->'activities')=4 from metrics_24)),
 ('HTTP statuses stay independent from outcomes',(select exists(select 1 from jsonb_array_elements(result->'httpStatuses') h where h->>'httpStatus'='200' and h->>'requests'='3' and h->>'failures'='1') from metrics_24)),
 ('legacy and potentially clipped coverage counted honestly',(select result#>>'{coverage,legacyEvents}'='2' and result#>>'{coverage,legacyDurationSamples}'='1' and result#>>'{coverage,unknownSurfaceEvents}'='2' from metrics_24)),
 ('non-caption chain failures included',(select jsonb_array_length(result->'chainFailures')=2 and exists(select 1 from jsonb_array_elements(result->'chainFailures') f where f->>'route'='studio.run.advance' and f#>>'{context,stepIndex}'='2') from metrics_24)),
 ('failure duration removed only from grouped key',(select not exists(select 1 from jsonb_array_elements(result->'chainFailures') f where (f->'context') ? 'stepDurationMs') from metrics_24)),
 ('empty window has zero counts and unknown latency',(select result#>>'{totals,requests}'='0' and result#>'{totals,p50Ms}'='null'::jsonb and result#>'{totals,p95Ms}'='null'::jsonb and result#>'{totals,p99Ms}'='null'::jsonb from metrics_empty)),
 ('empty breakdowns are arrays',(select result->'routes'='[]'::jsonb and result->'generations'='[]'::jsonb and result->'chainFailures'='[]'::jsonb and result->'httpStatuses'='[]'::jsonb from metrics_empty)),
 ('request pages keep filtered total and stable descending IDs',(select result->>'total'='7' and result#>>'{requests,0,id}'='7' and result#>>'{requests,1,id}'='6' from page_first)),
 ('second page has no first-page IDs',(select result#>>'{requests,0,id}'='5' and result#>>'{requests,1,id}'='4' from page_second)),
 ('2xx filter retains business-failed HTTP200 request',(select result->>'total'='4' and exists(select 1 from jsonb_array_elements(result->'requests') r where r->>'id'='4' and r->>'success'='false') from page_2xx)),
 ('unknown HTTP status is filterable',(select result->>'total'='1' and result#>>'{requests,0,id}'='5' from page_unknown)),
 ('route and method filters apply before pagination',(select result->>'total'='1' and result#>>'{requests,0,id}'='2' from page_filtered)),
 ('new request fields preserve provenance and real duration',(select result#>>'{requests,0,surface}'='admin_panel' and result#>>'{requests,0,activity}'='job' and result#>>'{requests,0,measurementVersion}'='2' and result#>>'{requests,0,durationMs}'='241000' from page_filtered)),
 ('null status sorts last',(select result#>>'{requests,6,id}'='5' from page_sorted))
) checks(check_name,passed);
