import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import type { LibraryImage } from '../lib/image-library';
import { loadSourceSuggestionCatalog, revalidateSourceSuggestionImages } from '../lib/source-suggestion-catalog';
import { HttpError } from '../lib/server';

const userId = '11111111-1111-4111-8111-111111111111';
const updatedAt = '2026-12-11T12:00:00.123456Z';
const makeId = (number: number) => `22222222-2222-4222-8222-${String(number).padStart(12, '0')}`;
const makeHash = (number: number) => number.toString(16).padStart(64, '0');
function image(number: number, values: Partial<LibraryImage> = {}): LibraryImage {
  return { id: makeId(number), bucket: 'caption-images', name: `${userId}/image-${number}.png`, size: 1024, mime: 'image/png',
    createdAt: updatedAt, updatedAt, references: 0, ...values };
}
const mapping = (number: number, values: Record<string, unknown> = {}) => ({
  image_id: makeId(number), image_updated_at: '2026-12-11T07:00:00.123456-05:00', image_hash: makeHash(number),
  caption_image_descriptions: { description: `Description ${number}` }, ...values,
});
function fixture({ images = [image(1)], mappings = [mapping(1)], cacheError = '', listError = '', totals, current, currentError = '' }: {
  images?: LibraryImage[]; mappings?: unknown; cacheError?: string; listError?: string;
  totals?: number[]; current?: unknown; currentError?: string;
} = {}) {
  const calls: { path: string; method: string; body: Record<string, unknown> | null; url: URL }[] = [];
  const client = createClient('https://project.supabase.co', 'public-key', {
    auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { Authorization: 'Bearer existing-admin-jwt' }, fetch: async (input, init) => {
      const url = new URL(String(input));
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
      calls.push({ path: url.pathname, method: init?.method ?? 'GET', body, url });
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer existing-admin-jwt');
      if (url.pathname.endsWith('/rpc/admin_list_storage_images')) {
        assert.equal(init?.method, 'POST'); assert.equal(body.p_bucket, 'caption-images'); assert.equal(body.p_search, '');
        if (listError) return Response.json({ code: listError, message: 'Private catalog detail' }, { status: 400 });
        return Response.json({ images: images.slice(body.p_offset, body.p_offset + 24), total: totals?.[body.p_offset / 24] ?? images.length, offset: body.p_offset, limit: 24 });
      }
      if (url.pathname.endsWith('/caption_image_description_sources')) {
        assert.equal(init?.method, 'GET');
        assert.equal(url.searchParams.get('select'), 'image_id,image_updated_at,image_hash,caption_image_descriptions!inner(description)');
        if (cacheError) return Response.json({ code: cacheError, message: 'Private cache detail' }, { status: 400 });
        const ids = url.searchParams.get('image_id')?.slice(4, -1).split(',') ?? [];
        return Response.json(Array.isArray(mappings) ? mappings.filter(row => ids.includes(row.image_id)) : mappings);
      }
      if (url.pathname.endsWith('/rpc/get_saved_image')) {
        if (currentError) return Response.json({ code: currentError, message: 'Private image detail' }, { status: 400 });
        return Response.json(current === undefined ? images.find(value => value.id === body.p_image_id) ?? null : current);
      }
      assert.fail(`Unexpected operation: ${url.pathname}`);
    } },
  });
  return { client, calls };
}

test('current described images become selectable saved templates using the caller JWT and versioned preview URL', async () => {
  const f = fixture({ images: [image(1), image(2, { name: 'another-owner/image.png' })], mappings: [mapping(1), mapping(2)] });
  const result = await loadSourceSuggestionCatalog(f.client, userId);
  assert.equal(result.candidates.length, 2); assert.equal(result.scanned, 2); assert.equal(result.total, 2);
  assert.equal(result.missingDescriptionCount, 0); assert.equal(result.partialCatalog, false);
  assert.deepEqual(result.candidates[0], { image: {
    id: makeId(1), bucket: 'caption-images', name: `${userId}/image-1.png`, size: 1024, mime: 'image/png', updatedAt,
    owned: true, previewUrl: `/api/saved-images/${makeId(1)}/file?v=${encodeURIComponent(updatedAt)}`,
  }, imageHash: makeHash(1), description: 'Description 1' });
  assert.equal(result.candidates[1].image.owned, false);
  assert.deepEqual(f.calls.map(call => [call.path, call.method]), [['/rest/v1/rpc/admin_list_storage_images', 'POST'], ['/rest/v1/caption_image_description_sources', 'GET']]);
});

test('missing, stale microsecond versions and unsupported images never enter recommendation inputs', async () => {
  const images = [image(1), image(2), image(3), image(4, { mime: 'image/gif' }), image(5, { size: 3145729 }), image(6, { bucket: 'profile-photos' }), image(7, { size: null }), image(8, { mime: null })];
  const f = fixture({ images, mappings: [mapping(1), mapping(3, { image_updated_at: '2026-12-11T12:00:00.123457Z' })] });
  const result = await loadSourceSuggestionCatalog(f.client, userId);
  assert.deepEqual(result.candidates.map(candidate => candidate.image.id), [makeId(1)]);
  assert.equal(result.missingDescriptionCount, 2); assert.equal(result.scanned, 8); assert.equal(result.partialCatalog, false);
  assert.equal(Date.parse(updatedAt), Date.parse('2026-12-11T12:00:00.123457Z'));
  assert.equal(f.calls[1].url.searchParams.get('image_id'), `in.(${[1, 2, 3].map(makeId).join(',')})`);
  const equivalent = await loadSourceSuggestionCatalog(fixture({ mappings: [mapping(1, { image_updated_at: '2026-12-11T12:00:00.123456+00:00' })] }).client, userId);
  assert.equal(equivalent.candidates.length, 1);
});

test('five metadata pages and 100 unique descriptions bound catalog work and report partial coverage', async () => {
  const images = Array.from({ length: 150 }, (_, n) => image(n + 1));
  const described = fixture({ images, mappings: images.map((_, n) => mapping(n + 1)) });
  const result = await loadSourceSuggestionCatalog(described.client, userId);
  assert.equal(result.candidates.length, 100); assert.equal(result.scanned, 100); assert.equal(result.total, 150); assert.equal(result.partialCatalog, true);
  assert.deepEqual(described.calls.filter(call => call.body?.p_offset !== undefined).map(call => call.body!.p_offset), [0, 24, 48, 72, 96]);
  const missing = fixture({ images, mappings: [] }), pending = await loadSourceSuggestionCatalog(missing.client, userId);
  assert.equal(pending.candidates.length, 0); assert.equal(pending.scanned, 120); assert.equal(pending.missingDescriptionCount, 120); assert.equal(pending.partialCatalog, true);
  assert.equal(missing.calls.length, 10);
  const exactly = fixture({ images: images.slice(0, 100), mappings: images.map((_, n) => mapping(n + 1)) });
  assert.equal((await loadSourceSuggestionCatalog(exactly.client, userId)).partialCatalog, false);
});

test('duplicate IDs and identical image hashes do not crowd the template catalog', async () => {
  const f = fixture({ images: [image(1), image(1), image(2), image(3)], mappings: [mapping(1), mapping(2, { image_hash: makeHash(1) }), mapping(3)] });
  const result = await loadSourceSuggestionCatalog(f.client, userId);
  assert.deepEqual(result.candidates.map(candidate => candidate.image.id), [makeId(1), makeId(3)]);
  assert.equal(result.missingDescriptionCount, 0); assert.equal(result.partialCatalog, true);
  const longDescription = 'd'.repeat(10000);
  const full = await loadSourceSuggestionCatalog(fixture({ mappings: [mapping(1, { caption_image_descriptions: { description: longDescription } })] }).client, userId);
  assert.equal(full.candidates[0].description, longDescription); assert.equal(full.partialCatalog, false);
});

test('empty catalogs avoid cache queries; changing totals report an incomplete snapshot', async () => {
  const empty = fixture({ images: [], mappings: [] });
  assert.deepEqual(await loadSourceSuggestionCatalog(empty.client, userId), {candidates:[],scanned:0,total:0,missingDescriptionCount:0,partialCatalog:false});
  assert.equal(empty.calls.length, 1);
  const images = Array.from({length:25},(_,n)=>image(n+1));
  const changed = fixture({ images, mappings: images.map((_,n)=>mapping(n+1)), totals:[25,26] });
  assert.equal((await loadSourceSuggestionCatalog(changed.client,userId)).partialCatalog,true);
});

test('schema/access and malformed data failures do not pretend the catalog has no descriptions', async () => {
  for (const code of ['PGRST202', '42P01', '42501', 'XX000']) {
    for (const field of ['cacheError','listError'] as const) {
      await assert.rejects(loadSourceSuggestionCatalog(fixture({[field]:code}).client,userId),(error:unknown)=> {
        assert.ok(error instanceof HttpError); assert.equal(error.status, ['PGRST202','42P01'].includes(code)?503:502);
        assert.doesNotMatch(error.message,/Private/);return true;
      });
    }
  }
  for (const mappings of [{}, [mapping(1, { image_updated_at:'invalid' })], [mapping(1, { image_hash:'invalid' })], [mapping(1, { caption_image_descriptions: {description:''} })], [mapping(1),mapping(1)]]) {
    await assert.rejects(loadSourceSuggestionCatalog(fixture({mappings}).client,userId),(error:unknown)=>error instanceof HttpError && error.status===502);
  }
  const invalid = fixture();
  await assert.rejects(loadSourceSuggestionCatalog(invalid.client,'bad-user'),(error:unknown)=>error instanceof HttpError && error.status===401);
  assert.equal(invalid.calls.length,0);
});

test('revalidation checks the final recommendations without downloading or modifying an image', async () => {
  const f = fixture(), result=await loadSourceSuggestionCatalog(f.client,userId);
  await revalidateSourceSuggestionImages(f.client,result.candidates);
  assert.equal(f.calls.at(-1)!.path,'/rest/v1/rpc/get_saved_image');
  const equivalent = fixture({current:{...image(1),updatedAt:'2026-12-11T07:00:00.123456-05:00'}});
  await revalidateSourceSuggestionImages(equivalent.client,result.candidates);
  for (const current of [null,{...image(1),updatedAt:'2026-12-11T12:00:00.123457Z'},{...image(1),name:'replaced.png'},{...image(1),size:2000},{...image(1),bucket:'profile-photos'}]) {
    await assert.rejects(revalidateSourceSuggestionImages(fixture({current}).client,result.candidates),(error:unknown)=>error instanceof HttpError && error.status===409);
  }
  await assert.rejects(revalidateSourceSuggestionImages(fixture({currentError:'XX000'}).client,result.candidates),(error:unknown)=>error instanceof HttpError && error.status===502);
  await assert.rejects(revalidateSourceSuggestionImages(f.client,Array(4).fill(result.candidates[0])),(error:unknown)=>error instanceof HttpError && error.status===502);
});
