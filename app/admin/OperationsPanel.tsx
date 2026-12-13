'use client';

import { useEffect, useRef, useState } from 'react';
import { failureLocation, failurePhaseLabels, operationActivityLabel, operationCount, operationLatency, operationPercent, operationSurfaceLabel, recordedOperationNames, type RecordedChainContext } from '../../lib/operations-diagnostics';
import { createOperationsResource, emptyOperationsResource, observeOperationsVisibility, type OperationsResourceState } from '../../lib/operations-resource';

type Row = Record<string, any>;
type Api = (path: string, options?: RequestInit) => Promise<any>;
type Filters = { statusClass: string; method: string; route: string; sortBy: string; sortDirection: string };
type Resource = ReturnType<typeof createOperationsResource<Row>>;
const pageSize = 50;
const initialFilters: Filters = { statusClass: 'all', method: 'all', route: 'all', sortBy: 'created_at', sortDirection: 'desc' };
const timeOptions: Intl.DateTimeFormatOptions = { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit', second: '2-digit' };
function recordedTime(value: unknown, full = false): string {
  const date = typeof value === 'number' || typeof value === 'string' ? new Date(value) : null;
  return date && Number.isFinite(date.getTime()) ? date.toLocaleString('en-US', full ? { ...timeOptions, month: 'short', day: 'numeric' } : timeOptions) : full ? 'Not recorded' : 'Not yet loaded';
}
function FailureLocation({ context }: { context?: RecordedChainContext | null }) {
  return <div className="chain-failure-location"><strong>{failureLocation(context)}</strong>{Boolean(context?.stepIndex) && context?.phase && <small>{failurePhaseLabels[context.phase] || context.phase.replaceAll('_', ' ')}</small>}{context?.surface && <small>{operationSurfaceLabel(context.surface)}{context.includeImage === undefined ? '' : context.includeImage ? ' · Photo + text' : ' · Text only'}</small>}{context?.stepDurationMs !== undefined && <small>Link time: {operationLatency(context.stepDurationMs)}</small>}</div>;
}
function requestOutcome(success: unknown) {
  return success === true ? <span className="request-outcome outcome-success">Succeeded</span> : success === false ? <span className="request-outcome outcome-failure">Failed</span> : <span className="request-outcome">Not recorded</span>;
}
function httpStatus(status: unknown) {
  const number = typeof status === 'number' || typeof status === 'string' ? Number(status) : NaN;
  return Number.isInteger(number) && number >= 100 && number <= 599 ? <span className={`request-status status-${Math.floor(number / 100)}xx`}>{number} ({Math.floor(number / 100)}xx)</span> : <span className="request-status status-unknown">Unknown</span>;
}

function AppAttribution({ row, context }: { row: Row; context?: RecordedChainContext | null }) {
  const surface = Object.hasOwn(row, 'surface') ? row.surface : context?.surface;
  return <span className="operations-attribution">{surface ? operationSurfaceLabel(surface) : row.surfaceHint || operationSurfaceLabel()}</span>;
}
function ActivityAttribution({ row }: { row: Row }) {
  return <span className="operations-attribution">{row.activity ? operationActivityLabel(row.activity) : row.activityHint || operationActivityLabel()}</span>;
}

export type OperationsReportProps = {
  metrics: OperationsResourceState<Row>;
  history: OperationsResourceState<Row>;
  window: string;
  filters: Filters;
  offset: number;
  onWindowChange: (value: string) => void;
  onFilterChange: (field: keyof Filters, value: string) => void;
  onSortChange: (value: string) => void;
  onPageChange: (offset: number) => void;
  onRefresh: () => void;
};

export function OperationsReport({ metrics, history, window: selectedWindow, filters, offset, onWindowChange, onFilterChange, onSortChange, onPageChange, onRefresh }: OperationsReportProps) {
  const operations = metrics.data;
  const totals = operations?.totals;
  const routes: Row[] = Array.isArray(operations?.routes) ? operations.routes : [];
  const generations: Row[] = Array.isArray(operations?.generations) ? operations.generations : [];
  const errors: Row[] = Array.isArray(operations?.errors) ? operations.errors : [];
  const chainFailures: Row[] = Array.isArray(operations?.chainFailures) ? operations.chainFailures : [];
  const surfaces: Row[] | null = Array.isArray(operations?.surfaces) ? operations.surfaces : null;
  const activities: Row[] | null = Array.isArray(operations?.activities) ? operations.activities : null;
  const httpStatuses: Row[] | null = Array.isArray(operations?.httpStatuses) ? operations.httpStatuses : null;
  const legacySchema = operations?.coverage?.legacySchema !== false;
  const coverage = operations?.coverage;
  const missingGroupLatency = [...(surfaces || []), ...(activities || [])].some(row => Number(row.requests) > 0 && row.p95_ms == null);
  const requests: Row[] = Array.isArray(history.data?.requests) ? history.data.requests : [];
  const total = typeof history.data?.total === 'number' && Number.isSafeInteger(history.data.total) && history.data.total >= 0 ? history.data.total : null;
  const actualOffset = typeof history.data?.offset === 'number' && Number.isSafeInteger(history.data.offset) && history.data.offset >= 0 ? history.data.offset : offset;
  const operationNames = recordedOperationNames(routes, requests, filters.route);
  const successes = totals?.successes ?? (typeof totals?.requests === 'number' && typeof totals?.failures === 'number' && totals.requests >= totals.failures ? totals.requests - totals.failures : null);
  return <>
    <div className="page-heading compact-heading operations-heading"><div><span className="eyebrow">APPLICATION HEALTH</span><h1>Operations <em>at a glance.</em></h1><p className="heading-sub">Recorded authenticated app activity and AI performance. Metadata has a 30-day retention target.</p></div><div className="operations-actions"><label className="operations-window">Time window<select value={selectedWindow} onChange={event => onWindowChange(event.target.value)}><option value="24h">Last 24 hours</option><option value="7d">Last 7 days</option></select></label><button type="button" className="button button-secondary" onClick={onRefresh}>Refresh metrics</button></div></div>
    <div className="operations-freshness" role="status"><span>Metrics: {metrics.loading ? 'Updating…' : recordedTime(metrics.updatedAt)}</span><span>Requests: {history.loading ? 'Updating…' : recordedTime(history.updatedAt)}</span><span>New York time · Refreshes every 30 seconds while visible</span></div>
    {metrics.error && <div className="panel operations-notice" role="alert"><strong>{operations ? 'Metrics could not be refreshed.' : 'Metrics unavailable.'}</strong><p>{metrics.error}{operations ? ' Showing the last successful refresh.' : ' Use Refresh metrics to try again.'}</p></div>}
    {operations ? <>
      <div className="signal-summary operations-summary">
        <article className="signal-card"><span>RECORDED REQUESTS</span><strong>{operationCount(totals?.requests)}</strong><small>Within the selected time window</small></article>
        <article className="signal-card"><span>SUCCEEDED / FAILED</span><strong>{operationCount(successes)} / {operationCount(totals?.failures)}</strong><small>Recorded operation outcomes</small></article>
        <article className="signal-card"><span>FAILURE RATE</span><strong>{operationPercent(totals?.errorRate, totals?.requests ?? null)}</strong><small>Business failures, including HTTP 200 responses</small></article>
        <article className="signal-card"><span>LATENCY P50 / P95 / P99</span><strong className="latency-summary">{[totals?.p50Ms, totals?.p95Ms, totals?.p99Ms].map(value => operationLatency(value, totals?.requests ?? null)).join(' / ')}</strong><small>End-to-end duration across recorded routes</small></article>
      </div>
      {(surfaces || activities || httpStatuses) && <div className="operations-breakdowns">
        {surfaces && <article className="panel table-panel operations-panel"><div className="table-heading"><div><span className="eyebrow">APP COVERAGE</span><h2>Requests by app</h2></div></div><div className="table-scroll"><table><thead><tr><th>APP</th><th>REQUESTS</th><th>FAILED</th><th>P95</th></tr></thead><tbody>{surfaces.map((surface, index) => <tr key={surface.surface || index}><td><AppAttribution row={surface} /></td><td>{operationCount(surface.requests)}</td><td>{operationCount(surface.failures)}</td><td>{operationLatency(surface.p95_ms, surface.requests ?? null)}</td></tr>)}</tbody></table>{!surfaces.length && <p className="operations-empty">No app activity recorded in this window.</p>}</div></article>}
        {activities && <article className="panel table-panel operations-panel"><div className="table-heading"><div><span className="eyebrow">ACTIVITY COVERAGE</span><h2>Requests by activity</h2></div></div><div className="table-scroll"><table><thead><tr><th>ACTIVITY</th><th>REQUESTS</th><th>FAILED</th><th>P95</th></tr></thead><tbody>{activities.map((activity, index) => <tr key={activity.activity || index}><td><ActivityAttribution row={activity} /></td><td>{operationCount(activity.requests)}</td><td>{operationCount(activity.failures)}</td><td>{operationLatency(activity.p95_ms, activity.requests ?? null)}</td></tr>)}</tbody></table>{!activities.length && <p className="operations-empty">No activity recorded in this window.</p>}</div></article>}
        {httpStatuses && <article className="panel table-panel operations-panel"><div className="table-heading"><div><span className="eyebrow">TRANSPORT OUTCOMES</span><h2>Requests by HTTP status</h2></div></div><div className="table-scroll"><table><thead><tr><th>HTTP STATUS</th><th>REQUESTS</th><th>SUCCEEDED</th><th>FAILED</th></tr></thead><tbody>{httpStatuses.map((status, index) => <tr key={`${status.httpStatus}-${index}`}><td>{httpStatus(status.httpStatus)}</td><td>{operationCount(status.requests)}</td><td>{operationCount(status.successes)}</td><td>{operationCount(status.failures)}</td></tr>)}</tbody></table>{!httpStatuses.length && <p className="operations-empty">No HTTP outcomes recorded in this window.</p>}</div></article>}
      </div>}
      {missingGroupLatency && <p className="operations-attribution-note">Group P95 is unavailable when existing summaries do not contain the combined percentile.</p>}
      <div className="operations-grid">
        <article className="panel table-panel operations-panel"><div className="table-heading"><div><span className="eyebrow">TRAFFIC AND LATENCY</span><h2>Requests by route</h2></div></div><div className="table-scroll"><table><thead><tr><th>OPERATION</th><th>METHOD</th><th>APP</th><th>ACTIVITY</th><th>REQUESTS</th><th>FAILURES</th><th>FAILURE RATE</th><th>P50</th><th>P95</th><th>P99</th></tr></thead><tbody>{routes.map((route, index) => <tr key={`${route.route}-${route.method}-${route.surface || 'unknown'}-${route.activity || 'unknown'}-${index}`}><td><code>{route.route}</code></td><td>{route.method}</td><td><AppAttribution row={route} /></td><td><ActivityAttribution row={route} /></td><td>{operationCount(route.requests)}</td><td>{operationCount(route.failures)}</td><td>{operationPercent(route.error_rate, route.requests ?? null)}</td><td>{operationLatency(route.p50_ms, route.requests ?? null)}</td><td>{operationLatency(route.p95_ms, route.requests ?? null)}</td><td>{operationLatency(route.p99_ms, route.requests ?? null)}</td></tr>)}</tbody></table>{!routes.length && <p className="operations-empty">No request telemetry in this window yet.</p>}</div></article>
        <article className="panel table-panel operations-panel"><div className="table-heading"><div><span className="eyebrow">AI OPERATION PERFORMANCE</span><h2>{legacySchema ? 'Caption generation requests by model' : 'AI operations by model'}</h2><p>{legacySchema ? 'The installed aggregate reports caption.generate requests only.' : 'Recorded AI operations, grouped by model, app, activity and operation.'} Durations cover whole operations, rather than individual model calls.</p></div></div><div className="table-scroll"><table><thead><tr><th>MODEL</th><th>APP</th><th>ACTIVITY / OPERATION</th><th>REQUESTS</th><th>SUCCESS</th><th>FAILURE</th><th>P50</th><th>P95</th><th>P99</th></tr></thead><tbody>{generations.map((generation, index) => <tr key={`${generation.model || 'unknown'}-${generation.surface || 'unknown'}-${generation.activity || 'unknown'}-${generation.route || 'unknown'}-${index}`}><td>{generation.model || 'Not recorded'}</td><td><AppAttribution row={generation} /></td><td><ActivityAttribution row={generation} /><span className="diagnostic-sub">{generation.route || (legacySchema ? 'caption.generate' : 'Operation not recorded')}</span></td><td>{operationCount(generation.requests)}</td><td>{operationCount(generation.successes)}</td><td>{operationCount(generation.failures)} ({operationPercent(generation.failure_rate, generation.requests ?? null)})</td><td>{operationLatency(generation.p50_ms, generation.requests ?? null)}</td><td>{operationLatency(generation.p95_ms, generation.requests ?? null)}</td><td>{operationLatency(generation.p99_ms, generation.requests ?? null)}</td></tr>)}</tbody></table>{!generations.length && <p className="operations-empty">No {legacySchema ? 'caption-generation' : 'AI-operation'} telemetry in this window.</p>}</div></article>
        <article className="panel table-panel operations-panel"><div className="table-heading"><div><span className="eyebrow">FAILURE BREAKDOWN</span><h2>Common errors</h2></div></div><div className="table-scroll"><table><thead><tr><th>CATEGORY</th><th>UPSTREAM HTTP</th><th>OCCURRENCES</th></tr></thead><tbody>{errors.map((error, index) => <tr key={`${error.category}-${error.provider_status}-${index}`}><td>{error.category || 'Uncategorized'}</td><td>{error.provider_status ?? 'Not recorded'}</td><td>{operationCount(error.occurrences)}</td></tr>)}</tbody></table>{!errors.length && <p className="operations-empty">No failures recorded in this window.</p>}</div></article>
      </div>
      <article className="panel table-panel operations-panel chain-failures-panel"><div className="table-heading"><div><span className="eyebrow">PROMPT CHAIN DIAGNOSTICS</span><h2>{legacySchema ? 'Where caption generation failed' : 'Where AI operations failed'}</h2><p>Recorded failures grouped by link, phase, model and upstream status.</p></div></div><div className="table-scroll"><table><thead><tr><th>FAILED AT</th><th>APP / OPERATION</th><th>MODEL</th><th>UPSTREAM HTTP</th><th>FAILURES</th></tr></thead><tbody>{chainFailures.map((failure, index) => <tr key={index}><td><FailureLocation context={failure.context} /></td><td><AppAttribution row={failure} context={failure.context} /><span className="diagnostic-sub">{failure.route || (legacySchema ? 'caption.generate' : 'Not recorded')}</span></td><td><code>{failure.model || 'Not recorded'}</code>{failure.context?.provider && <span className="diagnostic-sub">{failure.context.provider}</span>}</td><td>{failure.providerStatus ?? 'Not recorded'}</td><td>{operationCount(failure.failures)}</td></tr>)}</tbody></table>{!chainFailures.length && <p className="operations-empty">No {legacySchema ? 'caption-generation' : 'AI-operation'} failures recorded in this window.</p>}</div></article>
    </> : !metrics.error && <p className="operations-empty" role="status">{metrics.loading ? 'Loading operations metrics…' : 'Metrics have not loaded yet.'}</p>}
    <article className="panel table-panel operations-panel request-log-panel"><div className="table-heading"><div><span className="eyebrow">REQUEST HISTORY</span><h2>Recorded requests</h2><p>Each row is an instrumented operation. Times below use New York time.</p></div></div>
      <div className="operations-request-controls">
        <label>HTTP status<select value={filters.statusClass} onChange={event => onFilterChange('statusClass', event.target.value)}><option value="all">All statuses</option><option value="2xx">2xx</option><option value="3xx">3xx</option><option value="4xx">4xx</option><option value="5xx">5xx</option><option value="unknown">Unknown / historical</option></select></label>
        <label>Request method<select value={filters.method} onChange={event => onFilterChange('method', event.target.value)}><option value="all">All methods</option><option value="SERVER_ACTION">Server action</option><option value="GET">GET</option><option value="POST">POST</option><option value="PUT">PUT</option><option value="PATCH">PATCH</option><option value="DELETE">DELETE</option></select></label>
        <label>Operation<select value={filters.route} onChange={event => onFilterChange('route', event.target.value)}><option value="all">All operations</option>{operationNames.map(route => <option key={route} value={route}>{route}</option>)}</select></label>
        <label>Sort by<select value={`${filters.sortBy}:${filters.sortDirection}`} onChange={event => onSortChange(event.target.value)}><option value="created_at:desc">Newest first</option><option value="created_at:asc">Oldest first</option><option value="http_status:asc">HTTP status: low to high</option><option value="http_status:desc">HTTP status: high to low</option><option value="method:asc">Method: A–Z</option><option value="method:desc">Method: Z–A</option><option value="route:asc">Operation: A–Z</option><option value="route:desc">Operation: Z–A</option></select></label>
      </div>
      <div className="request-list-meta" role="status">{history.loading ? 'Loading requests…' : history.error ? history.data ? 'Request refresh failed; showing the last successful page.' : 'Request history unavailable.' : total === null ? 'Requests have not loaded yet.' : `Showing ${requests.length ? actualOffset + 1 : 0}–${requests.length ? Math.min(actualOffset + requests.length, total) : 0} of ${total} requests`}</div>
      {history.error && <p className="operations-empty" role="alert">{history.error}</p>}
      <div className="table-scroll"><table className="request-history-table"><thead><tr><th>TIME</th><th>HTTP STATUS</th><th>OPERATION RESULT</th><th>APP / ACTIVITY</th><th>METHOD</th><th>OPERATION</th><th>FAILED AT</th><th>MODEL</th><th>TOTAL DURATION</th><th>ERROR / UPSTREAM HTTP</th></tr></thead><tbody>
        {requests.map((request, index) => <tr key={request.id || index}><td>{request.createdAt ? recordedTime(request.createdAt, true) : 'Not recorded'}</td><td>{httpStatus(request.httpStatus)}</td><td>{requestOutcome(request.success)}</td><td><AppAttribution row={request} context={request.chainContext} /><span className="diagnostic-sub"><ActivityAttribution row={request} /></span></td><td>{request.method || 'Not recorded'}</td><td><code>{request.route}</code></td><td>{request.success === false && (request.chainContext || request.route === 'caption.generate') ? <FailureLocation context={request.chainContext} /> : '—'}</td><td><code>{request.model || 'Not recorded'}</code>{request.chainContext?.provider && <span className="diagnostic-sub">{request.chainContext.provider}</span>}</td><td>{operationLatency(request.durationMs)}</td><td>{request.errorCategory || '—'}{request.providerStatus && <span className="diagnostic-sub">Upstream HTTP {request.providerStatus}</span>}</td></tr>)}
        {!history.loading && !history.error && history.data && requests.length === 0 && <tr><td colSpan={10} className="request-history-empty">No recorded requests match these filters.</td></tr>}
      </tbody></table></div>
      <div className="request-pagination"><span>{total === null ? 'Total unavailable' : `${operationCount(total)} matching requests`}</span><div><button type="button" className="button button-secondary" disabled={history.loading || actualOffset === 0} onClick={() => onPageChange(Math.max(0, actualOffset - pageSize))}>Previous</button><button type="button" className="button button-secondary" disabled={history.loading || total === null || actualOffset + requests.length >= total || requests.length === 0} onClick={() => onPageChange(actualOffset + pageSize)}>Next</button></div></div>
    </article>
    <div className="operations-coverage"><strong>What these metrics cover</strong><p>Only recorded authenticated operations are measured. Requests that were never logged and clipped timings cannot be reconstructed. {legacySchema ? 'The legacy reader limits model summaries to caption.generate.' : 'Route totals and request history include recorded background, AI and app operations.'} Token usage, provider billing, individual model calls and public page traffic are not supplied by this telemetry contract.</p>
      {coverage?.firstEventAt && <p>Recorded range in this window: {recordedTime(coverage.firstEventAt, true)} – {recordedTime(coverage.lastEventAt, true)}, New York time.</p>}
      {Number(coverage?.legacyDurationSamples) > 0 && <p>{operationCount(coverage.legacyDurationSamples)} older duration samples may be capped at 120,000 ms. Historical tail latencies can be understated.</p>}
      <p>HTTP status and operation outcome are separate: a server action may return HTTP 200 while the operation fails. Upstream HTTP can refer to Prompt Studio or the model provider. Missing historical status, model, duration or failure details remain unrecorded. No request bodies, prompts, captions, images, auth tokens or user identifiers are collected.</p></div>
    <footer className="page-foot"><span>HUMOR PROJECT <span>✳</span> 2026</span><span>OPERATIONS · METRICS + REQUEST HISTORY</span></footer>
  </>;
}

export default function OperationsPanel({ api }: { api: Api }) {
  const [selectedWindow, setSelectedWindow] = useState('24h');
  const [filters, setFilters] = useState<Filters>(initialFilters);
  const [offset, setOffset] = useState(0);
  const [metrics, setMetrics] = useState<OperationsResourceState<Row>>(emptyOperationsResource);
  const [history, setHistory] = useState<OperationsResourceState<Row>>(emptyOperationsResource);
  const apiRef = useRef(api);
  apiRef.current = api;
  const metricPath = `/api/operations?${new URLSearchParams({ window: selectedWindow })}`;
  const historyPath = `/api/operations/requests?${new URLSearchParams({ window: selectedWindow, ...filters, offset: String(offset) })}`;
  const paths = useRef({ metricPath, historyPath });
  paths.current = { metricPath, historyPath };
  const resources = useRef<{ metrics: Resource; history: Resource } | null>(null);
  const refreshRef = useRef<(target?: 'metrics' | 'history', force?: boolean) => void>(() => {});
  useEffect(() => {
    const current = { metrics: createOperationsResource<Row>(setMetrics), history: createOperationsResource<Row>(setHistory) };
    resources.current = current;
    const refresh = (target?: 'metrics' | 'history', force = false) => {
      if (document.visibilityState !== 'visible') return;
      const load = async (path: string, signal: AbortSignal, kind: 'metrics' | 'history') => {
        const data = await apiRef.current(path, { signal, cache: 'no-store' });
        if (!data || typeof data !== 'object' || Array.isArray(data) || (kind === 'metrics' ? !data.totals || typeof data.totals !== 'object' || Array.isArray(data.totals) : !Array.isArray(data.requests))) throw new Error(`The ${kind === 'metrics' ? 'metrics' : 'request history'} response was incomplete. Please refresh again.`);
        return data;
      };
      if (!target || target === 'metrics') void current.metrics.refresh(paths.current.metricPath, signal => load(paths.current.metricPath, signal, 'metrics'), force);
      if (!target || target === 'history') void current.history.refresh(paths.current.historyPath, signal => load(paths.current.historyPath, signal, 'history'), force);
    };
    refreshRef.current = refresh;
    const stop = observeOperationsVisibility(document, refresh, (callback, milliseconds) => { const interval = window.setInterval(callback, milliseconds); return () => window.clearInterval(interval); });
    return () => { stop(); current.metrics.dispose(); current.history.dispose(); if (resources.current === current) resources.current = null; };
  }, []);
  useEffect(() => refreshRef.current('metrics'), [metricPath]);
  useEffect(() => refreshRef.current('history'), [historyPath]);
  const activeMetrics = metrics.key === metricPath ? metrics : emptyOperationsResource<Row>();
  const activeHistory = history.key === historyPath ? history : emptyOperationsResource<Row>();
  return <OperationsReport metrics={activeMetrics} history={activeHistory} window={selectedWindow} filters={filters} offset={offset}
    onWindowChange={value => { setSelectedWindow(value); setOffset(0); }}
    onFilterChange={(field, value) => { setFilters(previous => ({ ...previous, [field]: value })); setOffset(0); }}
    onSortChange={value => { const [sortBy, sortDirection] = value.split(':'); setFilters(previous => ({ ...previous, sortBy, sortDirection })); setOffset(0); }}
    onPageChange={setOffset} onRefresh={() => refreshRef.current(undefined, true)} />;
}
