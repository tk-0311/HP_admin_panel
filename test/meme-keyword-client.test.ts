import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyMemeKeywords } from '../lib/meme-keyword-client';
import { verifyServiceRequest } from '../lib/service-signature';

const id = '11111111-1111-4111-8111-111111111111';
const client = { auth: { getSession: async () => ({ data: { session: { access_token: 'admin-token' } }, error: null }) } } as never;

test('Admin classifies only the chosen image-caption pair with a signed user session', async t => {
  process.env.AI_MODEL_ENCRYPTION_KEY = 'ab'.repeat(32);
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(new URL(url).pathname, '/api/v1/meme-keywords');
    const raw = String(init.body);
    assert.equal(verifyServiceRequest(new Request(url, init), raw), 'admin-token');
    assert.deepEqual(JSON.parse(raw), { version: 1, surface: 'admin_panel', caption: 'Selected joke', image: { mime_type: 'image/png', base64: 'photo' } });
    return Response.json({ version: 1, keyword_ids: [id] });
  });
  assert.deepEqual(await classifyMemeKeywords(client, 'admin_panel', 'Selected joke', { mimeType: 'image/png', base64: 'photo' }), [id]);
});

test('Admin accepts no-match and rejects malformed, duplicate or excessive IDs', async t => {
  process.env.AI_MODEL_ENCRYPTION_KEY = 'ab'.repeat(32);
  for (const keyword_ids of [[], [id], ['bad'], [id, id.toUpperCase()], Array(5).fill(id), null]) {
    t.mock.method(globalThis, 'fetch', async () => Response.json({ version: 1, keyword_ids }));
    const result = classifyMemeKeywords(client, 'admin_panel', 'Selected joke', { mimeType: 'image/png', base64: 'photo' });
    if (Array.isArray(keyword_ids) && keyword_ids.length <= 1 && keyword_ids[0] !== 'bad') assert.deepEqual(await result, keyword_ids);
    else await assert.rejects(result, /could not be verified/);
    t.mock.restoreAll();
  }
});
