import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { imageLibraryResponse } from '../lib/image-library-server';
import type { LibraryImage } from '../lib/image-library';
import { HttpError } from '../lib/server';

const owner = '11111111-1111-4111-8111-111111111111';
const id = '22222222-2222-4222-8222-222222222222';
const updatedAt = '2026-12-11T12:00:00.123456Z';
const image: LibraryImage = { id, bucket: 'caption-images', name: `${owner}/legacy.png`, size: 100, mime: 'image/png', references: 0, createdAt: updatedAt, updatedAt };
const description = 'Two astronauts looking at Earth. <script>This remains plain text.</script>';
const mapping = { image_id: id, image_updated_at: '2026-12-11T12:00:00.123456+00:00', caption_image_descriptions: { description } };

function fixture(options: { images?: LibraryImage[]; mappings?: unknown; cacheError?: string; missingImage?: boolean } = {}) {
  const images = options.images ?? [image];
  const reads: URL[] = [];
  const client = createClient('https://project.supabase.co', 'test-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: 'Bearer existing-admin-jwt' }, fetch: async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === '/rest/v1/caption_image_description_sources') {
        reads.push(url);
        assert.equal(init?.method, 'GET');
        assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer existing-admin-jwt');
        assert.equal(url.searchParams.get('select'), 'image_id,image_updated_at,caption_image_descriptions!inner(description)');
        return options.cacheError ? Response.json({ code: options.cacheError, message: 'Private database detail' }, { status: 400 })
          : Response.json(options.mappings ?? [mapping]);
      }
      if (url.pathname === '/rest/v1/rpc/admin_list_storage_images') return Response.json({ images, total: images.length, offset: 0, limit: 24 });
      if (url.pathname === '/rest/v1/rpc/admin_get_storage_image') return Response.json(options.missingImage ? null : images[0]);
      if (url.pathname.startsWith('/storage/v1/object/sign/')) return Response.json({ signedURL: '/object/sign/caption-images/legacy.png?token=short-lived' });
      assert.fail(`Unexpected request: ${url.pathname}`);
    } },
  });
  return { client, reads };
}
const get = (path: string, client: ReturnType<typeof fixture>['client']) => imageLibraryResponse(new Request(`https://admin.example${path}`), client, owner);

test('list and single-image reads return the current description under the caller JWT without exposing cache internals', async () => {
  for (const path of ['/api/images', `/api/images/${id}`]) {
    const f = fixture(), response = await get(path, f.client), body = await response.json();
    const result = body.images?.[0] ?? body.image;
    assert.equal(result.description, description); assert.equal(result.id, id);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.doesNotMatch(JSON.stringify(body), /existing-admin-jwt|image_hash|image_updated_at|caption_image_descriptions/);
    assert.equal(f.reads.length, 1);
  }
});

test('a full image page loads at most 24 object mappings in one joined query rather than per-image requests', async () => {
  const images = Array.from({ length: 24 }, (_, index) => ({ ...image, id: `33333333-3333-4333-8333-${String(index).padStart(12, '0')}` }));
  const mappings = images.map(item => ({ ...mapping, image_id: item.id }));
  const f = fixture({ images, mappings }), body = await (await get('/api/images', f.client)).json();
  assert.equal(body.images.length, 24); assert.ok(body.images.every((item: LibraryImage) => item.description === description));
  assert.equal(f.reads.length, 1);
  assert.equal(f.reads[0].searchParams.get('image_id'), `in.(${images.map(item => item.id).join(',')})`);
});

test('missing or RLS-hidden mappings return null, while stale microsecond versions never surface a description', async () => {
  for (const mappings of [[], [{ ...mapping, image_updated_at: '2026-12-11T12:00:00.123457Z' }], [{ ...mapping, image_id: owner }]]) {
    const body = await (await get('/api/images', fixture({ mappings }).client)).json();
    assert.equal(body.images[0].description, null);
  }
  const equivalent = fixture({ images: [{ ...image, updatedAt: '2026-12-11T07:00:00.123456-05:00' }] });
  assert.equal((await (await get('/api/images', equivalent.client)).json()).images[0].description, description);
  const padded = fixture({ images: [{ ...image, updatedAt: '2026-12-11T12:00:00.12Z' }], mappings: [{ ...mapping, image_updated_at: '2026-12-11T12:00:00.120000+00:00' }] });
  assert.equal((await (await get('/api/images', padded.client)).json()).images[0].description, description);
});

test('non-caption buckets, empty pages, UUID replacement search and image files do not query descriptions', async () => {
  for (const bucket of ['profile-photos', 'profile pictures'] as const) {
    for (const path of [`/api/images?bucket=${encodeURIComponent(bucket)}`, `/api/images/${id}`]) {
      const f = fixture({ images: [{ ...image, bucket }], cacheError: '42501' });
      const body = await (await get(path, f.client)).json();
      assert.equal((body.images?.[0] ?? body.image).description, null); assert.equal(f.reads.length, 0);
    }
  }
  const empty = fixture({ images: [], cacheError: '42501' });
  assert.deepEqual((await (await get('/api/images', empty.client)).json()).images, []); assert.equal(empty.reads.length, 0);
  for (const path of [`/api/images?uuid=${id}`, `/api/images/${id}/file`]) {
    const f = fixture({ cacheError: '42501' });
    assert.equal((await get(path, f.client)).status, path.endsWith('/file') ? 307 : 200); assert.equal(f.reads.length, 0);
  }
  const missing = fixture({ missingImage: true });
  await assert.rejects(get(`/api/images/${id}`, missing.client), (error: unknown) => error instanceof HttpError && error.status === 404);
  assert.equal(missing.reads.length, 0);
});

test('schema, access and malformed-description failures return explicit errors instead of claiming no description exists', async () => {
  for (const code of ['42P01', 'PGRST200', 'PGRST205', '42501', 'XX000']) {
    await assert.rejects(get('/api/images', fixture({ cacheError: code }).client), (error: unknown) => {
      assert.ok(error instanceof HttpError); assert.equal(error.status, ['42P01', 'PGRST200', 'PGRST205'].includes(code) ? 503 : 502);
      assert.doesNotMatch(error.message, /Private database detail/); return true;
    });
  }
  for (const mappings of [{}, [{ ...mapping, caption_image_descriptions: { description: '' } }], [{ ...mapping, caption_image_descriptions: { description: 'x'.repeat(10001) } }], [{ ...mapping, image_updated_at: 'invalid' }]]) {
    await assert.rejects(get('/api/images', fixture({ mappings }).client), (error: unknown) => error instanceof HttpError && error.status === 502);
  }
});
