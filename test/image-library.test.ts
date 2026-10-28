import assert from 'node:assert/strict';
import { test } from 'node:test';
import { imageBucket, imageFilters, imageLinksOffset, libraryImageUrl, replacementImageUuid } from '../lib/image-library';

test('replacement searches accept image UUIDs and UUID filenames without accepting paths or query syntax', () => {
  const id = '9afaa8ec-b973-41d6-b206-4addfa0df4ce';
  for (const value of [id, ` ${id.toUpperCase()}.JPEG `, `${id}.webp`]) assert.equal(replacementImageUuid(value), id);
  for (const value of ['', '../private', `${id}/photo.jpg`, `${id}.svg`, `%${id}%`, `${id}?token=secret`]) assert.throws(() => replacementImageUuid(value));
});

test('image browsing only accepts managed buckets and bounded pagination', () => {
  assert.deepEqual(imageFilters(new URLSearchParams()), { bucket: 'caption-images', search: '', offset: 0 });
  assert.deepEqual(imageFilters(new URLSearchParams({ bucket: 'profile pictures', q: ' photo ', offset: '24' })), { bucket: 'profile pictures', search: 'photo', offset: 24 });
  for (const value of ['secrets', '../caption-images', '', null]) assert.throws(() => imageBucket(value));
  for (const query of ['offset=-1', 'offset=1.5', 'offset=01', 'offset=1000001', `q=${'x'.repeat(201)}`]) assert.throws(() => imageFilters(new URLSearchParams(query)));
});

test('previews resolve by object ID with a version that changes on replacement', () => {
  const before = libraryImageUrl({ id: 'object-id', updatedAt: '2026-10-01T00:00:00Z' });
  const after = libraryImageUrl({ id: 'object-id', updatedAt: '2026-10-02T00:00:00Z' });
  assert.notEqual(before, after);
  assert.equal(new URL(before, 'https://admin.example').pathname, '/api/images/object-id/file');
  assert.doesNotMatch(before, /token|signedUrl|storage\/v1/);
});

test('linked-record pages reject malformed and out-of-range offsets', () => {
  assert.equal(imageLinksOffset(new URLSearchParams()), 0);
  assert.equal(imageLinksOffset(new URLSearchParams('offset=20')), 20);
  for (const value of ['-1', '01', '1.5', 'x', '1000001', '9007199254740993']) assert.throws(() => imageLinksOffset(new URLSearchParams({ offset: value })));
});
