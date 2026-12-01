import type { SupabaseClient } from '@supabase/supabase-js';
import { captionImageSource } from './caption-image';
import {
  KEYWORD_CATALOG_LIMIT, KEYWORD_MEME_PAGE_SIZE, KeywordInputError,
  keywordDeletePayload, keywordId, keywordMemeQuery, keywordPayload, keywordReorderPayload, memeKeywordPayload,
  type Keyword, type KeywordListResult, type KeywordMeme, type KeywordMemePage, type KeywordTag,
} from './keywords';

const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };
const json = (data: unknown, status = 200) => Response.json(data, { status, headers });
const setupMessage = 'Keyword management is waiting for its database setup.';
const missingSchemaCodes = new Set(['PGRST202', 'PGRST205', '42883', '42P01']);
type RpcError = { code?: string; message?: string };

function rpcError(error: RpcError): Response {
  if (missingSchemaCodes.has(error.code ?? '')) return json({ error: setupMessage, setupRequired: true }, 503);
  if (error.code === '42501') return json({ error: 'Admin access required.' }, 403);
  if (error.code === '40001') return json({ error: 'These keywords changed in another session. Reload the list and try again.' }, 409);
  if (error.code === '23505') return json({ error: 'This keyword name already exists.' }, 409);
  if (error.code === '23503') return json({ error: 'This keyword is used by existing memes. Deactivate it instead.' }, 409);
  if (error.code === 'P0002') return json({ error: 'This keyword or meme no longer exists. Reload the list.' }, 404);
  if (error.code === '22023') return json({ error: 'Check the keyword details and selected keywords. New assignments must use active keywords.' }, 400);
  return json({ error: 'Could not load or save keywords. Please try again.' }, 502);
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid keyword service response');
  return value as Record<string, unknown>;
}
function number(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('Invalid keyword service response');
  return value;
}
function text(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Invalid keyword service response');
  return value;
}
function serviceId(value: unknown): string {
  try { return keywordId(value); }
  catch { throw new Error('Invalid keyword service response'); }
}
function tag(value: unknown): KeywordTag {
  const row = record(value);
  if (typeof row.active !== 'boolean') throw new Error('Invalid keyword service response');
  return { id: serviceId(row.id), name: text(row.name), active: row.active };
}
function listResult(value: unknown): KeywordListResult {
  const result = record(value);
  if (!Array.isArray(result.keywords) || result.keywords.length > KEYWORD_CATALOG_LIMIT) throw new Error('Invalid keyword service response');
  const keywords: Keyword[] = result.keywords.map(value => {
    const row = record(value);
    return { ...tag(row), description: text(row.description), sort_order: number(row.sort_order), revision: number(row.revision), usage_count: number(row.usage_count), updated_at: text(row.updated_at) };
  });
  if (new Set(keywords.map(item => item.id)).size !== keywords.length) throw new Error('Invalid keyword service response');
  return { keywords, total: number(result.total) };
}
function memePage(value: unknown, offset: number): KeywordMemePage {
  const result = record(value);
  if (!Array.isArray(result.memes) || result.memes.length > KEYWORD_MEME_PAGE_SIZE) throw new Error('Invalid keyword service response');
  const memes: KeywordMeme[] = result.memes.map(value => {
    const row = record(value), id = serviceId(row.id);
    if (!Array.isArray(row.keywords)) throw new Error('Invalid keyword service response');
    const imagePath = typeof row.image_path === 'string' ? row.image_path : '';
    return { id, caption: text(row.caption), style: text(row.style), image_url: imagePath ? captionImageSource(id, imagePath) : null, keywords: row.keywords.map(tag) };
  });
  return { memes, total: number(result.total), offset, limit: KEYWORD_MEME_PAGE_SIZE };
}

async function body(request: Request): Promise<unknown> {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) throw new KeywordInputError('Send keyword changes as JSON.');
  const limit = 65536;
  if (Number(request.headers.get('content-length')) > limit) throw new KeywordInputError('The keyword request is too large.', 413);
  const reader = request.body?.getReader();
  if (!reader) throw new KeywordInputError('Enter keyword details.');
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) {
      const chunk = await reader.read(); if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > limit) { await reader.cancel(); throw new KeywordInputError('The keyword request is too large.', 413); }
      chunks.push(chunk.value);
    }
  } finally { reader.releaseLock(); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new KeywordInputError('Enter valid JSON keyword details.'); }
}
function noQuery(url: URL) {
  if (url.searchParams.size) throw new KeywordInputError('Invalid keyword filters.');
}

// The parent route verifies the admin session and CSRF/Origin before calling this handler.
// Every RPC also verifies the current signed-in user's database admin role.
export async function keywordAdminResponse(request: Request, client: Pick<SupabaseClient, 'rpc' | 'from'>): Promise<Response> {
  try {
    const url = new URL(request.url), path = url.pathname, method = request.method;
    if (path === '/api/keywords' && method === 'GET') {
      noQuery(url);
      const { data, error } = await client.rpc('admin_list_meme_keywords');
      if (error && missingSchemaCodes.has(error.code ?? '')) return json({ keywords: [], total: 0, setupRequired: true, message: setupMessage });
      if (error) return rpcError(error);
      return json(listResult(data));
    }
    if (path === '/api/keywords' && method === 'POST') {
      noQuery(url);
      const input = keywordPayload(await body(request));
      const { data, error } = await client.rpc('admin_save_meme_keyword', { p_id: null, p_name: input.name, p_description: input.description, p_active: input.active, p_expected_revision: null });
      if (error) return rpcError(error);
      return json({ id: serviceId(data) }, 201);
    }
    if (path === '/api/keywords/reorder') {
      if (method !== 'POST') return json({ error: 'Method not allowed.' }, 405);
      noQuery(url);
      const input = keywordReorderPayload(await body(request));
      const { data, error } = await client.rpc('admin_reorder_meme_keywords', { p_ids: input.ids, p_expected_ids: input.expected_ids });
      if (error) return rpcError(error);
      if (data !== true) throw new Error('Keyword order was not saved');
      return json({ saved: true });
    }
    const keywordMatch = path.match(/^\/api\/keywords\/([^/]+)(\/memes)?$/);
    if (keywordMatch) {
      const id = keywordId(keywordMatch[1]);
      if (keywordMatch[2]) {
        if (method !== 'GET') return json({ error: 'Method not allowed.' }, 405);
        const query = keywordMemeQuery(url.searchParams, false);
        const { data, error } = await client.rpc('admin_list_keyword_memes', { p_keyword_id: id, p_offset: query.offset });
        if (error && missingSchemaCodes.has(error.code ?? '')) return json({ memes: [], total: 0, offset: query.offset, limit: KEYWORD_MEME_PAGE_SIZE, setupRequired: true, message: setupMessage });
        if (error) return rpcError(error);
        return json(memePage(data, query.offset));
      }
      if (!['PUT', 'DELETE'].includes(method)) return json({ error: 'Method not allowed.' }, 405);
      noQuery(url);
      const input = method === 'DELETE' ? keywordDeletePayload(await body(request)) : keywordPayload(await body(request), true);
      if (method === 'DELETE') {
        const { data, error } = await client.rpc('admin_delete_meme_keyword', { p_id: id, p_expected_revision: input.revision });
        if (error) return rpcError(error);
        if (data !== true) return json({ error: 'This keyword no longer exists. Reload the list.' }, 404);
        return json({ deleted: true });
      }
      const save = input as ReturnType<typeof keywordPayload>;
      const { data, error } = await client.rpc('admin_save_meme_keyword', { p_id: id, p_name: save.name, p_description: save.description, p_active: save.active, p_expected_revision: save.revision });
      if (error) return rpcError(error);
      return json({ id: serviceId(data) });
    }
    if (path === '/api/keyword-memes') {
      if (method !== 'GET') return json({ error: 'Method not allowed.' }, 405);
      const query = keywordMemeQuery(url.searchParams);
      const { data, error } = await client.rpc('admin_list_keyword_memes', { p_keyword_id: query.keywordId, p_offset: query.offset });
      if (error && missingSchemaCodes.has(error.code ?? '')) return json({ memes: [], total: 0, offset: query.offset, limit: KEYWORD_MEME_PAGE_SIZE, setupRequired: true, message: setupMessage });
      if (error) return rpcError(error);
      return json(memePage(data, query.offset));
    }
    const memeMatch = path.match(/^\/api\/keyword-memes\/([^/]+)$/);
    if (memeMatch) {
      const id = keywordId(memeMatch[1]);
      noQuery(url);
      if (method === 'GET') {
        const { data, error } = await client
          .from('meme_keyword_assignments')
          .select('keyword_id')
          .eq('generation_id', id);
        if (error) {
          console.error('[admin-keywords] Assignment read failed:', error.code);
          return rpcError(error);
        }
        return json({ generation_id: id, keyword_ids: (data ?? []).map(row => serviceId(row.keyword_id)) });
      }
      if (method !== 'PUT') return json({ error: 'Method not allowed.' }, 405);
      const input = memeKeywordPayload(await body(request));
      const { data, error } = await client.rpc('admin_set_meme_keywords', { p_generation_id: id, p_keyword_ids: input.keyword_ids, p_expected_keyword_ids: input.expected_keyword_ids });
      if (error) return rpcError(error);
      if (data !== true) return json({ error: 'This meme no longer exists. Reload the list.' }, 404);
      return json({ id });
    }
    return json({ error: path === '/api/keywords' ? 'Method not allowed.' : 'Keyword route not found.' }, path === '/api/keywords' ? 405 : 404);
  } catch (error) {
    if (error instanceof KeywordInputError) return json({ error: error.message }, error.status);
    return json({ error: 'Keyword management is unavailable. Please try again.' }, 502);
  }
}
