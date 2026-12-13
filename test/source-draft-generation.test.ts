import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { generateSourceDraftConcepts, sourceDraftCaptionCount, type SourceConceptClaim, type SourceDraftGenerationDependencies } from '../lib/source-draft-generation';
import type { SourceSuggestionCatalog } from '../lib/source-suggestion-catalog';
import { HttpError } from '../lib/server';

const id = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`;
const job: SourceConceptClaim = { id: id(1), token: id(2), chain_id: id(3), chain_revision: 4,
  source_snapshot: { kind: 'event', title: 'Library study night', body: 'Extra evening study space.', event_status: 'CONFIRMED', starts_at: '2026-12-15T18:00:00-05:00' } };
const catalog: SourceSuggestionCatalog = { scanned: 2, total: 2, missingDescriptionCount: 0, partialCatalog: false,
  candidates: [0, 1].map(n => ({ imageHash: String(n).padStart(64, '0'), description: `A visible dilemma ${n}.`, image: {
    id: id(n + 10), name: `owner/private-file-${n}.png`, updatedAt: '2026-12-12T12:00:00.123456Z',
    bucket: 'caption-images', size: 1000, mime: 'image/png', owned: false, previewUrl: `/api/saved-images/${id(n + 10)}/file`,
  } })) };
const output = () => ({ version: 1, chain_id: job.chain_id, chain_revision: job.chain_revision, model: 'saved-model', recommended_template_id: id(10),
  options: [0, 1].map(n => ({ template_id: id(n + 10), lines: [`Evening study dilemma ${n}`], reasoning: `Image match ${n}.` })) });
function fixture(result: Record<string, unknown> = output(), images = catalog) {
  const client = {} as SupabaseClient, calls: Record<string, unknown>[] = [], checked: string[] = [];
  const deps: SourceDraftGenerationDependencies = {
    loadCapabilities: async () => ({ captionOptionsPerImage: 1, captionMetadata: false }),
    loadKeywords: async () => [],
    loadCatalog: async (c, user) => { assert.equal(c, client); assert.equal(user, id(99)); return images; },
    call: async (c, path, body) => { assert.equal(c, client); assert.equal(path, '/api/v1/source-concepts'); calls.push(body); return result; },
    revalidateImages: async (_client, candidates) => { checked.push(...candidates.map(candidate => candidate.image.id)); },
  };
  return { calls, checked, deps, run: () => generateSourceDraftConcepts(client, id(99), job, deps) };
}

test('the selected chain output becomes durable image-caption pairs without running a second caption chain', async () => {
  const f = fixture(), result = await f.run();
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].chain_id, job.chain_id); assert.equal(f.calls[0].revision, 4);
  assert.equal(JSON.parse(String(f.calls[0].source_context)).event_status, 'CONFIRMED');
  assert.doesNotMatch(JSON.stringify(f.calls), /private-file|image_hash|base64/);
  assert.deepEqual(result, { model: 'saved-model', recommended_image_id: id(10), options: catalog.candidates.map((candidate, n) => ({
    image_id: candidate.image.id, image_path: candidate.image.name, image_updated_at: candidate.image.updatedAt,
    caption: `Evening study dilemma ${n}`, reason: `Image match ${n}.`,
  })) });
  assert.deepEqual(f.checked, [id(10), id(11)]);
});

test('missing described images stop before AI and changed image versions prevent draft finalization', async () => {
  const empty = fixture(output(), { ...catalog, candidates: [] });
  await assert.rejects(empty.run(), error => error instanceof HttpError && error.status === 409); assert.equal(empty.calls.length, 0);
  for (const name of ['owner/template.jpeg', 'owner/TEMPLATE.PNG', `${'x'.repeat(201)}.png`]) {
    const unsupported = fixture(output(), { ...catalog, candidates: [{ ...catalog.candidates[0], image: { ...catalog.candidates[0].image, name } }] });
    await assert.rejects(unsupported.run(), error => error instanceof HttpError && error.status === 409); assert.equal(unsupported.calls.length, 0);
  }
  const replaced = fixture(); replaced.deps.revalidateImages = async () => { throw new HttpError(409, 'Image replaced.'); };
  await assert.rejects(replaced.run(), /Image replaced/); assert.equal(replaced.calls.length, 1);
});

test('wrong chain revisions, unavailable image IDs and invalid single-line captions cannot become saved options', async () => {
  const mutate = (fn: (value: ReturnType<typeof output>) => void) => { const value = output(); fn(value); return value; };
  const invalid = [mutate(value => { value.chain_revision++; }), mutate(value => { value.chain_id = id(90); }),
    mutate(value => { value.options[0].template_id = id(90); }), mutate(value => { value.options[0].lines.push('Extra line'); }),
    mutate(value => { value.options[0].lines[0] = 'First\u2028second'; }), mutate(value => { value.recommended_template_id = id(11); })];
  for (const result of invalid) { const f = fixture(result); await assert.rejects(f.run(), error => error instanceof HttpError && error.status === 502); assert.equal(f.checked.length, 0); }
});

test('three captions per image become stable flat choices while each image is revalidated only once', async () => {
  const grouped = { ...output(), options: [0, 1].map(n => ({ template_id: id(n + 10),
    caption_options: [0, 1, 2].map(j => `Evening study angle ${n} choice ${j}`), reasoning: `Image match ${n}.` })) };
  const f = fixture(grouped); f.deps.loadCapabilities = async () => ({ captionOptionsPerImage: 3, captionMetadata: false });
  const result = await f.run();
  assert.equal(f.calls[0].caption_options_per_image, 3); assert.equal(result.options.length, 6);
  assert.deepEqual(result.options.map(option => option.image_id), [id(10), id(10), id(10), id(11), id(11), id(11)]);
  assert.deepEqual(result.options.slice(0, 3).map(option => option.caption), grouped.options[0].caption_options);
  assert.deepEqual(f.checked, [id(10), id(11)]);
  assert.ok(result.options.slice(0, 3).every(option => option.image_path === catalog.candidates[0].image.name && option.image_updated_at === catalog.candidates[0].image.updatedAt));
});

test('old schemas request legacy captions and capabilities fail safely before any model call', async () => {
  for (const [reply, expected] of [[{ data: null, error: { code: 'PGRST202' } }, 1],
    [{ data: null, error: { code: '42883' } }, 1],
    [{ data: { caption_options_per_image: 3, max_images: 3, max_options: 9 }, error: null }, 3]] as const) {
    const client = { rpc: async (name: string) => { assert.equal(name, 'admin_get_source_draft_capabilities'); return reply; } } as unknown as SupabaseClient;
    assert.equal(await sourceDraftCaptionCount(client), expected);
  }
  const old = fixture(); await old.run(); assert.equal(old.calls[0].caption_options_per_image, undefined);
  const invalid = fixture(); invalid.deps.loadCapabilities = async () => { throw new HttpError(503, 'Unavailable.'); };
  await assert.rejects(invalid.run(), /Unavailable/); assert.equal(invalid.calls.length, 0);
  const wrongCount = fixture(); wrongCount.deps.loadCapabilities = async () => ({ captionOptionsPerImage: 3, captionMetadata: false });
  await assert.rejects(wrongCount.run(), /wrong number of caption choices/); assert.equal(wrongCount.checked.length, 0);
});

test('the saved chain assigns each caption its own style and active keywords before draft finalization', async () => {
  const keyword = { id: id(70), name: 'Academics', description: 'Classes and studying.', active: true };
  const styles = ['dry', 'absurd', 'wholesome'] as const;
  const grouped = { ...output(), options: [0, 1].map(n => ({ template_id: id(n + 10), reasoning: `Image match ${n}.`,
    caption_options: styles.map((style, index) => ({ caption: `Study dilemma ${n} joke ${index}`, style,
      keyword_ids: index === 1 ? [] : [keyword.id] })) })) };
  const f = fixture(grouped);
  f.deps.loadCapabilities = async () => ({ captionOptionsPerImage: 3, captionMetadata: true });
  f.deps.loadKeywords = async () => [keyword];
  const saved = await f.run();
  assert.equal(f.calls[0].caption_metadata, true); assert.equal(saved.options.length, 6);
  assert.deepEqual(saved.options.map(option => 'style' in option ? option.style : undefined), [...styles, ...styles]);
  assert.deepEqual(saved.options.map(option => 'keyword_ids' in option ? option.keyword_ids : undefined), [[keyword.id], [], [keyword.id], [keyword.id], [], [keyword.id]]);
  assert.deepEqual(f.checked, [id(10), id(11)]);
  const invalid = structuredClone(grouped); invalid.options[0].caption_options[0].keyword_ids = [id(99)];
  const rejected = fixture(invalid); rejected.deps.loadCapabilities = f.deps.loadCapabilities; rejected.deps.loadKeywords = f.deps.loadKeywords;
  await assert.rejects(rejected.run(), /invalid caption styles or keywords/); assert.equal(rejected.checked.length, 0);
});
