import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { sourceItemsPayload } from './source-items';
import { trackAdminRequest } from './admin-telemetry';

const headers = { 'Cache-Control': 'private, no-store' };
const json = (body: unknown, status: number) => Response.json(body, { status, headers });
export async function readSourceJson(request: Request, limit: number): Promise<unknown> {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) throw new Error('Send application/json.');
  if (Number(request.headers.get('content-length')) > limit) throw new Error('Request is too large.');
  const reader = request.body?.getReader(); if (!reader) throw new Error('A request body is required.');
  const chunks: Uint8Array[] = []; let length = 0;
  try { while (true) { const { value, done } = await reader.read(); if (done) break; length += value.byteLength; if (length > limit) { await reader.cancel(); throw new Error('Request is too large.'); } chunks.push(value); } }
  finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { throw new Error('Send valid JSON.'); }
}

type IngestClientOptions = { global: { headers: Record<string, string> }; auth: { persistSession: false; autoRefreshToken: false } };
export type SourceIngestClientFactory = (url: string, key: string, options: IngestClientOptions) => SupabaseClient;
const defaultClient: SourceIngestClientFactory = (url, key, options) => createClient(url, key, options);
export async function sourceIngestResponse(request: Request, makeClient: SourceIngestClientFactory = defaultClient): Promise<Response> {
  const startedAt = performance.now();
  const token = request.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_.-]{1,8192})$/)?.[1];
  if (!token) return json({ error: 'A signed-in ingestion account is required.' }, 401);
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return json({ error: 'Source ingestion is not configured.' }, 503);
  const client = makeClient(url, key, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false, autoRefreshToken: false } });
  const { data: identity, error: authError } = await client.auth.getUser(token);
  if (authError || !identity.user) return json({ error: 'Sign in again before ingesting sources.' }, 401);
  return trackAdminRequest(client, {route:'source.ingest',method:request.method,startedAt}, async () => {
  let items;
  try { items = sourceItemsPayload(await readSourceJson(request, 4 * 1024 * 1024)); }
  catch (error) { return json({ error: (error as Error).message }, 400); }
  const { data, error } = await client.rpc('ingest_source_items', { p_items: items });
  if (error) {
    if (['PGRST202','42883','42P01'].includes(error.code)) return json({ error: 'The source queue migration has not been installed.', setup_required: true }, 503);
    if (error.code === '42501') return json({ error: 'This account is not allowed to ingest sources.' }, 403);
    if (['22023','23514','22007','22008'].includes(error.code)) return json({ error: 'The source batch contains invalid records.' }, 400);
    return json({ error: 'Could not ingest sources. Retry this batch safely.' }, 502);
  }
  if (!data || ![data.inserted,data.updated,data.total].every(value => Number.isInteger(value) && value >= 0) || data.total !== items.length || data.inserted + data.updated > data.total) return json({ error: 'The ingestion result could not be verified.' }, 502);
  return json({ version: 1, ...data }, 200);
  });
}
