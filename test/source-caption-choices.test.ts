import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { runSourceCaptionChoiceUpgrade, type SourceCaptionChoiceDependencies } from '../lib/source-caption-choices';
import type { SourceCaptionMetadataContext, SourceCaptionMetadata } from '../lib/source-caption-metadata';
import type { SourceSuggestionCandidate } from '../lib/source-suggestion-catalog';
import { HttpError } from '../lib/server';
import { ProviderError } from '../lib/ai-provider';

const id = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`;
const keyword = { id: id(70), name: 'Academics', description: 'Classes, exams and studying.', active: true };
const images: SourceSuggestionCandidate[] = [1, 2].map(n => ({ image: { id: id(n), bucket: 'caption-images',
  name: `owner/${n}.png`, updatedAt: '2026-12-12T12:00:00.123456Z', size: 1000, mime: 'image/png',
  owned: true, previewUrl: '/private-image' }, imageHash: String(n).repeat(64), description: `A saved visual dilemma ${n}.` }));
const context: SourceCaptionMetadataContext = { id: id(9), revision: 6, chain_id: id(20), chain_revision: 3,
  source_snapshot: { kind: 'article', title: 'Study spaces', body: 'The library announces study spaces.', published_on: '2026-12-12' },
  options: [images[0], images[1], images[0]].map((candidate, n) => ({ image_id: candidate.image.id,
    image_path: candidate.image.name, image_updated_at: candidate.image.updatedAt,
    caption: n === 0 ? 'This existing human caption has more than seven words and must stay.' : `Saved original joke ${n}`,
    reason: `Original reason at position ${n}.` })) };
const claim = { ...context, token: id(30), attempt_count: 3 };
function output() {
  return { version: 1, chain_id: context.chain_id, chain_revision: context.chain_revision, model: 'gemini-3.1-flash-lite',
    recommended_template_id: id(1), options: [1, 2].map(image => ({ template_id: id(image), reasoning: 'Changed model reasoning is ignored.',
      caption_options: [
        ...context.options.filter(option => option.image_id === id(image)).map(option => ({ caption: option.caption, style: 'dry', keyword_ids: [keyword.id] })),
        ...Array.from({ length: 3 - context.options.filter(option => option.image_id === id(image)).length }, (_, index) => ({
          caption: `New image ${image} joke ${index}`, style: 'absurd', keyword_ids: [] as string[],
        })),
      ],
    })) };
}
type RpcCall = { name: string; args: Record<string, unknown> };
function fixture({ result = output(), claimData = claim as unknown, claimError = '', finishError = '' } = {}) {
  const calls: RpcCall[] = [], studio: Record<string, unknown>[] = [], checked: string[] = [];
  const client = { rpc: async (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args });
    if (name === 'admin_claim_source_caption_choices') return { data: claimData, error: claimError ? { code: claimError } : null };
    if (name === 'admin_finish_source_caption_choices') return { data: context.id, error: finishError ? { code: finishError } : null };
    assert.equal(name, 'admin_fail_source_caption_choices'); return { data: null, error: null };
  } } as unknown as SupabaseClient;
  const deps: SourceCaptionChoiceDependencies = {
    loadImages: async (c, options) => { assert.equal(c, client); assert.deepEqual(options, context.options); return images; },
    loadKeywords: async () => [keyword],
    call: async (c, path, body) => { assert.equal(c, client); assert.equal(path, '/api/v1/source-concepts'); studio.push(body); return result; },
    revalidateImages: async (_client, selected) => { checked.push(...selected.map(candidate => candidate.image.id)); },
  };
  return { calls, studio, checked, deps, run: () => runSourceCaptionChoiceUpgrade(client, context.id, context.revision, deps) };
}

test('an independent upgrade retains the original flat positions and human wording, appending to three choices for each exact image', async () => {
  const f = fixture(); assert.deepEqual(await f.run(), { draft_id: context.id });
  assert.deepEqual(f.calls.map(call => call.name), ['admin_claim_source_caption_choices', 'admin_finish_source_caption_choices']);
  assert.deepEqual(f.calls[0].args, { p_job_id: context.id, p_expected_revision: context.revision });
  assert.equal(f.studio.length, 1); assert.equal(f.studio[0].revision, context.chain_revision);
  assert.equal(f.studio[0].caption_options_per_image, 3); assert.equal(f.studio[0].caption_metadata, true);
  assert.deepEqual(f.studio[0].seed_captions, context.options.map(option => ({ template_id: option.image_id, caption: option.caption })));
  assert.equal(f.studio[0].existing_captions, undefined);
  assert.doesNotMatch(JSON.stringify(f.studio), /image_path|owner\/|image_hash|base64|private-image/);
  const finished = f.calls.at(-1)!;
  assert.equal(finished.args.p_token, claim.token); assert.equal(finished.args.p_model, output().model);
  const options = finished.args.p_options as (SourceCaptionMetadataContext['options'][number] & SourceCaptionMetadata)[];
  assert.equal(options.length, 6);
  assert.deepEqual(options.slice(0, 3), context.options.map(option => ({ ...option, style: 'dry', keyword_ids: [keyword.id] })));
  assert.deepEqual(options.map(option => option.image_id), [id(1), id(2), id(1), id(1), id(2), id(2)]);
  for (const option of options.slice(3)) {
    const original = context.options.find(seed => seed.image_id === option.image_id)!;
    assert.equal(option.image_path, original.image_path); assert.equal(option.image_updated_at, original.image_updated_at);
    assert.equal(option.reason, original.reason); assert.equal(option.style, 'absurd');
  }
  assert.deepEqual(f.checked, [id(1), id(2)]);
  assert.ok(!f.calls.some(call => /claim_source_concept_draft|publish|update_source/.test(call.name)));
});

test('denied, stale or malformed claims stop before AI and cleanup uses only verified lease tokens', async () => {
  for (const [code, status] of [['42501', 403], ['PGRST202', 503], ['40001', 409], ['22023', 409], ['P0002', 404]] as const) {
    const f = fixture({ claimError: code });
    await assert.rejects(f.run(), error => error instanceof HttpError && error.status === status);
    assert.equal(f.studio.length, 0); assert.equal(f.calls.length, 1);
  }
  for (const claimData of [null, { ...claim, token: 'invalid' }]) {
    const f = fixture({ claimData }); await assert.rejects(f.run(), HttpError);
    assert.equal(f.studio.length, 0); assert.equal(f.calls.length, 1);
  }
  for (const claimData of [{ ...claim, revision: 7 }, { ...claim, options: [] }]) {
    const f = fixture({ claimData }); await assert.rejects(f.run(), HttpError);
    assert.equal(f.studio.length, 0); assert.equal(f.calls.length, 2);
    assert.equal(f.calls[1].name, 'admin_fail_source_caption_choices'); assert.equal(f.calls[1].args.p_token, claim.token);
  }
});

test('rewritten seeds, wrong counts, foreign IDs and invalid metadata cannot overwrite saved choices', async () => {
  const mutations = [
    (value: ReturnType<typeof output>) => { value.chain_revision++; },
    (value: ReturnType<typeof output>) => { value.recommended_template_id = id(2); },
    (value: ReturnType<typeof output>) => { value.options[0].template_id = id(99); },
    (value: ReturnType<typeof output>) => { value.options.pop(); },
    (value: ReturnType<typeof output>) => { value.options[0].caption_options.pop(); },
    (value: ReturnType<typeof output>) => { value.options[0].caption_options[0].caption = 'Rewrite the original'; },
    (value: ReturnType<typeof output>) => { value.options[0].caption_options[2].caption = 'one two three four five six seven eight'; },
    (value: ReturnType<typeof output>) => { value.options[0].caption_options[0].style = 'sarcastic'; },
    (value: ReturnType<typeof output>) => { value.options[0].caption_options[0].keyword_ids = [id(99)]; },
    (value: ReturnType<typeof output>) => { value.options[1].caption_options[1].caption = value.options[0].caption_options[2].caption; },
  ];
  for (const mutate of mutations) {
    const result = output(); mutate(result); const f = fixture({ result });
    await assert.rejects(f.run(), error => error instanceof HttpError && error.status === 502);
    assert.equal(f.checked.length, 0);
    assert.deepEqual(f.calls.map(call => call.name), ['admin_claim_source_caption_choices', 'admin_fail_source_caption_choices']);
    assert.equal(f.calls[1].args.p_job_id, context.id); assert.equal(f.calls[1].args.p_token, claim.token);
  }
});

test('missing descriptions stop before AI, and changed images or expired leases prevent final saves', async () => {
  const missing = fixture(); missing.deps.loadImages = async () => { throw new HttpError(409, 'A current image description is required.'); };
  await assert.rejects(missing.run(), /description is required/); assert.equal(missing.studio.length, 0);
  assert.equal(missing.calls.at(-1)?.name, 'admin_fail_source_caption_choices');
  const replaced = fixture(); replaced.deps.revalidateImages = async () => { throw new HttpError(409, 'The image changed.'); };
  await assert.rejects(replaced.run(), /image changed/); assert.equal(replaced.studio.length, 1);
  assert.ok(!replaced.calls.some(call => call.name === 'admin_finish_source_caption_choices'));
  const expired = fixture({ finishError: '40001' });
  await assert.rejects(expired.run(), error => error instanceof HttpError && error.status === 409);
  assert.equal(expired.calls.at(-1)?.args.p_token, claim.token);
});

test('provider failures retain useful errors while unexpected failures are redacted in token-scoped cleanup', async () => {
  for (const error of [new ProviderError('Provider temporarily unavailable.', 503), new Error('secret-provider-raw-data')]) {
    const f = fixture(); f.deps.call = async () => { throw error; };
    await assert.rejects(f.run(), failure => failure === error);
    const cleanup = f.calls.at(-1)!; assert.equal(cleanup.name, 'admin_fail_source_caption_choices');
    assert.equal(cleanup.args.p_token, claim.token); assert.doesNotMatch(String(cleanup.args.p_error), /secret-provider-raw-data/);
    if (error instanceof ProviderError) assert.equal(cleanup.args.p_error, error.message);
    assert.ok(!f.calls.some(call => call.name === 'admin_finish_source_caption_choices'));
  }
});
