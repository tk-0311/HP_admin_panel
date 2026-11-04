import type { SupabaseClient } from '@supabase/supabase-js';
import { HttpError } from './server';
import { parseHumorStyle } from './caption-generation';
import { linkedReplacementPath, readLinkedImageForm } from './linked-image-form';

const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };
const json = (value: unknown, status = 200) => Response.json(value, { status, headers });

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
  const form = await readLinkedImageForm(request), caption = form.get('caption'), style = parseHumorStyle(form.get('style'));
  if (typeof caption !== 'string' || !caption.trim() || Array.from(caption.trim()).length > 280 || !style) throw new HttpError(400, 'Enter a caption of 1–280 characters and choose a humor style.');
  const current = await client.rpc('admin_get_storage_image', { p_id: imageId });
  if (current.error) throw new HttpError(502, 'Could not load the caption image.');
  if (!current.data) throw new HttpError(404, 'This image no longer exists.');
  if (current.data.bucket !== 'caption-images') throw new HttpError(400, 'Captions use photos from the caption-images bucket.');
  const imagePath = await linkedReplacementPath(client, form, userId);
  const { data, error } = await client.rpc('admin_save_linked_caption', { p_image_id: imageId, p_caption_id: captionId ?? null, p_caption: caption.trim(), p_style: style, p_image_path: imagePath });
  if (error) databaseError(error.code);
  if (!data) throw new HttpError(502, 'Could not save this caption.');
  return json({ id: data, imageChanged: imagePath !== null && imagePath !== current.data.name }, method === 'POST' ? 201 : 200);
}
