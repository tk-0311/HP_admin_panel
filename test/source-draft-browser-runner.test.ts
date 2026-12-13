import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startSourceDraftBrowserRunner, SOURCE_DRAFT_POLL_MS, SOURCE_DRAFT_GENERATION_DELAY_MS, type SourceDraftBrowserState } from '../lib/source-draft-browser-runner';

const id = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`;
const ready = (n = 1) => Response.json({ version: 1, status: 'draft_ready', draft_id: id(n) });
const idle = () => Response.json({ version: 1, status: 'idle' });
const settle = () => new Promise<void>(resolve => setImmediate(resolve));
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
function fixture(responses: (() => Promise<Response> | Response)[] = [idle]) {
  const calls: RequestInit[] = [], drafts: string[] = [], states: SourceDraftBrowserState[] = [];
  const timers: { callback: () => void; delay: number; at: number; cleared: boolean; fired: boolean }[] = [];
  let errors = 0, idles = 0, time = 0;
  const options = {
    csrf: 'current-session-csrf', now: () => time,
    request: (async (path, init) => {
      assert.equal(path, '/api/source-drafts/run'); const index = calls.length; calls.push(init!);
      return (responses[index] ?? idle)();
    }) as typeof fetch,
    onDraft: (draftId: string) => drafts.push(draftId), onState: (state: SourceDraftBrowserState) => states.push(state),
    onError: () => { errors++; }, onIdle: () => { idles++; },
    setTimer: (callback: () => void, delay: number) => { const timer = { callback, delay, at: time + delay, cleared: false, fired: false }; timers.push(timer); return timer; },
    clearTimer: (timer: unknown) => { (timer as typeof timers[number]).cleared = true; },
  };
  const advance = async (milliseconds: number) => {
    const target = time + milliseconds;
    for (;;) {
      const timer = timers.filter(timer => !timer.cleared && !timer.fired && timer.at <= target).sort((a, b) => a.at - b.at)[0];
      if (!timer) break;
      time = Math.max(time, timer.at); timer.fired = true; timer.callback(); await settle();
    }
    time = target; await settle();
  };
  return { options, calls, drafts, states, timers, advance, errors: () => errors, idles: () => idles };
}

test('the browser waits two minutes after each saved draft while retaining its cookie and CSRF session', async () => {
  assert.equal(SOURCE_DRAFT_GENERATION_DELAY_MS, 120000);
  const f = fixture([() => ready(1), () => ready(2), idle]);
  const runner = startSourceDraftBrowserRunner(f.options); await settle();
  assert.equal(f.calls.length, 1); assert.deepEqual(f.drafts, [id(1)]);
  assert.equal(f.timers.at(-1)?.delay, SOURCE_DRAFT_GENERATION_DELAY_MS);
  await f.advance(SOURCE_DRAFT_GENERATION_DELAY_MS - 1); assert.equal(f.calls.length, 1);
  await f.advance(1); assert.equal(f.calls.length, 2); assert.deepEqual(f.drafts, [id(1), id(2)]);
  await f.advance(SOURCE_DRAFT_GENERATION_DELAY_MS);
  assert.equal(f.calls.length, 3); assert.equal(f.idles(), 1);
  for (const call of f.calls) {
    assert.equal(call.method, 'POST'); assert.equal(call.credentials, 'same-origin'); assert.equal(call.cache, 'no-store'); assert.equal(call.redirect, 'error');
    assert.deepEqual(call.headers, { 'Content-Type': 'application/json', 'X-CSRF-Token': 'current-session-csrf' });
    assert.equal(call.body, '{}'); assert.equal(call.signal?.aborted, false);
    assert.doesNotMatch(JSON.stringify(call), /Bearer|access_token|refresh_token|password|email/);
  }
  assert.equal(f.timers.at(-1)?.delay, SOURCE_DRAFT_POLL_MS); runner.stop();
});

test('the pause begins after the response completes rather than after the request starts', async () => {
  const pending = deferred<Response>(), f = fixture([() => pending.promise, idle]);
  const runner = startSourceDraftBrowserRunner(f.options); await settle();
  await f.advance(90000); assert.equal(f.calls.length, 1); assert.equal(f.timers.length, 0);
  pending.resolve(ready()); await settle();
  await f.advance(SOURCE_DRAFT_GENERATION_DELAY_MS - 1); assert.equal(f.calls.length, 1);
  await f.advance(1); assert.equal(f.calls.length, 2); runner.stop();
});

test('one browser lock owns a drain while a second mounted Admin tab waits', async () => {
  const pending = deferred<Response>(); let locked = false;
  const withLock = async (work: () => Promise<void>) => {
    if (locked) return; locked = true;
    try { await work(); } finally { locked = false; }
  };
  const first = fixture([() => pending.promise]), second = fixture();
  const a = startSourceDraftBrowserRunner({ ...first.options, withLock });
  const b = startSourceDraftBrowserRunner({ ...second.options, withLock });
  await settle(); assert.equal(first.calls.length, 1); assert.equal(second.calls.length, 0);
  assert.equal(second.timers.at(-1)?.delay, SOURCE_DRAFT_POLL_MS);
  pending.resolve(idle()); await settle(); assert.equal(locked, false); a.stop(); b.stop();
});

test('unmounting keeps a claimed request alive, records its completion pause, and launches no new work', async () => {
  const pending = deferred<Response>(), f = fixture([() => pending.promise, idle]); let savedDeadline = 0;
  const runner = startSourceDraftBrowserRunner({ ...f.options, writeNextRunAt: deadline => { savedDeadline = deadline; } }); await settle();
  runner.stop(); assert.equal(f.calls[0].signal?.aborted, false);
  await f.advance(30000); pending.resolve(ready()); await settle();
  assert.equal(savedDeadline, 30000 + SOURCE_DRAFT_GENERATION_DELAY_MS);
  assert.equal(f.calls.length, 1); assert.equal(f.drafts.length, 0); assert.equal(f.timers.length, 0);
  runner.wake(); await settle(); assert.equal(f.calls.length, 1);
});

test('stopping during the pause cancels its timer and releases the browser lock', async () => {
  let locked = false;
  const f = fixture([() => ready(), idle]);
  const runner = startSourceDraftBrowserRunner({ ...f.options, withLock: async work => {
    locked = true; try { await work(); } finally { locked = false; }
  } });
  await settle(); assert.equal(locked, true); assert.equal(f.calls.length, 1);
  runner.stop(); await settle();
  assert.equal(locked, false); assert.equal(f.timers.at(-1)?.cleared, true);
  await f.advance(SOURCE_DRAFT_GENERATION_DELAY_MS * 2); assert.equal(f.calls.length, 1);
});

test('network errors and unknown save outcomes stop the drain without immediately replaying paid work', async () => {
  for (const failure of [() => Promise.reject(new Error('private network detail')), () => new Response('not JSON'),
    () => Response.json({ version: 1, status: 'draft_ready', draft_id: 'invalid' }), () => Response.json({ error: 'private provider detail' }, { status: 503 })]) {
    const f = fixture([() => ready(), failure, idle]); const runner = startSourceDraftBrowserRunner(f.options); await settle();
    assert.equal(f.calls.length, 1); await f.advance(SOURCE_DRAFT_GENERATION_DELAY_MS);
    assert.equal(f.calls.length, 2); assert.deepEqual(f.drafts, [id(1)]); assert.equal(f.errors(), 1);
    assert.equal(f.timers.at(-1)?.delay, SOURCE_DRAFT_POLL_MS); assert.equal(f.states.at(-1)?.status, 'error');
    assert.doesNotMatch(f.states.at(-1)?.message ?? '', /private/); runner.stop();
  }
});

test('authentication loss stops polling until the Admin session is mounted again', async () => {
  for (const status of [401, 403]) {
    const f = fixture([() => Response.json({ error: 'auth' }, { status }), idle]);
    const runner = startSourceDraftBrowserRunner(f.options); await settle();
    assert.equal(f.states.at(-1)?.status, 'signed_out'); assert.equal(f.timers.length, 0);
    runner.wake(); await settle(); assert.equal(f.calls.length, 1); runner.stop();
  }
});

test('saving settings wakes idle work immediately without bypassing an active generation pause', async () => {
  const pending = deferred<Response>(), f = fixture([() => pending.promise, () => ready(), idle]);
  const runner = startSourceDraftBrowserRunner(f.options); await settle(); runner.wake();
  pending.resolve(idle()); await settle(); assert.equal(f.timers.at(-1)?.delay, 0);
  await f.advance(0); assert.equal(f.calls.length, 2); assert.deepEqual(f.drafts, [id(1)]);
  runner.wake(); await settle(); assert.equal(f.calls.length, 2);
  await f.advance(SOURCE_DRAFT_GENERATION_DELAY_MS - 1); assert.equal(f.calls.length, 2);
  // Once the pause expires, the queued settings wake may recheck an idle
  // queue immediately. It must never start a generation before that point.
  await f.advance(1); assert.equal(f.calls.length, 4); assert.equal(f.timers.at(-1)?.delay, SOURCE_DRAFT_POLL_MS);
  runner.wake(); await settle(); assert.equal(f.calls.length, 5); runner.stop();
});

test('a queued settings wake never immediately replays an ambiguous failure', async () => {
  const pending = deferred<Response>(), f = fixture([() => pending.promise]);
  const runner = startSourceDraftBrowserRunner(f.options); await settle(); runner.wake();
  pending.resolve(Response.json({ error: 'Could not save.' }, { status: 503 })); await settle();
  assert.equal(f.calls.length, 1); assert.equal(f.timers.at(-1)?.delay, SOURCE_DRAFT_POLL_MS); runner.stop();
});

test('execution bounds yield remaining work without waiting unnecessarily or adding a daily cap', async () => {
  const f = fixture([() => ready(1), () => ready(2), () => ready(3), idle]);
  const runner = startSourceDraftBrowserRunner({ ...f.options, maxRequests: 2 }); await settle();
  assert.equal(f.calls.length, 1); await f.advance(SOURCE_DRAFT_GENERATION_DELAY_MS);
  assert.equal(f.calls.length, 2); assert.equal(f.timers.at(-1)?.delay, SOURCE_DRAFT_POLL_MS);
  await f.advance(SOURCE_DRAFT_POLL_MS); assert.equal(f.calls.length, 3);
  await f.advance(SOURCE_DRAFT_GENERATION_DELAY_MS); assert.equal(f.calls.length, 4);
  assert.deepEqual(f.drafts, [id(1), id(2), id(3)]); runner.stop();
  let time = 0; const timed = fixture([() => { time = 6; return ready(); }, idle]);
  const bounded = startSourceDraftBrowserRunner({ ...timed.options, now: () => time, runBudgetMs: 5 }); await settle();
  assert.equal(timed.calls.length, 1); assert.equal(timed.timers.length, 1);
  assert.equal(timed.timers.at(-1)?.delay, SOURCE_DRAFT_POLL_MS); bounded.stop();
});

test('a persisted deadline survives a new runner and settings wakes do not shorten its remaining pause', async () => {
  const shared = { nextRunAt: 0 };
  const first = fixture([() => ready(), idle]);
  const a = startSourceDraftBrowserRunner({ ...first.options, readNextRunAt: () => shared.nextRunAt,
    writeNextRunAt: deadline => { shared.nextRunAt = deadline; } });
  await settle(); assert.equal(shared.nextRunAt, SOURCE_DRAFT_GENERATION_DELAY_MS); a.stop(); await settle();
  const second = fixture([idle]); await second.advance(30000);
  const b = startSourceDraftBrowserRunner({ ...second.options, readNextRunAt: () => shared.nextRunAt,
    writeNextRunAt: deadline => { shared.nextRunAt = deadline; } });
  await settle(); assert.equal(second.calls.length, 0);
  assert.equal(second.timers.at(-1)?.delay, SOURCE_DRAFT_GENERATION_DELAY_MS - 30000);
  b.wake(); await settle(); assert.equal(second.calls.length, 0);
  await second.advance(SOURCE_DRAFT_GENERATION_DELAY_MS - 30001); assert.equal(second.calls.length, 0);
  await second.advance(1); assert.equal(second.calls.length, 2); b.stop();
});

test('a shared deadline is read only after winning the browser lock', async () => {
  const f = fixture([idle]), granted = deferred<void>(); let reads = 0;
  const runner = startSourceDraftBrowserRunner({ ...f.options,
    withLock: async callback => { await granted.promise; await callback(); },
    readNextRunAt: () => { reads++; return SOURCE_DRAFT_GENERATION_DELAY_MS; } });
  await settle(); assert.equal(reads, 0); assert.equal(f.calls.length, 0);
  granted.resolve(); await settle(); assert.equal(reads, 1); assert.equal(f.calls.length, 0);
  await f.advance(SOURCE_DRAFT_GENERATION_DELAY_MS);
  assert.equal(f.calls.length, 1); runner.stop();
});

test('unavailable browser storage falls back to in-memory pacing without losing saved drafts', async () => {
  const f = fixture([() => ready(), idle]);
  const runner = startSourceDraftBrowserRunner({ ...f.options, readNextRunAt: () => { throw new Error('storage denied'); },
    writeNextRunAt: () => { throw new Error('storage denied'); } });
  await settle(); assert.equal(f.calls.length, 1); assert.deepEqual(f.drafts, [id(1)]);
  assert.equal(f.errors(), 0); await f.advance(SOURCE_DRAFT_GENERATION_DELAY_MS - 1); assert.equal(f.calls.length, 1);
  await f.advance(1); assert.equal(f.calls.length, 2); runner.stop();
});
