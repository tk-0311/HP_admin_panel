import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { sourceDraftWorkerResponse, runSourceDraftJob, type SourceDraftWorkerResponseDependencies } from '../lib/source-draft-worker';
import { HttpError } from '../lib/server';
import { ProviderError } from '../lib/ai-provider';

const userId = '11111111-1111-4111-8111-111111111111';
const jobId = '22222222-2222-4222-8222-222222222222';
const token = '33333333-3333-4333-8333-333333333333';
const chainId = '44444444-4444-4444-8444-444444444444';
const imageId = '55555555-5555-4555-8555-555555555555';
const draftId = '66666666-6666-4666-8666-666666666666';
const jwt = 'header.payload.signature';
const job = { id: jobId, token, chain_id: chainId, chain_revision: 3, source_snapshot: { kind: 'article', title: 'Campus news', revision: 2 } };
const generated = { model: 'saved-model', recommended_image_id: imageId,
  options: [{ image_id: imageId, image_path: 'owner/template.png', image_updated_at: '2026-12-12T12:00:00.123456Z',
    caption: 'A campus caption', reason: 'The image fits.' }] };
const autoArgs = { p_source_id: null, p_expected_revision: null, p_regenerate: false };
function request(body: unknown = {}, bearer = jwt) {
  return new Request('https://admin.example/api/source-drafts/job', { method: 'POST', headers: {
    'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
  }, body: JSON.stringify(body) });
}
function fixture(options: { admin?: boolean; authRejected?: boolean; claim?: unknown; generatedError?: Error; finish?: unknown;
  rpcError?: { name: string; code: string }; callStudio?: boolean } = {}) {
  const calls: { name: string; args?: any }[] = [];
  const telemetry: any[] = [];
  const makeClient: SourceDraftWorkerResponseDependencies['makeClient'] = (url, key, config) => createClient(url, key, {
    ...config, global: { ...config.global, fetch: async (input, init) => {
      assert.equal(new Headers(init?.headers).get('authorization'), `Bearer ${jwt}`);
      const path = new URL(String(input)).pathname;
      if (path === '/auth/v1/user') {
        calls.push({ name: 'auth' });
        return options.authRejected ? Response.json({ message: 'private auth detail' }, { status: 401 })
          : Response.json({ id: userId, aud: 'authenticated', role: 'authenticated', email: 'admin@example.test',
            app_metadata: {}, user_metadata: {}, created_at: '2026-12-12T00:00:00Z' });
      }
      const name = path.split('/').at(-1)!;
      if(name==='record_app_telemetry_v4'){telemetry.push(JSON.parse(String(init?.body ?? '{}')));return Response.json(null);}
      calls.push({ name, args: JSON.parse(String(init?.body ?? '{}')) });
      if (name === options.rpcError?.name) return Response.json({ code: options.rpcError.code, message: 'private database detail' }, { status: 400 });
      if (name === 'is_admin') return Response.json(options.admin ?? true);
      if (name === 'admin_claim_source_concept_draft') return Response.json(Object.hasOwn(options, 'claim') ? options.claim : job);
      if (name === 'admin_finish_source_concept_draft') return Response.json(Object.hasOwn(options, 'finish') ? options.finish : draftId);
      if (name === 'admin_fail_source_concept_draft') return Response.json(null);
      throw new Error('Unexpected mocked request.');
    } },
  });
  const deps: SourceDraftWorkerResponseDependencies = {
    makeClient,
    generate: async (client, owner, claimed, injected) => {
      calls.push({ name: 'generate' }); assert.equal(owner, userId); assert.deepEqual(claimed, job);
      if (options.generatedError) throw options.generatedError;
      if (options.callStudio) assert.equal((await injected!.call!(client, '/api/v1/source-concepts', { chain_id: chainId })).accepted, true);
      return generated;
    },
    call: async (bearer, path, body) => {
      calls.push({ name: 'studio', args: body }); assert.equal(bearer, jwt); assert.equal(path, '/api/v1/source-concepts');
      return { version: 1, accepted: true };
    },
  };
  const client = makeClient('https://project.supabase.co', 'publishable', {
    global: { headers: { Authorization: `Bearer ${jwt}` } }, auth: { persistSession: false, autoRefreshToken: false },
  });
  return { calls, telemetry, deps, client, run: (req = request()) => sourceDraftWorkerResponse(req, deps) };
}
async function configured(fn: () => Promise<void>) {
  const oldUrl = process.env.SUPABASE_URL, oldKey = process.env.SUPABASE_PUBLISHABLE_KEY;
  process.env.SUPABASE_URL = 'https://project.supabase.co'; process.env.SUPABASE_PUBLISHABLE_KEY = 'publishable';
  try { await fn(); } finally {
    if (oldUrl === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = oldUrl;
    if (oldKey === undefined) delete process.env.SUPABASE_PUBLISHABLE_KEY; else process.env.SUPABASE_PUBLISHABLE_KEY = oldKey;
  }
}

test('source worker verifies bearer identity and Admin status before accepting work or client-supplied settings', async () => configured(async () => {
  const anonymous = fixture(); assert.equal((await anonymous.run(request({}, ''))).status, 401); assert.equal(anonymous.calls.length, 0);
  const invalid = fixture({ authRejected: true }); assert.equal((await invalid.run()).status, 401); assert.deepEqual(invalid.calls.map(x => x.name), ['auth']);
  const denied = fixture({ admin: false }); assert.equal((await denied.run()).status, 403); assert.deepEqual(denied.calls.map(x => x.name), ['auth', 'is_admin']);
  const supplied = fixture(); assert.equal((await supplied.run(request({ chain_id: chainId, limit: 10 }))).status, 400);
  assert.equal(supplied.calls.some(x => x.name.includes('claim')), false);
}));

test('idle or disabled automation returns without running Studio or creating drafts', async () => configured(async () => {
  const f = fixture({ claim: null }), response = await f.run();
  assert.deepEqual(await response.json(), { version: 1, status: 'idle' });
  assert.deepEqual(f.calls.map(x => x.name), ['auth', 'is_admin', 'admin_claim_source_concept_draft']);
  assert.deepEqual(f.calls.at(-1)!.args, autoArgs);
  assert.equal(f.telemetry.length,1);assert.equal(f.telemetry[0].p_route,'source.draft.poll');assert.equal(f.telemetry[0].p_model,null);
}));

test('one worker request saves the selected chain concepts under its lease and forwards the verified JWT without session lookup', async () => configured(async () => {
  const f = fixture({ callStudio: true }), response = await f.run();
  assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await response.json(), { version: 1, status: 'draft_ready', draft_id: draftId });
  assert.deepEqual(f.calls.map(x => x.name), ['auth', 'is_admin', 'admin_claim_source_concept_draft', 'generate', 'studio', 'admin_finish_source_concept_draft']);
  assert.deepEqual(f.calls.at(-1)!.args, { p_job_id: jobId, p_token: token, p_options: generated.options,
    p_recommended_image_id: imageId, p_model: generated.model });
  assert.equal(f.calls.some(x => /publish|caption_attempt/.test(x.name)), false);
  assert.equal(f.telemetry.length,1);assert.equal(f.telemetry[0].p_route,'source.article.generate');assert.equal(f.telemetry[0].p_activity,'job');assert.equal(f.telemetry[0].p_model,generated.model);assert.equal(f.telemetry[0].p_success,true);
}));

test('the manual primitive accepts an explicit source but shares the durable generation and save path', async () => {
  const f = fixture(), args = { p_source_id: imageId, p_expected_revision: 2, p_regenerate: true };
  assert.deepEqual(await runSourceDraftJob(f.client, userId, args, { generate: f.deps.generate }), { status: 'draft_ready', draft_id: draftId });
  assert.deepEqual(f.calls[0].args, args);
});

test('malformed claims and database errors never reach generation or expose database details', async () => configured(async () => {
  for (const claim of [{ ...job, token: 'bad' }, { ...job, chain_revision: 0 }, { ...job, source_snapshot: { kind: ['article'] } }]) {
    const f = fixture({ claim }), response = await f.run(); assert.equal(response.status, 502);
    assert.equal(f.calls.some(x => x.name === 'generate'), false);
  }
  for (const [code, status] of [['42501', 403], ['PGRST202', 503], ['40001', 409], ['P0002', 404]] as const) {
    const f = fixture({ rpcError: { name: 'admin_claim_source_concept_draft', code } }), response = await f.run();
    assert.equal(response.status, status); assert.doesNotMatch((await response.json()).error, /private database/);
    assert.equal(f.calls.some(x => x.name === 'generate'), false);
  }
}));

test('generation or save failures mark only their own lease and never report a successful draft', async () => configured(async () => {
  for (const options of [{ generatedError: new HttpError(409, 'An image changed.') },
    { generatedError: new Error('private unexpected detail') }, { finish: false }]) {
    const f = fixture(options), response = await f.run(); assert.ok(response.status >= 400);
    const failed = f.calls.at(-1)!; assert.equal(failed.name, 'admin_fail_source_concept_draft');
    assert.equal(failed.args.p_job_id, jobId); assert.equal(failed.args.p_token, token);
    assert.doesNotMatch(failed.args.p_error, /private unexpected/);
    assert.doesNotMatch((await response.json()).error, /private unexpected/);
  }
  const f = fixture({ generatedError: new HttpError(409, 'An image changed.'), rpcError: { name: 'admin_fail_source_concept_draft', code: '40001' } });
  assert.equal((await f.run()).status, 409);

  const noFitMessage = 'No suitable saved image matched this source.';
  const noFit = fixture({ generatedError: new ProviderError(noFitMessage, 422) });
  const response = await noFit.run();
  assert.equal(response.status, 422);
  assert.deepEqual(await response.json(), { error: noFitMessage });
  assert.ok(!noFit.calls.some(call => call.name === 'admin_finish_source_concept_draft'));
  assert.deepEqual(noFit.calls.at(-1), { name: 'admin_fail_source_concept_draft', args: { p_job_id: jobId, p_token: token, p_error: noFitMessage } });
}));

test('downstream authentication failures after a claim cannot cause automatic runner replay', async () => configured(async () => {
  const f = fixture({ generatedError: new ProviderError('Prompt Studio sign-in expired.', 401) }), response = await f.run();
  assert.equal(response.status, 503); assert.equal(f.calls.at(-1)!.name, 'admin_fail_source_concept_draft');
}));
