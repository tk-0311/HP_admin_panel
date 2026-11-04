import type { SupabaseClient } from '@supabase/supabase-js';
import { HttpError } from './server';
import { draftOptions } from './caption-drafts';
import { linkedReplacementPath, readLinkedImageForm } from './linked-image-form';

const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };
const json = (value: unknown, status = 200) => Response.json(value, { status, headers });
function databaseError(code?: string): never {
  if (code === 'P0002') throw new HttpError(404, 'This draft or image is no longer available here. Refresh the linked records.');
  if (code === '22023') throw new HttpError(400, 'Check the draft options, style, and photo. Keep the existing number of options.');
  if (code === '42501') throw new HttpError(403, 'Admin access required.');
  if (code === 'P0001') throw new HttpError(429, 'The daily draft limit for this account has been reached.');
  throw new HttpError(502, 'Could not save draft changes. Please try again.');
}

// Parent image routes enforce admin access and CSRF/Origin before writes.
export async function linkedDraftResponse(request: Request, client: SupabaseClient, userId: string, imageId: string, draftId?: string): Promise<Response> {
  const method = request.method;
  if ((method === 'POST' && draftId) || (method !== 'POST' && !draftId) || !['POST','PUT','DELETE'].includes(method)) throw new HttpError(405, 'Method not allowed.');
  if (method === 'DELETE') {
    const { data, error } = await client.rpc('admin_delete_linked_draft', { p_image_id: imageId, p_draft_id: draftId });
    if (error) databaseError(error.code);
    if (!data) throw new HttpError(404, 'This draft is no longer linked to this image.');
    return json({ deleted: true });
  }
  const form = await readLinkedImageForm(request); let payload;
  try { payload = draftOptions(JSON.parse(String(form.get('captions'))), form.get('style')); }
  catch (error) { throw new HttpError(400, error instanceof SyntaxError ? 'Draft options could not be read.' : (error as Error).message); }
  const current = await client.rpc('admin_get_storage_image', { p_id: imageId });
  if (current.error) throw new HttpError(502, 'Could not load the draft image.');
  if (!current.data) throw new HttpError(404, 'This image no longer exists.');
  if (current.data.bucket !== 'caption-images') throw new HttpError(400, 'Drafts use photos from the caption-images bucket.');
  const imagePath = await linkedReplacementPath(client, form, userId);
  const { data, error } = await client.rpc('admin_save_linked_draft', { p_image_id: imageId, p_draft_id: draftId ?? null, p_captions: payload.captions, p_style: payload.style, p_image_path: imagePath });
  if (error) databaseError(error.code);
  if (!data) throw new HttpError(502, 'Could not save this draft.');
  return json({ id: data, imageChanged: imagePath !== null && imagePath !== current.data.name }, method === 'POST' ? 201 : 200);
}
