import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { callPromptChain, promptChainOrigin } from '../lib/prompt-chain-client';
import { verifyServiceRequest } from '../lib/service-signature';
import { generateWithChain } from '../lib/generate-captions';
import { parseCaptionPromptChain, type CaptionPromptChain } from '../lib/chain-contract';
import { ChainFailure } from '../lib/chain-diagnostics';
import { ProviderError } from '../lib/ai-provider';

const secret = 'ab'.repeat(32);
const client = { auth: { getSession: async () => ({ data: { session: { access_token: 'test-user-token' } }, error: null }) } } as unknown as SupabaseClient;
const chain: CaptionPromptChain = { id: crypto.randomUUID(), revision: 3, name: 'Shared captions', description: '', steps: [{ id: crypto.randomUUID(), title: 'Describe', prompt: 'Describe the image.', model_id: crypto.randomUUID(), model: 'gemini-3.6-flash', include_image: true, output_type: 'text', enabled: true }] };
test('canonical chains preserve IDs, revisions, snake-case fields and twenty steps', () => {
  assert.deepEqual(parseCaptionPromptChain(chain), chain);
  const twenty = { ...chain, steps: Array.from({ length: 20 }, (_, position) => ({ ...chain.steps[0], id: crypto.randomUUID(), position, include_image: position === 0 })) };
  assert.ok(parseCaptionPromptChain(twenty)); assert.equal(parseCaptionPromptChain({ ...twenty, steps: [...twenty.steps, { ...twenty.steps[0], id: crypto.randomUUID() }] }), null);
  for (const invalid of [{ ...chain, steps: [chain.steps[0], chain.steps[0]] }, { ...chain, revision: 0 }, { ...chain, steps: [{ ...chain.steps[0], model_id: null }] }, { ...chain, steps: [{ ...chain.steps[0], include_image: false }] }, { ...chain, steps: [{ ...chain.steps[0], prompt: '{{step:1}}' }] }]) assert.equal(parseCaptionPromptChain(invalid), null);
});
test('gateway sends a signed user session to Prompt Studio and never sends provider keys or prompts', async () => {
  process.env.AI_MODEL_ENCRYPTION_KEY = secret;
  const transport = (async (url, init) => {
    assert.equal(url, 'https://prompt-chain-chi.vercel.app/api/v1/captions'); assert.equal(init?.redirect, 'error');
    const request = new Request(String(url), init); const raw = String(init?.body);
    assert.equal(verifyServiceRequest(request, raw, secret), 'test-user-token');
    assert.doesNotMatch(raw, /encrypted_api_key|api_key|GEMINI|Describe the image|test-provider-secret/);
    assert.deepEqual(Object.keys(JSON.parse(raw)).sort(), ['chain_id', 'image', 'image_hash', 'revision', 'style', 'surface', 'version']);
    return Response.json({ version: 1, accepted: true });
  }) as typeof fetch;
  const result = await callPromptChain(client, '/api/v1/captions', { surface: 'admin_panel', chain_id: chain.id, revision: chain.revision, style: 'all', image_hash: 'a'.repeat(64), image: { mime_type: 'image/png', base64: 'photo' } }, transport);
  assert.equal(result.accepted, true);
});
test('generation delegates once, validates the result and retains caption order', async t => {
  process.env.AI_MODEL_ENCRYPTION_KEY = secret; const captions = Array.from({ length: 9 }, (_, i) => `Caption ${i + 1}`); let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => { calls++; assert.match(url, /\/api\/v1\/captions$/); assert.equal(JSON.parse(String(init.body)).chain_id, chain.id); return Response.json({ version: 1, chain_id: chain.id, chain_revision: chain.revision, captions, model: 'writer', image_description: 'A cat on a desk.' }); });
  assert.deepEqual(await generateWithChain(client, chain, 'all', { mimeType: 'image/png', base64: 'photo' }, 'a'.repeat(64), () => {}), { captions, model: 'writer', imageDescription: 'A cat on a desk.' }); assert.equal(calls, 1);
});
test('cached description is sent instead of image bytes', async t => {
  process.env.AI_MODEL_ENCRYPTION_KEY = secret;
  const captions = Array.from({ length: 9 }, (_, i) => `Caption ${i + 1}`);
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    assert.equal(body.cached_image_description, 'A cat on a desk.');
    assert.equal('image' in body, false);
    return Response.json({ version: 1, chain_id: chain.id, chain_revision: chain.revision, captions, model: 'writer', image_description: 'A cat on a desk.' });
  });
  const result = await generateWithChain(client, chain, 'all', { mimeType: 'image/png', base64: 'photo' }, 'a'.repeat(64), () => {}, 'A cat on a desk.');
  assert.equal(result.imageDescription, 'A cat on a desk.');
});
test('service failures retain safe step diagnostics and never fall back to a provider', async () => {
  process.env.AI_MODEL_ENCRYPTION_KEY = secret; let calls = 0;
  const transport = (async () => { calls++; return Response.json({ error: 'Quota reached.', failed_step: { phase: 'provider_response', stepIndex: 2, stepCount: 3, stepTitle: 'Writer', prompt: 'private', apiKey: 'private' }, model: 'writer', provider_status: 429 }, { status: 502 }); }) as typeof fetch;
  await assert.rejects(callPromptChain(client, '/api/v1/captions', {}, transport), error => { assert.ok(error instanceof ChainFailure); assert.equal(error.status, 429); assert.equal(error.context.stepIndex, 2); assert.doesNotMatch(JSON.stringify(error.context), /private|apiKey|prompt/); return true; }); assert.equal(calls, 1);
  await assert.rejects(callPromptChain(client, '/api/v1/catalog', {}, (async () => new Response('<html>private data</html>', { status: 502 })) as typeof fetch), /invalid response/);
});
test('service configuration rejects public HTTP, embedded credentials, queries and path injection', () => {
  assert.equal(promptChainOrigin(), 'https://prompt-chain-chi.vercel.app'); assert.equal(promptChainOrigin('http://localhost:4400'), 'http://localhost:4400');
  for (const value of ['http://provider.example.org', 'https://user:secret@example.org', 'https://example.org/path', 'https://example.org?key=secret']) assert.throws(() => promptChainOrigin(value));
});
test('concept transport signs the selected saved chain revision and preserves supplied template IDs', async () => {
  process.env.AI_MODEL_ENCRYPTION_KEY = secret;
  const templates = [{ id: crypto.randomUUID(), name: 'Meme image', description: 'A person weighing two choices.', required_lines: 1, recent_use_count: 4 }];
  const payload = { chain_id: chain.id, revision: chain.revision, source_context: '{"kind":"article","body":"The library is adding desks."}', image_selection: 'compatibility_first', templates };
  let calls = 0;
  const transport = (async (url, init) => {
    calls++; assert.equal(new URL(String(url)).pathname, '/api/v1/source-concepts');
    const raw = String(init?.body), request = new Request(String(url), init);
    assert.equal(verifyServiceRequest(request, raw, secret), 'test-user-token');
    assert.deepEqual(JSON.parse(raw), { ...payload, version: 1 });
    assert.equal(init?.cache, 'no-store'); assert.equal(init?.redirect, 'error');
    return Response.json({ version: 1, suggestions: [] });
  }) as typeof fetch;
  await callPromptChain(client, '/api/v1/source-concepts', payload, transport);
  assert.equal(calls, 1);
  const noFit = (async () => Response.json({ error: 'No suitable saved image matched this source.' }, { status: 422 })) as typeof fetch;
  await assert.rejects(callPromptChain(client, '/api/v1/source-concepts', payload, noFit),
    error => error instanceof ProviderError && error.status === 422 && error.message === 'No suitable saved image matched this source.');
});
test('application source contains no direct provider transports', () => {
  for (const file of ['ai-provider.ts', 'generate-captions.ts', 'prompt-chain-client.ts']) assert.doesNotMatch(readFileSync(new URL(`../lib/${file}`, import.meta.url), 'utf8'), /generativelanguage\.googleapis\.com|api\.openai\.com|api\.anthropic\.com|api\.x\.ai/);
  // Keep the actual installed Supabase SDK in the test dependency graph.
  assert.equal(typeof createClient, 'function');
});
