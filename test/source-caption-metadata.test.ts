import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { classifySourceDraftCaptions, loadSourceCaptionKeywords, parseSourceCaptionMetadataOptions, sourceCaptionMetadataContext, type SourceCaptionMetadataContext } from '../lib/source-caption-metadata';
import { sourceMemesResponse, type SourceGenerationDependencies } from '../lib/source-memes-server';
import { loadSourceDraftImages, type SourceSuggestionCandidate } from '../lib/source-suggestion-catalog';
import { HttpError } from '../lib/server';

const id = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`;
const keyword = { id: id(70), name: 'Academics', description: 'Classes, exams and studying.', active: true };
const inactive = { ...keyword, id: id(71), active: false };
const catalog = [keyword, inactive];
const images: SourceSuggestionCandidate[] = [1, 2].map(n => ({ image: { id: id(n), bucket: 'caption-images', name: `owner/${n}.png`,
  updatedAt: '2026-12-12T12:00:00.123456Z', size: 1000, mime: 'image/png', owned: true, previewUrl: '/private-image' },
  imageHash: String(n).repeat(64), description: `A visible study dilemma ${n}.` }));
const context: SourceCaptionMetadataContext = { id: id(9), revision: 4, chain_id: id(20), chain_revision: 5,
  source_snapshot: { kind: 'article', title: 'More study spaces', body: 'The library adds study spaces.', published_on: '2026-12-12' },
  options: [images[0], images[1], images[0]].map((candidate, n) => ({ image_id: candidate.image.id,
    image_path: candidate.image.name, image_updated_at: candidate.image.updatedAt, caption: `Saved study joke ${n}`, reason: 'A saved visual match.' })) };
const styles = ['dry', 'absurd', 'wholesome'] as const;
function result(captions = context.options.map(option => option.caption)) {
  return { version: 1, chain_id: context.chain_id, chain_revision: context.chain_revision, model: 'saved-chain-model', recommended_template_id: id(1),
    options: [1, 2].map(image => ({ template_id: id(image), reasoning: 'The described image fits.',
      caption_options: context.options.flatMap((option, n) => option.image_id === id(image)
        ? [{ caption: captions[n], style: styles[n], keyword_ids: n === 1 ? [] : [keyword.id] }] : []) })) };
}

test('caption metadata uses an active catalog per image-caption pair and preserves flat interleaved order', () => {
  const parsed = parseSourceCaptionMetadataOptions(result().options, new Set([id(1), id(2)]), catalog,
    { existing: context.options.map(option => ({ image_id: option.image_id, caption: option.caption })) });
  assert.deepEqual(parsed.map(option => option.style), [...styles]);
  assert.deepEqual(parsed.map(option => option.keyword_ids), [[keyword.id], [], [keyword.id]]);
  assert.deepEqual(parsed.map(option => option.image_id), [id(1), id(2), id(1)]);
  for (const mutate of [
    (value: any) => { value[0].caption_options[0].style = 'sarcastic'; },
    (value: any) => { value[0].caption_options[0].style = ['dry']; },
    (value: any) => { value[0].caption_options[0].keyword_ids = [inactive.id]; },
    (value: any) => { value[0].caption_options[0].keyword_ids = [id(99)]; },
    (value: any) => { value[0].caption_options[0].keyword_ids = [keyword.id, keyword.id]; },
    (value: any) => { value[0].caption_options[0].caption = 'A replacement joke'; },
    (value: any) => { value[0].caption_options.pop(); },
    (value: any) => { value[0].template_id = id(3); },
  ]) {
    const invalid = structuredClone(result().options); mutate(invalid);
    assert.throws(() => parseSourceCaptionMetadataOptions(invalid, new Set([id(1), id(2)]), catalog,
      { existing: context.options.map(option => ({ image_id: option.image_id, caption: option.caption })) }));
  }
});

test('generated metadata requires three short alternatives while human classification preserves longer wording', () => {
  const value = [{ template_id: id(1), reasoning: 'Fits the image.', caption_options: [0, 1, 2].map(n => ({ caption: `Brief study joke ${n}`, style: 'dry', keyword_ids: [] })) }];
  assert.equal(parseSourceCaptionMetadataOptions(value, new Set([id(1)]), []).length, 3);
  value[0].caption_options[0].caption = 'One two three four five six seven eight nine';
  assert.throws(() => parseSourceCaptionMetadataOptions(value, new Set([id(1)]), []));
  const human = value[0].caption_options.map(option => ({ image_id: id(1), caption: option.caption }));
  assert.equal(parseSourceCaptionMetadataOptions(value, new Set([id(1)]), [], { existing: human })[0].caption, human[0].caption);
  value[0].caption_options[0].caption = '\uFDFA \uFDFA';
  assert.throws(() => parseSourceCaptionMetadataOptions(value, new Set([id(1)]), []));
  value[0].caption_options[0].caption = 'Brief study joke 1';
  assert.throws(() => parseSourceCaptionMetadataOptions(value, new Set([id(1)]), []));
});

test('classification sends only fixed captions, source facts and saved descriptions through the selected chain', async () => {
  const captions = context.options.map((option, n) => n === 0 ? 'One two three four five six seven eight nine' : option.caption);
  let checked = 0, called = 0;
  const metadata = await classifySourceDraftCaptions({} as SupabaseClient, context, captions, {
    loadImages: async (_client, options) => { assert.deepEqual(options, context.options); return images; },
    loadKeywords: async () => catalog,
    call: async (_client, path, input) => {
      called++; assert.equal(path, '/api/v1/source-concepts'); assert.equal(input.caption_metadata, true);
      assert.equal(input.chain_id, context.chain_id); assert.equal(input.revision, 5);
      assert.deepEqual(input.existing_captions, context.options.map((option, n) => ({ template_id: option.image_id, caption: captions[n] })));
      assert.doesNotMatch(JSON.stringify(input), /image_path|owner\/|base64|private-image/);
      return result(captions);
    },
    revalidateImages: async (_client, selected) => { checked++; assert.deepEqual(selected, images); },
  });
  assert.equal(called, 1); assert.equal(checked, 1);
  assert.deepEqual(metadata, styles.map((style, n) => ({ style, keyword_ids: n === 1 ? [] : [keyword.id] })));
  let paid = 0;
  await assert.rejects(classifySourceDraftCaptions({} as SupabaseClient, context, captions, {
    loadImages: async () => { throw new HttpError(409, 'Image changed'); }, loadKeywords: async () => catalog,
    call: async () => { paid++; return result(); },
  }), /Image changed/);
  assert.equal(paid, 0);
});

test('metadata context refuses changed revisions, mixed image versions and mismatched caption counts before AI', () => {
  assert.equal(sourceCaptionMetadataContext(context, context.id, 4).revision, 4);
  assert.throws(() => sourceCaptionMetadataContext(context, context.id, 3), error => error instanceof HttpError && error.status === 409);
  const invalid = structuredClone(context); invalid.options[2].image_updated_at = '2026-12-12T12:00:00.123457Z';
  assert.throws(() => sourceCaptionMetadataContext(invalid, context.id, 4));
  assert.throws(() => sourceCaptionMetadataContext({ ...context, options: [] }, context.id, 4));
});

test('exact draft-image reads avoid broad catalog pagination and preserve duplicate-content object identities', async () => {
  const calls: string[] = [];
  const client = createClient('https://fixture.supabase.co', 'test-key', { auth: { persistSession: false }, global: { fetch: async (url, init) => {
    const path = new URL(String(url)).pathname; calls.push(path);
    if (path.endsWith('/get_saved_image')) {
      const sent = JSON.parse(String(init?.body)); return Response.json(images.find(image => image.image.id === sent.p_image_id)!.image);
    }
    assert.equal(path, '/rest/v1/caption_image_description_sources');
    return Response.json(images.map(candidate => ({ image_id: candidate.image.id, image_updated_at: candidate.image.updatedAt,
      image_hash: 'a'.repeat(64), caption_image_descriptions: { description: candidate.description } })));
  } } });
  const selected = await loadSourceDraftImages(client, context.options);
  assert.deepEqual(selected.map(candidate => candidate.image.id), [id(1), id(2)]);
  assert.equal(calls.filter(path => path.endsWith('/get_saved_image')).length, 2);
  assert.ok(!calls.some(path => path.includes('list_storage')));
  assert.equal((await loadSourceCaptionKeywords(createClient('https://fixture.supabase.co', 'test-key', {
    auth: { persistSession: false }, global: { fetch: async () => Response.json({ keywords: catalog }) },
  }))).length, 2);
});

function apiFixture({ available = true, changed = false, fail = false } = {}) {
  const calls: { name: string; args: any }[] = []; let classifications = 0;
  const client = createClient('https://fixture.supabase.co', 'test-key', { auth: { persistSession: false }, global: { fetch: async (url, init) => {
    const name = new URL(String(url)).pathname.split('/').at(-1)!;
    calls.push({ name, args: JSON.parse(String(init?.body ?? '{}')) });
    if (name === 'admin_get_source_draft_capabilities') return available
      ? Response.json({ caption_options_per_image: 3, max_images: 3, max_options: 9, caption_metadata: true })
      : Response.json({ code: 'PGRST202' }, { status: 404 });
    if (name === 'admin_get_source_caption_metadata_context') return Response.json({ ...context, revision: changed ? 5 : 4 });
    assert.equal(name, 'admin_update_source_concept_draft_metadata'); return Response.json(context.id);
  } } });
  const dependencies = { classifySourceCaptions: async (_client, saved, captions) => {
    classifications++; assert.equal(saved.id, context.id); assert.equal(captions.length, context.options.length);
    if (fail) throw new HttpError(503, 'Classification temporarily unavailable');
    return captions.map((_caption, n) => ({ style: styles[n], keyword_ids: [] }));
  } } satisfies Pick<SourceGenerationDependencies, 'classifySourceCaptions'>;
  const run = (action = 'metadata', body: unknown = { expected_revision: 4 }) => sourceMemesResponse(new Request(`https://admin.example/api/source-memes/jobs/${context.id}/${action}`, {
    method: action === 'draft' ? 'PUT' : 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
  }), client, dependencies);
  return { calls, run, classified: () => classifications };
}

test('older drafts get styles and keywords through one optimistic save without generating new images or captions', async () => {
  const f = apiFixture(); assert.equal((await f.run()).status, 200); assert.equal(f.classified(), 1);
  const saved = f.calls.at(-1)!; assert.equal(saved.name, 'admin_update_source_concept_draft_metadata');
  assert.deepEqual(saved.args.p_captions, context.options.map(option => option.caption));
  assert.deepEqual(saved.args.p_metadata, styles.map(style => ({ style, keyword_ids: [] })));
  assert.deepEqual(saved.args.p_expected_revision, 4);
  assert.ok(!f.calls.some(call => call.name.includes('claim') || call.name.includes('publish')));
});

test('caption edits and refreshed metadata save together; setup, conflicts and AI failures never fall back to stale tags', async () => {
  const f = apiFixture();
  const captions = context.options.map((option, n) => n ? option.caption : 'One two three four five six seven eight nine');
  assert.equal((await f.run('draft', { generation_mode: 'concept', expected_revision: 4, captions })).status, 200);
  assert.deepEqual(f.calls.at(-1)!.args.p_captions, captions);
  for (const [settings, status, paid] of [[{ available: false }, 503, 0], [{ changed: true }, 409, 0], [{ fail: true }, 503, 1]] as const) {
    const denied = apiFixture(settings); assert.equal((await denied.run()).status, status); assert.equal(denied.classified(), paid);
    assert.ok(!denied.calls.some(call => call.name.startsWith('admin_update')));
  }
  const spoofed = apiFixture(); assert.equal((await spoofed.run('metadata', { expected_revision: 4, style: 'dry', keyword_ids: [] })).status, 400);
  assert.equal(spoofed.calls.length, 0);
});

test('draft reads resolve each saved keyword ID to its current name without generating or exposing catalog audit fields', async () => {
  const calls: string[] = [];
  const client = createClient('https://fixture.supabase.co', 'test-key', { auth: { persistSession: false }, global: { fetch: async url => {
    const name = new URL(String(url)).pathname.split('/').at(-1)!; calls.push(name);
    if (name === 'admin_get_source_queue_capabilities') return Response.json({ code: 'PGRST202' }, { status: 404 });
    if (name === 'admin_list_source_concept_drafts') return Response.json({ items: [{ id: id(10), latest_job: {
      id: context.id, generation_mode: 'concept', draft: { ...context, options: context.options.map(option => ({ ...option, style: 'wholesome', keyword_ids: [keyword.id] })) },
    } }], total: 1, offset: 0, limit: 20 });
    if (name === 'admin_get_source_draft_settings') return Response.json({ revision: 1, article_chain_id: id(20), event_chain_id: id(21), auto_enabled: true });
    if (name === 'admin_list_source_chains' || name === 'admin_list_source_concept_chains') return Response.json({ chains: [] });
    if (name === 'admin_get_source_draft_capabilities') return Response.json({ caption_options_per_image: 3, max_images: 3, max_options: 9, caption_metadata: true });
    if (name === 'admin_get_source_concept_publications') return Response.json({ publications: [] });
    assert.equal(name, 'admin_list_meme_keywords'); return Response.json({ keywords: catalog });
  } } });
  const response = await sourceMemesResponse(new Request('https://admin.example/api/source-memes?view=drafts'), client);
  assert.equal(response.status, 200); const page = await response.json();
  assert.equal(page.caption_metadata, true);
  assert.deepEqual(page.items[0].latest_job.draft.options[0].keywords, [{ id: keyword.id, name: keyword.name }]);
  assert.equal(calls.filter(name => name === 'admin_list_meme_keywords').length, 1);
  assert.ok(!calls.some(name => /update|claim|publish_source/.test(name)));
});

test('caption expansion retains seed text and positions and enforces three choices for exactly the saved images', () => {
  const seeds = [{ image_id: id(2), caption: '  This existing human caption has more than seven words.  ' },
    { image_id: id(1), caption: 'Existing second image.' }, { image_id: id(2), caption: 'Another existing option.' }];
  const value = [id(2), id(1)].map((imageId, index) => ({ template_id: imageId, reasoning: 'The saved image fits.',
    caption_options: [...seeds.filter(seed => seed.image_id === imageId).map(seed => ({ caption: seed.caption, style: 'dry', keyword_ids: [] })),
      ...Array.from({ length: 3 - seeds.filter(seed => seed.image_id === imageId).length }, (_, n) => ({ caption: `New angle ${index} choice ${n}.`, style: 'absurd', keyword_ids: [keyword.id] }))] }));
  const parse = (groups: unknown) => parseSourceCaptionMetadataOptions(groups, new Set([id(1), id(2)]), catalog, { count: 3, seeds });
  const parsed = parse(value); assert.equal(parsed.length, 6); assert.equal(parsed[0].caption, seeds[0].caption);
  for (const mutate of [
    (groups: typeof value) => { groups[0].caption_options[0].caption = seeds[0].caption.trim(); },
    (groups: typeof value) => { groups[0].caption_options.reverse(); },
    (groups: typeof value) => { groups[0].caption_options.pop(); },
    (groups: typeof value) => { groups[1].caption_options[2].caption = 'one two three four five six seven eight'; },
    (groups: typeof value) => { groups.reverse(); },
    (groups: typeof value) => { groups[1].template_id = id(3); },
    (groups: typeof value) => { groups.pop(); },
  ]) { const invalid = structuredClone(value); mutate(invalid); assert.throws(() => parse(invalid)); }
  assert.throws(() => parseSourceCaptionMetadataOptions(value, new Set([id(1), id(2)]), catalog, { seeds, existing: seeds }));
});
