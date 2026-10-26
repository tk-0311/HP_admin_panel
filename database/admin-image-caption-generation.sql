begin;

create or replace function public.admin_create_image_generation(
  p_user_id uuid,
  p_caption text,
  p_situation text,
  p_style text,
  p_model text,
  p_prompt text,
  p_image_path text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  saved_id uuid;
begin
  if not public.is_admin() then
    raise exception 'Admin access required' using errcode = '42501';
  end if;

  if p_user_id is null
    or p_caption is null
    or char_length(btrim(p_caption)) not between 1 and 280
    or p_situation is null
    or char_length(btrim(p_situation)) not between 1 and 500
    or p_style is null
    or p_style not in ('dry', 'absurd', 'wholesome')
    or p_model is null
    or char_length(btrim(p_model)) not between 1 and 100
    or p_prompt is null
    or char_length(p_prompt) not between 1 and 3000
    or p_image_path is null
    or char_length(p_image_path) not between 1 and 200
    or (storage.foldername(p_image_path))[1] <> caller::text
    or array_length(storage.foldername(p_image_path), 1) <> 1
    or storage.extension(p_image_path) not in ('jpg', 'png', 'webp')
    or not exists (
      select 1
      from storage.objects
      where bucket_id = 'caption-images'
        and name = p_image_path
    )
    or not exists (
      select 1 from public.profiles where user_id = p_user_id
    )
  then
    raise exception 'Invalid image caption details' using errcode = '22023';
  end if;

  insert into public.ai_generations (
    user_id, situation, prompt, caption, style, model, image_path
  )
  values (
    p_user_id,
    btrim(p_situation),
    p_prompt,
    btrim(p_caption),
    p_style,
    btrim(p_model),
    p_image_path
  )
  returning id into saved_id;

  return saved_id;
end;
$$;

revoke all on function public.admin_create_image_generation(uuid, text, text, text, text, text, text)
  from public, anon;
grant execute on function public.admin_create_image_generation(uuid, text, text, text, text, text, text)
  to authenticated;

commit;
