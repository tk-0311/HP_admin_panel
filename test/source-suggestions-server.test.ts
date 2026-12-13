import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { sourceSuggestionsResponse, type SourceSuggestionDependencies } from '../lib/source-suggestions-server';
import type { SourceSuggestionCatalog } from '../lib/source-suggestion-catalog';
import { ProviderError } from '../lib/ai-provider';
import { HttpError } from '../lib/server';

const sourceId = '11111111-1111-4111-8111-111111111111';
const userId = '22222222-2222-4222-8222-222222222222';
const chainId = '44444444-4444-4444-8444-444444444444';
const imageId = (n: number) => `33333333-3333-4333-8333-${String(n).padStart(12, '0')}`;
const source = { id: sourceId, revision: 4, eligible: true, latest_job: null, title: 'Campus adds study space', kind: 'article',
  url: 'https://www.columbiaspectator.com/story', body: 'The library will add ten desks.', published_on: '2026-12-11',
  private_note: 'do not send extra fields', image_urls: ['https://example.org/not-a-template.png'] };
const catalog = (count = 3, description = 'A person sweating over two buttons.'): SourceSuggestionCatalog => ({
  candidates: Array.from({ length: count }, (_, n) => ({ imageHash: String(n).padStart(64, '0'), description,
    image: { id: imageId(n), bucket: 'caption-images', name: `${userId}/private-name-${n}.png`, size: 1000, mime: 'image/png',
      updatedAt: '2026-12-11T12:00:00.123456Z', owned: true, previewUrl: `/api/saved-images/${imageId(n)}/file` } })),
  scanned: count, total: count, missingDescriptionCount: 2, partialCatalog: false,
});
const output = (count = 3) => ({ version: 1, chain_id: chainId, chain_revision: 2, model: 'saved-step-model',
  recommended_template_id: imageId(0), options: Array.from({ length: count }, (_, n) => ({
  template_id: imageId(n), reasoning: `The visible dilemma fits choosing a study spot ${n}.`,
  lines: [`Study spot dilemma ${n}`],
})) });
const validInput = { expected_revision: 4, chain_id: chainId, chain_revision: 2 };
function request(body: unknown = validInput, method = 'POST', id = sourceId) {
  return new Request(`https://admin.example/api/source-memes/${id}/suggestions`, {
    method, ...(method !== 'GET' ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}),
  });
}
function fixture(options: { rows?: unknown[]; rpcError?: string; catalog?: SourceSuggestionCatalog; result?: unknown;
  providerError?: Error; revalidationError?: Error; catalogError?: Error } = {}) {
  const reads: unknown[] = [], calls: { path: string; body: Record<string, unknown> }[] = [], revalidated: unknown[] = [];
  let catalogReads = 0;
  const client = { rpc: async (name: string, args: Record<string, unknown>) => {
    assert.equal(name, 'admin_list_source_memes');
    assert.deepEqual(args, { p_view: 'sources', p_kind: 'all', p_offset: 0, p_source_id: sourceId });
    const index = reads.length; reads.push(args);
    return options.rpcError ? { error: { code: options.rpcError, message: 'private database detail' } }
      : { data: { items: options.rows ? options.rows[Math.min(index, options.rows.length - 1)] : [source] }, error: null };
  } } as unknown as SupabaseClient;
  const dependencies: SourceSuggestionDependencies = {
    loadCatalog: async (c, u) => { assert.equal(c, client); assert.equal(u, userId); catalogReads++;
      if (options.catalogError) throw options.catalogError; return options.catalog ?? catalog(); },
    call: async (c, path, body) => { assert.equal(c, client); calls.push({ path, body });
      if (options.providerError) throw options.providerError; return (options.result ?? output()) as Record<string, unknown>; },
    revalidateImages: async (c, candidates) => { assert.equal(c, client); revalidated.push(...candidates);
      if (options.revalidationError) throw options.revalidationError; },
  };
  return { client, dependencies, reads, calls, revalidated, catalogReads: () => catalogReads,
    run: (req = request()) => sourceSuggestionsResponse(req, client, userId, dependencies) };
}

test('suggestions use factual source context and described images, then recheck both versions without saving drafts', async () => {
  const f = fixture(), response = await f.run(), result = await response.json();
  assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal(result.source_revision, 4); assert.equal(result.candidate_count, 3); assert.equal(result.missing_description_count, 2);
  assert.equal(result.partial_catalog, false); assert.equal(result.suggestions.length, 3);
  assert.deepEqual(result.suggestions[0].image, catalog().candidates[0].image);
  assert.equal(result.suggestions[0].caption, 'Study spot dilemma 0');
  assert.equal(result.chain_id, chainId); assert.equal(result.chain_revision, 2); assert.equal(result.recommended_image_id, imageId(0));
  assert.equal(f.reads.length, 2); assert.equal(f.revalidated.length, 3); assert.equal(f.catalogReads(), 1);
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].path, '/api/v1/source-concepts');
  assert.equal(f.calls[0].body.chain_id, chainId); assert.equal(f.calls[0].body.revision, 2);
  const context = JSON.parse(f.calls[0].body.source_context as string);
  assert.equal(context.title, source.title); assert.equal(context.body, source.body);
  assert.equal(context.private_note, undefined); assert.equal(context.image_urls, undefined);
  assert.deepEqual(f.calls[0].body.templates, catalog().candidates.map(candidate => ({ id: candidate.image.id,
    name: `Meme image ${candidate.image.id}`, description: candidate.description, required_lines: 1 })));
  assert.doesNotMatch(JSON.stringify(f.calls[0].body), /private-name|previewUrl|imageHash|base64/);
});

test('invalid request bodies and methods are rejected before any source, catalog or provider call', async () => {
  for (const body of [{}, null, { expected_revision: 4 }, { ...validInput, expected_revision: 0 }, { ...validInput, expected_revision: 4.5 },
    { ...validInput, expected_revision: '4' }, { ...validInput, expected_revision: 2147483648 }, { ...validInput, templates: [] },
    { ...validInput, chain_id: 'missing' }, { ...validInput, chain_revision: 0 }, { ...validInput, chain_revision: '2' },
    { ...validInput, chain_revision: 1.5 }, { ...validInput, chain_revision: 2147483648 }, { expected_revision: 'x'.repeat(1100) }]) {
    const f = fixture(), response = await f.run(request(body));
    assert.equal(response.status, 400); assert.equal(f.reads.length, 0); assert.equal(f.catalogReads(), 0); assert.equal(f.calls.length, 0);
  }
  const f = fixture(); assert.equal((await f.run(request({}, 'GET'))).status, 405); assert.equal(f.reads.length, 0);
});

test('current SQL eligibility, revision, ownership and active lease prevent unnecessary paid execution', async () => {
  for (const [row, status] of [[[], 404], [[{ ...source, revision: 5 }], 409], [[{ ...source, eligible: false }], 409],
    [[{ ...source, latest_job: { can_manage: false, status: 'draft_ready' } }], 403],
    ...['processing', 'queued', 'generating'].map(status => [[{ ...source, latest_job: { can_manage: true, status } }], 409])] as [unknown[], number][]) {
    const f = fixture({ rows: [row] }); assert.equal((await f.run()).status, status); assert.equal(f.calls.length, 0); assert.equal(f.catalogReads(), 0);
  }
  const f = fixture({ rows: [[{ ...source, latest_job: { can_manage: true, status: 'processing', lease_active: false } }]] });
  assert.equal((await f.run()).status, 200);
});

test('missing descriptions require filling the library instead of analyzing images during suggestions', async () => {
  const f = fixture({ catalog: catalog(0) }), response = await f.run();
  assert.equal(response.status, 409); assert.match((await response.json()).error, /Fill|fill/);
  assert.equal(f.calls.length, 0); assert.equal(f.revalidated.length, 0);
});

test('unknown images, duplicate ideas and malformed provider outputs are never returned as selectable images', async () => {
  const changed = (fn: (value: ReturnType<typeof output>) => void) => { const value = output(); fn(value); return value; };
  const invalid = [changed(v => { v.options = []; }), { ...output(), options: {} },
    changed(v => { v.chain_id = imageId(0); }), changed(v => { v.chain_revision = 1; }),
    changed(v => { v.recommended_template_id = imageId(1); }),
    changed(v => { v.options[0].template_id = imageId(99); }),
    changed(v => { v.options[1].template_id = imageId(0); }),
    changed(v => { v.options[0].reasoning = 'x'.repeat(401); }),
    changed(v => { v.options[0].lines.push('Another line'); }),
    changed(v => { v.options[0].lines.pop(); }),
    changed(v => { v.options[0].lines[0] = 'x'.repeat(281); }),
    changed(v => { v.options[0].lines[0] = 'one two three four five six seven eight'; }),
    changed(v => { v.options[0].lines[0] = 'line one\nline two'; }),
    changed(v => { v.options[1].lines[0] = v.options[0].lines[0]; }),
    changed(v => { Object.assign(v.options[0], { image_url: 'https://untrusted.example/image' }); })];
  for (const result of invalid) {
    const f = fixture({ result }); assert.equal((await f.run()).status, 502); assert.equal(f.revalidated.length, 0);
  }
  const unicode = output(1); unicode.options[0].lines[0] = '😀'.repeat(280);
  assert.equal((await fixture({ result: unicode }).run()).status, 200);
});

test('a changed source or replaced image during generation invalidates the recommendations', async () => {
  const changed = fixture({ rows: [[source], [{ ...source, revision: 5 }]] });
  assert.equal((await changed.run()).status, 409); assert.equal(changed.calls.length, 1); assert.equal(changed.revalidated.length, 0);
  const replaced = fixture({ revalidationError: new HttpError(409, 'A recommended image changed.') });
  assert.equal((await replaced.run()).status, 409); assert.equal(replaced.calls.length, 1);
});

test('escaped catalog payload and long descriptions stay within the shared request budget', async () => {
  const f = fixture({ catalog: catalog(100, '"'.repeat(10000)) });
  const response = await f.run(), result = await response.json(); assert.equal(response.status, 200);
  const body = f.calls[0].body; assert.ok(JSON.stringify({ source_context: body.source_context, templates: body.templates }).length <= 30000);
  assert.ok(JSON.stringify({ source: JSON.parse(body.source_context as string), templates: body.templates,
    caption_layout: { mode: 'below_image', required_lines: 1 } }).length <= 32000);
  const templates = body.templates as { id: string; description: string }[];
  assert.ok(templates.length < 100); assert.ok(templates.every(template => template.description.length === 800));
  assert.equal(result.candidate_count, templates.length); assert.equal(result.partial_catalog, true);
  const split = fixture({ catalog: catalog(3, 'x'.repeat(799) + '😀') });
  assert.equal((await split.run()).status, 200);
  assert.equal(((split.calls[0].body.templates as any[])[0].description as string).isWellFormed(), true);
});

test('failures retain safe useful statuses and never expose database or unexpected exception details', async () => {
  for (const [code, status] of [['42501', 403], ['XX000', 503]] as const) {
    const f = fixture({ rpcError: code }), response = await f.run(); assert.equal(response.status, status);
    assert.doesNotMatch((await response.json()).error, /private database/); assert.equal(f.calls.length, 0);
  }
  for (const [error, status] of [[new ProviderError('Allowance reached.', 429), 429], [new ProviderError('Service unavailable.'), 503],
    [new Error('private unexpected detail'), 500]] as const) {
    const f = fixture({ providerError: error }), response = await f.run(); assert.equal(response.status, status);
    assert.doesNotMatch((await response.json()).error, /private unexpected/);
  }
});
