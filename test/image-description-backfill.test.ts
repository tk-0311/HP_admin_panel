import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { imageDescriptionBackfillResponse, type DescriptionBackfillDependencies } from '../lib/image-description-backfill';
import { imageFingerprint } from '../lib/image-deduplication';

const id = '11111111-1111-4111-8111-111111111111', token = '22222222-2222-4222-8222-222222222222';
const bytes = new Uint8Array([137,80,78,71,13,10,26,10,1,2,3,4]);
const job = { image_id: id, token, image_path: 'owner/legacy.png', image_updated_at: '2026-12-11T10:00:00.000123+00:00' };
const jwt = 'header.payload.signature';
function request(body: unknown = {}, authorized = true) {
  return new Request('https://admin.example/api/image-descriptions/backfill', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(authorized ? { Authorization: `Bearer ${jwt}` } : {}) }, body: JSON.stringify(body) });
}
function fixture({ admin = true, claim = job as any, cached = false, changed = false, badHash = false, finish = true } = {}) {
  const calls: { name: string; args?: any }[] = [];
  const telemetry: any[] = [];
  const deps: DescriptionBackfillDependencies = {
    ensureCache: async () => {},
    makeClient: (url, key, options) => createClient(url, key, { ...options, global: { ...options.global, fetch: async (input, init) => {
      assert.equal(new Headers(init?.headers).get('authorization'), `Bearer ${jwt}`);
      const path = new URL(String(input)).pathname;
      if (path === '/auth/v1/user') { calls.push({ name: 'auth' }); return Response.json({ id, aud: 'authenticated', role: 'authenticated', email: 'admin@example.test', app_metadata: {}, user_metadata: {}, created_at: '2026-12-11T00:00:00Z' }); }
      const name = path.split('/').at(-1)!;
      if(name==='record_app_telemetry_v4'){telemetry.push(JSON.parse(String(init?.body ?? '{}')));return Response.json(null);}
      calls.push({ name, args: JSON.parse(String(init?.body ?? '{}')) });
      if (name === 'is_admin') return Response.json(admin);
      if (name === 'admin_claim_image_description') return Response.json(claim);
      if (name === 'admin_finish_image_description') return Response.json(finish);
      throw new Error('Unexpected database call.');
    } } }),
    resolveImage: async () => { calls.push({ name: 'resolve' }); return { bytes, mime: 'image/png', path: job.image_path, updatedAt: changed ? '2026-12-11T10:00:00.000124+00:00' : job.image_updated_at }; },
    getDescription: async () => { calls.push({ name: 'get-cache' }); return cached ? 'Existing image description.' : null; },
    saveDescription: async (_client, hash, path, description, updatedAt) => {
      calls.push({ name: 'save-cache' }); assert.equal(hash, await imageFingerprint(bytes)); assert.equal(path, job.image_path); assert.equal(updatedAt, job.image_updated_at); assert.ok(description.trim()); return true;
    },
    call: async (bearer, path, body) => { calls.push({ name: 'model' }); assert.equal(bearer, jwt); assert.equal(path, '/api/v1/image-description'); assert.ok(body.image); return { version: 1, model: 'gemini-3.1-flash-lite', image_hash: badHash ? 'f'.repeat(64) : await imageFingerprint(bytes), image_description: 'A saved template image.' }; },
  };
  return { deps, calls, telemetry };
}
async function configured(fn: () => Promise<void>) {
  const oldUrl = process.env.SUPABASE_URL, oldKey = process.env.SUPABASE_PUBLISHABLE_KEY;
  process.env.SUPABASE_URL = 'https://project.supabase.co'; process.env.SUPABASE_PUBLISHABLE_KEY = 'publishable';
  try { await fn(); } finally { if (oldUrl === undefined) delete process.env.SUPABASE_URL; else process.env.SUPABASE_URL = oldUrl; if (oldKey === undefined) delete process.env.SUPABASE_PUBLISHABLE_KEY; else process.env.SUPABASE_PUBLISHABLE_KEY = oldKey; }
}
test('description job requires a verified Admin JWT and does not trust body identity', async () => configured(async () => {
  const anonymous = fixture(); assert.equal((await imageDescriptionBackfillResponse(request({}, false), anonymous.deps)).status, 401); assert.equal(anonymous.calls.length, 0);
  const denied = fixture({ admin: false }); assert.equal((await imageDescriptionBackfillResponse(request(), denied.deps)).status, 403); assert.deepEqual(denied.calls.map(x => x.name), ['auth', 'is_admin']);
  const supplied = fixture(); assert.equal((await imageDescriptionBackfillResponse(request({ limit: 1000, role: 'admin' }), supplied.deps)).status, 400); assert.equal(supplied.calls.some(x => x.name.includes('claim')), false);
}));
test('no eligible image or an exhausted database budget stops without storage or model calls', async () => configured(async () => {
  const f = fixture({ claim: null }); const response = await imageDescriptionBackfillResponse(request(), f.deps);
  assert.deepEqual(await response.json(), { version: 1, done: true, processed: 0, failed: 0, cached: 0 });
  assert.deepEqual(f.calls.map(x => x.name), ['auth','is_admin','admin_claim_image_description']);
}));
test('description job claims before paid work and saves verified hash/version before finishing its own lease', async () => configured(async () => {
  const f = fixture(); const response = await imageDescriptionBackfillResponse(request(), f.deps);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await response.json(), { version: 1, done: false, processed: 1, failed: 0, cached: 0 });
  assert.deepEqual(f.calls.map(x => x.name), ['auth','is_admin','admin_claim_image_description','resolve','get-cache','model','save-cache','admin_finish_image_description']);
  assert.deepEqual(f.calls.at(-1)?.args, { p_image_id: id, p_token: token, p_success: true });
}));
test('an identical cached image binds its current object version without another Gemini call', async () => configured(async () => {
  const f = fixture({ cached: true }); const result = await imageDescriptionBackfillResponse(request(), f.deps);
  assert.deepEqual(await result.json(), { version: 1, done: false, processed: 0, failed: 0, cached: 1 }); assert.equal(f.calls.some(x => x.name === 'model'), false);
}));
test('a replaced image, mismatched model hash or expired lease never reports a successful cache fill', async () => configured(async () => {
  for (const options of [{ changed: true }, { badHash: true }, { finish: false }]) {
    const f = fixture(options); const response = await imageDescriptionBackfillResponse(request(), f.deps);
    assert.deepEqual(await response.json(), { version: 1, done: false, processed: 0, failed: 1, cached: 0 });
    assert.equal(f.calls.at(-1)?.args.p_success, false);
    assert.equal(f.telemetry.length,1);assert.equal(f.telemetry[0].p_success,false);assert.equal(f.telemetry[0].p_http_status,200);assert.equal(f.telemetry[0].p_activity,'job');
    if (options.changed) assert.equal(f.calls.some(x => x.name === 'model'), false);
    if (options.badHash) assert.equal(f.calls.some(x => x.name === 'save-cache'), false);
  }
}));
