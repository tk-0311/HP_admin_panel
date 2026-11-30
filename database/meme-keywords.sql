-- Applied with explicit user approval to shared Supabase project apbmaxmpvkaltywewlsh.
-- Migration: 20261118015223_admin_meme_keywords (2026-11-18 UTC / 2026-11-17 America/New_York).
-- Historical setup: do not rerun against the project where it is already applied.
-- Adds the admin keyword catalog, published-pair assignments, and bounded admin RPCs.
-- Seeds only the eight agreed catalog labels. Existing captions/drafts remain unchanged.
-- No AI-generation contract migration or automatic keyword backfill is included.
begin;

create table public.meme_keywords (
  id uuid primary key default gen_random_uuid(),
  name text not null check (
    char_length(name) between 1 and 32
    and name = btrim(name)
    and name = regexp_replace(name, '\s+', ' ', 'g')
  ),
  description text not null check (
    char_length(description) between 1 and 220 and description = btrim(description)
  ),
  active boolean not null default true,
  sort_order integer not null check (sort_order between 0 and 1000000),
  revision integer not null default 1 check (revision > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null
);
create unique index meme_keywords_name_unique on public.meme_keywords (lower(name));
create index meme_keywords_sort_order_idx on public.meme_keywords (sort_order, id);
create index meme_keywords_created_by_idx on public.meme_keywords (created_by) where created_by is not null;
create index meme_keywords_updated_by_idx on public.meme_keywords (updated_by) where updated_by is not null;

create table public.meme_keyword_assignments (
  generation_id uuid not null references public.ai_generations(id) on delete cascade,
  keyword_id uuid not null references public.meme_keywords(id) on delete restrict,
  source text not null default 'admin' check (source in ('admin', 'ai')),
  assigned_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (generation_id, keyword_id)
);
create index meme_keyword_assignments_keyword_idx on public.meme_keyword_assignments (keyword_id, generation_id);
create index meme_keyword_assignments_assigned_by_idx on public.meme_keyword_assignments (assigned_by) where assigned_by is not null;

alter table public.meme_keywords enable row level security;
alter table public.meme_keyword_assignments enable row level security;
revoke all on public.meme_keywords, public.meme_keyword_assignments from public, anon, authenticated;
grant select on public.meme_keywords, public.meme_keyword_assignments to authenticated;

create policy meme_keywords_admin_read on public.meme_keywords
  for select to authenticated
  using ((select auth.uid()) is not null and (select public.is_admin()));
create policy meme_keyword_assignments_admin_read on public.meme_keyword_assignments
  for select to authenticated
  using ((select auth.uid()) is not null and (select public.is_admin()));

-- The catalog is admin-only in this feature. A future Personal/AI integration
-- should introduce an explicit read contract rather than exposing audit columns.
create function public.admin_list_meme_keywords() returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
declare result jsonb;
begin
  if auth.uid() is null or not coalesce(public.is_admin(), false) then
    raise exception 'Admin access required' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'keywords', coalesce(jsonb_agg(jsonb_build_object(
      'id', k.id, 'name', k.name, 'description', k.description,
      'active', k.active, 'sort_order', k.sort_order, 'revision', k.revision,
      'usage_count', (select count(*) from public.meme_keyword_assignments a where a.keyword_id = k.id),
      'updated_at', k.updated_at
    ) order by k.sort_order, k.id), '[]'::jsonb),
    'total', count(*)
  ) into result from public.meme_keywords k;
  return result;
end;
$$;

-- Privileged mutation functions live in the unexposed private schema. The
-- public invoker wrappers expose only these guarded, fixed operations to RPC.
create function private.admin_save_meme_keyword(
  p_id uuid, p_name text, p_description text, p_active boolean,
  p_expected_revision integer
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  saved_id uuid;
  current_revision integer;
  normalized_name text := regexp_replace(btrim(p_name), '\s+', ' ', 'g');
  normalized_description text := btrim(p_description);
begin
  if actor is null or not coalesce(public.is_admin(), false) then
    raise exception 'Admin access required' using errcode = '42501';
  end if;
  if normalized_name is null or char_length(normalized_name) not between 1 and 32
    or normalized_description is null or char_length(normalized_description) not between 1 and 220
    or p_active is null
    or (p_id is null and p_expected_revision is not null)
    or (p_id is not null and (p_expected_revision is null or p_expected_revision < 1)) then
    raise exception 'Invalid keyword details' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('meme-keywords:catalog', 0));
  if p_id is null then
    if (select count(*) from public.meme_keywords) >= 500 then
      raise exception 'The keyword catalog is limited to 500 entries' using errcode = '22023';
    end if;
    insert into public.meme_keywords (name, description, active, sort_order, created_by, updated_by)
      values (normalized_name, normalized_description, p_active,
        coalesce((select max(sort_order) + 1 from public.meme_keywords), 0), actor, actor)
      returning id into saved_id;
  else
    select revision into current_revision from public.meme_keywords where id = p_id for update;
    if not found then raise exception 'Keyword not found' using errcode = 'P0002'; end if;
    if current_revision <> p_expected_revision then
      raise exception 'This keyword changed. Reload it before saving.' using errcode = '40001';
    end if;
    update public.meme_keywords set
      name = normalized_name, description = normalized_description, active = p_active,
      revision = revision + 1, updated_at = now(), updated_by = actor
      where id = p_id returning id into saved_id;
  end if;
  return saved_id;
end;
$$;
create function public.admin_save_meme_keyword(
  p_id uuid, p_name text, p_description text, p_active boolean,
  p_expected_revision integer
) returns uuid language sql security invoker set search_path = '' as $$
  select private.admin_save_meme_keyword(p_id, p_name, p_description, p_active, p_expected_revision);
$$;

create function private.admin_reorder_meme_keywords(p_ids uuid[], p_expected_ids uuid[]) returns boolean
language plpgsql security definer set search_path = '' as $$
declare current_ids uuid[];
begin
  if auth.uid() is null or not coalesce(public.is_admin(), false) then
    raise exception 'Admin access required' using errcode = '42501';
  end if;
  if p_ids is null or p_expected_ids is null
    or cardinality(p_ids) > 500 or cardinality(p_expected_ids) > 500
    or coalesce(array_ndims(p_ids), 1) <> 1 or coalesce(array_ndims(p_expected_ids), 1) <> 1
    or coalesce(array_lower(p_ids, 1), 1) <> 1 or coalesce(array_lower(p_expected_ids, 1), 1) <> 1
    or array_position(p_ids, null) is not null or array_position(p_expected_ids, null) is not null
    or (select count(distinct id) from unnest(p_ids) as requested(id)) <> cardinality(p_ids)
    or (select count(distinct id) from unnest(p_expected_ids) as expected(id)) <> cardinality(p_expected_ids) then
    raise exception 'Use each keyword once in the complete catalog order' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('meme-keywords:catalog', 0));
  select coalesce(array_agg(id order by sort_order, id), '{}'::uuid[]) into current_ids
    from public.meme_keywords;
  if current_ids is distinct from p_expected_ids then
    raise exception 'The keyword order changed. Reload before reordering.' using errcode = '40001';
  end if;
  if cardinality(p_ids) <> cardinality(current_ids)
    or not (p_ids @> current_ids and p_ids <@ current_ids) then
    raise exception 'Use each keyword once in the complete catalog order' using errcode = '22023';
  end if;
  if p_ids = current_ids then return true; end if;
  update public.meme_keywords k set
    sort_order = (requested.position - 1)::integer,
    revision = k.revision + 1, updated_at = now(), updated_by = auth.uid()
    from unnest(p_ids) with ordinality as requested(id, position)
    where k.id = requested.id and k.sort_order <> requested.position - 1;
  return true;
end;
$$;
create function public.admin_reorder_meme_keywords(p_ids uuid[], p_expected_ids uuid[]) returns boolean
language sql security invoker set search_path = '' as $$
  select private.admin_reorder_meme_keywords(p_ids, p_expected_ids);
$$;

create function private.admin_delete_meme_keyword(p_id uuid, p_expected_revision integer) returns boolean
language plpgsql security definer set search_path = '' as $$
declare current_revision integer;
begin
  if auth.uid() is null or not coalesce(public.is_admin(), false) then
    raise exception 'Admin access required' using errcode = '42501';
  end if;
  if p_id is null or p_expected_revision is null or p_expected_revision < 1 then
    raise exception 'Invalid keyword selection' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('meme-keywords:catalog', 0));
  select revision into current_revision from public.meme_keywords where id = p_id for update;
  if not found then raise exception 'Keyword not found' using errcode = 'P0002'; end if;
  if current_revision <> p_expected_revision then
    raise exception 'This keyword changed. Reload it before deleting.' using errcode = '40001';
  end if;
  if exists (select 1 from public.meme_keyword_assignments where keyword_id = p_id) then
    raise exception 'This keyword is used by existing memes. Deactivate it instead.' using errcode = '23503';
  end if;
  delete from public.meme_keywords where id = p_id;
  return true;
end;
$$;
create function public.admin_delete_meme_keyword(p_id uuid, p_expected_revision integer) returns boolean
language sql security invoker set search_path = '' as $$
  select private.admin_delete_meme_keyword(p_id, p_expected_revision);
$$;

create function public.admin_list_keyword_memes(p_keyword_id uuid, p_offset integer) returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
declare result jsonb; total bigint;
begin
  if auth.uid() is null or not coalesce(public.is_admin(), false) then
    raise exception 'Admin access required' using errcode = '42501';
  end if;
  if p_offset is null or p_offset not between 0 and 1000000 then
    raise exception 'Invalid meme page' using errcode = '22023';
  end if;
  if p_keyword_id is not null and not exists (select 1 from public.meme_keywords where id = p_keyword_id) then
    raise exception 'Keyword not found' using errcode = 'P0002';
  end if;
  select count(g.id) into total from public.ai_generations g
    where p_keyword_id is null or exists (
      select 1 from public.meme_keyword_assignments a
      where a.generation_id = g.id and a.keyword_id = p_keyword_id
    );
  select jsonb_build_object(
    'memes', coalesce(jsonb_agg(jsonb_build_object(
      'id', page.id, 'caption', page.caption, 'style', page.style,
      'image_path', page.image_path,
      'keywords', coalesce((
        select jsonb_agg(jsonb_build_object('id', k.id, 'name', k.name, 'active', k.active)
          order by k.sort_order, k.id)
        from public.meme_keyword_assignments a
        join public.meme_keywords k on k.id = a.keyword_id
        where a.generation_id = page.id
      ), '[]'::jsonb)
    ) order by page.created_at desc, page.id desc), '[]'::jsonb),
    'total', total, 'offset', p_offset, 'limit', 12
  ) into result from (
    select g.id, g.caption, g.style, g.image_path, g.created_at from public.ai_generations g
    where p_keyword_id is null or exists (
      select 1 from public.meme_keyword_assignments a
      where a.generation_id = g.id and a.keyword_id = p_keyword_id
    )
    order by g.created_at desc, g.id desc limit 12 offset p_offset
  ) page;
  return result;
end;
$$;

create function private.admin_set_meme_keywords(
  p_generation_id uuid, p_keyword_ids uuid[], p_expected_keyword_ids uuid[]
) returns boolean
language plpgsql security definer set search_path = '' as $$
declare current_ids uuid[]; expected_ids uuid[]; actor uuid := auth.uid();
begin
  if actor is null or not coalesce(public.is_admin(), false) then
    raise exception 'Admin access required' using errcode = '42501';
  end if;
  if p_generation_id is null or p_keyword_ids is null or p_expected_keyword_ids is null
    or cardinality(p_keyword_ids) > 4 or cardinality(p_expected_keyword_ids) > 100
    or coalesce(array_ndims(p_keyword_ids), 1) <> 1 or coalesce(array_ndims(p_expected_keyword_ids), 1) <> 1
    or coalesce(array_lower(p_keyword_ids, 1), 1) <> 1 or coalesce(array_lower(p_expected_keyword_ids, 1), 1) <> 1
    or array_position(p_keyword_ids, null) is not null or array_position(p_expected_keyword_ids, null) is not null
    or (select count(distinct id) from unnest(p_keyword_ids) as requested(id)) <> cardinality(p_keyword_ids)
    or (select count(distinct id) from unnest(p_expected_keyword_ids) as expected(id)) <> cardinality(p_expected_keyword_ids) then
    raise exception 'Choose up to four distinct keyword IDs' using errcode = '22023';
  end if;
  -- Every keyword mutation takes this lock first. Assignment writes then lock
  -- the published pair, preventing races with deletion and inactive keywords.
  perform pg_advisory_xact_lock(hashtextextended('meme-keywords:catalog', 0));
  perform 1 from public.ai_generations where id = p_generation_id for update;
  if not found then raise exception 'Meme not found' using errcode = 'P0002'; end if;
  select coalesce(array_agg(keyword_id order by keyword_id), '{}'::uuid[]) into current_ids
    from public.meme_keyword_assignments where generation_id = p_generation_id;
  select coalesce(array_agg(id order by id), '{}'::uuid[]) into expected_ids
    from unnest(p_expected_keyword_ids) as expected(id);
  if current_ids is distinct from expected_ids then
    raise exception 'This meme''s keywords changed. Reload before saving.' using errcode = '40001';
  end if;
  if (select count(*) from public.meme_keywords where id = any(p_keyword_ids)) <> cardinality(p_keyword_ids)
    or exists (
      select 1 from public.meme_keywords k
      where k.id = any(p_keyword_ids) and not k.active and not (k.id = any(current_ids))
    ) then
    raise exception 'Choose existing active keywords; existing inactive tags may be kept or removed.' using errcode = '22023';
  end if;
  delete from public.meme_keyword_assignments
    where generation_id = p_generation_id and not (keyword_id = any(p_keyword_ids));
  insert into public.meme_keyword_assignments (generation_id, keyword_id, source, assigned_by, updated_at)
    select p_generation_id, id, 'admin', actor, now() from unnest(p_keyword_ids) as requested(id)
    on conflict (generation_id, keyword_id) do update set
      source = 'admin', assigned_by = excluded.assigned_by, updated_at = excluded.updated_at;
  return true;
end;
$$;
create function public.admin_set_meme_keywords(
  p_generation_id uuid, p_keyword_ids uuid[], p_expected_keyword_ids uuid[]
) returns boolean language sql security invoker set search_path = '' as $$
  select private.admin_set_meme_keywords(p_generation_id, p_keyword_ids, p_expected_keyword_ids);
$$;

-- Public callers get no execution rights. Authenticated callers still face the
-- explicit database admin check in every operation and the read RLS policies.
-- Existing authenticated USAGE on private was verified read-only. This feature
-- adds only function-specific execution grants and does not change schema access.
revoke all on function public.admin_list_meme_keywords() from public, anon;
revoke all on function public.admin_list_keyword_memes(uuid, integer) from public, anon;
revoke all on function private.admin_save_meme_keyword(uuid, text, text, boolean, integer) from public, anon;
revoke all on function private.admin_reorder_meme_keywords(uuid[], uuid[]) from public, anon;
revoke all on function private.admin_delete_meme_keyword(uuid, integer) from public, anon;
revoke all on function private.admin_set_meme_keywords(uuid, uuid[], uuid[]) from public, anon;
revoke all on function public.admin_save_meme_keyword(uuid, text, text, boolean, integer) from public, anon;
revoke all on function public.admin_reorder_meme_keywords(uuid[], uuid[]) from public, anon;
revoke all on function public.admin_delete_meme_keyword(uuid, integer) from public, anon;
revoke all on function public.admin_set_meme_keywords(uuid, uuid[], uuid[]) from public, anon;

grant execute on function public.admin_list_meme_keywords() to authenticated;
grant execute on function public.admin_list_keyword_memes(uuid, integer) to authenticated;
grant execute on function private.admin_save_meme_keyword(uuid, text, text, boolean, integer) to authenticated;
grant execute on function private.admin_reorder_meme_keywords(uuid[], uuid[]) to authenticated;
grant execute on function private.admin_delete_meme_keyword(uuid, integer) to authenticated;
grant execute on function private.admin_set_meme_keywords(uuid, uuid[], uuid[]) to authenticated;
grant execute on function public.admin_save_meme_keyword(uuid, text, text, boolean, integer) to authenticated;
grant execute on function public.admin_reorder_meme_keywords(uuid[], uuid[]) to authenticated;
grant execute on function public.admin_delete_meme_keyword(uuid, integer) to authenticated;
grant execute on function public.admin_set_meme_keywords(uuid, uuid[], uuid[]) to authenticated;

insert into public.meme_keywords (name, description, sort_order) values
  ('Academics', 'Classes, studying, exams, and assignments.', 0),
  ('Campus life', 'Dorms, clubs, and the everyday campus experience.', 1),
  ('Food & drink', 'Meals, coffee, cooking, and dining.', 2),
  ('Transportation', 'Subways, commuting, traffic, and getting around.', 3),
  ('Relationships', 'Friends, dating, family, and social connections.', 4),
  ('Work', 'Jobs, internships, meetings, and workplace life.', 5),
  ('Money', 'Budgets, spending, saving, and the cost of living.', 6),
  ('Everyday life', 'Daily routines, small frustrations, and familiar moments.', 7);

commit;
