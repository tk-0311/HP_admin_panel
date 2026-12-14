import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import SourceDraftSettings, { initialSourceDraftChoices, sourceDraftSettingsPayload } from '../app/admin/SourceDraftSettings';
import SourceConceptDraftReview, { groupSourceConceptOptions, needsSourceCaptionOptions, sourceConceptHasMetadata, sourceConceptPublishPayload, toggleSourceConceptChoice, validateSourceConceptCaptions } from '../app/admin/SourceConceptDraftReview';
import type { SourceConceptDraft, SourceDraftSettings as Settings } from '../app/admin/SourceMemePresentation';

const chains = [{ id: 'article', name: 'News — Meme Concepts', revision: 2 }, { id: 'event', name: 'Events — Meme Concepts', revision: 1 }];
const unconfigured: Settings = { revision: 1, article_chain_id: null, event_chain_id: null, auto_enabled: false };
const configured: Settings = { revision: 4, article_chain_id: 'article', event_chain_id: 'event', auto_enabled: true };
const draft: SourceConceptDraft = { id: 'draft-id', revision: 3, recommended_image_id: 'image-one', options: [
  { image_id: 'image-one', image_path: 'owner/a.png', image_updated_at: '2026-12-12T12:00:00Z', image_url: '/api/saved-images/image-one/file', caption: '<script>Saved caption</script>', reason: '<img src=x onerror=alert(1)>', style: 'dry', keyword_ids: [] },
  { image_id: 'image-two', image_path: 'owner/b.png', image_updated_at: '2026-12-12T12:00:00Z', image_url: '/api/saved-images/image-two/file', caption: 'Another saved caption', reason: 'Another relevant visual.', style: 'wholesome', keyword_ids: ['11111111-1111-4111-8111-111111111111'], keywords: [{ id: '11111111-1111-4111-8111-111111111111', name: 'Campus life' }] },
] };
const noop = () => {};
const images = [draft.options[0], draft.options[1], { ...draft.options[1], image_id: 'image-three', image_path: 'owner/c.png', image_url: '/api/saved-images/image-three/file', reason: 'The third relevant visual.' }];
const manyCaptions: SourceConceptDraft = { ...draft, options: [0, 1, 0, 2, 1, 0, 2, 1, 2].map((image, index) => ({ ...images[image], caption: `Saved caption option ${index + 1}` })) };

test('global source prompt choices select the matching saved chains and enable automatic drafts on first save', () => {
  assert.deepEqual(initialSourceDraftChoices(chains, unconfigured), { article_chain_id: 'article', event_chain_id: 'event', auto_enabled: true });
  assert.equal(initialSourceDraftChoices(chains, { ...configured, auto_enabled: false }).auto_enabled, false);
  assert.equal(initialSourceDraftChoices(chains, { ...configured, article_chain_id: 'event' }).article_chain_id, 'event');
  const markup = renderToStaticMarkup(createElement(SourceDraftSettings, { settings: unconfigured, chains, setupRequired: false, disabled: false, onSave: async () => {} }));
  assert.match(markup, /Events prompt chain/); assert.match(markup, /Articles prompt chain/);
  assert.match(markup, /Automatically prepare drafts for all eligible sources/);
  assert.match(markup, /Save prompt choices/);
  assert.match(markup, /Save your prompt choices to use these settings/);
  assert.doesNotMatch(markup, /Select and save the prompt chain|Existing drafts are skipped|Uses your current Admin login|Keep Admin open for automatic drafts/);
  assert.doesNotMatch(markup, /Caption draft chain|Choose template|daily limit|preview concepts/);
});

test('the source settings offer a view for each available selected chain', () => {
  const render = (settings: Settings) => renderToStaticMarkup(createElement(SourceDraftSettings, {
    settings, chains, setupRequired: false, disabled: false, onSave: async () => {},
  }));
  const markup = render(configured);
  assert.doesNotMatch(markup, /Automatic drafts are enabled for all eligible sources/);
  assert.match(markup, /aria-label="View chain for Events"[^>]*>\s*View chain\s*<\/button>\s*<dialog[^>]*>[\s\S]*?<h2[^>]*>Events — Meme Concepts<\/h2>/);
  assert.match(markup, /aria-label="View chain for Articles"[^>]*>\s*View chain\s*<\/button>\s*<dialog[^>]*>[\s\S]*?<h2[^>]*>News — Meme Concepts<\/h2>/);
  const missing = render({ ...configured, article_chain_id: 'deleted' });
  assert.match(missing, /Saved chain is unavailable/);
  assert.doesNotMatch(missing, /View chain for Articles/);
});

test('missing setup disables settings saving while saved pause state remains honest', () => {
  const missing = renderToStaticMarkup(createElement(SourceDraftSettings, { settings: null, chains, setupRequired: true, disabled: false, onSave: async () => {} }));
  assert.match(missing, /still needs to be enabled/); assert.match(missing, /Existing drafts remain available/);
  assert.match(missing, /disabled=""[^>]*>Save prompt choices/);
  const paused = renderToStaticMarkup(createElement(SourceDraftSettings, { settings: { ...configured, auto_enabled: false }, chains, setupRequired: false, disabled: false, onSave: async () => {} }));
  assert.match(paused, /Automatic drafts are paused/); assert.doesNotMatch(paused, /Automatic drafts are enabled/);
  assert.deepEqual(sourceDraftSettingsPayload({ article_chain_id: 'deleted', event_chain_id: '', auto_enabled: false }, chains, 4), { expected_revision: 4, article_chain_id: null, event_chain_id: null, auto_enabled: false });
  assert.throws(() => sourceDraftSettingsPayload({ article_chain_id: 'deleted', event_chain_id: 'event', auto_enabled: true }, chains, 4), /Choose an Events/);
});

test('saved draft review keeps image-caption pairs together, escapes source text, and requires manual publication', () => {
  const markup = renderToStaticMarkup(createElement(SourceConceptDraftReview, { draft, captions: draft.options.map(option => option.caption), choices: [0, 1], metadataEnabled: true, editable: true, canPublish: true, busy: '', dirty: false,
    onCaption: noop, onToggleChoice: noop, onSave: noop, onPublish: noop }));
  const cards = markup.match(/<article[\s\S]*?<\/article>/g)!;
  assert.equal(cards.length, 2); assert.match(cards[0], /image-one/); assert.match(cards[0], /Recommended/); assert.match(cards[0], /checked=""/);
  assert.match(cards[1], /image-two/); assert.match(cards[1], /checked=""/); assert.doesNotMatch(cards[1], /Recommended/);
  assert.match(markup, /&lt;script&gt;Saved caption&lt;\/script&gt;/); assert.match(markup, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(markup, /<script>|<img[^>]*onerror=/);
  assert.equal((markup.match(/type="checkbox"/g) ?? []).length, 2); assert.doesNotMatch(markup, /type="radio"/);
  assert.doesNotMatch(markup, /<span>Caption \d+<\/span>|I find this funny/); assert.match(markup, /2 captions selected/);
  assert.match(markup, /class="source-concept-caption-text">&lt;script&gt;Saved caption&lt;\/script&gt;<\/span>/);
  assert.equal((markup.match(/class="text-link source-caption-edit-toggle"/g) ?? []).length, 2);
  assert.equal((markup.match(/class="source-caption-editor" hidden=""/g) ?? []).length, 2);
  assert.equal((markup.match(/aria-expanded="false"/g) ?? []).length, 2);
  assert.match(markup, /Publish 2 selected memes/); assert.doesNotMatch(markup, /Caption style|<select|>Dry<|>Wholesome<|>Absurd</);
  assert.match(markup, /Only the checked captions and their images will appear/);
  assert.doesNotMatch(markup, /Use this image|Suggest images|caption draft chain|nine new/);
});

test('read-only or dirty saved drafts cannot publish and human edits enforce the saved pair bounds', () => {
  const markup = renderToStaticMarkup(createElement(SourceConceptDraftReview, { draft, captions: draft.options.map(option => option.caption), choices: [0], metadataEnabled: true, editable: false, canPublish: false, busy: '', dirty: true,
    onCaption: noop, onToggleChoice: noop, onSave: noop, onPublish: noop }));
  assert.match(markup, /<fieldset disabled=""/); assert.match(markup, /disabled=""[^>]*>Publish 1 selected meme/);
  assert.doesNotMatch(markup, /<textarea|source-caption-edit-toggle|class="source-caption-editor"/);
  assert.match(markup, /Save your changes before publishing/);
  assert.deepEqual(validateSourceConceptCaptions([' One caption ', 'Another caption'], 2), ['One caption', 'Another caption']);
  assert.doesNotThrow(() => validateSourceConceptCaptions(['one two three four five six seven eight'], 1));
  assert.doesNotThrow(() => validateSourceConceptCaptions(['🐈'.repeat(280)], 1));
  for (const [value, count] of [[[], 0], [['a'], 2], [['a', 'Ａ'], 2], [['x'.repeat(281)], 1], [['line\nbreak'], 1], [[''], 1], [['bad\u0000value'], 1]] as const) {
    assert.throws(() => validateSourceConceptCaptions(value, count));
  }
});

test('funny choices toggle independently and produce one canonical publication request', () => {
  let choices = toggleSourceConceptChoice([], 1);
  assert.deepEqual(choices, [1]);
  choices = toggleSourceConceptChoice(choices, 0);
  assert.deepEqual(choices, [0, 1]);
  assert.deepEqual(sourceConceptPublishPayload(draft, [1, 0]), {
    generation_mode: 'concept', expected_revision: draft.revision, choice_indices: [0, 1],
  });
  assert.deepEqual(toggleSourceConceptChoice(choices, 1), [0]);
  assert.deepEqual(choices, [0, 1]);
  for (const invalid of [[], [0, 0], [2], [-1], [0.5]]) assert.throws(() => sourceConceptPublishPayload(draft, invalid), /Select the saved/);
});

test('publishing is explicit and disabled for empty, dirty, read-only or unavailable multi-selection', () => {
  let published = 0;
  const props = { draft, captions: draft.options.map(option => option.caption), choices: [0, 1], metadataEnabled: true, editable: true, canPublish: true, busy: '', dirty: false,
    onCaption: noop, onToggleChoice: noop, onSave: noop, onPublish: () => { published++; } };
  for (const override of [{ choices: [] }, { dirty: true }, { editable: false }, { canPublish: false }, { supportsMultiple: false }]) {
    const markup = renderToStaticMarkup(createElement(SourceConceptDraftReview, { ...props, ...override }));
    assert.match(markup, /disabled=""[^>]*>Publish \d selected memes?/);
  }
  const one = renderToStaticMarkup(createElement(SourceConceptDraftReview, { ...props, supportsMultiple: false, choices: [1] }));
  assert.doesNotMatch(one, /disabled=""[^>]*>Publish 1 selected meme/);
  const unavailable = renderToStaticMarkup(createElement(SourceConceptDraftReview, { ...props, supportsMultiple: false }));
  assert.match(unavailable, /Publishing several captions still needs to be enabled/);
  assert.doesNotMatch(unavailable, /<fieldset disabled=""/);
  assert.equal(published, 0);
});

test('published history displays the recorded multiple choices without offering publication', () => {
  const markup = renderToStaticMarkup(createElement(SourceConceptDraftReview, { draft, captions: draft.options.map(option => option.caption), choices: [0, 1], metadataEnabled: true, editable: false, canPublish: false, busy: '', dirty: false, published: true,
    onCaption: noop, onToggleChoice: noop, onSave: noop, onPublish: noop }));
  assert.equal((markup.match(/checked=""/g) ?? []).length, 2);
  assert.equal((markup.match(/>Published<\/span>/g) ?? []).length, 2);
  assert.match(markup, /2 captions published/); assert.match(markup, /<fieldset disabled=""/);
  assert.match(markup, /disabled=""[^>]*>Publish 2 selected memes/);
  assert.doesNotMatch(markup, /<textarea|source-caption-edit-toggle|class="source-caption-editor"/);
});

test('multiple captions share one displayed image while preserving every original flat option index', () => {
  const groups = groupSourceConceptOptions(manyCaptions.options);
  assert.deepEqual(groups.map(group => group.image.image_id), ['image-one', 'image-two', 'image-three']);
  assert.deepEqual(groups.map(group => group.options.map(entry => entry.index)), [[0, 2, 5], [1, 4, 7], [3, 6, 8]]);
  const markup = renderToStaticMarkup(createElement(SourceConceptDraftReview, { draft: manyCaptions, captions: manyCaptions.options.map(option => option.caption), choices: [2, 5], metadataEnabled: true, editable: true, canPublish: true, busy: '', dirty: false,
    onCaption: noop, onToggleChoice: noop, onSave: noop, onPublish: noop }));
  const cards = markup.match(/<article[\s\S]*?<\/article>/g)!;
  assert.equal(cards.length, 3); assert.equal((markup.match(/<img\b/g) ?? []).length, 3);
  assert.equal((markup.match(/type="checkbox"/g) ?? []).length, 9);
  assert.equal((cards[0].match(/checked=""/g) ?? []).length, 2);
  assert.equal((cards[1].match(/checked=""/g) ?? []).length, 0);
  assert.match(cards[0], /Recommended image/); assert.doesNotMatch(cards[1], /Recommended image/);
  for (const index of [0, 2, 5]) {
    assert.match(cards[0], new RegExp(`data-option-index="${index}"`));
    assert.match(cards[0], new RegExp(`id="concept-caption-${draft.id}-${index}"`));
  }
  assert.doesNotMatch(markup, /<span>Caption \d+<\/span>/);
  assert.doesNotMatch(markup, /Check the captions you want to publish|Each checked caption becomes a meme with this image/);
  assert.match(markup, /2 captions selected/); assert.match(markup, /Publish 2 selected memes/);
});

test('caption selections can include several captions for the same image and reach the ninth saved option', () => {
  const choices = toggleSourceConceptChoice(toggleSourceConceptChoice([], 5), 2);
  assert.deepEqual(choices, [2, 5]);
  assert.equal(manyCaptions.options[choices[0]].image_id, manyCaptions.options[choices[1]].image_id);
  assert.deepEqual(toggleSourceConceptChoice(choices, 2), [5]);
  assert.deepEqual(sourceConceptPublishPayload(manyCaptions, [8, 5, 2]), {
    generation_mode: 'concept', expected_revision: manyCaptions.revision, choice_indices: [2, 5, 8],
  });
  assert.doesNotThrow(() => sourceConceptPublishPayload(manyCaptions, Array.from({ length: 9 }, (_, index) => index)));
  assert.throws(() => sourceConceptPublishPayload(manyCaptions, [9]));
  const tooManyForImage = { ...draft, options: Array.from({ length: 4 }, (_, index) => ({ ...draft.options[0], caption: `Caption ${index}` })) };
  assert.throws(() => sourceConceptPublishPayload(tooManyForImage, [0]));
});

test('editing retains nine distinct caption fields in original order and rejects a tenth option', () => {
  const captions = manyCaptions.options.map(option => ` ${option.caption} `);
  assert.deepEqual(validateSourceConceptCaptions(captions, 9), manyCaptions.options.map(option => option.caption));
  assert.throws(() => validateSourceConceptCaptions([...captions, 'Tenth caption'], 10));
  assert.throws(() => validateSourceConceptCaptions([...captions.slice(0, 8), captions[0]], 9));
});

test('older one-caption drafts offer more choices only when the installed generator supports them', () => {
  assert.equal(needsSourceCaptionOptions(draft), false);
  assert.equal(needsSourceCaptionOptions(draft, 1), false);
  assert.equal(needsSourceCaptionOptions(draft, 3), true);
  assert.equal(needsSourceCaptionOptions(manyCaptions, 3), false);
  const mixed = { ...manyCaptions, options: manyCaptions.options.slice(0, 8) };
  assert.equal(needsSourceCaptionOptions(mixed, 3), true);
  assert.deepEqual(draft.options.map(option => option.caption), ['<script>Saved caption</script>', 'Another saved caption']);
});

test('adding choices keeps the existing captions visible and respects editing and setup guards', () => {
  const props = { draft, captions: draft.options.map(option => option.caption), choices: [1], metadataEnabled: true, editable: true, canPublish: true, busy: '', dirty: false,
    upgradeAvailable: true, canAddChoices: true, onAddChoices: noop, onCaption: noop, onToggleChoice: noop, onSave: noop, onPublish: noop };
  const markup = renderToStaticMarkup(createElement(SourceConceptDraftReview, props));
  assert.match(markup, />Add caption choices<\/button>/);
  assert.doesNotMatch(markup, /disabled=""[^>]*>Add caption choices<\/button>/);
  assert.match(markup, /Existing images, captions, and your selections are kept/);
  assert.match(markup, /data-option-index="1"[\s\S]*?checked=""[^>]*\/><span class="source-concept-caption-text">Another saved caption<\/span>/);
  for (const override of [{ dirty: true }, { editable: false }, { canAddChoices: false }, { metadataEnabled: false }, { busy: 'Saving draft…' }, { onAddChoices: undefined }]) {
    const blocked = renderToStaticMarkup(createElement(SourceConceptDraftReview, { ...props, ...override }));
    assert.match(blocked, /disabled=""[^>]*>Add caption choices<\/button>/);
  }
  for (const override of [{ upgradeAvailable: false }, { published: true }, { draft: manyCaptions, captions: manyCaptions.options.map(option => option.caption) }]) {
    const unavailable = renderToStaticMarkup(createElement(SourceConceptDraftReview, { ...props, ...override }));
    assert.doesNotMatch(unavailable, /Add caption choices<\/button>/);
  }
});

test('upgrade leases and the separate upgrade attempt limit explain why adding choices is unavailable', () => {
  const props = { draft, captions: draft.options.map(option => option.caption), choices: [], metadataEnabled: true, editable: true, canPublish: true, busy: '', dirty: false,
    upgradeAvailable: true, canAddChoices: true, onAddChoices: noop, onCaption: noop, onToggleChoice: noop, onSave: noop, onPublish: noop };
  const processing = renderToStaticMarkup(createElement(SourceConceptDraftReview, { ...props, captionChoiceUpgrade: { status: 'processing', attempt_count: 1, lease_active: true, can_upgrade: false } }));
  assert.match(processing, /disabled=""[^>]*>Add caption choices<\/button>/);
  assert.match(processing, /role="status">Caption choices are being added/);
  const exhausted = renderToStaticMarkup(createElement(SourceConceptDraftReview, { ...props, captionChoiceUpgrade: { status: 'failed', attempt_count: 3, lease_active: false, can_upgrade: false } }));
  assert.match(exhausted, /disabled=""[^>]*>Add caption choices<\/button>/);
  assert.match(exhausted, /could not be added after three attempts/);
  assert.match(exhausted, /Your saved captions remain available for review/);
  const retry = renderToStaticMarkup(createElement(SourceConceptDraftReview, { ...props, captionChoiceUpgrade: { status: 'failed', attempt_count: 1, lease_active: false, can_upgrade: true } }));
  assert.doesNotMatch(retry, /disabled=""[^>]*>Add caption choices<\/button>/);
  assert.match(retry, /1 of 3 attempts used; you can try again/);
});

test('publication uses each saved AI classification without a caller-selected style or forced keywords', () => {
  assert.equal(sourceConceptHasMetadata(draft.options[0]), true);
  assert.deepEqual(sourceConceptPublishPayload(draft, [0]), { generation_mode: 'concept', expected_revision: 3, choice_indices: [0] });
  for (const changed of [
    { style: undefined }, { style: 'sarcastic' }, { keyword_ids: undefined }, { keyword_ids: ['invented'] },
    { keyword_ids: [draft.options[1].keyword_ids![0], draft.options[1].keyword_ids![0].toUpperCase()] },
    { keyword_ids: Array.from({ length: 5 }, (_, index) => `11111111-1111-4111-8111-${String(index).padStart(12, '0')}`) },
  ]) {
    const option = { ...draft.options[0], ...changed } as typeof draft.options[number];
    assert.equal(sourceConceptHasMetadata(option), false);
    const incomplete = { ...draft, options: [option, draft.options[1]] };
    assert.throws(() => sourceConceptPublishPayload(incomplete, [0]), /Assign styles and keywords/);
    assert.doesNotThrow(() => sourceConceptPublishPayload(incomplete, [1]));
  }
});

test('older drafts can request classification without replacing their captions or selecting a style', () => {
  const olderDraft = { ...draft, options: draft.options.map(option => ({ ...option, style: undefined, keyword_ids: undefined, keywords: undefined })) };
  const props = { draft: olderDraft, captions: olderDraft.options.map(option => option.caption), choices: [0], metadataEnabled: true, editable: true, canPublish: true, busy: '', dirty: false,
    onCaption: noop, onToggleChoice: noop, onClassify: noop, onSave: noop, onPublish: noop };
  const markup = renderToStaticMarkup(createElement(SourceConceptDraftReview, props));
  assert.match(markup, /The images and wording stay the same/);
  assert.match(markup, /Assign styles and keywords<\/button>/);
  assert.doesNotMatch(markup, /disabled=""[^>]*>Assign styles and keywords<\/button>/);
  assert.match(markup, /disabled=""[^>]*>Publish 1 selected meme<\/button>/);
  assert.doesNotMatch(markup, /Caption style|<select/);
  for (const override of [{ dirty: true }, { editable: false }, { canClassify: false }]) {
    const blocked = renderToStaticMarkup(createElement(SourceConceptDraftReview, { ...props, ...override }));
    assert.match(blocked, /disabled=""[^>]*>Assign styles and keywords<\/button>/);
  }
  const unavailable = renderToStaticMarkup(createElement(SourceConceptDraftReview, { ...props, metadataEnabled: false }));
  assert.match(unavailable, /Automatic caption styles and keywords still need to be enabled/);
  assert.doesNotMatch(unavailable, /Assign styles and keywords<\/button>/);
  const classified = renderToStaticMarkup(createElement(SourceConceptDraftReview, { ...props, draft, captions: draft.options.map(option => option.caption) }));
  assert.match(classified, /Refresh classification<\/button>/);
  assert.doesNotMatch(classified, /disabled=""[^>]*>Refresh classification<\/button>/);
});

test('draft keyword names are shown per caption and hidden while that caption has unsaved edits', () => {
  const maliciousName = '<script>Campus life</script>';
  const tagged = { ...draft, options: [{ ...draft.options[1], keywords: [{ id: draft.options[1].keyword_ids![0], name: maliciousName }] }] };
  const props = { draft: tagged, captions: tagged.options.map(option => option.caption), choices: [], metadataEnabled: true, editable: true, canPublish: true, busy: '', dirty: false,
    onCaption: noop, onToggleChoice: noop, onSave: noop, onPublish: noop };
  const markup = renderToStaticMarkup(createElement(SourceConceptDraftReview, props));
  assert.match(markup, /aria-label="Caption keywords"/);
  assert.match(markup, /&lt;script&gt;Campus life&lt;\/script&gt;/);
  assert.doesNotMatch(markup, /<script>|>Wholesome<|Caption style/);
  const edited = renderToStaticMarkup(createElement(SourceConceptDraftReview, { ...props, captions: ['Different topic after editing'], dirty: true }));
  assert.doesNotMatch(edited, /aria-label="Caption keywords"/);
});
