import type { SupabaseClient } from '@supabase/supabase-js';
import { HttpError } from './server';
import { MAX_IMAGE_BYTES } from './caption-generation';
import { ImageSelectionError, resolveImageInput } from './saved-images';
import { uploadUniqueImage } from './image-deduplication';

export async function readLinkedImageForm(request: Request) {
  if (!request.headers.get('content-type')?.startsWith('multipart/form-data')) throw new HttpError(400, 'Use the editor form to save changes.');
  const limit = MAX_IMAGE_BYTES + 16384;
  if (Number(request.headers.get('content-length')) > limit) throw new HttpError(413, 'Choose an image smaller than 3 MB.');
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, 'The editor form is empty.');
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
  catch { throw new HttpError(400, 'The editor form could not be read.'); }
}

export async function linkedReplacementPath(client: SupabaseClient, form: FormData, userId: string): Promise<string | null> {
  if (!form.has('image') && !form.has('savedImageId')) return null;
  let photo;
  try { photo = await resolveImageInput(client, form); }
  catch (error) { throw new HttpError(error instanceof ImageSelectionError ? error.status : 500, error instanceof ImageSelectionError ? error.message : 'Could not load the replacement photo.'); }
  try { return photo.path ?? (await uploadUniqueImage(client, { bucket: 'caption-images', userId, bytes: photo.bytes, contentType: photo.mime })).path; }
  catch { throw new HttpError(502, 'Could not save the replacement photo.'); }
}
