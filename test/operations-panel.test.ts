import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { OperationsReport, type OperationsReportProps } from '../app/admin/OperationsPanel';
import { failureLocation, operationActivityLabel, operationCount, operationLatency, operationPercent, operationSurfaceLabel, recordedOperationNames } from '../lib/operations-diagnostics';
import { createOperationsResource, emptyOperationsResource, observeOperationsVisibility, type OperationsResourceState } from '../lib/operations-resource';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test('a slower old window cannot replace the selected window, even when abort is ignored', async () => {
  let state = emptyOperationsResource<string>();
  const resource = createOperationsResource<string>(next => { state = next; }, () => 123);
  const oldWindow = deferred<string>(), newWindow = deferred<string>();
  let oldSignal: AbortSignal | undefined;
  const first = resource.refresh('24h', signal => { oldSignal = signal; return oldWindow.promise; });
  const second = resource.refresh('7d', () => newWindow.promise);
  assert.equal(oldSignal?.aborted, true);
  newWindow.resolve('seven days'); await second;
  oldWindow.resolve('one day'); await first;
  assert.deepEqual(state, { key: '7d', data: 'seven days', loading: false, error: '', updatedAt: 123 });
});

test('changed history filters clear the previous page and its freshness timestamp', async () => {
  const states: OperationsResourceState<string>[] = [];
  const resource = createOperationsResource<string>(state => states.push(state), () => 123);
  await resource.refresh('all/page-0', async () => 'old page');
  const pending = deferred<string>();
  const next = resource.refresh('failed/page-0', () => pending.promise);
  assert.deepEqual(states.at(-1), { key: 'failed/page-0', data: null, loading: true, error: '', updatedAt: null });
  pending.resolve('failed page'); await next;
  assert.equal(states.at(-1)?.data, 'failed page');
});

test('aggregate and history refreshes fail independently and retain a previously successful page', async () => {
  let aggregate = emptyOperationsResource<string>(), history = emptyOperationsResource<string>();
  const metricsResource = createOperationsResource<string>(state => { aggregate = state; });
  const historyResource = createOperationsResource<string>(state => { history = state; }, () => 9);
  await Promise.all([metricsResource.refresh('24h', async () => { throw new Error('Metrics temporarily unavailable'); }), historyResource.refresh('page', async () => 'request rows')]);
  assert.equal(aggregate.error, 'Metrics temporarily unavailable');
  assert.equal(history.data, 'request rows');
  await historyResource.refresh('page', async () => { throw new Error('Network unavailable'); });
  assert.equal(history.data, 'request rows');
  assert.equal(history.updatedAt, 9);
  assert.equal(history.error, 'Network unavailable');
});

test('polling does not restart a matching in-flight request; an explicit refresh can replace it', async () => {
  const resource = createOperationsResource<string>(() => {});
  const pending = deferred<string>();
  let calls = 0, firstSignal: AbortSignal | undefined;
  const first = resource.refresh('same', signal => { calls++; firstSignal = signal; return pending.promise; });
  await resource.refresh('same', async () => { calls++; return 'unwanted duplicate'; });
  assert.equal(calls, 1);
  await resource.refresh('same', async () => { calls++; return 'manual refresh'; }, true);
  assert.equal(calls, 2);
  assert.equal(firstSignal?.aborted, true);
  pending.resolve('stale'); await first;
});

test('unmount aborts in-flight work and suppresses later state publications', async () => {
  const states: OperationsResourceState<string>[] = [];
  const resource = createOperationsResource<string>(state => states.push(state));
  const pending = deferred<string>();
  let signal: AbortSignal | undefined;
  const request = resource.refresh('page', current => { signal = current; return pending.promise; });
  resource.dispose();
  assert.equal(signal?.aborted, true);
  pending.resolve('late response'); await request;
  assert.equal(states.length, 1);
  await resource.refresh('page', async () => 'after unmount');
  assert.equal(states.length, 1);
});

test('30-second polling pauses while hidden, refreshes on return and cleans up on exit', () => {
  let refreshes = 0, delay = 0, cancelled = false;
  let tick!: () => void;
  const listeners = new Set<() => void>();
  const visibility = { visibilityState: 'visible', addEventListener(_type: 'visibilitychange', listener: () => void) { listeners.add(listener); }, removeEventListener(_type: 'visibilitychange', listener: () => void) { listeners.delete(listener); } };
  const stop = observeOperationsVisibility(visibility, () => refreshes++, (callback, milliseconds) => { tick = callback; delay = milliseconds; return () => { cancelled = true; }; });
  assert.equal(refreshes, 1); assert.equal(delay, 30_000);
  tick(); assert.equal(refreshes, 2);
  visibility.visibilityState = 'hidden'; listeners.forEach(listener => listener()); tick(); assert.equal(refreshes, 2);
  visibility.visibilityState = 'visible'; listeners.forEach(listener => listener()); assert.equal(refreshes, 3);
  stop(); assert.equal(cancelled, true); assert.equal(listeners.size, 0);
});

test('missing metrics remain unrecorded and empty samples never become zero-duration latency', () => {
  for (const value of [null, undefined, '', NaN, Infinity, -1, {}, false]) {
    assert.equal(operationLatency(value), '—'); assert.equal(operationCount(value), '—'); assert.equal(operationPercent(value), '—');
  }
  assert.equal(operationLatency(0, 0), '—'); assert.equal(operationLatency(0, null), '—'); assert.equal(operationLatency(0, 1), '0 ms');
  assert.equal(operationPercent(0, 0), '—'); assert.equal(operationPercent(0, 1), '0%');
  assert.equal(operationCount(0), '0'); assert.equal(operationCount(1.5), '—'); assert.equal(operationPercent(101), '—');
});

test('unknown apps and new chain phases are never attributed to Humor Project by default', () => {
  assert.equal(operationSurfaceLabel(undefined), 'App not recorded');
  assert.equal(operationActivityLabel(undefined), 'Activity not recorded');
  assert.equal(operationActivityLabel('request'), 'Request');
  assert.equal(operationActivityLabel('job'), 'Background job');
  assert.equal(operationActivityLabel('ai'), 'AI operation');
  assert.equal(operationSurfaceLabel('prompt_studio'), 'Prompt Studio');
  assert.equal(operationSurfaceLabel('future_worker'), 'future worker');
  assert.equal(failureLocation({ phase: 'caption_metadata' }), 'Classify caption style and keywords');
  assert.equal(failureLocation({ phase: 'unknown_phase' }), 'unknown phase');
  assert.equal(failureLocation({ phase: 'provider_response', stepIndex: 2, stepCount: 3, stepTitle: 'Rank' }), 'Link 2 of 3 · Rank');
});

function loaded(data: Record<string, any>): OperationsResourceState<Record<string, any>> {
  return { key: 'test', data, loading: false, error: '', updatedAt: Date.parse('2026-12-12T20:04:00Z') };
}
function report(overrides: Partial<OperationsReportProps> = {}) {
  const props: OperationsReportProps = {
    metrics: loaded({ totals: { requests: 2, successes: 1, failures: 1, errorRate: 50, p50Ms: 1, p95Ms: 2, p99Ms: 3 }, routes: [], generations: [], errors: [], chainFailures: [] }),
    history: loaded({ total: 0, offset: 0, requests: [] }), window: '24h', filters: { statusClass: 'all', method: 'all', route: 'all', sortBy: 'created_at', sortDirection: 'desc' }, offset: 0,
    onWindowChange() {}, onFilterChange() {}, onSortChange() {}, onPageChange() {}, onRefresh() {}, ...overrides,
  };
  return renderToStaticMarkup(createElement(OperationsReport, props));
}

test('request history remains visible when aggregate metrics fail', () => {
  const markup = report({ metrics: { ...emptyOperationsResource(), error: 'Metrics temporarily unavailable' }, history: loaded({ total: 1, offset: 0, requests: [{ id: 'one', route: 'source.draft.generate', method: 'POST', httpStatus: 200, success: false, durationMs: null, surface: 'admin_panel', activity: 'job', chainContext: { surface: 'admin_panel', phase: 'caption_metadata' } }] }) });
  assert.match(markup, /Metrics unavailable/); assert.match(markup, /source\.draft\.generate/);
  assert.match(markup, /200 \(2xx\)/); assert.match(markup, /outcome-failure">Failed/);
  assert.match(markup, /Classify caption style and keywords/); assert.match(markup, /Admin Panel/);
  assert.doesNotMatch(markup, /Apply the operations telemetry|NaN|0 ms/);
});

test('operation filters include new aggregate/history routes and retain the selected route', () => {
  assert.deepEqual(recordedOperationNames([{ route: 'source.ingest' }, { route: 'caption.generate' }], [{ route: 'image.description' }, { route: 'source.ingest' }], 'source.draft.generate'), ['caption.generate', 'image.description', 'source.draft.generate', 'source.ingest']);
  const markup = report({ metrics: loaded({ totals: {}, routes: [{ route: 'source.ingest' }], generations: [] }), history: loaded({ total: 1, requests: [{ route: 'image.description' }] }), filters: { statusClass: 'all', method: 'all', route: 'source.draft.generate', sortBy: 'created_at', sortDirection: 'desc' } });
  assert.match(markup, /option value="source\.ingest"/); assert.match(markup, /option value="image\.description"/); assert.match(markup, /option value="source\.draft\.generate" selected=""/);
});

test('v2 app, background and transport breakdowns display recorded aggregates with coverage limits', () => {
  const markup = report({ metrics: loaded({ totals: { requests: 5, successes: 4, failures: 1 }, routes: [], generations: [{ model: 'writer', surface: 'admin_panel', activity: 'ai', route: 'source.draft.generate', requests: 2, successes: 1, failures: 1, failure_rate: 50, p50_ms: null, p95_ms: 40, p99_ms: 50 }], surfaces: [{ surface: null, requests: 1, failures: 0, p95_ms: null }], activities: [{ activity: 'job', requests: 2, failures: 1, p95_ms: 40 }], httpStatuses: [{ httpStatus: 200, requests: 3, successes: 2, failures: 1 }], coverage: { legacySchema: false, legacyDurationSamples: 1, unknownSurfaceEvents: 1, unknownActivityEvents: 2, firstEventAt: '2026-12-12T19:00:00Z', lastEventAt: '2026-12-12T20:00:00Z' } }) });
  assert.match(markup, /AI operations by model/); assert.match(markup, /Requests by app/); assert.match(markup, /Requests by activity/); assert.match(markup, /Requests by HTTP status/);
  assert.match(markup, /App not recorded/); assert.match(markup, /Background job/); assert.match(markup, /120,000 ms/); assert.match(markup, /Recorded range in this window/);
  assert.doesNotMatch(markup, /installed aggregate is the legacy|NaN/);
});

test('legacy aggregates identify missing coverage and do not claim model-call or token counts', () => {
  const markup = report({ metrics: loaded({ totals: { requests: 0, failures: 0, errorRate: 0, p50Ms: 0, p95Ms: 0, p99Ms: 0 }, routes: [], generations: [] }) });
  assert.match(markup, /legacy reader limits model summaries/); assert.match(markup, /Caption generation requests by model/); assert.match(markup, /Token usage, provider billing, individual model calls/);
  assert.doesNotMatch(markup, /0 ms|NaN|0%/);
});


test('identified app and activity labels display without provenance badges or tooltips', () => {
  const attribution = { surfaceSource: 'operation', activitySource: 'operation', surfaceReason: 'POST caption.generate belongs to Admin.', activityReason: 'Caption generation is an AI operation.' };
  const contextAttribution = { surfaceSource: 'context', activitySource: 'operation', surfaceReason: 'The saved failure context identifies Personal.', activityReason: 'Caption generation is an AI operation.' };
  const markup = report({ metrics: loaded({ totals: { requests: 2, successes: 1, failures: 1 }, routes: [{ route: 'caption.generate', method: 'POST', surface: 'admin_panel', activity: 'ai', attribution, requests: 1, failures: 0, error_rate: 0, p50_ms: 10, p95_ms: 10, p99_ms: 10 }], generations: [] }), history: loaded({ total: 1, requests: [{ id: 'failure', route: 'caption.generate', method: 'SERVER_ACTION', surface: 'humor_project', activity: 'ai', attribution: contextAttribution, success: false, httpStatus: 200 }] }) });
  assert.match(markup, /Admin Panel<\/span>/);
  assert.match(markup, /Humor Project<\/span>/);
  assert.match(markup, /AI operation<\/span>/);
  assert.doesNotMatch(markup, /Derived|operations-derived|POST caption.generate belongs to Admin|The saved failure context identifies Personal|Caption generation is an AI operation|backfill/);
});

test('saved app and activity values display as plain labels', () => {
  const markup = report({ metrics: loaded({ totals: { requests: 1 }, routes: [{ route: 'studio.media', method: 'GET', surface: 'prompt_studio', activity: 'request', attribution: { surfaceSource: 'recorded', activitySource: 'recorded' }, requests: 1, failures: 0 }], generations: [] }), history: loaded({ total: 1, requests: [{ id: 'known', route: 'source.draft.poll', surface: 'admin_panel', activity: 'job', attribution: { surfaceSource: 'recorded', activitySource: 'recorded' } }] }) });
  assert.match(markup, /Prompt Studio/); assert.match(markup, /Background job/); assert.match(markup, />Request<\/span>/);
  assert.doesNotMatch(markup, /class="operations-derived"/);
});

test('legacy app and activity breakdowns use identified counts without inventing combined percentiles', () => {
  const markup = report({ metrics: loaded({ totals: { requests: 9, successes: 8, failures: 1 }, routes: [], generations: [], surfaces: [{ surface: 'admin_panel', requests: 4, failures: 1, p95_ms: null, derived: true }, { surface: 'humor_project', requests: 5, failures: 0, p95_ms: null, derived: true }], activities: [{ activity: 'ai', requests: 3, failures: 1, p95_ms: null, derived: true }, { activity: 'request', requests: 6, failures: 0, p95_ms: null, derived: true }], coverage: { legacySchema: true }, attributionSummary: { inferredAppRequests: 9, inferredActivityRequests: 9, unresolvedAppRequests: 0, unresolvedActivityRequests: 0 } }) });
  assert.match(markup, /Requests by app/); assert.match(markup, /Requests by activity/);
  assert.match(markup, /Group P95 is unavailable/);
  assert.doesNotMatch(markup, /Derived|labels were identified|attribution remains unresolved|operations-derived/);
  assert.doesNotMatch(markup, /P95<\/th>[\s\S]*?0 ms|NaN|breakdowns and non-caption AI aggregates are not available yet/);
});

test('ambiguous source triggers and combined legacy model groups retain their explanatory hints', () => {
  const unknown = { surfaceSource: 'unknown', activitySource: 'unknown', surfaceReason: 'The model group combines requests from unrecorded apps.' };
  const source = { surfaceSource: 'operation', activitySource: 'unknown', surfaceReason: 'Source generation runs in Admin.' };
  const markup = report({ metrics: loaded({ totals: { requests: 4 }, routes: [{ route: 'source.event.generate', method: 'POST', surface: 'admin_panel', activity: null, activityHint: 'AI generation (trigger not recorded)', attribution: source, requests: 1 }], generations: [{ model: 'shared-model', surface: null, activity: 'ai', surfaceHint: 'Combined apps', attribution: { ...unknown, activitySource: 'operation', activityReason: 'The legacy model table measures caption generation.' }, requests: 3, successes: 2, failures: 1, failure_rate: 33.3 }], coverage: { legacySchema: true } }) });
  assert.match(markup, /AI generation \(trigger not recorded\)/); assert.match(markup, /Combined apps/); assert.match(markup, /AI operation/);
  assert.doesNotMatch(markup, /Background job/);
  assert.doesNotMatch(markup, /Derived|operations-derived/);
});


test('a deliberately unresolved attribution is not overwritten by contradictory context in the display', () => {
 const markup = report({history:loaded({total:1,offset:0,requests:[{id:'conflict',route:'caption.generate',method:'POST',surface:null,activity:null,success:true,httpStatus:200,durationMs:1,chainContext:{surface:'humor_project'},attribution:{surfaceSource:'unknown',activitySource:'unknown',surfaceReason:'Conflicting evidence',activityReason:'Conflicting evidence'}}]})});
 assert.match(markup,/operations-attribution">App not recorded/);
 assert.doesNotMatch(markup,/operations-attribution">Humor Project|Conflicting evidence/);
});
