import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import {
  keywordDeletePayload, keywordId, keywordMemeQuery, keywordPayload, keywordReorderPayload, memeKeywordPayload,
} from '../lib/keywords';
import { keywordAdminResponse } from '../lib/keywords-server';

const id = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const third = '33333333-3333-4333-8333-333333333333';
const fourth = '44444444-4444-4444-8444-444444444444';
const fifth = '55555555-5555-4555-8555-555555555555';
const keyword = { id, name: 'Academics', description: 'Classes, studying, and exams.', active: true, sort_order: 0, revision: 2, usage_count: 3, updated_at: '2026-11-17T12:00:00Z' };
type Call = { name: string; body: Record<string, unknown> };
function fixture(result: unknown = { keywords: [keyword], total: 1 }, error?: { code: string; message?: string }) {
  const calls: Call[] = [];
  const client = createClient('https://project.supabase.co', 'test-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const url = new URL(String(input));
      assert.ok(url.pathname.startsWith('/rest/v1/rpc/admin_'), 'only approved admin RPCs are used');
      calls.push({ name: url.pathname.split('/').at(-1)!, body: JSON.parse(String(init?.body ?? '{}')) });
      if (error) return Response.json(error, { status: 400 });
      return Response.json(result);
    } },
  });
  return { client, calls };
}
function assignmentFixture(result: unknown = [{ keyword_id: id }], error?: { code: string; message?: string }) {
  const calls: { method: string; select: string | null; generationId: string | null }[] = [];
  const client = createClient('https://project.supabase.co', 'test-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, init) => {
      const url = new URL(String(input));
      assert.equal(url.pathname, '/rest/v1/meme_keyword_assignments');
      calls.push({
        method: init?.method ?? 'GET',
        select: url.searchParams.get('select'),
        generationId: url.searchParams.get('generation_id'),
      });
      if (error) return Response.json(error, { status: 400 });
      return Response.json(result);
    } },
  });
  return { client, calls };
}
function request(path: string, method = 'GET', data?: unknown) {
  return new Request(`https://admin.example${path}`, { method, ...(data === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }) });
}

test('keyword catalog input is bounded, normalized, and rejects unexpected writable fields', () => {
  assert.deepEqual(keywordPayload({ name: ' Food   & drink ', description: ' Meals\nand coffee. ', active: false }), { name: 'Food & drink', description: 'Meals\nand coffee.', active: false, revision: null });
  assert.equal(keywordPayload({ name: '😀'.repeat(32), description: 'Coffee', active: true }).name.length, 64, 'character limits count Unicode code points');
  assert.equal(keywordPayload({ name: 'Study', description: 'Notes', active: true, revision: 4 }, true).revision, 4);
  for (const value of [null, [], {}, { name: 'Study', description: 'Notes', active: 'true' }, { name: '', description: 'Notes', active: true }, { name: 'a'.repeat(33), description: 'Notes', active: true }, { name: 'Study', description: 'x'.repeat(221), active: true }, { name: 'Study', description: '\u0000', active: true }, { name: 'Study', description: 'Notes', active: true, user_id: id }, { name: 'Study', description: 'Notes', active: true, revision: 3 }]) assert.throws(() => keywordPayload(value));
  for (const revision of [0, -1, '1', 1.2, NaN, Infinity, 2147483648]) assert.throws(() => keywordDeletePayload({ revision }));
  assert.throws(() => keywordDeletePayload({ revision: 1, force: true }));
});

test('reorder and pair assignments require valid unique IDs and explicit optimistic expectations', () => {
  assert.equal(keywordId('AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA'), 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  assert.deepEqual(keywordReorderPayload({ ids: [other, id], expected_ids: [id, other] }), { ids: [other, id], expected_ids: [id, other] });
  for (const value of [{ ids: [id] }, { ids: [id], expected_ids: [] }, { ids: [id], expected_ids: [other] }, { ids: [id, id], expected_ids: [id, other] }, { ids: ['../private'], expected_ids: [id] }, { ids: [id], expected_ids: [id], force: true }]) assert.throws(() => keywordReorderPayload(value));
  assert.deepEqual(memeKeywordPayload({ keyword_ids: [], expected_keyword_ids: [id] }), { keyword_ids: [], expected_keyword_ids: [id] });
  assert.deepEqual(memeKeywordPayload({ keyword_ids: [id], expected_keyword_ids: [other, id] }), { keyword_ids: [id], expected_keyword_ids: [other, id] });
  for (const value of [{ keyword_ids: [id] }, { keyword_ids: [id, id], expected_keyword_ids: [] }, { keyword_ids: [id, other, third, fourth, fifth], expected_keyword_ids: [] }, { keyword_ids: ['not-an-id'], expected_keyword_ids: [] }]) assert.throws(() => memeKeywordPayload(value));
});

test('meme query validation rejects duplicate, unknown, and malformed page parameters', () => {
  assert.deepEqual(keywordMemeQuery(new URLSearchParams()), { keywordId: null, offset: 0 });
  assert.deepEqual(keywordMemeQuery(new URLSearchParams({ keywordId: id, offset: '12' })), { keywordId: id, offset: 12 });
  for (const query of ['offset=-1', 'offset=01', 'offset=1.5', 'offset=1000001', 'offset=12&offset=24', 'keywordId=bad', 'search=private', `keywordId=${id}&keywordId=${other}`]) assert.throws(() => keywordMemeQuery(new URLSearchParams(query)));
  assert.throws(() => keywordMemeQuery(new URLSearchParams({ keywordId: id }), false));
});

test('catalog reads expose only the intended fields and distinguish setup from access failures', async () => {
  const normal = fixture({ keywords: [{ ...keyword, updated_by: id, private_notes: 'hidden' }], total: 1 });
  const response = await keywordAdminResponse(request('/api/keywords'), normal.client);
  assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'private, no-store'); assert.equal(response.headers.get('vary'), 'Cookie');
  assert.deepEqual(await response.json(), { keywords: [keyword], total: 1 });
  assert.deepEqual(normal.calls, [{ name: 'admin_list_meme_keywords', body: {} }]);
  const absent = await keywordAdminResponse(request('/api/keywords'), fixture(null, { code: 'PGRST202', message: 'Function missing with internal details' }).client);
  const setup = await absent.json(); assert.equal(absent.status, 200); assert.equal(setup.setupRequired, true); assert.deepEqual(setup.keywords, []);
  const denied = await keywordAdminResponse(request('/api/keywords'), fixture(null, { code: '42501', message: 'Private schema details' }).client);
  assert.equal(denied.status, 403); assert.doesNotMatch(await denied.text(), /Private schema/);
  const invalid = await keywordAdminResponse(request('/api/keywords'), fixture({ keywords: [{ ...keyword, id: 'bad' }], total: 1 }).client);
  assert.equal(invalid.status, 502);
});

test('meme pagination resolves image URLs by published ID and never exposes paths or creator metadata', async () => {
  const f = fixture({ memes: [{ id: other, caption: 'A caption', style: 'dry', image_path: 'private-owner/photo.png', user_id: id, prompt: 'private prompt', keywords: [{ id, name: 'Academics', active: false, internal: 'hidden' }] }], total: 13, offset: 12, limit: 12 });
  const response = await keywordAdminResponse(request(`/api/keyword-memes?keywordId=${id}&offset=12`), f.client);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { memes: [{ id: other, caption: 'A caption', style: 'dry', image_url: `/api/caption-images/${other}`, keywords: [{ id, name: 'Academics', active: false }] }], total: 13, offset: 12, limit: 12 });
  assert.deepEqual(f.calls, [{ name: 'admin_list_keyword_memes', body: { p_keyword_id: id, p_offset: 12 } }]);
  const linked = fixture({ memes: [], total: 0 });
  assert.equal((await keywordAdminResponse(request(`/api/keywords/${id}/memes?offset=24`), linked.client)).status, 200);
  assert.deepEqual(linked.calls[0].body, { p_keyword_id: id, p_offset: 24 });
});

test('generation editor reads only the selected meme assignment IDs', async () => {
  const f = assignmentFixture([{ keyword_id: id }, { keyword_id: other }]);
  const response = await keywordAdminResponse(request(`/api/keyword-memes/${third}`), f.client);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { generation_id: third, keyword_ids: [id, other] });
  assert.deepEqual(f.calls, [{ method: 'GET', select: 'keyword_id', generationId: `eq.${third}` }]);

  const denied = await keywordAdminResponse(request(`/api/keyword-memes/${third}`), assignmentFixture(null, { code: '42501', message: 'private table details' }).client);
  assert.equal(denied.status, 403);
  assert.doesNotMatch(await denied.text(), /private table details/);
});

test('create, rename/deactivate, and delete send bounded fields and revision checks to separate RPCs', async () => {
  const create = fixture(id);
  assert.equal((await keywordAdminResponse(request('/api/keywords', 'POST', { name: ' Work ', description: ' Jobs ', active: true }), create.client)).status, 201);
  assert.deepEqual(create.calls[0], { name: 'admin_save_meme_keyword', body: { p_id: null, p_name: 'Work', p_description: 'Jobs', p_active: true, p_expected_revision: null } });
  const update = fixture(id);
  assert.equal((await keywordAdminResponse(request(`/api/keywords/${id}`, 'PUT', { name: 'School', description: 'Classes', active: false, revision: 2 }), update.client)).status, 200);
  assert.deepEqual(update.calls[0].body, { p_id: id, p_name: 'School', p_description: 'Classes', p_active: false, p_expected_revision: 2 });
  const remove = fixture(true);
  assert.equal((await keywordAdminResponse(request(`/api/keywords/${id}`, 'DELETE', { revision: 2 }), remove.client)).status, 200);
  assert.deepEqual(remove.calls[0], { name: 'admin_delete_meme_keyword', body: { p_id: id, p_expected_revision: 2 } });
});

test('only verified template CDN URLs are used directly; lookalike hosts remain behind the published image route', async () => {
  for (const [image_path, expected] of [
    ['https://i.imgflip.com/30b1gx.jpg', 'https://i.imgflip.com/30b1gx.jpg'],
    ['https://i.imgflip.com/46e43q.png', 'https://i.imgflip.com/46e43q.png'],
    ['https://i.imgflip.com.evil.test/photo.jpg', `/api/caption-images/${other}`],
    ['https://i.imgflip.com@evil.test/photo.jpg', `/api/caption-images/${other}`],
    ['https://i.imgflip.com/photo.svg', `/api/caption-images/${other}`],
    ['https://i.imgflip.com/photo.jpg?token=secret', `/api/caption-images/${other}`],
  ]) {
    const f = fixture({ memes: [{ id: other, caption: 'Caption', style: 'dry', image_path, keywords: [] }], total: 1 });
    const result = await (await keywordAdminResponse(request('/api/keyword-memes'), f.client)).json();
    assert.equal(result.memes[0].image_url, expected);
    assert.equal('image_path' in result.memes[0], false);
  }
});

test('reorder sends the complete expected order and pair edits remain scoped to the requested generation', async () => {
  const order = fixture(true);
  assert.equal((await keywordAdminResponse(request('/api/keywords/reorder', 'POST', { ids: [other, id], expected_ids: [id, other] }), order.client)).status, 200);
  assert.deepEqual(order.calls[0], { name: 'admin_reorder_meme_keywords', body: { p_ids: [other, id], p_expected_ids: [id, other] } });
  const pair = fixture(true);
  assert.equal((await keywordAdminResponse(request(`/api/keyword-memes/${third}`, 'PUT', { keyword_ids: [id], expected_keyword_ids: [other, id] }), pair.client)).status, 200);
  assert.deepEqual(pair.calls[0], { name: 'admin_set_meme_keywords', body: { p_generation_id: third, p_keyword_ids: [id], p_expected_keyword_ids: [other, id] } });
  const clear = fixture(true);
  assert.equal((await keywordAdminResponse(request(`/api/keyword-memes/${third}`, 'PUT', { keyword_ids: [], expected_keyword_ids: [id] }), clear.client)).status, 200);
});

test('invalid routes, filters, and mutation bodies fail before any RPC', async () => {
  const f = fixture(true);
  const invalid = [
    request('/api/keywords?search=ignored'), request('/api/keywords/bad', 'DELETE', { revision: 1 }),
    request('/api/keywords/reorder', 'GET'), request(`/api/keywords/${id}/memes?keywordId=${other}`),
    request('/api/keyword-memes?offset=01'), request(`/api/keyword-memes/${id}?unexpected=true`),
    request(`/api/keyword-memes/${id}`, 'POST'), request(`/api/keyword-memes/${id}`, 'PUT', { keyword_ids: [id] }),
    request(`/api/keywords/${id}`, 'PUT', { name: 'Study', description: 'Notes', active: true }),
    request('/api/keywords', 'POST', { name: 'Study', description: 'Notes', active: true, role: 'admin' }),
    new Request('https://admin.example/api/keywords', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' }),
    new Request('https://admin.example/api/keywords', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' }),
  ];
  for (const req of invalid) assert.ok([400, 405].includes((await keywordAdminResponse(req, f.client)).status));
  assert.equal(f.calls.length, 0);
  const oversized = new Request('https://admin.example/api/keywords', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'x'.repeat(70000) }) });
  assert.equal((await keywordAdminResponse(oversized, f.client)).status, 413); assert.equal(f.calls.length, 0);
});

test('conflicts and unavailable schema are explicit and internal database messages are redacted', async () => {
  const cases: [string, number][] = [['40001', 409], ['23505', 409], ['23503', 409], ['P0002', 404], ['42501', 403], ['22023', 400], ['PGRST202', 503], ['42P01', 503], ['XX000', 502]];
  for (const [code, status] of cases) {
    const response = await keywordAdminResponse(request(`/api/keywords/${id}`, 'DELETE', { revision: 1 }), fixture(null, { code, message: 'secret internal statement or credential' }).client);
    assert.equal(response.status, status, code);
    const result = await response.json(); assert.doesNotMatch(result.error, /secret|credential|statement/);
    if (status === 503) assert.equal(result.setupRequired, true);
  }
});
