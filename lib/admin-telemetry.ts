import { AsyncLocalStorage } from 'node:async_hooks';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ChainFailureContext } from './chain-diagnostics';
import { writeTelemetry } from './telemetry-writer';

type Activity = 'request' | 'job' | 'ai';
type Details = { route?: string; activity?: Activity; success?: boolean; model?: string; providerStatus?: number; errorCategory?: string; chainContext?: ChainFailureContext };
type Scope = Details & { route: string; activity: Activity };
const contexts = new AsyncLocalStorage<Scope>();

/** Metadata only: no URL parameters, IDs, request bodies or provider messages. */
export function noteAdminTelemetry(details: Details) {
  const scope = contexts.getStore();
  if (scope) Object.assign(scope, Object.fromEntries(Object.entries(details).filter(([, value]) => value !== undefined)));
}

export function noteAdminTelemetryError(error: unknown) {
  if (!error || typeof error !== 'object') return;
  const value = error as { model?: string; status?: number; context?: ChainFailureContext; errorCategory?: string };
  noteAdminTelemetry({ success: false, model: value.model, providerStatus: value.context ? value.status : undefined,
    errorCategory: value.errorCategory, chainContext: value.context ? { ...value.context, surface: 'admin_panel' } : undefined });
}

export function adminOperationName(path: string, method: string): string {
  const action = ({ GET: 'read', POST: 'create', PUT: 'update', PATCH: 'update', DELETE: 'delete', HEAD: 'head', OPTIONS: 'options' } as Record<string, string>)[method] ?? 'other';
  if (path === '/api/captions') return 'caption.generate';
  if (path === '/api/media' && method === 'POST') return 'caption.publish';
  const job = path.match(/^\/api\/source-memes\/jobs\/[a-f0-9-]{36}\/(draft|publish|metadata|choices)$/i);
  if (job) return `source.draft.${job[1].toLowerCase()}`;
  const source = path.match(/^\/api\/source-memes\/[a-f0-9-]{36}\/(generate|suggestions|skip|restore|delete|publish|classify|captions|expand-captions)$/i);
  if (source) return `source.${source[1].toLowerCase()}`;
  const known = ['community-insights', 'comments', 'reports', 'source-memes', 'saved-images', 'images', 'keywords', 'keyword-memes', 'signup-domains', 'whitelisted-emails', 'signup-domain-policy', 'prompt-responses', 'caption-images', 'models', 'session', 'prompt-chains', 'dashboard', 'logout', 'media'];
  const resource = path.split('/')[2];
  return known.includes(resource) ? `admin.${resource}.${action}` : 'admin.unknown';
}

export async function writeAdminTelemetry(client: Pick<SupabaseClient, 'rpc'>, event: Scope & { method: string; httpStatus: number; durationMs: number }, timeoutMs = 1200): Promise<void> {
  await writeTelemetry(client, { ...event, method: event.method as 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'SERVER_ACTION',
    surface: 'admin_panel', success: event.success ?? (event.httpStatus >= 200 && event.httpStatus < 400),
    errorCategory: event.errorCategory ?? (event.httpStatus >= 400 ? `http_${event.httpStatus}` : event.success === false ? 'operation_failed' : undefined),
    chainContext: event.chainContext ? { ...event.chainContext, surface: 'admin_panel' } : null }, timeoutMs);
}

export async function trackAdminRequest(client: Pick<SupabaseClient, 'rpc'>, event: { route: string; method: string; activity?: Activity; startedAt?: number }, operation: () => Promise<Response>): Promise<Response> {
  if (contexts.getStore()) {
    noteAdminTelemetry({ route: event.route, activity: event.activity });
    return operation();
  }
  const startedAt = event.startedAt ?? performance.now();
  return contexts.run({ route: event.route, activity: event.activity ?? 'request' }, async () => {
    let status = 500;
    try { const response = await operation(); status = response.status; return response; }
    catch (error) {
      const failure = error as { httpStatus?: number; status?: number } | null;
      const candidate = failure?.httpStatus ?? failure?.status;
      if (Number.isInteger(candidate) && candidate! >= 100 && candidate! <= 599) status = candidate!;
      noteAdminTelemetryError(error); throw error;
    }
    finally { const scope = contexts.getStore()!; await writeAdminTelemetry(client, { ...scope, method: event.method, httpStatus: status, durationMs: performance.now() - startedAt }); }
  });
}
