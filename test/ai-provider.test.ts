import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apiKeyPayload, modelPayload, publicModel, type AiModel } from '../lib/ai-models';
import { encryptApiKey, decryptApiKey } from '../lib/api-key-crypto';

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
