import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { sourceMemesResponse } from '../lib/source-memes-server';

const id = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`;
const selection = { generation_mode: 'concept', expected_revision: 7, choice_indices: [2, 0] };
function request(body: unknown) {
  return new Request(`https://admin.example/api/source-memes/jobs/${id(1)}/publish`, {
    method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
  });
}
function fixture(result: unknown = [id(10), id(12)], errorCode?: string) {
  const calls: { name: string; args: any }[] = [];
  const client = createClient('https://fixture.supabase.co', 'fixture-key', { auth: { persistSession: false }, global: { fetch: async (url, init) => {
    const name = new URL(String(url)).pathname.split('/').at(-1)!;
    calls.push({ name, args: JSON.parse(String(init?.body ?? '{}')) });
    if (name === 'admin_publish_source_concept_choices_auto' && errorCode) return Response.json({ code: errorCode, message: 'private database details' }, { status: 400 });
    return Response.json(name === 'admin_publish_source_concept_draft' ? id(10) : result);
  } } });
  return { client, calls, run: (body: unknown = selection) => sourceMemesResponse(request(body), client) };
}

test('multiple choices publish in one canonical batch call instead of sequential single-choice requests', async () => {
  const f = fixture(), response = await f.run();
  assert.equal(response.status, 200); assert.deepEqual(await response.json(), { generation_ids: [id(10), id(12)] });
  assert.deepEqual(f.calls, [{ name: 'admin_publish_source_concept_choices_auto', args: {
    p_job_id: id(1), p_expected_revision: 7, p_choice_indices: [0, 2],
  } }]);
});

test('empty, duplicate, malformed and mixed old/new selections fail before publication', async () => {
  for (const indices of [[], [0, 0], Array.from({ length: 10 }, (_, index) => index), [-1], [9], ['0'], [null], [0.5], null, '0']) {
    const f = fixture(); assert.equal((await f.run({ ...selection, choice_indices: indices })).status, 400); assert.equal(f.calls.length, 0);
  }
  for (const body of [{ ...selection, choice_index: 0 }, { ...selection, style: 'other' }, { ...selection, style: 'dry' }, { ...selection, generation_mode: 'caption' }]) {
    const f = fixture(); assert.equal((await f.run(body)).status, 400); assert.equal(f.calls.length, 0);
  }
});

test('caption alternatives use their original indices across all nine saved pairs', async () => {
  const f = fixture([id(10), id(14), id(18)]), response = await f.run({ ...selection, choice_indices: [8, 0, 4] });
  assert.equal(response.status, 200); assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0].args.p_choice_indices, [0, 4, 8]);
});

test('a missing batch setup never publishes only part of a multiple selection', async () => {
  const f = fixture(null, 'PGRST202'), response = await f.run();
  assert.equal(response.status, 503); assert.match((await response.json()).error, /styles and keywords/);
  assert.deepEqual(f.calls.map(call => call.name), ['admin_publish_source_concept_choices_auto']);
  const single = fixture(null, '42883'), one = await single.run({ ...selection, choice_indices: [0] });
  assert.equal(one.status, 503); assert.match((await one.json()).error, /styles and keywords/);
  assert.deepEqual(single.calls.map(call => call.name), ['admin_publish_source_concept_choices_auto']);
});

test('batch conflicts and unexpected result shapes never trigger fallback publication', async () => {
  for (const [code, status] of [['40001', 409], ['42501', 403], ['P0002', 404], ['XX000', 502]] as const) {
    const f = fixture(null, code), response = await f.run(); assert.equal(response.status, status);
    assert.doesNotMatch((await response.json()).error, /private database/); assert.equal(f.calls.length, 1);
  }
  for (const result of [null, id(10), [id(10)], [id(10), id(10)], ['invalid', id(12)]]) {
    const f = fixture(result); assert.equal((await f.run()).status, 502); assert.equal(f.calls.length, 1);
  }
});

test('publication receipts expose the saved selection for history and an honest setup flag', async () => {
  const calls: string[] = [];
  let missing = false, malformed = false;
  const client = createClient('https://fixture.supabase.co', 'fixture-key', { auth: { persistSession: false }, global: { fetch: async (url, init) => {
    const name = new URL(String(url)).pathname.split('/').at(-1)!; calls.push(name);
    if (name === 'admin_get_source_queue_capabilities') return Response.json({ code: 'PGRST202' }, { status: 404 });
    if (name === 'admin_list_source_concept_drafts') return Response.json({ items: [{ id: id(2), latest_job: {
      id: id(1), generation_mode: 'concept', status: 'published', draft: null,
    } }], total: 1, offset: 0, limit: 20 });
    if (name === 'admin_get_source_draft_settings') return Response.json({ revision: 1, article_chain_id: id(3), event_chain_id: id(4), auto_enabled: true });
    if (name === 'admin_list_source_chains' || name === 'admin_list_source_concept_chains') return Response.json({ chains: [] });
    if (name === 'admin_get_source_draft_capabilities') return Response.json({ caption_options_per_image: 3, max_images: 3, max_options: 9, caption_metadata: true });
    assert.equal(name, 'admin_get_source_concept_publications');
    assert.deepEqual(JSON.parse(String(init?.body)), { p_job_ids: [id(1)] });
    if (missing) return Response.json({ code: 'PGRST202' }, { status: 404 });
    return Response.json({ publications: [{ draft_id: malformed ? id(99) : id(1), choice_index: 2, generation_id: null, published_style: 'dry' },
      { draft_id: id(1), choice_index: 0, generation_id: id(10), published_style: 'dry' }] });
  } } });
  const run = () => sourceMemesResponse(new Request('https://admin.example/api/source-memes?view=history'), client);
  const ready = await run(), page = await ready.json();
  assert.equal(ready.status, 200); assert.equal(page.multi_publish_setup_required, false);
  assert.equal(page.caption_options_per_image, 3); assert.equal(page.caption_metadata, true);
  assert.deepEqual(page.items[0].latest_job.publications.map((entry: { choice_index: number }) => entry.choice_index), [0, 2]);
  missing = true; const absent = await run(), fallback = await absent.json();
  assert.equal(absent.status, 200); assert.equal(fallback.multi_publish_setup_required, true);
  assert.deepEqual(fallback.items[0].latest_job.publications, []);
  missing = false; malformed = true; assert.equal((await run()).status, 502);
});
