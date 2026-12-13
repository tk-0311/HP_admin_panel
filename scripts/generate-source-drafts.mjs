#!/usr/bin/env node
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ENV_NAMES = ['SOURCE_DRAFT_JOB_URL', 'SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY', 'SOURCE_DRAFT_ADMIN_EMAIL', 'SOURCE_DRAFT_ADMIN_PASSWORD'];
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const MAX_REQUESTS = 1000;
const MAX_RUNTIME_MS = 50 * 60 * 1000;
export const SOURCE_DRAFT_GENERATION_DELAY_MS = 2 * 60 * 1000;
const pauseFor = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export class SourceDraftRunnerError extends Error {}

function configuredUrl(value, name, pathname) {
  try {
    const url = new URL(value);
    if (url.username || url.password || url.search || url.hash || url.pathname.replace(/\/$/, '') !== pathname
      || !(url.protocol === 'https:' || url.protocol === 'http:' && LOOPBACK.has(url.hostname))) throw new Error();
    url.pathname = pathname || '/';
    return url.href.replace(/\/$/, pathname ? '/' : '');
  } catch { throw new SourceDraftRunnerError(`Configure ${name} with the required HTTPS URL; HTTP is allowed only for localhost.`); }
}

function publicKey(value) {
  if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(value)) return value;
  try {
    const parts = value.split('.');
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    if (parts.length === 3 && claims.role === 'anon') return value;
  } catch { /* Never include submitted keys in errors. */ }
  throw new SourceDraftRunnerError('SUPABASE_PUBLISHABLE_KEY must be a publishable or legacy anon key. Privileged keys are not supported.');
}

export function loadConfig(env = process.env) {
  const missing = ENV_NAMES.filter(name => typeof env[name] !== 'string' || !env[name].trim());
  if (missing.length) throw new SourceDraftRunnerError(`Missing source-draft job configuration: ${missing.join(', ')}.`);
  return Object.freeze({
    endpoint: configuredUrl(env.SOURCE_DRAFT_JOB_URL.trim(), 'SOURCE_DRAFT_JOB_URL', '/api/source-drafts/job'),
    supabaseUrl: configuredUrl(env.SUPABASE_URL.trim(), 'SUPABASE_URL', ''),
    key: publicKey(env.SUPABASE_PUBLISHABLE_KEY.trim()),
    email: env.SOURCE_DRAFT_ADMIN_EMAIL.trim(), password: env.SOURCE_DRAFT_ADMIN_PASSWORD,
  });
}

async function request(transport, url, init, timeout, label) {
  try { return await transport(url, { ...init, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(timeout) }); }
  catch { throw new SourceDraftRunnerError(`${label} could not be reached or timed out. This request was not retried automatically.`); }
}

async function jsonBody(response, label) {
  try {
    const raw = await response.text();
    if (raw.length > 65536) throw new Error();
    const body = JSON.parse(raw);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body;
  } catch { throw new SourceDraftRunnerError(`${label} returned an invalid response.`); }
}

async function signIn(config, transport, now) {
  const response = await request(transport, `${config.supabaseUrl}/auth/v1/token?grant_type=password`, {
    method: 'POST', headers: { apikey: config.key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: config.email, password: config.password }),
  }, 30000, 'Admin account sign-in');
  if (!response.ok) throw new SourceDraftRunnerError(`Admin account sign-in returned HTTP ${response.status}. Check password sign-in and the configured account.`);
  const body = await jsonBody(response, 'Admin account sign-in');
  if (typeof body.access_token !== 'string' || !/^[A-Za-z0-9_.-]{1,8192}$/.test(body.access_token)) throw new SourceDraftRunnerError('Admin account sign-in returned an invalid session.');
  const lifetime = Number.isFinite(body.expires_in) && body.expires_in > 0 ? Math.min(body.expires_in, 3600) : 3600;
  return { token: body.access_token, expiresAt: now() + lifetime * 1000 };
}

function resultStatus(body) {
  if (body.version !== 1 || !['idle', 'draft_ready'].includes(body.status)
    || Object.keys(body).some(key => !['version', 'status', 'draft_id'].includes(key))
    || body.status === 'idle' && body.draft_id !== undefined
    || body.status === 'draft_ready' && (typeof body.draft_id !== 'string' || !uuid.test(body.draft_id))) {
    throw new SourceDraftRunnerError('Admin source-draft job returned invalid progress.');
  }
  return body.status;
}

// A run drains all currently eligible work. The request/runtime bounds only
// yield execution to the next scheduled run; they are not daily draft limits.
export async function runSourceDrafts({ env = process.env, transport = fetch, now = Date.now, log = console.log, pause = pauseFor } = {}) {
  const config = loadConfig(env), startedAt = now();
  let session = await signIn(config, transport, now);
  const total = { drafts: 0, requests: 0, idle: false, yielded: false };
  for (let count = 0; count < MAX_REQUESTS; count += 1) {
    if (now() - startedAt >= MAX_RUNTIME_MS) break;
    if (count > 0) {
      // Space completed automatic generations; never hold an HTTP request open
      // just to pause, or wait after an idle/error response or execution yield.
      await pause(SOURCE_DRAFT_GENERATION_DELAY_MS);
      if (now() - startedAt >= MAX_RUNTIME_MS) break;
    }
    // A source chain can run for several minutes, so refresh before starting
    // another job with less than five minutes of JWT lifetime left.
    if (session.expiresAt <= now() + 5 * 60 * 1000) session = await signIn(config, transport, now);
    const send = () => request(transport, config.endpoint, {
      method: 'POST', headers: { Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/json' }, body: '{}',
    }, 280000, 'Admin source-draft job');
    let response = await send();
    // HTTP401 means identity verification rejected the request before claiming
    // work. Reauthenticate once; other errors and unknown outcomes are final.
    if (response.status === 401) { session = await signIn(config, transport, now); response = await send(); }
    if (!response.ok) {
      const detail = response.status === 403 ? 'The configured account must be an Admin.'
        : response.status === 503 ? 'Confirm the worker, database setup and Prompt Studio endpoint are deployed.'
        : 'Saved progress is retained. Inspect the Admin server logs before retrying.';
      throw new SourceDraftRunnerError(`Admin source-draft job returned HTTP ${response.status}. ${detail}`);
    }
    const status = resultStatus(await jsonBody(response, 'Admin source-draft job'));
    total.requests += 1;
    if (status === 'idle') { total.idle = true; break; }
    total.drafts += 1;
    log(`Source drafts: ${total.drafts} saved for review.`);
  }
  total.yielded = !total.idle;
  log(total.idle ? 'No eligible source draft work remains, or automatic drafting is disabled.'
    : 'This run reached its execution bound. The next scheduled run will continue eligible work.');
  return total;
}

export async function watchSourceDrafts({ pause = pauseFor, ...options } = {}) {
  for (;;) {
    await runSourceDrafts({ ...options, pause });
    await pause(5 * 60 * 1000);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const main = async () => {
    const args = process.argv.slice(2);
    if (args.length > 1 || args.some(arg => arg !== '--watch')) throw new SourceDraftRunnerError('Use generate-source-drafts.mjs with no arguments or --watch.');
    if (args.includes('--watch')) await watchSourceDrafts();
    else await runSourceDrafts();
  };
  main().catch(error => {
    console.error(error instanceof SourceDraftRunnerError ? error.message : 'Source-draft generation failed. Inspect the Admin server logs.');
    process.exitCode = 1;
  });
}
