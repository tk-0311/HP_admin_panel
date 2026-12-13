import assert from 'node:assert/strict';
import { test } from 'node:test';
import { imageDescriptionManualRunResponse } from '../lib/image-description-manual-run';
import { HttpError } from '../lib/server';
import { runImageDescriptions } from '../lib/image-description-run-client';

const request = (body = '{}') => new Request('https://admin.example/api/image-descriptions/run', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': 'csrf' }, body });

test('manual runs authenticate and check CSRF before forwarding an in-memory JWT to the existing worker', async () => {
  const calls: string[] = [];
  const response = await imageDescriptionManualRunResponse(request(), {
    requireAdmin: async () => { calls.push('admin'); return { csrf: 'csrf', client: { auth: { getSession: async () => { calls.push('session'); return { data: { session: { access_token: 'existing-user-token' } }, error: null }; } } } } as never; },
    checkCsrf: async (_request, csrf) => { calls.push('csrf'); assert.equal(csrf, 'csrf'); },
    run: async forwarded => {
      calls.push('worker'); assert.equal(forwarded.url, 'https://admin.example/api/image-descriptions/backfill');
      assert.equal(forwarded.headers.get('authorization'), 'Bearer existing-user-token');
      assert.equal(await forwarded.text(), '{}');
      return Response.json({ version: 1, done: true, processed: 0, cached: 0, failed: 0 });
    },
  });
  assert.deepEqual(calls, ['admin', 'csrf', 'session', 'worker']);
  assert.equal(response.status, 200); assert.equal(response.headers.get('vary'), 'Cookie');
  assert.doesNotMatch(await response.text(), /existing-user-token/);
});

test('authorization, CSRF, malformed bodies and missing sessions never invoke the worker', async () => {
  let runs = 0, sessions = 0;
  const valid = async () => ({ csrf: 'csrf', client: { auth: { getSession: async () => { sessions++; return { data: { session: null }, error: null }; } } } }) as never;
  const run = async () => { runs++; return Response.json({}); };
  assert.equal((await imageDescriptionManualRunResponse(request(), { requireAdmin: async () => { throw new HttpError(401, 'Sign in required.'); }, run })).status, 401);
  assert.equal((await imageDescriptionManualRunResponse(request(), { requireAdmin: valid, checkCsrf: async () => { throw new HttpError(403, 'Invalid request token.'); }, run })).status, 403);
  for (const body of ['[]', '{"token":"browser-input"}', 'invalid']) assert.equal((await imageDescriptionManualRunResponse(request(body), { requireAdmin: valid, checkCsrf: async () => {}, run })).status, 400);
  assert.equal(sessions, 0);
  assert.equal((await imageDescriptionManualRunResponse(request(), { requireAdmin: valid, checkCsrf: async () => {}, run })).status, 401);
  assert.equal(runs, 0);
});

test('the browser runner reports aggregate progress, preserves CSRF and stops at completion', async () => {
  let calls = 0;
  const progress: number[] = [];
  const result = await runImageDescriptions('csrf', value => progress.push(value.requests), async (url, init) => {
    assert.equal(url, '/api/image-descriptions/run'); assert.equal(init?.method, 'POST'); assert.equal(init?.body, '{}');
    assert.equal(new Headers(init?.headers).get('x-csrf-token'), 'csrf');
    return Response.json({ version: 1, done: calls++ === 2, processed: calls === 1 ? 1 : 0, cached: calls === 2 ? 1 : 0, failed: 0 });
  });
  assert.deepEqual(result, { processed: 1, cached: 1, failed: 0, requests: 3, done: true });
  assert.deepEqual(progress, [0, 1, 2, 3]);
});

test('manual runs stop after the first failed image and never replay ambiguous or rejected requests', async () => {
  let calls = 0;
  const failed = await runImageDescriptions('csrf', () => {}, async () => { calls++; return Response.json({ version: 1, done: false, processed: 0, cached: 0, failed: 1 }); });
  assert.equal(failed.failed, 1); assert.equal(calls, 1);
  for (const status of [401, 403, 503]) {
    let requests = 0;
    await assert.rejects(runImageDescriptions('csrf', () => {}, async () => { requests++; return Response.json({}, { status }); }));
    assert.equal(requests, 1);
  }
  let networkRequests = 0;
  await assert.rejects(runImageDescriptions('csrf', () => {}, async () => { networkRequests++; throw new Error('Private network detail'); }), /Completed images are saved/);
  assert.equal(networkRequests, 1);
});

test('manual loops are bounded to 100 images and reject unverified progress before continuing', async () => {
  let calls = 0;
  const result = await runImageDescriptions('csrf', () => {}, async () => { calls++; return Response.json({ version: 1, done: false, processed: 1, cached: 0, failed: 0 }); });
  assert.equal(calls, 100); assert.equal(result.processed, 100); assert.equal(result.done, false);
  for (const body of [{}, { version: 1, done: false, processed: 0, cached: 0, failed: 0 }, { version: 1, done: true, processed: 1, cached: 0, failed: 0 }]) {
    let requests = 0;
    await assert.rejects(runImageDescriptions('csrf', () => {}, async () => { requests++; return Response.json(body); }), /progress could not be verified/);
    assert.equal(requests, 1);
  }
});
