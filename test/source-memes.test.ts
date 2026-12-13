import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { sourceContext, sourceItemsPayload } from '../lib/source-items';
import { sourceMemeQuery, sourceMemesResponse, type SourceGenerationDependencies } from '../lib/source-memes-server';
import { readSourceJson, sourceIngestResponse, type SourceIngestClientFactory } from '../lib/source-ingest-server';
import { ProviderError } from '../lib/ai-provider';
import { ChainFailure } from '../lib/chain-diagnostics';

const sourceId = '11111111-1111-4111-8111-111111111111', chainId = '22222222-2222-4222-8222-222222222222';
const imageId = '33333333-3333-4333-8333-333333333333', jobId = '44444444-4444-4444-8444-444444444444';
const token = '55555555-5555-4555-8555-555555555555', draftId = '66666666-6666-4666-8666-666666666666';
const article = { source_key: 'story:https://www.columbiaspectator.com/news/2026/12/11/example/', kind: 'article', title: 'Campus news', body: 'Facts from an article.',
  url: 'https://www.columbiaspectator.com/news/2026/12/11/example/', image_urls: [], published_at: '2026-12-11T12:00:00Z', published_on: null,
  starts_at: null, ends_at: null, location: '', event_status: '', source_updated_at: null, scraped_at: '2026-12-11T13:00:00Z' };
const captions = Array.from({ length: 9 }, (_, i) => `Caption ${i + 1}`);
function request(path: string, method = 'GET', data?: unknown) {
  return new Request(`https://admin.example${path}`, { method, ...(data === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }) });
}
function fixture(results: Record<string, unknown>, fail?: string) {
  const calls: { name: string; args: any }[] = [];
  const client = createClient('https://project.supabase.co', 'test-publishable', { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: async (input, init) => {
    const name = new URL(String(input)).pathname.split('/').at(-1)!;
    calls.push({ name, args: JSON.parse(String(init?.body ?? '{}')) });
    if (name === fail) return Response.json({ code: '40001', message: 'private detail' }, { status: 400 });
    if (['admin_get_source_queue_capabilities', 'admin_list_source_concept_drafts', 'admin_get_source_draft_settings'].includes(name) && !(name in results)) return Response.json({ code: 'PGRST202' }, { status: 404 });
    return Response.json(results[name] ?? null);
  } } });
  return { client, calls };
}
const claim = { id: jobId, token, image_path: 'owner/template.png', image_updated_at: '2026-12-11T10:00:00Z', source_snapshot: article, chain_id: chainId, chain_revision: 3 };
function dependencies(error?: Error): SourceGenerationDependencies {
  return { ensureCache: async () => {}, getDescription: async () => null, saveDescription: async () => true, assertImageUnchanged: async () => {}, resolveImage: async () => ({ path: 'owner/template.png', bytes: new Uint8Array([1, 2]), mime: 'image/png', updatedAt: '2026-12-11T10:00:00Z' }),
    call: async (_client, path, payload) => { assert.equal(path, '/api/v1/source-captions'); assert.equal(payload.style, 'all'); assert.equal(JSON.parse(String(payload.source_context)).title, article.title);
      if (error) throw error; return { chain_id: chainId, chain_revision: 3, model: 'test-model', image_description: 'Two visible shapes.', captions }; } };
}
test('ingestion accepts date precision, rejects unsupported identities, dates, duplicates and writable fields', () => {
  assert.equal(sourceItemsPayload({ version: 1, items: [article] })[0].published_at, '2026-12-11T12:00:00.000Z');
  assert.equal(sourceItemsPayload({ version: 1, items: [{ ...article, published_at: null, published_on: '2026-12-11' }] })[0].published_on, '2026-12-11');
  for (const item of [{ ...article, user_id: sourceId }, { ...article, source_key: 'story:wrong' }, { ...article, url: 'https://evil.example/news' },
    { ...article, published_at: '2026-02-30T12:00:00Z' }, { ...article, published_at: '2026-12-11T12:00:00' },
    { ...article, published_at: null }, { ...article, image_urls: ['http://images.example/a.png'] }, { ...article, published_on: '2026-12-11' }]) assert.throws(() => sourceItemsPayload({ version: 1, items: [item] }));
  assert.throws(() => sourceItemsPayload({ version: 1, items: [article, article] }));
  assert.throws(() => sourceItemsPayload({ version: 1, items: Array(51).fill(article) }));
  const event = { ...article, source_key: 'columbia-event:guid:recurrence', kind: 'event', url: 'https://events.columbia.edu/event', published_at: null, starts_at: '2026-12-15T12:00:00Z', ends_at: '2026-12-15T13:00:00Z', event_status: 'CONFIRMED' };
  assert.equal(sourceItemsPayload({ version: 1, items: [event] })[0].kind, 'event');
  assert.throws(() => sourceItemsPayload({ version: 1, items: [{ ...event, ends_at: '2026-12-14T13:00:00Z' }] }));
});
test('source context preserves facts and remains bounded with heavily escaped source text', () => {
  const context = sourceContext({ ...article, body: '\n"\\'.repeat(20000) });
  assert.ok(context.length <= 10000); assert.equal(JSON.parse(context).url, article.url); assert.ok(JSON.parse(context).body.length > 0);
  assert.equal(JSON.parse(sourceContext({ ...article, kind: 'event', event_status: 'CONFIRMED' })).event_status, 'CONFIRMED');
});
test('source list filters are strict and setup failures do not pretend the queue is empty', async () => {
  assert.deepEqual(sourceMemeQuery(new URLSearchParams()), { p_view: 'sources', p_kind: 'all', p_offset: 0, p_source_id: null });
  for (const q of ['offset=01','kind=secret','view=all','offset=1&offset=2','owner=someone']) assert.throws(() => sourceMemeQuery(new URLSearchParams(q)));
  const f = fixture({ admin_list_source_memes: { items: [{ id: sourceId, latest_job: { id: jobId, image_id: imageId, draft: { id: draftId, captions } } }], total: 1, offset: 0, limit: 20 }, admin_list_source_chains: { chains: [{ id: chainId, name: 'Source chain', revision: 3 }] },
    admin_list_source_concept_chains: { chains: [{ id: imageId, name: 'News concepts', revision: 2 }] } });
  const response = await sourceMemesResponse(request('/api/source-memes'), f.client);
  assert.equal(response.status, 200); const page = await response.json();
  assert.equal(page.items[0].latest_job.draft.image_url, `/api/saved-images/${imageId}/file`);
  assert.equal(page.concept_chains[0].name, 'News concepts'); assert.equal(page.concept_setup_required, false);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const missing = createClient('https://project.supabase.co', 'key', { global: { fetch: async () => Response.json({ code: 'PGRST202' }, { status: 404 }) } });
  const absent = await sourceMemesResponse(request('/api/source-memes'), missing); assert.equal(absent.status, 503); assert.equal((await absent.json()).setup_required, true);
});
test('missing concept readers leave existing sources and caption chains available without hiding other failures', async () => {
  for (const [code, status] of [['PGRST202', 200], ['42883', 200], ['42501', 403], ['XX000', 503]] as const) {
    const client = createClient('https://project.supabase.co', 'key', { global: { fetch: async input => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith('/admin_get_source_queue_capabilities') || path.endsWith('/admin_list_source_concept_drafts') || path.endsWith('/admin_get_source_draft_settings')) return Response.json({ code: 'PGRST202' }, { status: 404 });
      if (path.endsWith('/admin_list_source_concept_chains')) return Response.json({ code, message: 'private database detail' }, { status: 400 });
      return Response.json(path.endsWith('/admin_list_source_chains') ? { chains: [{ id: chainId, name: 'Caption chain', revision: 3 }] }
        : { items: [{ id: sourceId, latest_job: null }], total: 1 });
    } } });
    const response = await sourceMemesResponse(request('/api/source-memes'), client), result = await response.json();
    assert.equal(response.status, status);
    if (status === 200) {
      assert.equal(result.items.length, 1); assert.equal(result.chains.length, 1);
      assert.deepEqual(result.concept_chains, []); assert.equal(result.concept_setup_required, true);
    } else assert.doesNotMatch(result.error, /private database detail/);
  }
});
test('generation saves validated captions with claim token and never accepts client supplied ownership', async () => {
  const f = fixture({ admin_claim_source_meme: claim, admin_finish_source_meme: draftId });
  const response = await sourceMemesResponse(request(`/api/source-memes/${sourceId}/generate`, 'POST', { chain_id: chainId, image_id: imageId, expected_revision: 2 }), f.client, dependencies());
  assert.equal(response.status, 200); assert.deepEqual(await response.json(), { draft_id: draftId });
  assert.deepEqual(f.calls.map(c => c.name), ['admin_claim_source_meme','admin_finish_source_meme']);
  assert.equal(f.calls[1].args.p_token, token); assert.deepEqual(f.calls[1].args.p_captions, captions);
  const bad = await sourceMemesResponse(request(`/api/source-memes/${sourceId}/generate`, 'POST', { chain_id: chainId, image_id: imageId, expected_revision: 2, user_id: sourceId }), f.client, dependencies());
  assert.equal(bad.status, 400); assert.equal(f.calls.length, 2);
});
test('failed generation records only its own lease and returns meaningful provider status', async () => {
  const f = fixture({ admin_claim_source_meme: claim });
  const response = await sourceMemesResponse(request(`/api/source-memes/${sourceId}/generate`, 'POST', { chain_id: chainId, image_id: imageId, expected_revision: 2 }), f.client, dependencies(new ProviderError('Temporarily unavailable.', 503)));
  assert.equal(response.status, 503); assert.equal((await response.json()).setup_required, undefined);
  assert.deepEqual(f.calls.map(c => c.name), ['admin_claim_source_meme','admin_fail_source_meme']); assert.equal(f.calls[1].args.p_token, token);
  const g = fixture({ admin_claim_source_meme: claim });
  const chainFailure = new ChainFailure('Model configuration error.', { phase: 'credentials' });
  assert.equal((await sourceMemesResponse(request(`/api/source-memes/${sourceId}/generate`, 'POST', { chain_id: chainId, image_id: imageId, expected_revision: 2 }), g.client, dependencies(chainFailure))).status, 503);
});
test('a template replaced during the image download cannot reach AI generation', async () => {
  const f = fixture({ admin_claim_source_meme: { ...claim, image_updated_at: '2026-12-11T10:01:00Z' } });
  const deps = dependencies(); let called = false;
  deps.call = async () => { called = true; throw new Error('The model must not be called.'); };
  const response = await sourceMemesResponse(request(`/api/source-memes/${sourceId}/generate`, 'POST', { chain_id: chainId, image_id: imageId, expected_revision: 2 }), f.client, deps);
  assert.equal(response.status, 409); assert.equal(called, false);
  assert.deepEqual(f.calls.map(c => c.name), ['admin_claim_source_meme','admin_fail_source_meme']);
});
test('publish is revision checked, bounded, and uses canonical scoped RPC', async () => {
  const f = fixture({ admin_publish_source_meme: draftId });
  const response = await sourceMemesResponse(request(`/api/source-memes/jobs/${jobId}/publish`, 'POST', { choice_index: 8, expected_revision: 3 }), f.client);
  assert.equal(response.status, 200); assert.deepEqual(f.calls[0], { name: 'admin_publish_source_meme', args: { p_job_id: jobId, p_expected_revision: 3, p_choice_index: 8 } });
  assert.equal((await sourceMemesResponse(request(`/api/source-memes/jobs/${jobId}/publish`, 'POST', { choice_index: 9, expected_revision: 3 }), f.client)).status, 400);
  const stale = fixture({}, 'admin_publish_source_meme');
  assert.equal((await sourceMemesResponse(request(`/api/source-memes/jobs/${jobId}/publish`, 'POST', { choice_index: 0, expected_revision: 1 }), stale.client)).status, 409);
});
test('streamed JSON enforces size even without a Content-Length header', async () => {
  const req = request('/api/source-ingest', 'POST', { long: 'x'.repeat(100) });
  await assert.rejects(readSourceJson(req, 20), /too large/);
});
test('ingestion validates JWT and writes only through the allowlisted ingestion RPC', async () => {
  const previous = { url: process.env.SUPABASE_URL, key: process.env.SUPABASE_PUBLISHABLE_KEY };
  process.env.SUPABASE_URL = 'https://project.supabase.co'; process.env.SUPABASE_PUBLISHABLE_KEY = 'publishable';
  try {
    const calls: string[] = [];
    const mock = ((url: string, key: string, options: any) => createClient(url, key, { ...options, global: { ...options.global, fetch: async (input: any, init: any) => {
      const path = new URL(String(input)).pathname;
      if(path==='/rest/v1/rpc/record_app_telemetry_v4') return Response.json(null);
      calls.push(path);
      assert.equal(new Headers(init.headers).get('authorization'), 'Bearer header.payload.signature');
      if (path === '/auth/v1/user') return Response.json({ id: sourceId, aud: 'authenticated', role: 'authenticated', email: 'scraper@example.test', app_metadata: {}, user_metadata: {}, created_at: '2026-12-11T00:00:00Z' });
      assert.equal(path, '/rest/v1/rpc/ingest_source_items'); assert.equal(JSON.parse(init.body).p_items[0].source_key, article.source_key);
      return Response.json({ inserted: 1, updated: 0, total: 1 });
    } } })) as SourceIngestClientFactory;
    const req = request('/api/source-ingest', 'POST', { version: 1, items: [article] }); req.headers.set('authorization', 'Bearer header.payload.signature');
    const response = await sourceIngestResponse(req, mock); assert.equal(response.status, 200);
    assert.deepEqual(calls, ['/auth/v1/user','/rest/v1/rpc/ingest_source_items']);
    assert.equal((await sourceIngestResponse(request('/api/source-ingest', 'POST', {}), mock)).status, 401);
  } finally {
    if (previous.url === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = previous.url;
    if (previous.key === undefined) delete process.env.SUPABASE_PUBLISHABLE_KEY; else process.env.SUPABASE_PUBLISHABLE_KEY = previous.key;
  }
});

test('source generation reuses a cached image description while preserving current source facts', async () => {
  const f = fixture({ admin_claim_source_meme: claim, admin_finish_source_meme: draftId });
  const deps = dependencies(); let saved = false;
  deps.getDescription = async () => 'A cached description of the template.';
  deps.call = async (_client, _path, payload) => {
    assert.equal(payload.cached_image_description, 'A cached description of the template.'); assert.equal(payload.image, undefined);
    assert.match(String(payload.image_hash), /^[a-f0-9]{64}$/); assert.equal(JSON.parse(String(payload.source_context)).title, article.title);
    return { chain_id: chainId, chain_revision: 3, model: 'test-model', captions, image_description: 'A cached description of the template.' };
  };
  deps.saveDescription = async (_client, _hash, path, description, updatedAt) => { saved = true; assert.equal(path, claim.image_path); assert.equal(updatedAt, claim.image_updated_at); assert.equal(description, 'A cached description of the template.'); return true; };
  const response = await sourceMemesResponse(request(`/api/source-memes/${sourceId}/generate`, 'POST', { chain_id: chainId, image_id: imageId, expected_revision: 2 }), f.client, deps);
  assert.equal(response.status, 200); assert.equal(saved, true);
});

test('source generation reports cache persistence warnings without throwing away valid drafts', async () => {
  const f = fixture({ admin_claim_source_meme: claim, admin_finish_source_meme: draftId });
  const deps = dependencies(); deps.saveDescription = async () => { throw new Error('Cache unavailable.'); };
  const response = await sourceMemesResponse(request(`/api/source-memes/${sourceId}/generate`, 'POST', { chain_id: chainId, image_id: imageId, expected_revision: 2 }), f.client, deps);
  assert.deepEqual(await response.json(), { draft_id: draftId, warning: 'The photo description could not be saved for reuse.' });
});
