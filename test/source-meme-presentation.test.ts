import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SourcePreview, sourceCapabilities, sourceCaptionChoiceUpgradeCapabilities, sourceConceptSelectionKey, sourceDate, sourceLink, type SourceItem, type SourceJob } from '../app/admin/SourceMemePresentation';

const article: SourceItem = { id: 'source', kind: 'article', title: '<script>untrusted title</script>', url: 'https://news.example/campus', body: '<img src=x onerror=alert(1)>', location: null, published_at: null, published_on: '2026-12-11', starts_at: null, ends_at: null, event_status: null, revision: 1, status: 'ready', eligible: true, latest_job: null };
const job: SourceJob = { id: 'job', status: 'draft_ready', chain_id: 'chain', chain_revision: 3, image_id: 'image', image_path: 'admin/template.png', error: null, draft: { id: 'draft', revision: 2, captions: Array.from({ length: 9 }, (_, i) => `Caption ${i + 1}`), style: 'mixed', image_path: 'admin/template.png', image_url: '/api/saved-images/image/file' }, published_generation_id: null, owner_user_id: 'admin', can_manage: true, retryable: false };

test('source preview presents scraped text as text and links only to web pages', () => {
  const markup = renderToStaticMarkup(createElement(SourcePreview, { item: article }));
  assert.match(markup, /&lt;script&gt;untrusted title&lt;\/script&gt;/);
  assert.match(markup, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(markup, /<script>|<img /);
  assert.match(markup, /href="https:\/\/news.example\/campus"/);
  assert.match(markup, /rel="noopener noreferrer"/);
  for (const value of ['javascript:alert(1)', 'data:text/html,bad', '//elsewhere.example', 'https://user:secret@news.example/']) {
    assert.equal(sourceLink(value), null);
    assert.doesNotMatch(renderToStaticMarkup(createElement(SourcePreview, { item: { ...article, url: value } })), /Read original source/);
  }
});

test('article calendar dates do not shift and event timestamps use New York time', () => {
  assert.equal(sourceDate(article), 'Dec 11, 2026');
  const event = { ...article, kind: 'event' as const, published_on: null, starts_at: '2026-12-12T00:30:00Z' };
  assert.match(sourceDate(event), /Dec 11, 2026/);
  assert.match(sourceDate(event), /7:30 PM EST/);
  assert.equal(sourceDate({ ...event, starts_at: null }), 'Event time unavailable');
  assert.equal(sourceDate({ ...article, published_on: null }), 'Publication date unavailable');
});

test('another admin and historical entries remain read-only', () => {
  for (const state of ['draft_ready', 'failed', 'stale', 'published', 'processing']) {
    for (const [item, history] of [
      [{ ...article, latest_job: { ...job, status: state, can_manage: false, retryable: true } }, false],
      [{ ...article, latest_job: { ...job, status: state, retryable: true } }, true],
    ] as const) {
      const permissions = sourceCapabilities(item, history);
      assert.equal(permissions.generate, false, state);
      assert.equal(permissions.regenerate, false, state);
      assert.equal(permissions.edit, false, state);
      assert.equal(permissions.publish, false, state);
      assert.equal(permissions.skip, false, state);
    }
  }
});

test('generation recovery follows server retry eligibility while new jobs remain explicit', () => {
  const active = { ...article, latest_job: { ...job, generation_mode: 'concept' as const, draft: null, status: 'processing' } };
  assert.equal(sourceCapabilities(active).pending, true);
  assert.equal(sourceCapabilities(active).generate, false);
  assert.equal(sourceCapabilities(active).regenerate, false);
  assert.equal(sourceCapabilities(active).skip, false);
  const expired = { ...active, latest_job: { ...active.latest_job, retryable: true, lease_active: false } };
  assert.equal(sourceCapabilities(expired).pending, false);
  assert.equal(sourceCapabilities(expired).generate, true);
  assert.equal(sourceCapabilities(expired).skip, true);
  const expiredExhausted = { ...expired, latest_job: { ...expired.latest_job, retryable: false, attempt_count: 3 } };
  assert.equal(sourceCapabilities(expiredExhausted).pending, false);
  assert.equal(sourceCapabilities(expiredExhausted).generate, false);
  assert.equal(sourceCapabilities(expiredExhausted).regenerate, false);
  const failed = { ...article, latest_job: { ...job, generation_mode: 'concept' as const, draft: null, status: 'failed', retryable: true } };
  assert.equal(sourceCapabilities(failed).generate, true);
  assert.equal(sourceCapabilities(failed).regenerate, true);
  assert.equal(sourceCapabilities(failed).skip, true);
  const exhausted = { ...failed, latest_job: { ...failed.latest_job, retryable: false } };
  assert.equal(sourceCapabilities(exhausted).generate, false);
  assert.equal(sourceCapabilities(exhausted).regenerate, true);
  assert.equal(sourceCapabilities({ ...exhausted, latest_job: { ...exhausted.latest_job, attempt_count: 3 } }).regenerate, false);
});

test('stale drafts and expired sources cannot be published', () => {
  const draft = { ...article, latest_job: job };
  assert.equal(sourceCapabilities(draft).edit, true);
  assert.equal(sourceCapabilities(draft).publish, true);
  assert.equal(sourceCapabilities(draft).skip, true);
  assert.equal(sourceCapabilities({ ...draft, eligible: false }).publish, false);
  assert.equal(sourceCapabilities({ ...draft, eligible: false }).generate, false);
  const stale = { ...draft, latest_job: { ...job, status: 'stale' } };
  assert.equal(sourceCapabilities(stale).edit, false);
  assert.equal(sourceCapabilities(stale).publish, false);
  assert.equal(sourceCapabilities(stale).regenerate, false);
  assert.equal(sourceCapabilities({ ...stale, latest_job: { ...stale.latest_job, generation_mode: 'concept', draft: null } }).regenerate, true);
  assert.equal(sourceCapabilities(stale).skip, true);
  assert.equal(sourceCapabilities({ ...draft, latest_job: { ...job, status: 'published' } }).skip, false);
  assert.equal(sourceCapabilities({ ...article, status: 'skipped', eligible: false }).skip, false);
  assert.equal(sourceCapabilities(article).generate, true);
  assert.equal(sourceCapabilities(article).skip, true);
});

test('new automatic drafts can be reviewed by an authorized admin while legacy generation controls stay retired', () => {
  const automatic = { ...article, latest_job: { ...job, generation_mode: 'concept' as const, owner_user_id: 'background-worker', draft: { id: 'concept-draft', revision: 1, recommended_image_id: 'image', options: [{ image_id: 'image', image_path: 'owner/image.png', image_updated_at: '2026-12-12T12:00:00Z', image_url: '/api/saved-images/image/file', caption: 'An image caption', reason: 'A relevant image.' }] } } };
  assert.equal(sourceCapabilities(automatic).edit, true); assert.equal(sourceCapabilities(automatic).publish, true);
  assert.equal(sourceCapabilities(automatic, true).publish, false);
  for (const status of ['failed', 'processing', 'stale', 'published']) {
    const legacy: SourceItem = { ...article, latest_job: { ...job, status, retryable: true, lease_active: false } };
    assert.equal(sourceCapabilities(legacy).generate, false); assert.equal(sourceCapabilities(legacy).regenerate, false);
  }
  assert.equal(sourceCapabilities({ ...automatic, latest_job: { ...automatic.latest_job, status: 'published', draft: null } }).regenerate, false);
});

test('local funny picks survive caption saves and reset for a regenerated draft', () => {
  const automatic: SourceJob = { ...job, generation_mode: 'concept', attempt_count: 1, draft: {
    id: 'concept-draft', revision: 1, recommended_image_id: 'image', options: [{ image_id: 'image', image_path: 'owner/image.png', image_updated_at: '2026-12-12T12:00:00Z', image_url: '/api/saved-images/image/file', caption: 'Original caption', reason: 'A relevant image.' }],
  } };
  const edited: SourceJob = { ...automatic, draft: { ...automatic.draft!, revision: 2, options: automatic.draft!.options.map(option => ({ ...option, caption: 'Edited caption' })) } };
  assert.equal(sourceConceptSelectionKey(edited), sourceConceptSelectionKey(automatic));
  assert.notEqual(sourceConceptSelectionKey({ ...automatic, attempt_count: 2 }), sourceConceptSelectionKey(automatic));
  assert.equal(sourceConceptSelectionKey(job), null); assert.equal(sourceConceptSelectionKey(null), null);
});

test('old exhausted drafts can add caption choices without opening the generation retry budget', () => {
  const concept: SourceJob = { ...job, generation_mode: 'concept', attempt_count: 3, retryable: false, draft: {
    id: 'concept-draft', revision: 6, recommended_image_id: 'image', options: [{ image_id: 'image', image_path: 'owner/image.png', image_updated_at: '2026-12-12T12:00:00Z', image_url: '/api/saved-images/image/file', caption: 'Existing caption', reason: 'A relevant image.' }],
  } };
  const item = { ...article, latest_job: concept };
  assert.equal(sourceCapabilities(item).regenerate, false);
  assert.deepEqual(sourceCaptionChoiceUpgradeCapabilities(item, true), { available: true, processing: false, canUpgrade: true });
  const neverStarted: SourceJob = { ...concept, caption_choice_upgrade: { status: null, attempt_count: 0, lease_active: false, can_upgrade: true } };
  assert.deepEqual(sourceCaptionChoiceUpgradeCapabilities({ ...item, latest_job: neverStarted }, true), { available: true, processing: false, canUpgrade: true });
  for (const enabled of [false, undefined]) assert.equal(sourceCaptionChoiceUpgradeCapabilities(item, enabled).available, false);
  assert.equal(sourceCaptionChoiceUpgradeCapabilities(item, true, true).available, false);
  assert.equal(sourceCaptionChoiceUpgradeCapabilities({ ...item, eligible: false }, true).available, false);
  assert.equal(sourceCaptionChoiceUpgradeCapabilities({ ...item, latest_job: { ...concept, can_manage: false } }, true).available, false);
  for (const status of ['published', 'stale', 'failed']) assert.equal(sourceCaptionChoiceUpgradeCapabilities({ ...item, latest_job: { ...concept, status } }, true).available, false);
  const full = { ...concept, draft: { ...concept.draft!, options: Array.from({ length: 3 }, (_, index) => ({ ...concept.draft!.options[0], caption: `Caption ${index}` })) } };
  assert.equal(sourceCaptionChoiceUpgradeCapabilities({ ...item, latest_job: full }, true).available, false);
  for (const upgrade of [
    { status: 'processing' as const, attempt_count: 1, lease_active: true, can_upgrade: false },
    { status: 'failed' as const, attempt_count: 3, lease_active: false, can_upgrade: false },
  ]) {
    const permissions = sourceCaptionChoiceUpgradeCapabilities({ ...item, latest_job: { ...concept, caption_choice_upgrade: upgrade } }, true);
    assert.equal(permissions.available, true);
    assert.equal(permissions.canUpgrade, false);
    assert.equal(permissions.processing, upgrade.lease_active);
  }
});

test('appending choices preserves the cached picks and their original option indices', () => {
  const concept: SourceJob = { ...job, generation_mode: 'concept', attempt_count: 3, draft: {
    id: 'concept-draft', revision: 6, recommended_image_id: 'image-a', options: ['a', 'b'].map(image => ({ image_id: `image-${image}`, image_path: `owner/${image}.png`, image_updated_at: '2026-12-12T12:00:00Z', image_url: `/api/saved-images/image-${image}/file`, caption: `Existing caption ${image}`, reason: 'A relevant image.' })),
  } };
  const original = concept.draft!.options;
  const appended: SourceJob = { ...concept, caption_choice_upgrade: { status: 'completed', attempt_count: 1, lease_active: false, can_upgrade: false }, draft: {
    ...concept.draft!, revision: 7, options: [...original, ...original.flatMap(option => [1, 2].map(index => ({ ...option, caption: `New caption ${option.image_id} ${index}` })))],
  } };
  const savedPicks = new Map([[sourceConceptSelectionKey(concept), [0, 1]]]);
  assert.equal(sourceConceptSelectionKey(appended), sourceConceptSelectionKey(concept));
  const picks = savedPicks.get(sourceConceptSelectionKey(appended))!;
  assert.deepEqual(picks.map(index => appended.draft!.options[index]), original);
});
