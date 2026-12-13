import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { sourceMemeQuery, sourceMemesResponse } from '../lib/source-memes-server';
import { sourceQueueCapabilities } from '../lib/source-queue-capabilities';
import { HttpError } from '../lib/server';

const id = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`;
const capabilityRpc = 'admin_get_source_queue_capabilities';
const capabilities = { version: 2, event_window_days: 14, article_expiry_days: null, manual_future_events: true, source_deletion: true };
const settings = { revision: 2, article_chain_id: id(1), event_chain_id: id(2), auto_enabled: true };
const source = { id: id(3), kind: 'event', title: 'A future campus event', body: 'Confirmed event details.', url: 'https://events.columbia.edu/event',
  revision: 7, eligible: true, auto_eligible: false, deleted_at: null, can_delete: true, can_restore: false, status: 'waiting', latest_job: null };
const missing = { code: 'PGRST202', status: 404 };
type RpcError = { code: string; status: number };
function request(path = '', method = 'GET', input?: unknown) {
  return new Request(`https://admin.example/api/source-memes${path}`, { method,
    ...(input === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }) });
}
function fixture(options: { capabilities?: unknown; capabilityError?: RpcError; mutationResult?: unknown; mutationError?: RpcError;
  items?: Record<string, unknown>[]; total?: number; legacyReader?: boolean } = {}) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const client = createClient('https://fixture.supabase.co', 'fixture-key', { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: async (url, init) => {
    const name = new URL(String(url)).pathname.split('/').at(-1)!;
    calls.push({ name, args: JSON.parse(String(init?.body ?? '{}')) });
    if (name === capabilityRpc) return options.capabilityError
      ? Response.json({ code: options.capabilityError.code, message: 'private capability details' }, { status: options.capabilityError.status })
      : Response.json('capabilities' in options ? options.capabilities : capabilities);
    if (name === 'admin_delete_source_item' || name === 'admin_restore_source_item') return options.mutationError
      ? Response.json({ code: options.mutationError.code, message: 'private database details' }, { status: options.mutationError.status })
      : Response.json('mutationResult' in options ? options.mutationResult : source.id);
    if (name === 'admin_list_source_concept_drafts' && options.legacyReader) return Response.json({ code: 'PGRST202' }, { status: 404 });
    if (name === 'admin_list_source_concept_drafts' || name === 'admin_list_source_memes') return Response.json({ items: options.items ?? [source], total: options.total ?? 41, offset: 20, limit: 20 });
    if (name === 'admin_get_source_draft_settings') return Response.json(settings);
    if (name === 'admin_list_source_chains' || name === 'admin_list_source_concept_chains') return Response.json({ chains: [] });
    if (name === 'admin_get_source_draft_capabilities') return Response.json({ caption_options_per_image: 3, max_images: 3, max_options: 9, caption_metadata: true });
    if (name === 'admin_get_source_concept_publications') return Response.json({ publications: [] });
    throw new Error(`Unexpected RPC: ${name}`);
  } } });
  const run = (path = `/${source.id}`, method = 'DELETE', body: unknown = { expected_revision: 7 }) => sourceMemesResponse(request(path, method, body), client);
  const get = (query = '?view=queue&kind=event&offset=20') => sourceMemesResponse(request(query), client);
  return { client, calls, run, get };
}

test('workflow query views remain strict while accepting server-backed queue and deleted pages', () => {
  for (const view of ['queue', 'deleted']) assert.deepEqual(sourceMemeQuery(new URLSearchParams({ view, kind: 'event', offset: '20' })),
    { p_view: view, p_kind: 'event', p_offset: 20, p_source_id: null });
  for (const query of ['view=queue&status=ready', 'view=queue&view=deleted', 'view=trash', 'view=deleted&offset=-1', 'view=queue&kind=news']) {
    assert.throws(() => sourceMemeQuery(new URLSearchParams(query)));
  }
});

test('queue and deleted pages pass filtering and pagination to the database without hiding returned rows locally', async () => {
  for (const view of ['queue', 'deleted']) {
    const row = view === 'deleted' ? { ...source, status: 'deleted', deleted_at: '2026-12-12T12:00:00Z', can_delete: false, can_restore: true } : source;
    const f = fixture({ items: [row] }), response = await f.get(`?view=${view}&kind=event&offset=20`), page = await response.json();
    assert.equal(response.status, 200); assert.deepEqual(page.queue_capabilities, capabilities); assert.equal(page.queue_setup_required, false);
    assert.deepEqual(page.items, [row]); assert.equal(page.total, 41); assert.equal(page.offset, 20);
    assert.deepEqual(f.calls.filter(call => call.name === 'admin_list_source_concept_drafts'), [{ name: 'admin_list_source_concept_drafts', args: {
      p_view: view, p_kind: 'event', p_offset: 20, p_source_id: null,
    } }]);
    assert.equal(f.calls[0].name, capabilityRpc);
    assert.ok(!f.calls.some(call => /delete_source|restore_source|claim|finish/.test(call.name)));
  }
});

test('an uninstalled workflow advertises setup and uses compatible source reads, but never pretends deleted sources are available', async () => {
  for (const code of ['PGRST202', '42883']) {
    const f = fixture({ capabilityError: { code, status: 404 } }), response = await f.get(), page = await response.json();
    assert.equal(response.status, 200); assert.equal(page.queue_setup_required, true); assert.equal(page.queue_capabilities, null);
    assert.deepEqual(f.calls.filter(call => call.name === 'admin_list_source_concept_drafts').map(call => call.args), [{ p_view: 'sources', p_kind: 'event', p_offset: 20, p_source_id: null }]);
    const deleted = fixture({ capabilityError: { code, status: 404 } });
    assert.equal((await deleted.get('?view=deleted')).status, 503);
    assert.deepEqual(deleted.calls.map(call => call.name), [capabilityRpc]);
  }
});

test('queue capabilities fail closed on malformed data, access errors and database failures', async () => {
  for (const invalid of [null, [], {}, { ...capabilities, version: 1 }, { ...capabilities, event_window_days: 7 },
    { ...capabilities, article_expiry_days: 7 }, { ...capabilities, manual_future_events: false }, { ...capabilities, source_deletion: 'true' },
    { ...capabilities, extra: true }]) {
    const f = fixture({ capabilities: invalid });
    await assert.rejects(sourceQueueCapabilities(f.client), error => error instanceof HttpError && error.status === 502);
    assert.equal(f.calls.length, 1);
  }
  for (const [code, status, expected] of [['42501', 403, 403], ['XX000', 500, 503]] as const) {
    const f = fixture({ capabilityError: { code, status } }), response = await f.get();
    assert.equal(response.status, expected); assert.doesNotMatch((await response.json()).error, /private/);
    assert.deepEqual(f.calls.map(call => call.name), [capabilityRpc]);
  }
});

test('deletion and restoration use only the saved source identity and optimistic revision through guarded RPCs', async () => {
  for (const [path, method, rpc] of [[`/${source.id}`, 'DELETE', 'admin_delete_source_item'], [`/${source.id}/restore`, 'POST', 'admin_restore_source_item']] as const) {
    const f = fixture(), response = await f.run(path, method);
    assert.equal(response.status, 200); assert.deepEqual(await response.json(), { source_id: source.id });
    assert.deepEqual(f.calls, [{ name: capabilityRpc, args: {} }, { name: rpc, args: { p_source_id: source.id, p_expected_revision: 7 } }]);
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store'); assert.equal(response.headers.get('Vary'), 'Cookie');
  }
});

test('source removal bodies reject ownership, state and content overrides before capability reads or writes', async () => {
  for (const input of [null, [], {}, { expected_revision: '7' }, { expected_revision: 0 }, { expected_revision: -1 }, { expected_revision: 1.5 },
    { expected_revision: 2147483648 }, { expected_revision: 7, user_id: id(9) }, { expected_revision: 7, deleted_at: null },
    { expected_revision: 7, status: 'available' }, { expected_revision: 7, regenerate: true }, { expected_revision: 7, title: 'Replacement source' }]) {
    for (const [path, method] of [[`/${source.id}`, 'DELETE'], [`/${source.id}/restore`, 'POST']] as const) {
      const f = fixture(); assert.equal((await f.run(path, method, input)).status, 400, JSON.stringify(input)); assert.equal(f.calls.length, 0);
    }
  }
  for (const [path, method] of [[`/${source.id}`, 'POST'], [`/${source.id}/restore`, 'DELETE'], [`/${source.id}/restore`, 'PUT']] as const) {
    const f = fixture(); assert.equal((await f.run(path, method)).status, 405); assert.equal(f.calls.length, 0);
  }
});

test('deletion and restoration require installed capabilities and never fall back to skipping or direct table deletion', async () => {
  for (const [path, method] of [[`/${source.id}`, 'DELETE'], [`/${source.id}/restore`, 'POST']] as const) {
    const f = fixture({ capabilityError: missing }), response = await f.run(path, method);
    assert.equal(response.status, 503); assert.deepEqual(f.calls.map(call => call.name), [capabilityRpc]);
    for (const [code, status, expected] of [['42501', 403, 403], ['40001', 400, 409], ['55P03', 400, 409], ['P0002', 404, 404], ['22023', 400, 409]] as const) {
      const failed = fixture({ mutationError: { code, status } }), denied = await failed.run(path, method);
      assert.equal(denied.status, expected); assert.doesNotMatch((await denied.json()).error, /private/);
      assert.equal(failed.calls.length, 2); assert.ok(!failed.calls.some(call => /skip|claim|publish/.test(call.name)));
    }
  }
});

test('source mutations reject missing, malformed and mismatched completion identities without an automatic retry', async () => {
  for (const result of [null, [], { source_id: source.id }, 'invalid', id(99)]) {
    for (const [path, method] of [[`/${source.id}`, 'DELETE'], [`/${source.id}/restore`, 'POST']] as const) {
      const f = fixture({ mutationResult: result }), response = await f.run(path, method);
      assert.equal(response.status, 502, JSON.stringify(result)); assert.equal(f.calls.length, 2);
    }
  }
});

test('an installed workflow never degrades a missing queue reader into an unfiltered legacy page', async () => {
  for (const view of ['queue', 'deleted', 'drafts', 'history']) {
    const f = fixture({ legacyReader: true }), response = await f.get(`?view=${view}`);
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /updated source queue.*unavailable/);
    assert.ok(f.calls.some(call => call.name === 'admin_list_source_concept_drafts'));
    assert.ok(!f.calls.some(call => call.name === 'admin_list_source_memes'));
    assert.ok(!f.calls.some(call => /delete_source|restore_source|claim|publish/.test(call.name)));
  }
});
