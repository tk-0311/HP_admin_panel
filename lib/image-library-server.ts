import type { SupabaseClient } from '@supabase/supabase-js';
import { HttpError } from './server';
import { imageBucket, imageFilters, imageLinksOffset, replacementImageUuid, type LibraryImage } from './image-library';
import { imageFileError, matchesImageSignature, MAX_IMAGE_BYTES, type ImageType } from './caption-generation';
import { findDuplicateImage, storedImageMatches, uploadUniqueImage } from './image-deduplication';
import { savedImageId, savedImagePreview } from './saved-images';
import { linkedCaptionResponse } from './linked-captions-server';
import { linkedDraftResponse } from './linked-drafts-server';

const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };
const json = (value: unknown, status = 200) => Response.json(value, { status, headers });

async function readImage(client: SupabaseClient, id: string): Promise<LibraryImage> {
  const { data, error } = await client.rpc('admin_get_storage_image', { p_id: id });
  if (error) throw new HttpError(502, 'Could not load this image.');
  if (!data) throw new HttpError(404, 'This image no longer exists.');
  return data;
}

function imageVersion(value: unknown): string {
  const match = typeof value === 'string' && /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  const seconds = match ? Date.parse(`${match[1]}${match[3]}`) : NaN;
  if (!match || !Number.isFinite(seconds)) throw new HttpError(502, 'The saved image description data is invalid.');
  // Normalize timezone and fractional formatting without losing PostgreSQL's
  // microseconds, which Date.parse alone would truncate to milliseconds.
  return `${seconds}:${(match[2] ?? '').padEnd(6, '0')}`;
}

async function withImageDescriptions(client: SupabaseClient, images: LibraryImage[]): Promise<LibraryImage[]> {
  if (!Array.isArray(images) || images.length > 24) throw new HttpError(502, 'The image library returned invalid data.');
  const captions = images.filter(image => image.bucket === 'caption-images');
  const descriptions = new Map<string, string>();
  if (captions.length) {
    const versions = new Map(captions.map(image => [image.id, imageVersion(image.updatedAt)]));
    const { data, error } = await client.from('caption_image_description_sources')
      .select('image_id,image_updated_at,caption_image_descriptions!inner(description)').in('image_id', [...versions.keys()]);
    if (error) throw new HttpError(['42P01', '42703', 'PGRST200', 'PGRST204', 'PGRST205'].includes(error.code) ? 503 : 502, 'Saved image descriptions could not be loaded. Please try again.');
    if (!Array.isArray(data)) throw new HttpError(502, 'The saved image description data is invalid.');
    for (const row of data) {
      if (!versions.has(row.image_id)) continue;
      if (imageVersion(row.image_updated_at) !== versions.get(row.image_id)) continue;
      const cached = row.caption_image_descriptions as unknown;
      const description = cached && typeof cached === 'object' && !Array.isArray(cached) ? (cached as { description?: unknown }).description : undefined;
      if (typeof description !== 'string' || !description.trim() || description.length > 10000 || descriptions.has(row.image_id)) {
        throw new HttpError(502, 'The saved image description data is invalid.');
      }
      descriptions.set(row.image_id, description);
    }
  }
  return images.map(image => ({ ...image, description: descriptions.get(image.id) ?? null }));
}

async function imageForm(request: Request) {
  if (!request.headers.get('content-type')?.startsWith('multipart/form-data')) throw new HttpError(400, 'Choose an image to upload.');
  const limit = MAX_IMAGE_BYTES + 8192;
  if (Number(request.headers.get('content-length')) > limit) throw new HttpError(413, 'Choose an image smaller than 3 MB.');
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, 'Choose an image to upload.');
  const chunks: Uint8Array[] = []; let length = 0;
  try {
    while (true) {
      const chunk = await reader.read(); if (chunk.done) break;
      length += chunk.value.byteLength;
      if (length > limit) { await reader.cancel(); throw new HttpError(413, 'Choose an image smaller than 3 MB.'); }
      chunks.push(chunk.value);
    }
  } finally { reader.releaseLock(); }
  let form: FormData;
  try { form = await new Response(Buffer.concat(chunks), { headers: { 'Content-Type': request.headers.get('content-type')! } }).formData(); }
  catch { throw new HttpError(400, 'The image upload could not be read.'); }
  const file = form.get('image');
  if (!(file instanceof File)) throw new HttpError(400, 'Choose an image to upload.');
  const issue = imageFileError(file.size, file.type);
  if (issue) throw new HttpError(file.size > MAX_IMAGE_BYTES ? 413 : 400, issue);
  const bytes = Buffer.from(await file.arrayBuffer());
  if (!matchesImageSignature(bytes, file.type)) throw new HttpError(400, 'This file does not match its image format.');
  return { form, bytes, type: file.type as ImageType };
}

// Called only after requireAdmin, and after CSRF/Origin validation for writes.
export async function imageLibraryResponse(request: Request, client: SupabaseClient, userId: string): Promise<Response> {
  const path = new URL(request.url).pathname, method = request.method;
  const captionMatch = path.match(/^\/api\/images\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/captions(?:\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}))?$/i);
  if (captionMatch) return linkedCaptionResponse(request, client, userId, captionMatch[1], captionMatch[2]);
  const draftMatch = path.match(/^\/api\/images\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/drafts(?:\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}))?$/i);
  if (draftMatch) return linkedDraftResponse(request, client, userId, draftMatch[1], draftMatch[2]);
  const match = path.match(/^\/api\/images\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\/(?:file|links))?$/i);
  if (match?.[2] === '/links' && method === 'GET') {
    let offset; try { offset = imageLinksOffset(new URL(request.url).searchParams); } catch (error) { throw new HttpError(400, (error as Error).message); }
    const { data, error } = await client.rpc('admin_get_image_linked_records', { p_image_id: match[1], p_offset: offset });
    if (error) throw new HttpError(502, 'Could not load linked posts. Please try again.');
    if (!data) throw new HttpError(404, 'This image no longer exists.');
    return json(data);
  }
  if (method === 'GET' && path === '/api/images') {
    const params = new URL(request.url).searchParams;
    let filters; try { filters = imageFilters(params); } catch (error) { throw new HttpError(400, (error as Error).message); }
    if (params.has('uuid')) {
      let id: string, exclude: string | null;
      try { id = replacementImageUuid(params.get('uuid')!); exclude = params.get('exclude'); if (exclude) savedImageId(exclude); }
      catch (error) { throw new HttpError(400, (error as Error).message); }
      const eligible = (image: LibraryImage) => image.bucket === filters.bucket && image.id !== exclude && !imageFileError(image.size ?? 0, image.mime ?? '');
      const choice = (image: LibraryImage) => ({ ...image, owned: image.name.split('/')[0] === userId, previewUrl: savedImagePreview(image) });
      const exact = await client.rpc('admin_get_storage_image', { p_id: id });
      if (exact.error) throw new HttpError(503, 'Could not search replacement images.');
      if (exact.data && exact.data.bucket === filters.bucket) {
        return json({ images: filters.offset === 0 && eligible(exact.data) ? [choice(exact.data)] : [], hasMore: false, offset: filters.offset, limit: 10 });
      }
      const { data, error } = await client.rpc('admin_list_storage_images', { p_bucket: filters.bucket, p_search: `${id}.`, p_offset: filters.offset });
      if (error || !data) throw new HttpError(503, 'Could not search replacement images.');
      return json({ images: data.images.slice(0, 10).filter(eligible).map(choice), hasMore: filters.offset + 10 < data.total, offset: filters.offset, limit: 10 });
    }
    const { data, error } = await client.rpc('admin_list_storage_images', { p_bucket: filters.bucket, p_search: filters.search, p_offset: filters.offset });
    if (error || !data) throw new HttpError(503, 'The image library is unavailable. Please try again.');
    return json({ ...data, images: await withImageDescriptions(client, data.images) });
  }
  if (match && method === 'GET') {
    const image = await readImage(client, match[1]);
    if (!match[2]) return json({ image: (await withImageDescriptions(client, [image]))[0] });
    const { data, error } = await client.storage.from(image.bucket).createSignedUrl(image.name, 60);
    if (error || !data?.signedUrl) throw new HttpError(502, 'Could not open this image.');
    return new Response(null, { status: 307, headers: { ...headers, Location: data.signedUrl } });
  }
  if (method === 'POST' && path === '/api/images') {
    const { form, bytes, type } = await imageForm(request);
    let bucket; try { bucket = imageBucket(form.get('bucket')); } catch (error) { throw new HttpError(400, (error as Error).message); }
    try {
      const result = await uploadUniqueImage(client, { bucket, userId, bytes, contentType: type, scope: 'admin' });
      return json({ uploaded: !result.reused, reused: result.reused, bucket, name: result.path }, result.reused ? 200 : 201);
    } catch { throw new HttpError(502, 'Could not check or save this image. Please try again.'); }
  }
  if (match && !match[2] && method === 'PUT') {
    const image = await readImage(client, match[1]);
    if (request.headers.get('content-type')?.startsWith('application/json')) {
      const text = await request.text(); if (Buffer.byteLength(text) > 1024) throw new HttpError(413, 'Image selection is too large.');
      let sourceId: string;
      try { sourceId = savedImageId(JSON.parse(text).sourceImageId); } catch { throw new HttpError(400, 'Choose a saved replacement image.'); }
      const source = await readImage(client, sourceId);
      if (source.bucket !== image.bucket) throw new HttpError(400, 'Choose a replacement from the same image bucket.');
      const { data, error } = await client.rpc('admin_relink_saved_image', { p_target_id: image.id, p_source_id: source.id });
      if (error) throw new HttpError(error.code === '22023' ? 400 : error.code === 'P0002' ? 404 : error.code === '42501' ? 403 : 502, 'Could not switch the linked records to this image.');
      if (!data) throw new HttpError(502, 'Could not switch the linked records to this image.');
      return json({ ...data, name: source.name });
    }
    const { bytes, type } = await imageForm(request);
    if (type !== image.mime) throw new HttpError(400, 'Choose a replacement in the same image format.');
    try {
      const input = { bucket: image.bucket, userId, bytes, contentType: type, scope: 'admin' as const };
      if (await storedImageMatches(client, image.bucket, image.name, bytes)) return json({ updated: false, reused: true, name: image.name });
      const duplicate = await findDuplicateImage(client, { ...input, excludePath: image.name });
      if (duplicate) throw new HttpError(409, 'An identical image is already saved in this bucket. Choose a different replacement.');
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(502, 'Could not check for duplicate images. Please try again.');
    }
    const { error } = await client.storage.from(image.bucket).update(image.name, bytes, { contentType: type, cacheControl: '0', upsert: false });
    if (error) throw new HttpError(502, 'Could not replace this image.');
    return json({ updated: true });
  }
  if (match && !match[2] && method === 'DELETE') {
    const image = await readImage(client, match[1]);
    if (image.references > 0) throw new HttpError(409, 'This image is in use. Remove its linked captions, drafts, profile photos, or posts before deleting it.');
    const { data, error } = await client.storage.from(image.bucket).remove([image.name]);
    if (error) throw new HttpError(502, 'Could not delete this image.');
    if (!data?.length) throw new HttpError(409, 'The image could not be deleted. Refresh to check whether it is now in use.');
    return json({ deleted: true });
  }
  return json({ error: 'Image route not found.' }, 404);
}
