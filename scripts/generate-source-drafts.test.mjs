import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig, runSourceDrafts, watchSourceDrafts, SourceDraftRunnerError, SOURCE_DRAFT_GENERATION_DELAY_MS } from './generate-source-drafts.mjs';

const env = {
  SOURCE_DRAFT_JOB_URL: 'https://admin.example/api/source-drafts/job',
  SUPABASE_URL: 'https://project.supabase.co', SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_example',
  SOURCE_DRAFT_ADMIN_EMAIL: 'scheduler@example.test', SOURCE_DRAFT_ADMIN_PASSWORD: 'password-secret',
};
const id = '11111111-1111-4111-8111-111111111111';
const auth = () => Response.json({ access_token: 'signed-user-token', expires_in: 3600 });
const ready = () => Response.json({ version: 1, status: 'draft_ready', draft_id: id });
const idle = () => Response.json({ version: 1, status: 'idle' });
const quiet = () => {};

test('configuration accepts public keys and loopback development while rejecting secret keys and unsafe destinations', () => {
  assert.equal(loadConfig(env).endpoint, env.SOURCE_DRAFT_JOB_URL);
  assert.equal(loadConfig({ ...env, SOURCE_DRAFT_JOB_URL: 'http://127.0.0.1:4300/api/source-drafts/job' }).endpoint,
    'http://127.0.0.1:4300/api/source-drafts/job');
  const anon = `header.${Buffer.from('{"role":"anon"}').toString('base64url')}.signature`;
  assert.equal(loadConfig({ ...env, SUPABASE_PUBLISHABLE_KEY: anon }).key, anon);
  for (const value of ['sb_secret_secret', `header.${Buffer.from('{"role":"service_role"}').toString('base64url')}.signature`]) {
    assert.throws(() => loadConfig({ ...env, SUPABASE_PUBLISHABLE_KEY: value }), /Privileged keys/);
  }
  for (const value of ['http://admin.example/api/source-drafts/job', 'https://user:password@admin.example/api/source-drafts/job',
    'https://admin.example/api/source-drafts/run', 'https://admin.example/api/source-drafts/job?token=secret']) {
    assert.throws(() => loadConfig({ ...env, SOURCE_DRAFT_JOB_URL: value }), /required HTTPS URL/);
  }
  assert.throws(() => loadConfig({}), /Missing source-draft job configuration/);
});

test('runner authenticates with a publishable key and drains more than ten drafts until the queue is idle', async () => {
  const calls = [];
  const result = await runSourceDrafts({ env, log: quiet, pause: quiet, now: () => 0, transport: async (url, init) => {
    calls.push({ url, init });
    return calls.length === 1 ? auth() : calls.length <= 26 ? ready() : idle();
  } });
  assert.deepEqual(result, { drafts: 25, requests: 26, idle: true, yielded: false });
  assert.equal(calls[0].url, 'https://project.supabase.co/auth/v1/token?grant_type=password');
  assert.deepEqual(JSON.parse(calls[0].init.body), { email: env.SOURCE_DRAFT_ADMIN_EMAIL, password: env.SOURCE_DRAFT_ADMIN_PASSWORD });
  assert.equal(calls[0].init.headers.apikey, env.SUPABASE_PUBLISHABLE_KEY);
  for (const call of calls.slice(1)) {
    assert.equal(call.url, env.SOURCE_DRAFT_JOB_URL); assert.equal(call.init.body, '{}');
    assert.equal(call.init.headers.Authorization, 'Bearer signed-user-token'); assert.equal(call.init.headers.apikey, undefined);
    assert.doesNotMatch(call.init.body, /password|email|limit/);
  }
  assert.ok(calls.every(call => call.init.redirect === 'error' && call.init.cache === 'no-store' && call.init.signal instanceof AbortSignal));
});

test('execution bounds yield remaining work to a later run without applying a daily draft cap', async () => {
  let calls = 0;
  const countBound = await runSourceDrafts({ env, log: quiet, pause: quiet, now: () => 0,
    transport: async () => ++calls === 1 ? auth() : ready() });
  assert.deepEqual(countBound, { drafts: 1000, requests: 1000, idle: false, yielded: true });
  let time = 0, jobs = 0;
  const timeBound = await runSourceDrafts({ env, log: quiet, pause: quiet, now: () => time, transport: async url => {
    if (url.includes('/auth/v1/token')) return auth();
    jobs++; time = 50 * 60 * 1000; return ready();
  } });
  assert.equal(jobs, 1); assert.deepEqual(timeBound, { drafts: 1, requests: 1, idle: false, yielded: true });
});

test('unknown outcomes and failed work terminate without exposing secrets or replaying the request', async () => {
  for (const failure of [() => { throw new Error('password-secret signed-user-token'); },
    () => Response.json({ error: 'password-secret signed-user-token' }, { status: 503 })]) {
    let calls = 0;
    await assert.rejects(runSourceDrafts({ env, log: quiet, pause: quiet, transport: async () => ++calls === 1 ? auth() : failure() }), error => {
      assert.ok(error instanceof SourceDraftRunnerError); assert.doesNotMatch(error.message, /password-secret|signed-user-token/); return true;
    });
    assert.equal(calls, 2);
  }
});

test('only a rejected identity renews once; later rejection and malformed progress stop the run', async () => {
  const paths = [];
  await assert.rejects(runSourceDrafts({ env, log: quiet, pause: quiet, transport: async url => {
    paths.push(new URL(url).pathname); return url.includes('/auth/v1/token') ? auth() : new Response('', { status: 401 });
  } }), /HTTP401|HTTP 401/);
  assert.deepEqual(paths, ['/auth/v1/token', '/api/source-drafts/job', '/auth/v1/token', '/api/source-drafts/job']);
  for (const value of [{ version: 2, status: 'idle' }, { version: 1, status: 'draft_ready' },
    { version: 1, status: 'idle', draft_id: id }, { version: 1, status: 'error' },
    { version: 1, status: 'draft_ready', draft_id: id, token: 'secret' }]) {
    let calls = 0;
    await assert.rejects(runSourceDrafts({ env, log: quiet, pause: quiet, transport: async () => ++calls === 1 ? auth() : Response.json(value) }), /invalid progress/);
    assert.equal(calls, 2);
  }
});

test('long-running work renews a JWT before starting a chain with less than five minutes remaining', async () => {
  let time = 0, logins = 0, jobs = 0;
  const result = await runSourceDrafts({ env, log: quiet, pause: quiet, now: () => time, transport: async url => {
    if (url.includes('/auth/v1/token')) { logins++; return Response.json({ access_token: 'signed-user-token', expires_in: 1800 }); }
    if (++jobs === 1) { time = 1600000; return ready(); }
    return idle();
  } });
  assert.equal(logins, 2); assert.equal(result.drafts, 1); assert.equal(result.idle, true);
});

test('watch mode drains the queue and waits five minutes between checks while failures stop watching', async () => {
  let requests = 0, pauses = 0;
  const finished = new Error('End the mocked watch loop.');
  await assert.rejects(watchSourceDrafts({ env, log: quiet, transport: async url => {
    requests++; return url.includes('/auth/v1/token') ? auth() : idle();
  }, pause: async milliseconds => {
    assert.equal(milliseconds, 300000); if (++pauses === 2) throw finished;
  } }), error => error === finished);
  assert.equal(requests, 4); assert.equal(pauses, 2);
  let failurePauses = 0;
  await assert.rejects(watchSourceDrafts({ env, log: quiet, transport: async () => { throw new Error('private detail'); },
    pause: async () => { failurePauses++; } }), /not retried/);
  assert.equal(failurePauses, 0);
});

test('automatic requests wait two minutes after completion and refresh the session after the pause', async () => {
  let time = 0, jobs = 0, logins = 0;
  const events = [];
  const result = await runSourceDrafts({ env, log: quiet, now: () => time,
    pause: async milliseconds => { events.push(['pause', milliseconds, time]); time += milliseconds; },
    transport: async url => {
      if (url.includes('/auth/v1/token')) {
        logins++; events.push(['auth', time]);
        return Response.json({ access_token: 'signed-user-token', expires_in: 1800 });
      }
      events.push(['job', time]);
      if (++jobs === 1) { time = 1490000; return ready(); }
      return idle();
    },
  });
  assert.deepEqual(events, [['auth', 0], ['job', 0], ['pause', SOURCE_DRAFT_GENERATION_DELAY_MS, 1490000], ['auth', 1610000], ['job', 1610000]]);
  assert.equal(logins, 2); assert.equal(result.drafts, 1); assert.equal(result.idle, true);
});

test('a pause that reaches the run budget yields without another request or wait', async () => {
  let time = 0, jobs = 0, pauses = 0;
  const result = await runSourceDrafts({ env, log: quiet, now: () => time,
    pause: async milliseconds => { pauses++; time += milliseconds; }, transport: async url => {
      if (url.includes('/auth/v1/token')) return auth();
      jobs++; time = 49 * 60 * 1000; return ready();
    },
  });
  assert.equal(jobs, 1); assert.equal(pauses, 1);
  assert.deepEqual(result, { drafts: 1, requests: 1, idle: false, yielded: true });
});

test('watch mode forwards the generation pause and keeps the separate five-minute idle poll', async () => {
  let jobs = 0;
  const delays = [], finished = new Error('Stop the mocked watch.');
  await assert.rejects(watchSourceDrafts({ env, log: quiet, now: () => 0,
    transport: async url => url.includes('/auth/v1/token') ? auth() : ++jobs === 1 ? ready() : idle(),
    pause: async milliseconds => {
      delays.push(milliseconds); if (milliseconds === 300000) throw finished;
    },
  }), error => error === finished);
  assert.deepEqual(delays, [SOURCE_DRAFT_GENERATION_DELAY_MS, 300000]);
  assert.equal(jobs, 2);
});
