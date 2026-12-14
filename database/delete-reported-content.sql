-- Proposed for shared production project apbmaxmpvkaltywewlsh. Unapplied.
-- Run only after explicit approval for this migration and target.
begin;

-- A null action on old receipts means the decision was never recorded.
-- Preserve those receipts without inferring an action from current availability.
alter table private.content_reports
  add column review_action text,
  add constraint content_reports_review_action_check check (
    review_action is null
    or (status = 'reviewed' and review_action in ('kept', 'deleted', 'unavailable'))
  );

create or replace function private.admin_review_caption_comment(p_comment_id uuid)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_review private.caption_comment_reviews%rowtype;
  v_now timestamptz;
  v_resolved integer;
begin
  if v_actor is null or not coalesce(public.is_admin(), false) then
    raise exception 'Admin access required.' using errcode = '42501';
  end if;
  if p_comment_id is null then
    raise exception 'Invalid comment.' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('content-report-target:comment:' || p_comment_id::text, 0)
  );
  perform 1 from public.caption_comments where id = p_comment_id for key share;
  if not found then
    raise exception 'This comment is no longer available.' using errcode = 'P0002';
  end if;

  select * into v_review from private.caption_comment_reviews where comment_id = p_comment_id;
  if found and not exists (
    select 1 from private.content_reports
    where target_type = 'comment' and target_id = p_comment_id and status = 'needs_review'
  ) then
    return jsonb_build_object('id', p_comment_id, 'reviewed_at', v_review.reviewed_at,
      'reviewed_by', v_review.reviewed_by, 'resolved_reports', 0);
  end if;

  v_now := clock_timestamp();
  insert into private.caption_comment_reviews(comment_id, reviewed_at, reviewed_by)
    values (p_comment_id, v_now, v_actor)
    on conflict (comment_id) do update set reviewed_at = excluded.reviewed_at,
      reviewed_by = excluded.reviewed_by;
  update private.content_reports set status = 'reviewed', reviewed_at = v_now,
    reviewed_by = v_actor, review_note = '', review_action = 'kept'
    where target_type = 'comment' and target_id = p_comment_id and status = 'needs_review';
  get diagnostics v_resolved = row_count;
  return jsonb_build_object('id', p_comment_id, 'reviewed_at', v_now,
    'reviewed_by', v_actor, 'resolved_reports', v_resolved,
    'review_action', case when v_resolved > 0 then 'kept' else null end);
end;
$$;

create or replace function private.admin_list_content_reports(
  p_filter text default 'needs_review', p_target_type text default 'all',
  p_query text default '', p_limit integer default 25, p_offset integer default 0,
  p_generation_id uuid default null
) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_query text := lower(btrim(coalesce(p_query, '')));
  v_result jsonb;
begin
  if auth.uid() is null or not coalesce(public.is_admin(), false) then
    raise exception 'Admin access required.' using errcode = '42501';
  end if;
  if p_filter is null or p_filter not in ('needs_review', 'all')
    or p_target_type is null or p_target_type not in ('all', 'meme', 'comment')
    or p_limit is null or p_limit < 1 or p_limit > 100
    or p_offset is null or p_offset < 0 or p_offset > 100000
    or char_length(v_query) > 200 then
    raise exception 'Invalid report filters.' using errcode = '22023';
  end if;

  with filtered as materialized (
    select r.id, r.target_type, r.target_id, r.generation_id, r.reason, r.details,
      r.status, r.created_at, r.reporter_id,
      case when r.reporter_id is null then 'Deleted account'
        else coalesce(reporter.username::text, 'Unknown user') end as reporter_name,
      r.target_content, r.meme_caption, r.image_path,
      case when r.target_type = 'meme' then g.id is not null
        else c.id is not null and g.id is not null end as target_available,
      r.reviewed_at, r.reviewed_by,
      case when r.reviewed_at is null then null when r.reviewed_by is null then 'Deleted account'
        else coalesce(reviewer.username::text, 'Unknown user') end as reviewer_name,
      r.review_note, r.review_action
    from private.content_reports r
    left join public.profiles reporter on reporter.user_id = r.reporter_id
    left join public.profiles reviewer on reviewer.user_id = r.reviewed_by
    left join public.ai_generations g on g.id = r.generation_id
    left join public.caption_comments c on r.target_type = 'comment' and c.id = r.target_id
      and c.generation_id = r.generation_id
    where (p_filter = 'all' or r.status = 'needs_review')
      and (p_target_type = 'all' or r.target_type = p_target_type)
      and (p_generation_id is null or r.generation_id = p_generation_id)
      and (v_query = '' or strpos(lower(concat_ws(' ', r.id::text, r.target_id::text,
        r.generation_id::text, r.target_content, r.meme_caption, r.reason, r.details,
        reporter.username::text)), v_query) > 0)
  ), page as (
    select * from filtered order by created_at desc, id desc limit p_limit offset p_offset
  )
  select jsonb_build_object(
    'items', coalesce((select jsonb_agg(to_jsonb(page) order by created_at desc, id desc) from page), '[]'::jsonb),
    'total', (select count(*) from filtered), 'limit', p_limit, 'offset', p_offset,
    'has_more', (select count(*) from filtered) > p_offset + p_limit
  ) into v_result;
  return v_result;
end;
$$;

create or replace function private.admin_review_content_report(p_report_id uuid, p_review_note text default '')
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_note text := btrim(coalesce(p_review_note, ''));
  v_report private.content_reports%rowtype;
  v_now timestamptz;
  v_action text;
  v_resolved integer;
begin
  if v_actor is null or not coalesce(public.is_admin(), false) then
    raise exception 'Admin access required.' using errcode = '42501';
  end if;
  if p_report_id is null or char_length(v_note) > 1000 then
    raise exception 'Invalid report review.' using errcode = '22023';
  end if;
  select * into v_report from private.content_reports where id = p_report_id;
  if not found then
    raise exception 'Report not found.' using errcode = 'P0002';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('content-report-target:' || v_report.target_type || ':' || v_report.target_id::text, 0)
  );
  select * into v_report from private.content_reports where id = p_report_id for update;
  if not found then
    raise exception 'Report not found.' using errcode = 'P0002';
  end if;
  if v_report.status = 'reviewed' then
    return jsonb_build_object('id', v_report.id, 'status', v_report.status,
      'reviewed_at', v_report.reviewed_at, 'reviewed_by', v_report.reviewed_by,
      'resolved_reports', 0, 'review_action', v_report.review_action);
  end if;

  -- Bind the decision to actual target availability. Parent-before-child
  -- locking is consistent with report submission and generation deletion.
  perform 1 from public.ai_generations g where g.id = v_report.generation_id for key share;
  if found and v_report.target_type = 'comment' then
    perform 1 from public.caption_comments c
      where c.id = v_report.target_id and c.generation_id = v_report.generation_id for key share;
  end if;
  v_action := case when found then 'kept' else 'unavailable' end;
  v_now := clock_timestamp();
  if v_action = 'kept' and v_report.target_type = 'comment' then
    insert into private.caption_comment_reviews(comment_id, reviewed_at, reviewed_by)
      values (v_report.target_id, v_now, v_actor)
      on conflict (comment_id) do update set reviewed_at = excluded.reviewed_at,
        reviewed_by = excluded.reviewed_by;
  end if;
  update private.content_reports set status = 'reviewed', reviewed_at = v_now,
    reviewed_by = v_actor, review_note = v_note, review_action = v_action
    where target_type = v_report.target_type and target_id = v_report.target_id and status = 'needs_review';
  get diagnostics v_resolved = row_count;
  return jsonb_build_object('id', v_report.id, 'status', 'reviewed', 'reviewed_at', v_now,
    'reviewed_by', v_actor, 'resolved_reports', v_resolved, 'review_action', v_action);
end;
$$;

create function private.admin_delete_reported_content(
  p_report_id uuid, p_comment_id uuid, p_expected_reviewed_at timestamptz, p_review_note text
) returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_note text := pg_catalog.btrim(coalesce(p_review_note, ''));
  v_report private.content_reports%rowtype;
  v_target_type text;
  v_target_id uuid;
  v_reviewed_at timestamptz;
  v_now timestamptz;
  v_resolved integer;
begin
  if v_actor is null or not coalesce(public.is_admin(), false) then
    raise exception 'Admin access required.' using errcode = '42501';
  end if;
  if (p_report_id is null) = (p_comment_id is null)
    or pg_catalog.char_length(v_note) > 1000
    or (p_report_id is not null and p_expected_reviewed_at is not null)
    or (p_comment_id is not null and v_note <> '') then
    raise exception 'Invalid report review.' using errcode = '22023';
  end if;

  if p_report_id is not null then
    select r.* into v_report from private.content_reports r where r.id = p_report_id;
    if not found then
      raise exception 'Report not found.' using errcode = 'P0002';
    end if;
    v_target_type := v_report.target_type;
    v_target_id := v_report.target_id;
  else
    v_target_type := 'comment';
    v_target_id := p_comment_id;
  end if;

  -- Use the same exact-target lock as report submission and keeping content.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('content-report-target:' || v_target_type || ':' || v_target_id::text, 0)
  );

  if p_report_id is not null then
    select r.* into v_report from private.content_reports r where r.id = p_report_id for update;
    if not found then
      raise exception 'Report not found.' using errcode = 'P0002';
    end if;
    if v_report.target_type is distinct from v_target_type or v_report.target_id is distinct from v_target_id
      or v_report.status <> 'needs_review' then
      raise exception 'This report has changed or was already reviewed.' using errcode = '40001';
    end if;
  else
    perform 1 from public.caption_comments c where c.id = v_target_id;
    if not found then
      raise exception 'This comment is no longer available.' using errcode = 'P0002';
    end if;

    select cr.reviewed_at into v_reviewed_at from private.caption_comment_reviews cr where cr.comment_id = v_target_id;
    if v_reviewed_at is distinct from p_expected_reviewed_at or not exists (
      select 1 from private.content_reports r
      where r.target_type = 'comment' and r.target_id = v_target_id and r.status = 'needs_review'
    ) then
      raise exception 'This comment has changed or was already reviewed.' using errcode = '40001';
    end if;
  end if;

  if v_target_type = 'meme' then
    if not coalesce(public.admin_delete_generation(v_target_id), false) then
      raise exception 'The reported meme is no longer available.' using errcode = 'P0002';
    end if;
  else
    delete from public.caption_comments c where c.id = v_target_id;
    if not found then
      raise exception 'The reported comment is no longer available.' using errcode = 'P0002';
    end if;
  end if;

  -- Reports have no content FK. Keep evidence and previous review receipts,
  -- and resolve open reports only for the selected target.
  v_now := pg_catalog.clock_timestamp();
  update private.content_reports r set status = 'reviewed', reviewed_at = v_now,
    reviewed_by = v_actor, review_note = v_note, review_action = 'deleted'
    where r.target_type = v_target_type and r.target_id = v_target_id and r.status = 'needs_review';
  get diagnostics v_resolved = row_count;
  if v_resolved = 0 then
    raise exception 'The open reports have changed.' using errcode = '40001';
  end if;

  return pg_catalog.jsonb_build_object('id', coalesce(p_report_id, p_comment_id), 'status', 'reviewed',
    'reviewed_at', v_now, 'reviewed_by', v_actor, 'resolved_reports', v_resolved,
    'review_action', 'deleted', 'content_deleted', true);
end;
$$;

create function public.admin_delete_reported_content(
  p_report_id uuid, p_comment_id uuid, p_expected_reviewed_at timestamptz, p_review_note text
) returns jsonb language sql security invoker set search_path = ''
as $$ select private.admin_delete_reported_content(p_report_id, p_comment_id, p_expected_reviewed_at, p_review_note); $$;

revoke all on function private.admin_delete_reported_content(uuid, uuid, timestamptz, text) from public, anon, authenticated, service_role;
revoke all on function public.admin_delete_reported_content(uuid, uuid, timestamptz, text) from public, anon, authenticated, service_role;
grant execute on function private.admin_delete_reported_content(uuid, uuid, timestamptz, text) to authenticated;
grant execute on function public.admin_delete_reported_content(uuid, uuid, timestamptz, text) to authenticated;

commit;
