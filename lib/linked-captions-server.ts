import type { SupabaseClient } from '@supabase/supabase-js';
import { HttpError } from './server';
import { MAX_IMAGE_BYTES, parseHumorStyle } from './caption-generation';
import { ImageSelectionError, resolveImageInput } from './saved-images';
import { uploadUniqueImage } from './image-deduplication';

const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };
const json = (value: unknown, status = 200) => Response.json(value, { status, headers });

async function readForm(request: Request) {
  if (!request.headers.get('content-type')?.startsWith('multipart/form-data')) throw new HttpError(400, 'Use the caption form to save changes.');
  const limit = MAX_IMAGE_BYTES + 8192;
  if (Number(request.headers.get('content-length')) > limit) throw new HttpError(413, 'Choose an image smaller than 3 MB.');
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, 'The caption form is empty.');
  const chunks: Uint8Array[] = []; let length = 0;
  try {
    while (true) {
      const chunk = await reader.read(); if (chunk.done) break;
      length += chunk.value.byteLength;
      if (length > limit) { await reader.cancel(); throw new HttpError(413, 'Choose an image smaller than 3 MB.'); }
      chunks.push(chunk.value);
    }
  } finally { reader.releaseLock(); }
  try { return await new Response(Buffer.concat(chunks), { headers: { 'Content-Type': request.headers.get('content-type')! } }).formData(); }
  catch { throw new HttpError(400, 'The caption form could not be read.'); }
}

function databaseError(code?: string): never {
  if (code === 'P0002') throw new HttpError(404, 'This caption or image is no longer available here. Refresh the linked records.');
  if (code === '22023') throw new HttpError(400, 'Check the caption, style, and replacement image.');
  if (code === '42501') throw new HttpError(403, 'Admin access required.');
  throw new HttpError(502, 'Could not save caption changes. Please try again.');
}

// The parent image route verifies the database admin role and CSRF/Origin.
export async function linkedCaptionResponse(request: Request, client: SupabaseClient, userId: string, imageId: string, captionId?: string): Promise<Response> {
  const method = request.method;
  if ((method === 'POST' && captionId) || (method !== 'POST' && !captionId) || !['POST','PUT','DELETE'].includes(method)) throw new HttpError(405, 'Method not allowed.');
  if (method === 'DELETE') {
    const { data, error } = await client.rpc('admin_delete_linked_caption', { p_image_id: imageId, p_caption_id: captionId });
    if (error) databaseError(error.code);
    if (!data) throw new HttpError(404, 'This caption is no longer linked to this image.');
    return json({ deleted: true });
  }
  const form = await readForm(request), caption = form.get('caption'), style = parseHumorStyle(form.get('style'));
  if (typeof caption !== 'string' || !caption.trim() || Array.from(caption.trim()).length > 280 || !style) throw new HttpError(400, 'Enter a caption of 1–280 characters and choose a humor style.');
  const current = await client.rpc('admin_get_storage_image', { p_id: imageId });
  if (current.error) throw new HttpError(502, 'Could not load the caption image.');
  if (!current.data) throw new HttpError(404, 'This image no longer exists.');
  if (current.data.bucket !== 'caption-images') throw new HttpError(400, 'Captions use photos from the caption-images bucket.');
  let imagePath: string | null = null;
  if (form.has('image') || form.has('savedImageId')) {
    let photo;
    try { photo = await resolveImageInput(client, form); }
    catch (error) { throw new HttpError(error instanceof ImageSelectionError ? error.status : 500, error instanceof ImageSelectionError ? error.message : 'Could not load the replacement photo.'); }
    try { imagePath = photo.path ?? (await uploadUniqueImage(client, { bucket: 'caption-images', userId, bytes: photo.bytes, contentType: photo.mime })).path; }
    catch { throw new HttpError(502, 'Could not save the replacement photo.'); }
  }
  const { data, error } = await client.rpc('admin_save_linked_caption', { p_image_id: imageId, p_caption_id: captionId ?? null, p_caption: caption.trim(), p_style: style, p_image_path: imagePath });
  if (error) databaseError(error.code);
  if (!data) throw new HttpError(502, 'Could not save this caption.');
  return json({ id: data, imageChanged: imagePath !== null && imagePath !== current.data.name }, method === 'POST' ? 201 : 200);
}
