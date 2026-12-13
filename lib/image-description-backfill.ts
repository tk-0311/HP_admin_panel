import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { noteAdminTelemetry, noteAdminTelemetryError, trackAdminRequest } from './admin-telemetry';
import { getCaptionImageDescription, saveCaptionImageDescription } from './caption-image-descriptions';
import { imageFingerprint } from './image-deduplication';
import { resolveImageInput } from './saved-images';
import { callPromptChainWithToken } from './prompt-chain-client';
import { readSourceJson } from './source-ingest-server';
import { ensureImageDescriptionCache } from './image-description-cache-setup';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store', Vary: 'Authorization' } });
type Claim = { image_id: string; image_path: string; image_updated_at: string; token: string };
type ClientOptions = { global: { headers: Record<string, string> }; auth: { persistSession: false; autoRefreshToken: false } };
export type DescriptionBackfillDependencies = {
  makeClient: (url: string, key: string, options: ClientOptions) => SupabaseClient;
  resolveImage: typeof resolveImageInput;
  getDescription: typeof getCaptionImageDescription;
  saveDescription: typeof saveCaptionImageDescription;
  call: typeof callPromptChainWithToken;
  ensureCache: typeof ensureImageDescriptionCache;
};
const defaults: DescriptionBackfillDependencies = {
  makeClient: (url, key, options) => createClient(url, key, options), resolveImage: resolveImageInput,
  getDescription: getCaptionImageDescription, saveDescription: saveCaptionImageDescription, call: callPromptChainWithToken, ensureCache: ensureImageDescriptionCache,
};

export async function imageDescriptionBackfillResponse(request: Request, dependencies: Partial<DescriptionBackfillDependencies> = {}): Promise<Response> {
  const startedAt = performance.now();
  const deps = { ...defaults, ...dependencies };
  const token = request.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_.-]{1,8192})$/)?.[1];
  if (!token) return json({ error: 'An authenticated Admin account is required.' }, 401);
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return json({ error: 'Image-description jobs are not configured.' }, 503);
  const client = deps.makeClient(url, key, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false, autoRefreshToken: false } });
  const { data: identity, error: authError } = await client.auth.getUser(token);
  if (authError || !identity.user) return json({ error: 'Sign in again before running description jobs.' }, 401);
  const access = await client.rpc('is_admin');
  if (access.error) return json({ error: 'Could not verify Admin access.' }, 503);
  if (access.data !== true) return json({ error: 'Image-description jobs require Admin access.' }, 403);
  return trackAdminRequest(client, {route:'image.description.poll', method:request.method, activity:'job', startedAt}, async () => {
  try {
    const body = await readSourceJson(request, 1024);
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) throw new Error();
  } catch { return json({ error: 'Send an empty JSON object.' }, 400); }
  try { await deps.ensureCache(client); }
  catch { return json({ error: 'The image-description cache configuration is unavailable.' }, 503); }

  // This database claim serializes the global New York day budget. Never call
  // Gemini without a committed claim, even for manual/overlapping job runs.
  const claimed = await client.rpc('admin_claim_image_description');
  if (claimed.error) return json({ error: 'Image-description jobs are unavailable. Apply the cache and daily-job migration.' }, 503);
  if (claimed.data === null) return json({ version: 1, done: true, processed: 0, failed: 0, cached: 0 });
  const job = claimed.data as Claim;
  if (!uuid.test(job.image_id) || !uuid.test(job.token) || typeof job.image_path !== 'string' || !job.image_path || job.image_path.length > 2000
    || typeof job.image_updated_at !== 'string' || !Number.isFinite(Date.parse(job.image_updated_at))) {
    return json({ error: 'The image-description claim could not be verified.' }, 502);
  }
  noteAdminTelemetry({route: 'image.description.generate'});
  let phase = 'saved image';
  try {
    const form = new FormData(); form.set('savedImageId', job.image_id);
    const photo = await deps.resolveImage(client, form);
    if (photo.path !== job.image_path || photo.updatedAt !== job.image_updated_at) throw new Error('The saved image changed.');
    const hash = await imageFingerprint(photo.bytes);
    phase = 'cache lookup';
    const cachedDescription = await deps.getDescription(client, hash);
    let description = cachedDescription;
    if (!description) {
      phase = 'Gemini description';
      const result = await deps.call(token, '/api/v1/image-description', { image: { mime_type: photo.mime, base64: Buffer.from(photo.bytes).toString('base64') } });
      if (result.image_hash !== hash || result.model !== 'gemini-3.1-flash-lite' || typeof result.image_description !== 'string'
        || !result.image_description.trim() || result.image_description.length > 10000) throw new Error('Invalid image-description result.');
      description = result.image_description;
      noteAdminTelemetry({model: result.model});
    }
    if (cachedDescription) noteAdminTelemetry({route:'image.description.cached'});
    phase = 'cache save';
    if (!await deps.saveDescription(client, hash, job.image_path, description, job.image_updated_at)) throw new Error('The saved image changed.');
    phase = 'job completion';
    const finished = await client.rpc('admin_finish_image_description', { p_image_id: job.image_id, p_token: job.token, p_success: true });
    if (finished.error || finished.data !== true) throw new Error('The image-description lease expired.');
    return json({ version: 1, done: false, processed: cachedDescription ? 0 : 1, failed: 0, cached: cachedDescription ? 1 : 0 });
  } catch (error) {
    noteAdminTelemetryError(error);
    noteAdminTelemetry({success:false,errorCategory:'image_description_job_failed'});
    console.warn(`[image-description-backfill] Image job failed during ${phase}.`);
    // A failure is attempted once per image version per day; it still counts
    // against the daily limit. Token/owner checks prevent stale completion.
    await client.rpc('admin_finish_image_description', { p_image_id: job.image_id, p_token: job.token, p_success: false });
    return json({ version: 1, done: false, processed: 0, failed: 1, cached: 0 });
  }
  });
}
