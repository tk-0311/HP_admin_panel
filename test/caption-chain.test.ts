import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runCaptionChain } from '../lib/caption-chain-runner';
import { buildProviderRequest, ProviderError } from '../lib/ai-provider';
import { parseCaptionPromptChain, type CaptionPromptChain } from '../lib/prompt-chain';
import { ChainFailure, telemetryChainContext } from '../lib/chain-diagnostics';
import { failureLocation } from '../lib/operations-diagnostics';
import type { ModelCatalog } from '../lib/ai-models';

const visionId = '11111111-1111-4111-8111-111111111111';
const writerId = '22222222-2222-4222-8222-222222222222';
const catalog: ModelCatalog = { models: [
  { id: visionId, name: 'Vision', provider: 'gemini', model_id: 'gemini-vision' },
  { id: writerId, name: 'Writer', provider: 'openai', model_id: 'text-writer' },
], defaults: { humor_project: writerId, admin_panel: writerId } };
const chain: CaptionPromptChain = { executionMode: 'sequential', steps: [
  { id: '33333333-3333-4333-8333-333333333333', position: 0, title: 'Describe', prompt: 'Describe the photo.', modelId: visionId, includeImage: true },
  { id: '44444444-4444-4444-8444-444444444444', position: 2, title: 'Write', prompt: 'Use the description to write three captions.', modelId: writerId, includeImage: false },
] };
const image = { mimeType: 'image/png', base64: 'cGhvdG8=' };

test('each link uses its own model and credentials, and text-only links receive prior output without the photo', async () => {
  const loaded: string[] = []; const requested: string[] = [];
  const result = await runCaptionChain(catalog, chain, 'dry', image, async model => {
    loaded.push(model.id); return `key-${model.id}`;
  }, () => {}, async (model, key, stage) => {
    assert.equal(loaded.length, 2, 'all credentials are checked before provider requests');
    assert.equal(key, `key-${model.id}`);
    requested.push(model.id);
    if (!stage.final) { assert.deepEqual(stage.image, image); return 'A student carrying too many books.'; }
    assert.equal(stage.image, undefined);
    assert.match(stage.prompt, /A student carrying too many books/);
    return '{"captions":["First joke","Second joke","Third joke"]}';
  });
  assert.deepEqual(requested, [visionId, writerId]);
  assert.equal(result.model, 'text-writer');
  assert.equal(result.captions.length, 3);
});

test('missing assignments or credentials stop generation before calling any provider', async () => {
  let calls = 0;
  const request = async () => { calls++; return ''; };
  await assert.rejects(runCaptionChain({ ...catalog, models: catalog.models.slice(0, 1) }, chain, 'dry', image, async () => 'key', () => {}, request), /unavailable/);
  await assert.rejects(runCaptionChain(catalog, chain, 'dry', image, async model => {
    if (model.id === writerId) throw new Error('Missing key'); return 'key';
  }, () => {}, request), /API key/);
  const noPhoto = { ...chain, steps: chain.steps.map(step => ({ ...step, includeImage: false })) };
  await assert.rejects(runCaptionChain(catalog, noPhoto, 'dry', image, async () => 'key', () => {}, request), /first active/);
  assert.equal(calls, 0);
});

test('provider failures stop the chain without substituting a different model', async () => {
  let calls = 0;
  await assert.rejects(runCaptionChain({ ...catalog, models: [...catalog.models, { id: 'fallback', name: 'Fallback', provider: 'gemini', model_id: 'gemini-3.1-flash-lite' }] }, chain, 'dry', image, async () => 'key', () => {}, async () => {
    calls++; throw new ProviderError('Unavailable', 503);
  }), error => error instanceof ProviderError && error.status === 503);
  assert.equal(calls, 1);
});

test('configured chains require registered-format model IDs and an image on the first active link', () => {
  assert.deepEqual(parseCaptionPromptChain(chain), chain);
  assert.equal(parseCaptionPromptChain({ ...chain, steps: [{ title: 'Legacy', prompt: 'Prompt without a model.' }] }), null);
  assert.equal(parseCaptionPromptChain({ ...chain, steps: [{ ...chain.steps[0], modelId: 'arbitrary-provider-id' }] }), null);
  assert.equal(parseCaptionPromptChain({ ...chain, steps: [{ ...chain.steps[0], includeImage: false }] }), null);
});

test('text-only requests omit image parts for every provider', () => {
  for (const provider of ['gemini', 'openai', 'grok', 'anthropic', 'openai_compatible'] as const) {
    const request = buildProviderRequest({ id: 'test', name: 'Test', model_id: 'model', provider, api_base_url: provider === 'openai_compatible' ? 'https://api.example.org/v1' : null }, 'key', { prompt: 'Write captions from the prior description.', final: true });
    assert.doesNotMatch(JSON.stringify(request.body), /image_url|input_image|inlineData|media_type|base64/);
  }
});


test('provider rejection identifies the exact failing active link and its original position', async () => {
  const seen: string[] = [];
  await assert.rejects(runCaptionChain(catalog, chain, 'dry', image, async () => 'key', () => {}, async (model, key, stage) => {
    seen.push(model.id);
    if (!stage.final) return 'A description';
    throw new ProviderError('Rejected', 400);
  }), (error: unknown) => {
    assert.ok(error instanceof ChainFailure);
    assert.equal(error.context.stepId, chain.steps[1].id);
    assert.equal(error.context.stepTitle, 'Write');
    assert.equal(error.context.stepIndex, 2);
    assert.equal(error.context.stepCount, 2);
    assert.equal(error.context.stepPosition, 3);
    assert.equal(error.context.phase, 'provider_response');
    assert.equal(error.context.provider, 'openai');
    assert.equal(error.model, 'text-writer');
    assert.equal(error.status, 400);
    assert.equal(error.httpStatus, 502);
    assert.ok(error.context.stepDurationMs! >= 0);
    assert.equal(failureLocation(error.context), 'Link 2 of 2 · Write');
    return true;
  });
  assert.deepEqual(seen, [visionId, writerId]);
});

test('credential failures identify the link during preflight without leaking key errors', async () => {
  await assert.rejects(runCaptionChain(catalog, chain, 'dry', image, async model => {
    if (model.id === writerId) throw new Error('private-key-and-provider-details'); return 'key';
  }, () => {}, async () => { throw new Error('Provider must not be called'); }), (error: unknown) => {
    assert.ok(error instanceof ChainFailure);
    assert.equal(error.context.phase, 'credentials');
    assert.equal(error.context.stepIndex, 2);
    assert.equal(error.model, 'text-writer');
    assert.equal(error.httpStatus, 503);
    assert.doesNotMatch(error.message, /private-key/);
    return true;
  });
});

test('bad final captions identify the final link as output validation with provider HTTP 200', async () => {
  await assert.rejects(runCaptionChain(catalog, chain, 'dry', image, async () => 'key', () => {}, async (model, key, stage) => stage.final ? '{"captions":["only one"]}' : 'Description'), (error: unknown) => {
    assert.ok(error instanceof ChainFailure);
    assert.equal(error.context.stepIndex, 2);
    assert.equal(error.context.phase, 'output_validation');
    assert.equal(error.status, 200);
    assert.equal(error.httpStatus, 502);
    return true;
  });
});

test('diagnostic snapshots exclude raw errors, prompts, outputs and keys; legacy failures stay unknown', () => {
  const snapshot = telemetryChainContext({ phase: 'provider_response', surface: 'admin_panel', stepTitle: 'Writer', stepIndex: 2, stepCount: 2, ...{ prompt: 'private prompt', apiKey: 'private key', output: 'private output', message: 'private error' } });
  assert.doesNotMatch(JSON.stringify(snapshot), /private|apiKey|prompt|output|message/);
  assert.equal(failureLocation(null), 'Not recorded (historical)');
  assert.equal(failureLocation({ phase: 'chain_configuration' }), 'Before prompt chain');
  assert.equal(failureLocation({ phase: 'draft_save' }), 'After prompt chain');
});
