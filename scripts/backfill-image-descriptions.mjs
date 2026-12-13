#!/usr/bin/env node
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_REQUESTS = 100;
const ENV_NAMES = ['IMAGE_DESCRIPTION_JOB_URL', 'SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY', 'IMAGE_DESCRIPTION_ADMIN_EMAIL', 'IMAGE_DESCRIPTION_ADMIN_PASSWORD'];
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

export class BackfillError extends Error {}

function configuredUrl(value, name, pathname) {
  try {
    const url = new URL(value);
    if (url.username || url.password || url.search || url.hash || url.pathname.replace(/\/$/, '') !== pathname
      || !(url.protocol === 'https:' || url.protocol === 'http:' && LOOPBACK.has(url.hostname))) throw new Error();
    url.pathname = pathname || '/';
    return url.href.replace(/\/$/, pathname ? '/' : '');
  } catch { throw new BackfillError(`Configure ${name} with the required HTTPS URL; HTTP is allowed only for localhost.`); }
}

function publicKey(value) {
  if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(value)) return value;
  try {
    const parts = value.split('.');
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    if (parts.length === 3 && claims.role === 'anon') return value;
  } catch { /* The fixed error below never exposes a submitted key. */ }
  throw new BackfillError('SUPABASE_PUBLISHABLE_KEY must be a publishable or legacy anon key. Privileged keys are not supported.');
}

export function loadConfig(env = process.env) {
  const missing = ENV_NAMES.filter(name => typeof env[name] !== 'string' || !env[name].trim());
  if (missing.length) throw new BackfillError(`Missing image-description job configuration: ${missing.join(', ')}.`);
  return Object.freeze({
    endpoint: configuredUrl(env.IMAGE_DESCRIPTION_JOB_URL.trim(), 'IMAGE_DESCRIPTION_JOB_URL', '/api/image-descriptions/backfill'),
    supabaseUrl: configuredUrl(env.SUPABASE_URL.trim(), 'SUPABASE_URL', ''),
    key: publicKey(env.SUPABASE_PUBLISHABLE_KEY.trim()),
    email: env.IMAGE_DESCRIPTION_ADMIN_EMAIL.trim(),
    password: env.IMAGE_DESCRIPTION_ADMIN_PASSWORD,
  });
}

async function request(transport, url, init, timeout, label) {
  try { return await transport(url, { ...init, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(timeout) }); }
  catch { throw new BackfillError(`${label} could not be reached or timed out. This request was not retried automatically.`); }
}

async function jsonBody(response, label) {
  try {
    const raw = await response.text();
    if (raw.length > 65536) throw new Error();
    const result = JSON.parse(raw);
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error();
    return result;
  } catch { throw new BackfillError(`${label} returned an invalid response.`); }
}

async function signIn(config, transport, now) {
  const response = await request(transport, `${config.supabaseUrl}/auth/v1/token?grant_type=password`, {
    method: 'POST', headers: { apikey: config.key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: config.email, password: config.password }),
  }, 30000, 'Admin account sign-in');
  if (!response.ok) throw new BackfillError(`Admin account sign-in returned HTTP ${response.status}. Check password sign-in and the configured account.`);
  const data = await jsonBody(response, 'Admin account sign-in');
  if (typeof data.access_token !== 'string' || !/^[A-Za-z0-9_.-]{1,8192}$/.test(data.access_token)) throw new BackfillError('Admin account sign-in returned an invalid session.');
  const lifetime = Number.isFinite(data.expires_in) && data.expires_in > 0 ? Math.min(data.expires_in, 3600) : 3600;
  return { token: data.access_token, expiresAt: now() + lifetime * 1000 };
}

function resultCounts(body) {
  if (body.version !== 1 || typeof body.done !== 'boolean'
    || !['processed', 'failed', 'cached'].every(key => body[key] === 0 || body[key] === 1)
    || body.processed + body.failed + body.cached > 1
    || !body.done && body.processed + body.failed + body.cached !== 1) {
    throw new BackfillError('Admin image-description job returned invalid progress.');
  }
  return body;
}

export async function runBackfill({ env = process.env, transport = fetch, now = Date.now, log = console.log } = {}) {
  const config = loadConfig(env);
  let session = await signIn(config, transport, now);
  const total = { processed: 0, failed: 0, cached: 0, requests: 0, done: false };
  for (let count = 0; count < MAX_REQUESTS; count += 1) {
    if (session.expiresAt <= now() + 60000) session = await signIn(config, transport, now);
    const send = () => request(transport, config.endpoint, {
      method: 'POST', headers: { Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/json' }, body: '{}',
    }, 280000, 'Admin image-description job');
    let response = await send();
    // A rejected session has not started a description. Reauthenticate once;
    // ambiguous network failures and other responses are never retried here.
    if (response.status === 401) { session = await signIn(config, transport, now); response = await send(); }
    if (!response.ok) {
      const detail = response.status === 403 ? 'The configured account must be an Admin.'
        : response.status === 503 ? 'Confirm the job endpoint, database migration, and Gemini credentials are deployed.'
        : 'Inspect the Admin server logs before rerunning; progress is retained by the database.';
      throw new BackfillError(`Admin image-description job returned HTTP ${response.status}. ${detail}`);
    }
    const batch = resultCounts(await jsonBody(response, 'Admin image-description job'));
    total.requests += 1;
    for (const key of ['processed', 'failed', 'cached']) total[key] += batch[key];
    total.done = batch.done;
    log(`Image descriptions: ${total.processed} saved, ${total.cached} already cached, ${total.failed} failed.`);
    if (batch.done) break;
  }
  log(total.done ? 'Daily image-description work finished or the database daily limit was reached.' : 'Stopped after 100 requests. The database also enforces the shared daily limit.');
  return total;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  runBackfill().then(result => { if (result.failed) process.exitCode = 1; }).catch(error => {
    console.error(error instanceof BackfillError ? error.message : 'Image-description job failed. Inspect the Admin server logs.');
    process.exitCode = 1;
  });
}
