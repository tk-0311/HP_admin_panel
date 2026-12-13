import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { defaultSourceConceptChain, parseSourceSuggestions, SourceSuggestions, type SourceSuggestionsResponse } from '../app/admin/SourceSuggestions';

const id = '11111111-1111-4111-8111-111111111111';
const chain = { id: '99999999-9999-4999-8999-999999999999', revision: 4 };
const response: SourceSuggestionsResponse = {
  version: 1, source_revision: 2, candidate_count: 20, missing_description_count: 0, partial_catalog: false,
  chain_id: chain.id, chain_revision: chain.revision, recommended_image_id: id,
  suggestions: [{
    image: { id, bucket: 'caption-images', name: 'owner/legacy.png', size: 1024, mime: 'image/png', updatedAt: '2026-12-11T12:00:00.123456+00:00', owned: false, previewUrl: `/api/saved-images/${id}/file?v=current` },
    reason: '<script>A relevant visual metaphor.</script>',
    caption: '<img src=x onerror=alert(1)>',
  }],
};

test('concept cards show full identity, recommendation, reasoning and one escaped caption while retaining the draft flow', () => {
  const parsed = parseSourceSuggestions(response, 2, chain);
  const markup = renderToStaticMarkup(createElement(SourceSuggestions, { result: parsed, selectedId: '', disabled: false, onSelect: () => {} }));
  assert.match(markup, new RegExp(id));
  assert.match(markup, /&lt;script&gt;A relevant visual metaphor\.&lt;\/script&gt;/);
  assert.match(markup, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(markup, /<script>|<img[^>]*onerror=/);
  assert.match(markup, /Caption concept/); assert.match(markup, /Recommended/);
  assert.match(markup, /Use this image/); assert.match(markup, /preview concepts/); assert.match(markup, /caption draft chain to create nine new caption options/);
  assert.doesNotMatch(markup, />Dry<|>Wholesome<|>Absurd<|Publish selected|Save draft changes/);
});

test('selected and disabled recommendation states remain accessible and report limited library coverage', () => {
  const markup = renderToStaticMarkup(createElement(SourceSuggestions, { result: { ...response, partial_catalog: true, missing_description_count: 3 }, selectedId: id, disabled: true, onSelect: () => {} }));
  assert.match(markup, /source-suggestion selected/); assert.match(markup, /aria-pressed="true"/);
  assert.match(markup, /disabled=""/); assert.match(markup, /Selected image/);
  assert.match(markup, /first described images in the library/); assert.match(markup, /3 images need descriptions/); assert.match(markup, /href="\/admin\/images"/);
});

test('stale revisions and malformed image or caption recommendations fail before they can become a selected template', () => {
  assert.throws(() => parseSourceSuggestions(response, 3, chain), /Refresh the source/);
  assert.throws(() => parseSourceSuggestions(response, 2, { ...chain, revision: 5 }), /Refresh the source/);
  assert.throws(() => parseSourceSuggestions(response, 2, { ...chain, id }), /Refresh the source/);
  const suggestion = response.suggestions[0];
  for (const suggestions of [
    [suggestion, suggestion], Array(4).fill(suggestion),
    [{ ...suggestion, image: { ...suggestion.image, id: 'invalid' } }],
    [{ ...suggestion, image: { ...suggestion.image, size: 3 * 1024 * 1024 + 1 } }],
    [{ ...suggestion, reason: 'x'.repeat(401) }],
    [{ ...suggestion, image: { ...suggestion.image, previewUrl: 'https://untrusted.example/template.png' } }],
    [{ ...suggestion, image: { ...suggestion.image, previewUrl: `https://admin.invalid/api/saved-images/${id}/file` } }],
    [{ ...suggestion, image: { ...suggestion.image, previewUrl: 'javascript:alert(1)' } }],
    [{ ...suggestion, image: { ...suggestion.image, previewUrl: '/api/saved-images/another-id/file' } }],
    [{ ...suggestion, caption: '' }], [{ ...suggestion, caption: 'x'.repeat(281) }],
    [{ ...suggestion, captions: [{ style: 'dry', caption: 'Legacy caption array' }] }],
  ]) assert.throws(() => parseSourceSuggestions({ ...response, suggestions }, 2, chain), /could not be verified/);
  for (const invalid of [{ ...response, version: 2 }, { ...response, candidate_count: -1 }, { ...response, candidate_count: 101 }, { ...response, candidate_count: 0 }, { ...response, suggestions: [] }, { ...response, partial_catalog: 'yes' }, { ...response, recommended_image_id: chain.id }, { ...response, extra: 'unexpected' }]) {
    assert.throws(() => parseSourceSuggestions(invalid, 2, chain), /could not be verified/);
  }
});

test('Unicode text bounds count visible code points and the result cannot exceed available candidates', () => {
  assert.throws(() => parseSourceSuggestions({ ...response, candidate_count: 0, suggestions: [] }, 2, chain), /could not be verified/);
  const second = { ...response.suggestions[0], image: { ...response.suggestions[0].image, id: '22222222-2222-4222-8222-222222222222', previewUrl: '/api/saved-images/22222222-2222-4222-8222-222222222222/file' } };
  assert.throws(() => parseSourceSuggestions({ ...response, candidate_count: 1, suggestions: [response.suggestions[0], second] }, 2, chain), /could not be verified/);
  assert.doesNotThrow(() => parseSourceSuggestions({ ...response, suggestions: [{ ...response.suggestions[0], caption: '🐈'.repeat(280) }] }, 2, chain));
  assert.doesNotThrow(() => parseSourceSuggestions({ ...response, suggestions: [{ ...response.suggestions[0], reason: '🐈'.repeat(400) }] }, 2, chain));
});

test('the recommended concept is independent from the user-selected image', () => {
  const second = { ...response.suggestions[0], image: { ...response.suggestions[0].image, id: '22222222-2222-4222-8222-222222222222', previewUrl: '/api/saved-images/22222222-2222-4222-8222-222222222222/file' }, caption: 'A second caption concept.' };
  const result = parseSourceSuggestions({ ...response, recommended_image_id: second.image.id, suggestions: [response.suggestions[0], second] }, 2, chain);
  const markup = renderToStaticMarkup(createElement(SourceSuggestions, { result, selectedId: id, disabled: false, onSelect: () => {} }));
  const articles = markup.match(/<article[\s\S]*?<\/article>/g)!;
  assert.equal(articles.length, 2); assert.match(articles[0], /Selected image/); assert.doesNotMatch(articles[0], /Recommended/);
  assert.match(articles[1], /Recommended/); assert.match(articles[1], /Use this image/);
});

test('concept chain defaults follow source kind and preserve an explicit available selection', () => {
  const generic = { id: 'generic', name: 'Campus concepts', revision: 1 };
  const news = { id: 'news', name: 'nEwS concepts', revision: 2 };
  const event = { id: 'event', name: ' Events concepts', revision: 3 };
  const article = { id: 'article', name: 'Article ideas', revision: 1 };
  assert.equal(defaultSourceConceptChain([generic, event, news], 'article')?.id, news.id);
  assert.equal(defaultSourceConceptChain([generic, news, event], 'event')?.id, event.id);
  assert.equal(defaultSourceConceptChain([generic, article], 'article')?.id, article.id);
  assert.equal(defaultSourceConceptChain([generic, news, event], 'event', news.id)?.id, news.id);
  assert.equal(defaultSourceConceptChain([generic, news], 'event', 'removed')?.id, generic.id);
  assert.equal(defaultSourceConceptChain([], 'article'), undefined);
});
