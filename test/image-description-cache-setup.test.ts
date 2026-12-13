import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { ensureImageDescriptionCache } from '../lib/image-description-cache-setup';
import { deriveCaptionDescriptionSigningKey } from '../lib/image-description-signature';

test('Admin cache initialization sends only a purpose-derived key and rejects unconfigured or conflicting keys', async () => {
  const previous = process.env.AI_MODEL_ENCRYPTION_KEY;
  process.env.AI_MODEL_ENCRYPTION_KEY = 'ab'.repeat(32);
  try {
    for (const configured of [true, false]) {
      const client = createClient('https://project.supabase.co', 'publishable', { auth: { persistSession: false }, global: { fetch: async (input, init) => {
        assert.equal(new URL(String(input)).pathname, '/rest/v1/rpc/configure_image_description_cache');
        const body = JSON.parse(String(init?.body));
        assert.deepEqual(Object.keys(body), ['p_signing_key']); assert.equal(body.p_signing_key, deriveCaptionDescriptionSigningKey()); assert.notEqual(body.p_signing_key, process.env.AI_MODEL_ENCRYPTION_KEY);
        return Response.json(configured);
      } } });
      if (configured) await ensureImageDescriptionCache(client);
      else await assert.rejects(ensureImageDescriptionCache(client), /not configured/);
    }
  } finally { if (previous === undefined) delete process.env.AI_MODEL_ENCRYPTION_KEY; else process.env.AI_MODEL_ENCRYPTION_KEY = previous; }
});
