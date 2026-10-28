import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apiKeyPayload, modelPayload, publicModel, type AiModel } from '../lib/ai-models';
import { encryptApiKey, decryptApiKey } from '../lib/api-key-crypto';
import { buildProviderRequest, parseProviderText, requestCaptionStage, ProviderError, isPublicAddress } from '../lib/ai-provider';

const model: AiModel = { id: 'test-model', name: 'Test', model_id: 'test-model', provider: 'openai' };
const secret = 'ab'.repeat(32);
const stage = { prompt: 'Write three captions as JSON.', image: { mimeType: 'image/png', base64: 'cGhvdG8=' }, final: true };
const captions = '{"captions":["One","Two","Three"]}';

test('API keys are encrypted with random IVs and bound to the model and endpoint', () => {
  const first = encryptApiKey('test-provider-key', model, secret);
  assert.notEqual(first, encryptApiKey('test-provider-key', model, secret));
  assert.equal(first.includes('test-provider-key'), false);
  assert.equal(decryptApiKey(first, model, secret), 'test-provider-key');
  for (const changed of [{ ...model, id: 'other' }, { ...model, provider: 'grok' as const }, { ...model, api_base_url: 'https://example.org/v1' }]) assert.throws(() => decryptApiKey(first, changed, secret));
  assert.throws(() => decryptApiKey(first, model, 'cd'.repeat(32)));
  const parts = first.split('.'); parts[3] = Buffer.from('modified').toString('base64url');
  assert.throws(() => decryptApiKey(parts.join('.'), model, secret));
  assert.throws(() => encryptApiKey('key', model, 'invalid'));
});

test('public metadata strips keys and provider model IDs are validated', () => {
  const source = { ...model, api_key: 'plaintext', encrypted_api_key: 'ciphertext', has_api_key: true };
  const visible = JSON.stringify(publicModel(source));
  assert.doesNotMatch(visible, /plaintext|ciphertext|encrypted_api_key/);
  for (const provider of ['openai', 'grok', 'anthropic', 'gemini']) assert.equal(modelPayload({ name: 'Model', model_id: provider === 'gemini' ? 'gemini-test' : 'test-model', provider }).provider, provider);
  assert.equal(modelPayload({ name: 'Router', model_id: 'vendor/vision-model:free', provider: 'openai_compatible', api_base_url: 'https://openrouter.ai/api/v1/' }).api_base_url, 'https://openrouter.ai/api/v1');
  assert.equal(apiKeyPayload(' key-value '), 'key-value');
  for (const key of ['key\nvalue', 'x'.repeat(4097), 123]) assert.throws(() => apiKeyPayload(key));
  for (const url of ['http://api.example.org/v1', 'https://localhost/v1', 'https://127.0.0.1/v1', 'https://api.local/v1', 'https://user:pass@api.example.org/v1', 'https://api.example.org:8443/v1', 'https://api.example.org/v1?key=secret', 'https://api.example.org/chat/completions']) assert.throws(() => modelPayload({ name: 'Custom', model_id: 'model', provider: 'openai_compatible', api_base_url: url }));
});

test('each provider receives the image, correct authentication, model ID and JSON contract', () => {
  const openai = buildProviderRequest(model, 'key', stage);
  assert.equal(openai.url, 'https://api.openai.com/v1/responses');
  assert.equal(openai.headers.Authorization, 'Bearer key');
  assert.equal(openai.body.store, false);
  assert.match(JSON.stringify(openai.body), /input_image/);
  assert.match(JSON.stringify(openai.body), /json_schema/);
  const gemini = buildProviderRequest({ ...model, model_id: 'gemini-test', provider: 'gemini' }, 'key', stage);
  assert.equal(gemini.headers['x-goog-api-key'], 'key');
  assert.match(JSON.stringify(gemini.body), /inlineData/);
  assert.match(JSON.stringify(gemini.body), /responseFormat/);
  const grok = buildProviderRequest({ ...model, provider: 'grok' }, 'key', stage);
  assert.equal(grok.url, 'https://api.x.ai/v1/chat/completions');
  assert.match(JSON.stringify(grok.body), /image_url/);
  assert.match(JSON.stringify(grok.body), /response_format/);
  const anthropic = buildProviderRequest({ ...model, provider: 'anthropic' }, 'key', stage);
  assert.equal(anthropic.headers['x-api-key'], 'key');
  assert.match(JSON.stringify(anthropic.body), /media_type/);
  assert.match(JSON.stringify(anthropic.body), /output_config/);
  assert.doesNotMatch(JSON.stringify(anthropic.body), /minItems|maxItems/);
  const compatible = buildProviderRequest({ ...model, provider: 'openai_compatible', api_base_url: 'https://api.example.org/v1' }, 'key', stage);
  assert.equal(compatible.url, 'https://api.example.org/v1/chat/completions');
  assert.equal(compatible.body.response_format, undefined);
  assert.equal(buildProviderRequest(model, 'key', { ...stage, final: false }).body.text, undefined);
});

test('parses provider responses, ignores reasoning, and rejects truncated or refused output', () => {
  assert.equal(parseProviderText('gemini', { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'private reasoning', thought: true }, { text: captions }] } }] }), captions);
  assert.equal(parseProviderText('openai', { status: 'completed', output: [{ type: 'reasoning', content: [] }, { type: 'message', content: [{ type: 'output_text', text: captions }] }] }), captions);
  assert.equal(parseProviderText('anthropic', { stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: 'reasoning' }, { type: 'text', text: captions }] }), captions);
  assert.equal(parseProviderText('grok', { choices: [{ finish_reason: 'stop', message: { content: captions } }] }), captions);
  assert.equal(parseProviderText('openai_compatible', { choices: [{ finish_reason: 'stop', message: { content: '```json\n' + captions + '\n```' } }] }), captions);
  for (const provider of ['openai', 'grok', 'gemini', 'anthropic', 'openai_compatible'] as const) {
    for (const body of [null, {}, { choices: [{ finish_reason: 'length' }] }, { status: 'completed', output: {} }]) assert.throws(() => parseProviderText(provider, body), ProviderError);
  }
});

test('HTTP failures never reveal provider error bodies or keys', async () => {
  for (const status of [400, 401, 403, 429, 503]) {
    const transport: typeof fetch = async () => new Response(JSON.stringify({ error: { message: 'secret-key-and-image-data' } }), { status });
    await assert.rejects(requestCaptionStage(model, 'secret-key-and-image-data', stage, transport), (error: unknown) => error instanceof ProviderError && error.status === status && !error.message.includes('secret-key-and-image-data'));
  }
  let called = false;
  const transport: typeof fetch = async (url, options) => {
    called = true; assert.equal(url, 'https://api.openai.com/v1/responses');
    assert.equal(options?.redirect, 'error');
    assert.match(String(options?.body), /test-model/);
    return new Response(JSON.stringify({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: captions }] }] }));
  };
  assert.equal(await requestCaptionStage(model, 'test-key', stage, transport), captions);
  assert.equal(called, true);
});

test('custom API connections reject private and reserved IP addresses', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '198.18.0.1', '224.0.0.1', '::1', 'fc00::1', 'fe80::1', '::ffff:127.0.0.1', '2001:db8::1']) assert.equal(isPublicAddress(ip), false, ip);
  assert.equal(isPublicAddress('8.8.8.8'), true);
  assert.equal(isPublicAddress('2606:4700:4700::1111'), true);
});
