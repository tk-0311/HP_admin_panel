import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { HttpError } from '../lib/server';
import { sourceMemesResponse, type SourceGenerationDependencies } from '../lib/source-memes-server';

const id = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`;
const capabilityRpc = 'admin_get_source_draft_capabilities';
const upgradeRpc = 'admin_get_source_caption_choice_upgrades';
const capabilities = { caption_options_per_image: 3, max_images: 3, max_options: 9, caption_metadata: true, caption_choice_upgrades: true };
const settings = { revision: 1, article_chain_id: id(1), event_chain_id: id(2), auto_enabled: true };
const concept = (jobId: string) => ({ id: id(20), latest_job: { id: jobId, generation_mode: 'concept', status: 'draft_ready', attempt_count: 3, retryable: false,
  draft: { id: jobId, revision: 6, recommended_image_id: id(3), options: [{ image_id: id(3), image_path: 'owner/template.png',
    image_updated_at: '2026-12-12T12:00:00.123456Z', caption: 'An existing caption', reason: 'A relevant image.', style: 'dry', keyword_ids: [] }] } } });
const legacy = { id: id(21), latest_job: { id: id(30), generation_mode: 'caption', image_id: id(3), draft: null } };
const initialState = (draftId: string) => ({ draft_id: draftId, status: null, attempt_count: 0, lease_active: false, can_upgrade: true });

function request(path: string, method = 'GET', input?: unknown) {
  return new Request(`https://admin.example/api/source-memes${path}`, { method,
    ...(input === undefined ? {} : { body: JSON.stringify(input), headers: { 'Content-Type': 'application/json' } }) });
}
type RpcError = { code: string; status: number };
function fixture(options: { capabilities?: unknown; capabilityError?: RpcError; items?: any[]; upgrades?: unknown; upgradeError?: RpcError; workerError?: HttpError } = {}) {
  const calls: { name: string; args: any }[] = [];
  const workerCalls: { jobId: string; expectedRevision: number }[] = [];
  const items = options.items ?? [concept(id(10))];
  const client = createClient('https://fixture.supabase.co', 'fixture-key', { auth: { persistSession: false }, global: { fetch: async (url, init) => {
    const name = new URL(String(url)).pathname.split('/').at(-1)!;
    calls.push({ name, args: JSON.parse(String(init?.body ?? '{}')) });
    if (name === 'admin_get_source_queue_capabilities') return Response.json({ code: 'PGRST202' }, { status: 404 });
    if (name === capabilityRpc) return options.capabilityError
      ? Response.json({ code: options.capabilityError.code }, { status: options.capabilityError.status })
      : Response.json('capabilities' in options ? options.capabilities : capabilities);
    if (name === upgradeRpc) return options.upgradeError
      ? Response.json({ code: options.upgradeError.code }, { status: options.upgradeError.status })
      : Response.json('upgrades' in options ? options.upgrades : { upgrades: [initialState(id(10))] });
    if (name === 'admin_list_source_concept_drafts') return Response.json({ items, total: items.length, offset: 0, limit: 20 });
    if (name === 'admin_get_source_draft_settings') return Response.json(settings);
    if (name === 'admin_list_source_chains' || name === 'admin_list_source_concept_chains') return Response.json({ chains: [] });
    if (name === 'admin_get_source_concept_publications') return Response.json({ publications: [] });
    throw new Error(`Unexpected RPC: ${name}`);
  } } });
  const dependencies = { runCaptionChoiceUpgrade: async (receivedClient, jobId, expectedRevision) => {
    assert.equal(receivedClient, client);
    workerCalls.push({ jobId, expectedRevision });
    if (options.workerError) throw options.workerError;
    return { draft_id: jobId };
  } } satisfies Pick<SourceGenerationDependencies, 'runCaptionChoiceUpgrade'>;
  const run = (input: unknown = { expected_revision: 6 }) => sourceMemesResponse(request(`/jobs/${id(10)}/choices`, 'POST', input), client, dependencies);
  const get = () => sourceMemesResponse(request('?view=drafts'), client, dependencies);
  return { client, calls, workerCalls, dependencies, run, get };
}

test('adding caption choices dispatches the saved job and revision to its independent worker', async () => {
  const f = fixture();
  const response = await f.run();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { draft_id: id(10) });
  assert.deepEqual(f.workerCalls, [{ jobId: id(10), expectedRevision: 6 }]);
  assert.deepEqual(f.calls, [{ name: capabilityRpc, args: {} }]);
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(response.headers.get('Vary'), 'Cookie');
});

test('adding choices requires both installed upgrade and metadata capabilities before invoking the worker', async () => {
  for (const configuration of [
    { ...capabilities, caption_choice_upgrades: false },
    { caption_options_per_image: 3, max_images: 3, max_options: 9, caption_metadata: true },
    { ...capabilities, caption_metadata: false },
    { caption_options_per_image: 3, max_images: 3, max_options: 9, caption_choice_upgrades: true },
  ]) {
    const f = fixture({ capabilities: configuration });
    const response = await f.run();
    assert.equal(response.status, 503);
    assert.match((await response.json()).error, /not enabled/);
    assert.equal(f.workerCalls.length, 0);
    assert.deepEqual(f.calls.map(call => call.name), [capabilityRpc]);
  }
  const missing = fixture({ capabilityError: { code: 'PGRST202', status: 404 } });
  assert.equal((await missing.run()).status, 503);
  assert.equal(missing.workerCalls.length, 0);
  const forbidden = fixture({ capabilityError: { code: '42501', status: 403 } });
  assert.equal((await forbidden.run()).status, 403);
  assert.equal(forbidden.workerCalls.length, 0);
});

test('choice upgrade bodies accept only a valid expected revision and reject browser-supplied generation data', async () => {
  for (const input of [
    {}, null, [], { expected_revision: '6' }, { expected_revision: 0 }, { expected_revision: -1 }, { expected_revision: 1.5 }, { expected_revision: 2147483648 },
    { expected_revision: 6, captions: ['Replacement caption'] }, { expected_revision: 6, image_id: id(3) },
    { expected_revision: 6, chain_id: id(1) }, { expected_revision: 6, generation_mode: 'concept' },
    { expected_revision: 6, style: 'dry' }, { expected_revision: 6, keyword_ids: [] }, { expected_revision: 6, regenerate: true },
  ]) {
    const f = fixture();
    assert.equal((await f.run(input)).status, 400, JSON.stringify(input));
    assert.equal(f.calls.length, 0);
    assert.equal(f.workerCalls.length, 0);
  }
  const f = fixture();
  assert.equal((await sourceMemesResponse(request(`/jobs/${id(10)}/choices`), f.client, f.dependencies)).status, 405);
  assert.equal(f.calls.length, 0);
  assert.equal(f.workerCalls.length, 0);
});

test('upgrade conflicts, exhausted budgets and provider errors are returned without a regeneration fallback', async () => {
  for (const [status, message] of [[409, 'This saved draft changed.'], [429, 'Caption upgrade attempts are exhausted.'], [503, 'The caption provider is unavailable.']] as const) {
    const f = fixture({ workerError: new HttpError(status, message) });
    const response = await f.run();
    assert.equal(response.status, status);
    assert.deepEqual(await response.json(), { error: message });
    assert.equal(f.workerCalls.length, 1);
    assert.deepEqual(f.calls.map(call => call.name), [capabilityRpc]);
  }
});

test('draft pages enrich unique concept jobs with their independent upgrade state including never-started jobs', async () => {
  const states = [
    initialState(id(10)),
    { draft_id: id(11), status: 'processing', attempt_count: 1, lease_active: true, can_upgrade: false },
    { draft_id: id(12), status: 'completed', attempt_count: 1, lease_active: false, can_upgrade: false },
    { draft_id: id(13), status: 'failed', attempt_count: 3, lease_active: false, can_upgrade: false },
  ];
  const f = fixture({ items: [concept(id(10)), concept(id(11)), concept(id(12)), concept(id(13)), concept(id(10)), legacy, { id: id(22), latest_job: null }], upgrades: { upgrades: states } });
  const response = await f.get(), page = await response.json();
  assert.equal(response.status, 200);
  assert.equal(page.caption_choice_upgrades, true);
  assert.equal(page.caption_metadata, true);
  assert.deepEqual(f.calls.filter(call => call.name === upgradeRpc), [{ name: upgradeRpc, args: { p_job_ids: [id(10), id(11), id(12), id(13)] } }]);
  for (let index = 0; index < 4; index++) assert.deepEqual(page.items[index].latest_job.caption_choice_upgrade, states[index]);
  assert.deepEqual(page.items[4].latest_job.caption_choice_upgrade, states[0]);
  assert.equal(page.items[5].latest_job.caption_choice_upgrade, undefined);
  assert.equal(page.items[6].latest_job, null);
  assert.equal(page.items[0].latest_job.attempt_count, 3);
  assert.equal(page.items[0].latest_job.draft.options[0].caption, 'An existing caption');
  assert.equal(f.workerCalls.length, 0);
});

test('disabled upgrade capability and pages without concept jobs do not request upgrade state', async () => {
  for (const configuration of [
    { ...capabilities, caption_choice_upgrades: false },
    { caption_options_per_image: 3, max_images: 3, max_options: 9, caption_metadata: true },
  ]) {
    const f = fixture({ capabilities: configuration });
    const response = await f.get(), page = await response.json();
    assert.equal(response.status, 200);
    assert.equal(page.caption_choice_upgrades, false);
    assert.equal(page.items[0].latest_job.caption_choice_upgrade, undefined);
    assert.ok(!f.calls.some(call => call.name === upgradeRpc));
  }
  for (const items of [[], [legacy, { id: id(22), latest_job: null }]]) {
    const f = fixture({ items });
    const response = await f.get(), page = await response.json();
    assert.equal(response.status, 200);
    assert.equal(page.caption_choice_upgrades, true);
    assert.ok(!f.calls.some(call => call.name === upgradeRpc));
    assert.equal(f.workerCalls.length, 0);
  }
});

test('malformed or mismatched upgrade states fail closed instead of offering an unverified action', async () => {
  for (const upgrades of [
    null, {}, { upgrades: [] }, { upgrades: [initialState(id(99))] },
    { upgrades: [{ ...initialState(id(10)), status: 'queued' }] },
    { upgrades: [{ ...initialState(id(10)), attempt_count: -1 }] },
    { upgrades: [{ ...initialState(id(10)), attempt_count: 4 }] },
    { upgrades: [{ ...initialState(id(10)), attempt_count: 0.5 }] },
    { upgrades: [{ ...initialState(id(10)), lease_active: 'false' }] },
    { upgrades: [{ ...initialState(id(10)), can_upgrade: null }] },
  ]) {
    const f = fixture({ upgrades });
    const response = await f.get();
    assert.equal(response.status, 502, JSON.stringify(upgrades));
    assert.match((await response.json()).error, /upgrade status returned invalid data/);
    assert.equal(f.workerCalls.length, 0);
  }
  const duplicate = fixture({ items: [concept(id(10)), concept(id(11))], upgrades: { upgrades: [initialState(id(10)), initialState(id(10))] } });
  assert.equal((await duplicate.get()).status, 502);
  for (const [code, status, expected] of [['42501', 403, 403], ['PGRST202', 404, 503]] as const) {
    const f = fixture({ upgradeError: { code, status } });
    assert.equal((await f.get()).status, expected);
    assert.equal(f.workerCalls.length, 0);
  }
});
