import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { test } from 'node:test';
import { sourceCapabilities, sourceLifecycleRequest, type SourceItem, type SourceJob } from '../app/admin/SourceMemePresentation';

// CSS is bundled by Next; these tests render the actual workflow components.
const require = createRequire(import.meta.url);
require.extensions['.css'] = () => {};
const id = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`;
const source: SourceItem = { id: id(1), kind: 'event', title: 'A future event', url: 'https://events.columbia.edu/event', body: 'Gathered event details.',
  location: 'Campus', published_at: null, starts_at: '2027-01-20T15:00:00Z', ends_at: null, event_status: 'CONFIRMED', revision: 4,
  status: 'waiting', eligible: true, auto_eligible: false, deleted_at: null, can_delete: true, can_restore: false, latest_job: null };
const failed: SourceJob = { id: id(2), generation_mode: 'concept', status: 'failed', chain_id: id(3), chain_revision: 3,
  image_id: null, image_path: null, error: 'Earlier generation failed.', draft: null, published_generation_id: null,
  owner_user_id: id(4), can_manage: true, retryable: false, manual_retryable: true, attempt_count: 3, lease_active: false };
const noop = () => {};
async function editor(item: SourceItem, extra: Record<string, unknown> = {}) {
  const { SourceEditor } = await import('../app/admin/SourcesPanel');
  return renderToStaticMarkup(createElement(SourceEditor, { item, chains: [{ id: id(3), name: 'Events chain', revision: 3 }],
    settings: { revision: 1, article_chain_id: id(3), event_chain_id: id(3), auto_enabled: true },
    setupRequired: false, csrf: 'fixture-csrf', history: false, refreshing: false, sourceDeletionEnabled: true,
    onChanged: noop, onFailure: noop, onBusy: noop, ...extra }));
}

test('workflow navigation offers Drafts to review, All sources, and History', async () => {
  const { default: SourcesPanel } = await import('../app/admin/SourcesPanel');
  const markup = renderToStaticMarkup(createElement(SourcesPanel, { csrf: 'fixture-csrf' }));
  assert.match(markup, />Drafts to review<\/button>/); assert.match(markup, />History<\/button>/); assert.match(markup, />All sources<\/button>/);
  assert.match(markup, /Source type<select/); assert.match(markup, />News<\/option>/); assert.match(markup, />Events<\/option>/);
  assert.doesNotMatch(markup, /Status on this page|All statuses|Needs a draft<\/button>|Deleted sources<\/button>|Upcoming events use the next seven days/);
  assert.doesNotMatch(markup, /Confirmed upcoming events enter automatic preparation within 14 days/);
});

test('manual drafting of a later confirmed event remains available while automatic preparation waits', async () => {
  const markup = await editor(source);
  assert.match(markup, /Automatic preparation starts when this event is within 14 days/);
  assert.match(markup, /Uses Events chain/);
  assert.doesNotMatch(markup, /The prompt chain chooses the images and captions|Drafts are saved automatically after generation/);
  assert.match(markup, /<button[^>]*>Generate draft now<\/button>/);
  assert.doesNotMatch(markup, /<button[^>]*disabled=""[^>]*>Generate draft now<\/button>/);
  const setup = await editor(source, { sourceDeletionEnabled: false });
  assert.doesNotMatch(setup, /within 14 days|Delete source<\/button>/);
});

test('an explicit manual retry capability permits an undrafted source beyond its automatic retry budget', async () => {
  const item = { ...source, latest_job: failed };
  assert.equal(sourceCapabilities(item).generate, true);
  assert.match(await editor(item), />Retry draft generation<\/button>/);
  for (const variant of [
    { ...item, latest_job: { ...failed, manual_retryable: false } },
    { ...item, latest_job: { ...failed, can_manage: false } },
    { ...item, latest_job: { ...failed, status: 'processing', lease_active: true } },
    { ...item, latest_job: { ...failed, status: 'published' } },
    { ...item, eligible: false },
    { ...item, deleted_at: '2026-12-12T17:00:00Z' },
  ]) assert.equal(sourceCapabilities(variant).generate, false);
  assert.equal(sourceCapabilities(item, true).generate, false);
  const legacy: SourceJob = { ...failed, generation_mode: 'caption', image_id: id(5), image_path: 'owner/image.png', draft: null };
  assert.equal(sourceCapabilities({ ...source, latest_job: legacy }).generate, false);
});

test('stale saved image options use explicit regeneration even after the automatic retry budget', async () => {
  const stale = { ...source, status: 'stale', latest_job: { ...failed, status: 'stale', draft: {
    id: id(2), revision: 7, recommended_image_id: id(5), options: [{ image_id: id(5), image_path: 'owner/image.png',
      image_updated_at: '2026-12-12T12:00:00Z', image_url: '/private-image', caption: 'A saved caption', reason: 'An earlier match.' }],
  } } };
  assert.equal(sourceCapabilities(stale).generate, false); assert.equal(sourceCapabilities(stale).regenerate, true);
  const markup = await editor(stale);
  assert.match(markup, />Generate another draft<\/button>/); assert.doesNotMatch(markup, />Retry draft generation<\/button>/);
  assert.equal(sourceCapabilities({ ...stale, latest_job: { ...stale.latest_job, manual_retryable: false } }).regenerate, false);
});

test('source deletion is independent of historical draft ownership and preserves a restore path', async () => {
  const markup = await editor({ ...source, latest_job: { ...failed, can_manage: false } }, { history: true });
  assert.match(markup, /<button[^>]*>Delete source<\/button>/);
  assert.doesNotMatch(markup, /<button[^>]*disabled=""[^>]*>Delete source<\/button>/);
  assert.match(markup, /Saved drafts and published memes are kept/); assert.match(markup, /Choose Deleted under All sources to restore it/);
  assert.match(markup, /Open All sources or Drafts to review/);
  assert.doesNotMatch(markup, /Skip this (?:draft|source)/);
  assert.match(await editor({ ...source, can_delete: false }), /<button[^>]*disabled=""[^>]*>Delete source<\/button>/);
  assert.match(await editor({ ...source, latest_job: { ...failed, caption_choice_upgrade: { status: 'processing', attempt_count: 1, lease_active: true, can_upgrade: false } } }), /<button[^>]*disabled=\"\"[^>]*>Delete source<\/button>/);
  assert.match(await editor(source, { refreshing: true }), /<button[^>]*disabled=""[^>]*>Delete source<\/button>/);
  assert.match(await editor({ ...source, latest_job: { ...failed, status: 'processing', lease_active: true } }), /<button[^>]*disabled=""[^>]*>Delete source<\/button>/);
});

test('deleted source preview offers restoration without caption editing, generation or publication', async () => {
  const deleted = { ...source, status: 'deleted', deleted_at: '2026-12-12T17:00:00Z', can_delete: false, can_restore: true, latest_job: failed };
  const markup = await editor(deleted, { deleted: true });
  assert.match(markup, />Restore source<\/button>/); assert.match(markup, /removed from automatic generation/);
  assert.doesNotMatch(markup, /Retry draft generation<\/button>|Generate draft now<\/button>|Delete source<\/button>|Publish selected|<textarea|Choose funny captions/);
  assert.match(await editor({ ...deleted, can_restore: false }, { deleted: true }), /<button[^>]*disabled=""[^>]*>Restore source<\/button>/);
});

test('delete and restore requests carry only source identity and its current revision', () => {
  assert.deepEqual(sourceLifecycleRequest(source, 'delete'), { url: `/api/source-memes/${source.id}`, method: 'DELETE', body: { expected_revision: 4 } });
  assert.deepEqual(sourceLifecycleRequest(source, 'restore'), { url: `/api/source-memes/${source.id}/restore`, method: 'POST', body: { expected_revision: 4 } });
  for (const item of [{ ...source, id: 'wrong' }, { ...source, revision: 0 }, { ...source, revision: 1.5 }, { ...source, revision: 2147483648 }]) assert.throws(() => sourceLifecycleRequest(item, 'delete'));
});
