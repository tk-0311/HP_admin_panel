import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { sourceMemesResponse, type SourceGenerationDependencies } from '../lib/source-memes-server';

const id = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`;
const settings = { revision: 2, article_chain_id: id(1), event_chain_id: id(2), auto_enabled: true };
const option = { image_id: id(3), image_path: 'owner/template.png', image_updated_at: '2026-12-12T12:00:00.123456Z', caption: 'More desks, same deadline', reason: 'The image shows a dilemma.' };
function request(path: string, method = 'GET', body?: unknown) {
  return new Request(`https://admin.example/api/source-memes${path}`, { method,
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }) });
}
function fixture(results: Record<string, unknown> = {}, errors: Record<string, string> = {}) {
  const calls: { name: string; args: any }[] = [];
  const client = createClient('https://fixture.supabase.co', 'fixture-key', { auth: { persistSession: false }, global: { fetch: async (url, init) => {
    const name = new URL(String(url)).pathname.split('/').at(-1)!;
    calls.push({ name, args: JSON.parse(String(init?.body ?? '{}')) });
    if (name in errors) return Response.json({ code: errors[name], message: 'Internal detail' }, { status: 400 });
    if (['admin_get_source_queue_capabilities', 'admin_get_source_concept_publications', 'admin_get_source_draft_capabilities'].includes(name) && !(name in results)) return Response.json({ code: 'PGRST202' }, { status: 404 });
    return Response.json(results[name] ?? null);
  } } });
  return { client, calls };
}

const detailedChain = {
  id: id(1), name: 'News', description: 'Write a caption', revision: 4, created_by: id(9), steps: [
    { id: id(2), position: 0, title: 'Find the angle', prompt: '{{input}}\nKeep {{input}} grounded.', model: 'gemini-flash',
      enabled: true, include_image: false, output_type: 'text', model_id: id(8) },
    { id: id(3), position: 2, title: 'Write captions', prompt: '{{previous}} from {{step:1}} with {{ style }}', model: 'gemini-flash-lite',
      enabled: true, include_image: false, output_type: 'text', model_id: id(7) },
  ],
};

test('chain detail reads the selected saved configuration and reports actual template inputs', async () => {
  const f = fixture({ admin_get_source_concept_chain: detailedChain, prompt_studio_is_superadmin: true });
  const response = await sourceMemesResponse(request(`/chains/${id(1)}`), f.client);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await response.json(), {
    id: id(1), name: 'News', description: 'Write a caption', revision: 4, canEditInStudio: true,
    steps: detailedChain.steps.map(({ id, position, title, prompt, model }, index) => ({
      id, position, title, prompt, model, variables: index === 0 ? ['{{input}}'] : ['{{previous}}', '{{step:1}}'],
    })),
  });
  assert.deepEqual(f.calls, [
    { name: 'admin_get_source_concept_chain', args: { p_chain_id: id(1) } },
    { name: 'prompt_studio_is_superadmin', args: {} },
  ]);
});

test('Admin viewing remains available without Studio edit access or a working edit permission lookup', async () => {
  for (const permissions of [fixture({ admin_get_source_concept_chain: detailedChain, prompt_studio_is_superadmin: false }),
    fixture({ admin_get_source_concept_chain: detailedChain }, { prompt_studio_is_superadmin: 'PGRST202' })]) {
    const response = await sourceMemesResponse(request(`/chains/${id(1)}`), permissions.client);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).canEditInStudio, false);
  }
});

test('chain detail preserves read-only access checks and rejects a mismatched response', async () => {
  const denied = fixture({}, { admin_get_source_concept_chain: '42501' });
  const forbidden = await sourceMemesResponse(request(`/chains/${id(1)}`), denied.client);
  assert.equal(forbidden.status, 403);
  assert.doesNotMatch(JSON.stringify(await forbidden.json()), /Internal detail/);
  assert.equal(denied.calls.length, 1);

  const mismatched = fixture({ admin_get_source_concept_chain: detailedChain });
  assert.equal((await sourceMemesResponse(request(`/chains/${id(4)}`), mismatched.client)).status, 502);
  assert.equal(mismatched.calls.length, 1);

  const invalid = fixture();
  assert.equal((await sourceMemesResponse(request('/chains/not-an-id'), invalid.client)).status, 400);
  assert.equal((await sourceMemesResponse(request(`/chains/${id(1)}`, 'PUT'), invalid.client)).status, 405);
  assert.deepEqual(invalid.calls, []);
});

test('source pages load saved per-kind settings and actual paired drafts with versioned image previews', async () => {
  const f = fixture({ admin_list_source_concept_drafts: { items: [{ id: id(4), latest_job: {
    id: id(5), generation_mode: 'concept', draft: { id: id(5), revision: 1, recommended_image_id: id(3), options: [option] },
  } }], total: 1, offset: 0, limit: 20 }, admin_get_source_draft_settings: settings,
    admin_list_source_chains: { chains: [] }, admin_list_source_concept_chains: { chains: [{ id: id(1), name: 'News', revision: 3 }] } });
  const response = await sourceMemesResponse(request('?view=drafts'), f.client), page = await response.json();
  assert.equal(response.status, 200); assert.deepEqual(page.settings, settings); assert.equal(page.automation_setup_required, false);
  const saved = page.items[0].latest_job.draft.options[0];
  assert.equal(saved.caption, option.caption); assert.equal(saved.image_path, option.image_path);
  assert.equal(saved.image_url, `/api/saved-images/${id(3)}/file?v=${encodeURIComponent(option.image_updated_at)}`);
  assert.ok(!f.calls.some(call => call.name === 'admin_list_source_memes'));
});

test('saving choices writes only the two selected kind chains with an expected settings revision', async () => {
  const f = fixture({ admin_save_source_draft_settings: { ...settings, revision: 3 } });
  const response = await sourceMemesResponse(request('/settings', 'PUT', {
    expected_revision: 2, article_chain_id: id(1), event_chain_id: id(2), auto_enabled: true,
  }), f.client);
  assert.equal(response.status, 200); assert.equal((await response.json()).revision, 3);
  assert.deepEqual(f.calls, [{ name: 'admin_save_source_draft_settings', args: {
    p_expected_revision: 2, p_article_chain_id: id(1), p_event_chain_id: id(2), p_auto_enabled: true,
  } }]);
  for (const body of [{ expected_revision: 2, ...settings }, { expected_revision: 2, article_chain_id: id(1), event_chain_id: 'invalid', auto_enabled: true },
    { expected_revision: 2, article_chain_id: id(1), event_chain_id: id(2), auto_enabled: 'true' }]) {
    const invalid = fixture(); assert.equal((await sourceMemesResponse(request('/settings', 'PUT', body), invalid.client)).status, 400); assert.equal(invalid.calls.length, 0);
  }
});

test('manual generation resolves the saved kind assignment through the shared worker without a browser template choice', async () => {
  const f = fixture(); let generated = 0;
  const deps = { runDraftJob: async (client, userId, args) => {
    generated++; assert.equal(client, f.client); assert.equal(userId, id(9));
    assert.deepEqual(args, { p_source_id: id(4), p_expected_revision: 7, p_regenerate: true });
    return { status: 'draft_ready', draft_id: id(5) };
  } } as SourceGenerationDependencies;
  const response = await sourceMemesResponse(request(`/${id(4)}/generate`, 'POST', { expected_revision: 7, regenerate: true }), f.client, deps, id(9));
  assert.equal(response.status, 200); assert.deepEqual(await response.json(), { status: 'draft_ready', draft_id: id(5) }); assert.equal(generated, 1);
  assert.equal(f.calls.length, 0);
  const invalid = await sourceMemesResponse(request(`/${id(4)}/generate`, 'POST', { expected_revision: 7, source_context: 'browser facts' }), f.client, deps, id(9));
  assert.equal(invalid.status, 400); assert.equal(generated, 1);
});

test('pausing automation can clear missing chain selections without enabling an incomplete configuration', async () => {
  const f = fixture({ admin_save_source_draft_settings: { revision: 4, article_chain_id: null, event_chain_id: null, auto_enabled: false } });
  const payload = { expected_revision: 3, article_chain_id: null, event_chain_id: null, auto_enabled: false };
  assert.equal((await sourceMemesResponse(request('/settings', 'PUT', payload), f.client)).status, 200);
  assert.equal(f.calls[0].args.p_article_chain_id, null);
  assert.equal((await sourceMemesResponse(request('/settings', 'PUT', { ...payload, auto_enabled: true }), f.client)).status, 400);
  assert.equal(f.calls.length, 1);
});

test('paired draft edits and publication keep stable option order and use guarded concept RPCs only', async () => {
  const f = fixture({ admin_update_source_concept_draft: id(5), admin_publish_source_concept_choices_auto: [id(6)] });
  const saved = await sourceMemesResponse(request(`/jobs/${id(5)}/draft`, 'PUT', { generation_mode: 'concept', expected_revision: 3, captions: [' First idea ', 'Second idea'] }), f.client);
  assert.equal(saved.status, 200); assert.deepEqual(f.calls.find(call => call.name === 'admin_update_source_concept_draft')!.args.p_captions, ['First idea', 'Second idea']);
  const published = await sourceMemesResponse(request(`/jobs/${id(5)}/publish`, 'POST', { generation_mode: 'concept', expected_revision: 4, choice_index: 1 }), f.client);
  assert.equal(published.status, 200); assert.deepEqual(f.calls.find(call => call.name === 'admin_publish_source_concept_choices_auto'), { name: 'admin_publish_source_concept_choices_auto', args: {
    p_job_id: id(5), p_expected_revision: 4, p_choice_indices: [1],
  } });
  for (const body of [{ generation_mode: 'concept', expected_revision: 3, captions: [] },
    { generation_mode: 'concept', expected_revision: 3, captions: ['Same idea', 'same  idea'] }]) {
    assert.equal((await sourceMemesResponse(request(`/jobs/${id(5)}/draft`, 'PUT', body), f.client)).status, 400);
  }
  assert.equal(f.calls.length, 3);
});
