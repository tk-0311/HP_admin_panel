import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BackfillError, loadConfig, runBackfill } from './backfill-image-descriptions.mjs';

const env = {
  IMAGE_DESCRIPTION_JOB_URL: 'https://admin.example/api/image-descriptions/backfill',
  SUPABASE_URL: 'https://project.supabase.co',
  SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_example',
  IMAGE_DESCRIPTION_ADMIN_EMAIL: 'scheduler@example.test',
  IMAGE_DESCRIPTION_ADMIN_PASSWORD: 'password-secret',
};
const auth = () => Response.json({ access_token: 'signed-user-token', expires_in: 3600 });
const complete = () => Response.json({ version: 1, done: true, processed: 0, failed: 0, cached: 0 });
const progress = extra => Response.json({ version: 1, done: false, processed: 0, failed: 0, cached: 0, ...extra });
const quiet = () => {};

test('configuration rejects privileged keys, redirected credential URLs, and wrong endpoint paths', () => {
  assert.equal(loadConfig(env).endpoint, env.IMAGE_DESCRIPTION_JOB_URL);
  assert.equal(loadConfig({ ...env, IMAGE_DESCRIPTION_JOB_URL: 'http://127.0.0.1:4300/api/image-descriptions/backfill' }).endpoint, 'http://127.0.0.1:4300/api/image-descriptions/backfill');
  const anon = `header.${Buffer.from(JSON.stringify({role:'anon'})).toString('base64url')}.signature`;
  assert.equal(loadConfig({ ...env, SUPABASE_PUBLISHABLE_KEY: anon }).key, anon);
  for (const value of ['sb_secret_secret', `header.${Buffer.from(JSON.stringify({role:'service_role'})).toString('base64url')}.signature`]) {
    assert.throws(() => loadConfig({ ...env, SUPABASE_PUBLISHABLE_KEY: value }), /Privileged keys/);
  }
  for (const value of ['http://admin.example/api/image-descriptions/backfill', 'https://user:password@admin.example/api/image-descriptions/backfill', 'https://admin.example/api/other', 'https://admin.example/api/image-descriptions/backfill?token=secret']) {
    assert.throws(() => loadConfig({ ...env, IMAGE_DESCRIPTION_JOB_URL: value }), /required HTTPS URL/);
  }
  assert.throws(() => loadConfig({}), /Missing image-description job configuration/);
});

test('password login supplies only publishable key and forwards user JWT only to the Admin endpoint', async () => {
  const calls = [];
  const result = await runBackfill({ env, log: quiet, now: () => 0, transport: async (url, init) => {
    calls.push({ url, init });
    if (calls.length === 1) return auth();
    if (calls.length === 2) return progress({ processed: 1 });
    if (calls.length === 3) return progress({ cached: 1 });
    return complete();
  } });
  assert.deepEqual(result, {processed:1,failed:0,cached:1,requests:3,done:true});
  assert.equal(calls[0].url, 'https://project.supabase.co/auth/v1/token?grant_type=password');
  assert.deepEqual(JSON.parse(calls[0].init.body), {email:env.IMAGE_DESCRIPTION_ADMIN_EMAIL,password:env.IMAGE_DESCRIPTION_ADMIN_PASSWORD});
  assert.equal(calls[0].init.headers.apikey, env.SUPABASE_PUBLISHABLE_KEY);
  assert.equal(calls[0].init.headers.Authorization, undefined);
  for (const call of calls.slice(1)) {
    assert.equal(call.url, env.IMAGE_DESCRIPTION_JOB_URL);
    assert.equal(call.init.headers.Authorization, 'Bearer signed-user-token');
    assert.equal(call.init.body, '{}');
    assert.equal(call.init.headers.apikey, undefined);
    assert.doesNotMatch(call.init.body, /password|email/);
  }
  assert.ok(calls.every(call => call.init.redirect === 'error' && call.init.cache === 'no-store' && call.init.signal instanceof AbortSignal));
});

test('uninterrupted work is locally bounded at 100 requests even when the server has more', async () => {
  let calls = 0;
  const result = await runBackfill({ env, log: quiet, now: () => 0, transport: async () => ++calls === 1 ? auth() : progress({processed:1}) });
  assert.equal(calls, 101);
  assert.equal(result.processed, 100);
  assert.equal(result.requests, 100);
  assert.equal(result.done, false);
});

test('individual failures remain visible in totals while later work can finish', async () => {
  let calls = 0;
  const result = await runBackfill({ env, log: quiet, transport: async () => {
    calls += 1;
    return calls === 1 ? auth() : calls === 2 ? progress({failed:1}) : calls === 3 ? progress({processed:1}) : complete();
  } });
  assert.equal(result.failed, 1);
  assert.equal(result.processed, 1);
  assert.equal(result.done, true);
});

test('unknown outcomes are not retried and thrown provider bodies never appear in errors', async () => {
  let calls = 0;
  await assert.rejects(runBackfill({ env, log: quiet, transport: async () => {
    if (++calls === 1) return auth();
    throw new Error('password-secret user-token-secret');
  } }), error => error instanceof BackfillError && !/password-secret|user-token-secret/.test(error.message) && /not retried/.test(error.message));
  assert.equal(calls, 2);
  let attempts = 0;
  await assert.rejects(runBackfill({ env, log: quiet, transport: async () => ++attempts === 1 ? auth() : new Response('password-secret user-token-secret', {status:503}) }), error => /HTTP 503/.test(error.message) && !/password-secret|user-token-secret/.test(error.message));
  assert.equal(attempts, 2);
});

test('expired JWT rejection reauthenticates once; continued rejection terminates', async () => {
  const paths = [];
  await assert.rejects(runBackfill({ env, log: quiet, transport: async (url) => {
    paths.push(new URL(url).pathname);
    return url.includes('/auth/v1/token') ? auth() : new Response('secret', {status:401});
  } }), /HTTP 401/);
  assert.deepEqual(paths, ['/auth/v1/token','/api/image-descriptions/backfill','/auth/v1/token','/api/image-descriptions/backfill']);
  let sequence = 0;
  const result = await runBackfill({ env, log: quiet, transport: async () => {
    sequence += 1;
    return sequence === 1 || sequence === 3 ? auth() : sequence === 2 ? new Response('',{status:401}) : complete();
  } });
  assert.equal(sequence, 4);
  assert.equal(result.done, true);
});

test('tokens are renewed before their expiry during a long job', async () => {
  let time = 0, logins = 0, calls = 0;
  const result = await runBackfill({ env, log: quiet, now: () => time, transport: async url => {
    if (url.includes('/auth/v1/token')) { logins += 1; return auth(); }
    if (++calls === 1) { time = 3550000; return progress({processed:1}); }
    return complete();
  } });
  assert.equal(logins, 2);
  assert.equal(result.requests, 2);
});

test('invalid progress cannot silently stall or exceed one item per call', async () => {
  for (const body of [
    {version:1,done:false,processed:0,failed:0,cached:0},
    {version:1,done:false,processed:1,failed:1,cached:0},
    {version:1,done:true,processed:101,failed:0,cached:0},
    {version:2,done:true,processed:0,failed:0,cached:0},
  ]) {
    let count = 0;
    await assert.rejects(runBackfill({env,log:quiet,transport:async () => ++count === 1 ? auth() : Response.json(body)}), /invalid progress/);
    assert.equal(count, 2);
  }
});
