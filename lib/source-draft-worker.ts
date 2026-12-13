import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { noteAdminTelemetry, noteAdminTelemetryError, trackAdminRequest } from './admin-telemetry';
import { HttpError } from './server';
import { ProviderError } from './ai-provider';
import { ChainFailure } from './chain-diagnostics';
import { callPromptChainWithToken } from './prompt-chain-client';
import { readSourceJson } from './source-ingest-server';
import { generateSourceDraftConcepts } from './source-draft-generation';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const json = (body: unknown, status = 200) => Response.json(body, { status,
  headers: { 'Cache-Control': 'private, no-store', Vary: 'Authorization' } });
export type SourceDraftClaim = {
  id: string; token: string; source_snapshot: Record<string, unknown>; chain_id: string; chain_revision: number;
};
export type SourceDraftClaimArgs = { p_source_id: string | null; p_expected_revision: number | null; p_regenerate: boolean };
export type SourceDraftJobResult = { status: 'idle' } | { status: 'draft_ready'; draft_id: string };
export type SourceDraftWorkerDependencies = { generate: typeof generateSourceDraftConcepts };
type ClientOptions = { global: { headers: Record<string, string> }; auth: { persistSession: false; autoRefreshToken: false } };
export type SourceDraftWorkerResponseDependencies = SourceDraftWorkerDependencies & {
  makeClient: (url: string, key: string, options: ClientOptions) => SupabaseClient;
  call: typeof callPromptChainWithToken;
};
const defaults: SourceDraftWorkerResponseDependencies = {
  generate: generateSourceDraftConcepts,
  makeClient: (url, key, options) => createClient(url, key, options),
  call: callPromptChainWithToken,
};

function databaseError(code?: string): never {
  if (code === '42501') throw new HttpError(403, 'Source draft generation requires Admin access.');
  if (['PGRST202', '42883', '42P01'].includes(code ?? '')) throw new HttpError(503, 'Automatic source drafts are not configured yet.');
  if (['40001', '55P03', '22023', '23514', '23505'].includes(code ?? '')) throw new HttpError(409, 'This source draft changed or its generation lease expired. Refresh before trying again.');
  if (code === 'P0002') throw new HttpError(404, 'This source or draft is no longer available.');
  throw new HttpError(503, 'The source draft queue could not complete this action.');
}

function claim(value: unknown): SourceDraftClaim {
  const item = value as Partial<SourceDraftClaim> | null;
  if (!item || typeof item !== 'object' || Array.isArray(item)
    || typeof item.id !== 'string' || !uuid.test(item.id) || typeof item.token !== 'string' || !uuid.test(item.token)
    || typeof item.chain_id !== 'string' || !uuid.test(item.chain_id)
    || !Number.isInteger(item.chain_revision) || Number(item.chain_revision) < 1 || Number(item.chain_revision) > 2147483647
    || !item.source_snapshot || typeof item.source_snapshot !== 'object' || Array.isArray(item.source_snapshot)
    || (item.source_snapshot.kind !== 'article' && item.source_snapshot.kind !== 'event')) {
    throw new HttpError(502, 'The source draft claim could not be verified.');
  }
  return item as SourceDraftClaim;
}

function safeFailure(error: unknown): { status: number; message: string } {
  if (error instanceof ChainFailure) return { status: error.httpStatus, message: error.message.slice(0, 500) };
  if (error instanceof HttpError || error instanceof ProviderError) return { status: error.status ?? 503, message: error.message.slice(0, 500) };
  return { status: 500, message: 'Could not generate this source draft. Saved progress is retained; inspect the Admin server logs before retrying.' };
}

// Both the authenticated worker and the browser's explicit generate action use
// the same durable claim/finish path. All concurrency and retry decisions belong
// to the database; an idle result does not invoke Studio.
export async function runSourceDraftJob(client: SupabaseClient, userId: string, args: SourceDraftClaimArgs,
  dependencies: Partial<SourceDraftWorkerDependencies> = {}): Promise<SourceDraftJobResult> {
  const deps = { ...defaults, ...dependencies };
  const claimed = await client.rpc('admin_claim_source_concept_draft', args);
  if (claimed.error) databaseError(claimed.error.code);
  if (claimed.data === null) return { status: 'idle' };
  const job = claim(claimed.data);
  noteAdminTelemetry({ route: `source.${job.source_snapshot.kind}.generate` });
  try {
    const result = await deps.generate(client, userId, job);
    noteAdminTelemetry({model: result.model});
    const finished = await client.rpc('admin_finish_source_concept_draft', {
      p_job_id: job.id, p_token: job.token, p_options: result.options,
      p_recommended_image_id: result.recommended_image_id, p_model: result.model,
    });
    if (finished.error) databaseError(finished.error.code);
    if (typeof finished.data !== 'string' || !uuid.test(finished.data)) throw new HttpError(502, 'The source draft save could not be verified.');
    return { status: 'draft_ready', draft_id: finished.data };
  } catch (error) {
    // Never replace a useful execution error with a failed cleanup. The lease
    // token stops a late worker from marking a newer attempt as failed.
    try { await client.rpc('admin_fail_source_concept_draft', {
      p_job_id: job.id, p_token: job.token, p_error: safeFailure(error).message,
    }); } catch { /* Preserve the original failure. */ }
    throw error;
  }
}

export async function sourceDraftWorkerResponse(request: Request,
  dependencies: Partial<SourceDraftWorkerResponseDependencies> = {}): Promise<Response> {
  if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);
  const startedAt = performance.now();
  const token = request.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_.-]{1,8192})$/)?.[1];
  if (!token) return json({ error: 'An authenticated Admin account is required.' }, 401);
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return json({ error: 'Automatic source drafts are not configured yet.' }, 503);
  const deps = { ...defaults, ...dependencies };
  try {
    const client = deps.makeClient(url, key, { global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false } });
    const { data: identity, error: authError } = await client.auth.getUser(token);
    if (authError || !identity.user) return json({ error: 'Sign in again before generating source drafts.' }, 401);
    const access = await client.rpc('is_admin');
    if (access.error) return json({ error: 'Could not verify Admin access.' }, 503);
    if (access.data !== true) return json({ error: 'Source draft generation requires Admin access.' }, 403);
    return await trackAdminRequest(client, {route: 'source.draft.poll', method: request.method, activity: 'job', startedAt}, async () => {
      try {
    try {
      const body = await readSourceJson(request, 1024);
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) throw new Error();
    } catch { return json({ error: 'Send an empty JSON object.' }, 400); }
    const result = await runSourceDraftJob(client, identity.user.id,
      { p_source_id: null, p_expected_revision: null, p_regenerate: false }, {
        generate: (c, userId, job) => deps.generate(c, userId, job, {
          call: (_client, path, body) => deps.call(token, path, body),
        }),
      });
    return json({ version: 1, ...result });
      } catch (error) {
        noteAdminTelemetryError(error);
        const failure = safeFailure(error);
        return json({ error: failure.message }, failure.status === 401 ? 503 : failure.status);
      }
    });
  } catch (error) {
    const failure = safeFailure(error);
    // Only the identity check above may return401. Once a claim was possible,
    // a downstream authentication failure must not trigger runner replays.
    return json({ error: failure.message }, failure.status === 401 ? 503 : failure.status);
  }
}
