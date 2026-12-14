type Row = Record<string, any>;
type Surface = 'admin_panel' | 'humor_project' | 'prompt_studio';
type Activity = 'request' | 'job' | 'ai';
type Rule = { surface?: Surface; activity?: Activity; activityHint?: string };
type OperationAttribution = {
  surfaceSource: 'recorded' | 'context' | 'operation' | 'unknown';
  activitySource: 'recorded' | 'operation' | 'unknown';
  surfaceReason: string;
  activityReason: string;
};
const object = (value: unknown): Row => value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
const text = (value: unknown) => typeof value === 'string' && value.trim() && value.length <= 100 ? value : null;
const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
const methods = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const personalActions = new Set(['vote.submit', 'comments.list', 'comments.create', 'comments.like', 'reports.create', 'feed.load', 'profile.save']);
const adminResources = new Set(['community-insights', 'comments', 'reports', 'source-memes', 'saved-images', 'images', 'keywords', 'keyword-memes', 'signup-domains', 'whitelisted-emails', 'signup-domain-policy', 'prompt-responses', 'caption-images', 'models', 'session', 'prompt-chains', 'dashboard', 'logout', 'media']);
const studioRequests: Record<string, string[]> = {
  'studio.assignments': ['GET', 'POST'], 'studio.chain': ['DELETE'], 'studio.chains': ['GET', 'POST'],
  'studio.draft': ['GET', 'PUT', 'DELETE'], 'studio.drafts': ['POST'], 'studio.media': ['GET'],
  'studio.media.publish': ['POST'], 'studio.models': ['GET'], 'studio.response': ['GET'], 'studio.responses': ['GET'],
  'studio.run': ['GET', 'PUT', 'DELETE'], 'studio.runs': ['GET', 'POST'], 'studio.saved-images': ['GET'],
  'studio.service.catalog': ['POST'],
};
const studioAi = new Set(['studio.media.generate', 'studio.runs.advance', 'studio.service.captions', 'studio.service.image-description',
  'studio.service.meme-keywords', 'studio.service.source-captions', 'studio.service.source-concepts', 'studio.service.source-suggestions']);

/** Exact emitting operations/methods only; arbitrary prefixes and model names are not evidence. */
function ruleFor(route: unknown, method: unknown, aggregate = false): Rule | null {
  if (typeof route !== 'string') return null;
  if (aggregate && method === undefined) {
    if (route === 'caption.generate' || route === 'caption.publish') return { activity: route === 'caption.generate' ? 'ai' : 'request' };
    if (personalActions.has(route)) return ruleFor(route, 'SERVER_ACTION');
    if (route === 'source.draft.draft') return ruleFor(route, 'PUT');
    if (route === 'images.saved') return ruleFor(route, 'GET');
    if (studioRequests[route]) return ruleFor(route, studioRequests[route][0]);
    if (studioAi.has(route) || route.startsWith('source.') || route.startsWith('image.description.')) return ruleFor(route, 'POST');
  }
  if (typeof method !== 'string') return null;
  if (route === 'caption.generate' || route === 'caption.publish') {
    const surface = method === 'POST' ? 'admin_panel' : method === 'SERVER_ACTION' ? 'humor_project' : null;
    return surface ? { surface, activity: route === 'caption.generate' ? 'ai' : 'request' } : null;
  }
  if (personalActions.has(route) && method === 'SERVER_ACTION' || route === 'images.saved' && method === 'GET') return { surface: 'humor_project', activity: 'request' };
  const admin = route.match(/^admin\.([a-z-]+)\.(read|create|update|delete)$/);
  const action = ({ GET: 'read', POST: 'create', PUT: 'update', PATCH: 'update', DELETE: 'delete' } as Row)[method];
  if (admin && adminResources.has(admin[1]) && admin[2] === action || route === 'admin.unknown' && methods.has(method)) return { surface: 'admin_panel', activity: 'request' };
  if (studioRequests[route]?.includes(method)) return { surface: 'prompt_studio', activity: 'request' };
  if (studioAi.has(route) && method === 'POST') return { surface: 'prompt_studio', activity: 'ai' };
  if (method !== 'POST') {
    if (route === 'source.draft.draft' && method === 'PUT') return { surface: 'admin_panel', activity: 'request' };
    return null;
  }
  if (['source.draft.poll', 'source.draft.run', 'image.description.poll', 'image.description.run', 'image.description.generate', 'image.description.cached'].includes(route)) return { surface: 'admin_panel', activity: 'job' };
  if (['source.article.generate', 'source.event.generate'].includes(route)) return { surface: 'admin_panel', activityHint: 'AI generation (trigger not recorded)' };
  if (['source.generate', 'source.suggestions', 'source.draft.metadata', 'source.draft.choices'].includes(route)) return { surface: 'admin_panel', activity: 'ai' };
  if (['source.ingest', 'source.skip', 'source.restore', 'source.delete', 'source.publish', 'source.draft.publish'].includes(route)) return { surface: 'admin_panel', activity: 'request' };
  return null;
}

/** Read-only attribution. Never rewrites an event or invents missing timing/outcome data. */
function resolveOperation(value: unknown, options: { legacyModelAggregate?: boolean; aggregate?: boolean } = {}): Row {
  const row = object(value);
  const context = object(row.chainContext ?? row.context ?? row.chain_context);
  const recordedSurface = text(row.surface), recordedActivity = text(row.activity);
  const contextSurface = ['admin_panel', 'humor_project', 'prompt_studio'].includes(context.surface) ? context.surface : null;
  const rule = ruleFor(row.route, row.method, options.aggregate);
  // A conflicting operation and stored context cannot identify a missing field reliably.
  const conflict = !!(contextSurface && rule?.surface && contextSurface !== rule.surface);
  const surface = recordedSurface ?? (conflict ? null : contextSurface ?? rule?.surface ?? null);
  const activity = recordedActivity ?? (conflict ? null : rule?.activity ?? null);
  const attribution: OperationAttribution = {
    surfaceSource: recordedSurface ? 'recorded' : conflict ? 'unknown' : contextSurface ? 'context' : rule?.surface ? 'operation' : 'unknown',
    activitySource: recordedActivity ? 'recorded' : !conflict && rule?.activity ? 'operation' : 'unknown',
    surfaceReason: recordedSurface ? 'Saved app attribution.' : conflict ? 'Stored context and operation identify different apps.' : contextSurface ? 'Identified from the saved chain diagnostic context.' : rule?.surface ? `Identified from ${row.route}${row.method ? ` with method ${row.method}` : ''}.` : 'No unambiguous app evidence is stored.',
    activityReason: recordedActivity ? 'Saved activity attribution.' : conflict ? 'Conflicting app evidence prevents a reliable activity assignment.' : rule?.activity ? `Identified from the emitting ${row.route} operation.` : rule?.activityHint ? 'The same operation is used by manual AI generation and background jobs; the trigger was not stored.' : 'No unambiguous activity evidence is stored.',
  };
  if (options.legacyModelAggregate && !recordedSurface && !contextSurface && !rule?.surface) {
    // The legacy model query combined all caption callers and discarded method/app.
    return { ...row, surface, activity: recordedActivity ?? 'ai', surfaceHint: 'Combined apps',
      attribution: { ...attribution, activitySource: recordedActivity ? 'recorded' : 'operation', activityReason: 'The legacy model aggregate contains caption generation operations only.' } };
  }
  return { ...row, surface, activity, attribution,
    ...(!activity && !conflict && rule?.activityHint ? { activityHint: rule.activityHint } : {}) };
}

// Reporting metadata stays local to classification; public data contains the labels only.
function withoutMarkers<T>(value: T): T {
  if (Array.isArray(value)) return value.map(item => withoutMarkers(item)) as T;
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !['derived', 'attribution', 'attributionSummary'].includes(key))
    .map(([key, item]) => [key, withoutMarkers(item)])) as T;
  return value;
}

export function attributeOperation(value: unknown, options: { legacyModelAggregate?: boolean; aggregate?: boolean } = {}): Row {
  return withoutMarkers(resolveOperation(value, options));
}

function dimensionGroups(routes: Row[], dimension: 'surface' | 'activity', existing: unknown): Row[] {
  const groups = new Map<string, Row>();
  for (const row of routes) {
    const hint = dimension === 'activity' ? text(row.activityHint) : null;
    const key = JSON.stringify([row[dimension], hint]);
    const group = groups.get(key) ?? { [dimension]: row[dimension], ...(hint ? { activityHint: hint } : {}), requests: 0, successes: 0, failures: 0, derived: false };
    group.requests += row.requests;
    group.failures += row.failures;
    group.successes += row.successes ?? row.requests - row.failures;
    const source = row.attribution[dimension === 'surface' ? 'surfaceSource' : 'activitySource'];
    group.derived ||= source === 'operation' || source === 'context';
    groups.set(key, group);
  }
  return [...groups.values()].map<Row>(group => {
    const stored = Array.isArray(existing) ? existing.find(item => item?.[dimension] === group[dimension] && !group.activityHint) : null;
    // Percentiles cannot be reconstructed by combining subgroup percentiles.
    const latency = !group.derived && stored?.requests === group.requests && stored.failures === group.failures ? stored : null;
    return { ...group, p50_ms: latency?.p50_ms ?? null, p95_ms: latency?.p95_ms ?? null, p99_ms: latency?.p99_ms ?? null };
  }).sort((left, right) => right.requests - left.requests);
}

export function attributeOperationsMetrics(value: unknown): Row {
  const data = object(value), totals = object(data.totals);
  const routes = Array.isArray(data.routes) ? data.routes.map(row => resolveOperation(row, { aggregate: true })) : [];
  const legacy = object(data.coverage).legacySchema !== false;
  const generations = Array.isArray(data.generations) ? data.generations.map(row => resolveOperation(row, { legacyModelAggregate: legacy, aggregate: true })) : [];
  const chainFailures = Array.isArray(data.chainFailures) ? data.chainFailures.map(row => resolveOperation(row, { aggregate: true })) : [];
  const validCounts = routes.every(row => count(row.requests) !== null && count(row.failures) !== null && row.failures <= row.requests);
  const complete = validCounts && count(totals.requests) !== null && routes.reduce((sum, row) => sum + row.requests, 0) === totals.requests;
  return withoutMarkers({ ...data, routes, generations, chainFailures,
    ...(complete ? { surfaces: dimensionGroups(routes, 'surface', data.surfaces), activities: dimensionGroups(routes, 'activity', data.activities) } : {}) });
}

export function attributeOperationsHistory(value: unknown): Row {
  const data = object(value);
  return withoutMarkers({ ...data, requests: Array.isArray(data.requests) ? data.requests.map(row => resolveOperation(row)) : data.requests });
}
