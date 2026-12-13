'use client';

import { useState } from 'react';
import type { SourceCaptionChoiceUpgrade, SourceConceptDraft, SourceConceptOption } from './SourceMemePresentation';

const keywordId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function sourceConceptHasMetadata(option: SourceConceptOption): boolean {
  return ['dry', 'wholesome', 'absurd'].includes(option.style ?? '') && Array.isArray(option.keyword_ids)
    && option.keyword_ids.length <= 4 && option.keyword_ids.every(id => typeof id === 'string' && keywordId.test(id))
    && new Set(option.keyword_ids.map(id => id.toLowerCase())).size === option.keyword_ids.length;
}

export function toggleSourceConceptChoice(choices: number[], index: number): number[] {
  return (choices.includes(index) ? choices.filter(choice => choice !== index) : [...choices, index]).sort((a, b) => a - b);
}

export function groupSourceConceptOptions(options: SourceConceptOption[]) {
  const groups: { image: SourceConceptOption; options: { option: SourceConceptOption; index: number }[] }[] = [];
  const byImage = new Map<string, typeof groups[number]>();
  options.forEach((option, index) => {
    let group = byImage.get(option.image_id);
    if (!group) {
      group = { image: option, options: [] };
      byImage.set(option.image_id, group); groups.push(group);
    }
    group.options.push({ option, index });
  });
  return groups;
}

export function needsSourceCaptionOptions(draft: SourceConceptDraft, desiredCount: 1 | 3 = 1): boolean {
  return groupSourceConceptOptions(draft.options).some(group => group.options.length < desiredCount);
}

export function sourceConceptPublishPayload(draft: SourceConceptDraft, choices: number[]) {
  const groups = groupSourceConceptOptions(draft.options);
  if (draft.options.length < 1 || draft.options.length > 9 || groups.length > 3 || groups.some(group => group.options.length > 3)
    || choices.length < 1 || choices.length > draft.options.length || choices.some(index => !Number.isInteger(index) || index < 0 || index >= draft.options.length)
    || new Set(choices).size !== choices.length) throw new Error('Select the saved captions you want to publish.');
  if (choices.some(index => !sourceConceptHasMetadata(draft.options[index]))) throw new Error('Assign styles and keywords to the selected captions before publishing.');
  return { generation_mode: 'concept' as const, expected_revision: draft.revision, choice_indices: [...choices].sort((a, b) => a - b) };
}

export function validateSourceConceptCaptions(value: unknown, count: number): string[] {
  if (!Array.isArray(value) || value.length !== count || count < 1 || count > 9) throw new Error('Keep one caption for each saved caption option.');
  const captions = value.map(caption => {
    if (typeof caption !== 'string' || !caption.trim() || [...caption.trim()].length > 280 || !caption.isWellFormed() || /[\r\n\u2028\u2029\u0000]/u.test(caption)) throw new Error('Every caption must contain 1–280 characters on one line.');
    return caption.trim();
  });
  if (new Set(captions.map(caption => caption.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' '))).size !== count) throw new Error('Every saved caption option must be distinct.');
  return captions;
}

export default function SourceConceptDraftReview({ draft, captions, choices, editable, canPublish, busy, dirty, supportsMultiple = true, published = false, metadataEnabled = false, canClassify = editable, upgradeAvailable = false, canAddChoices = false, captionChoiceUpgrade, onAddChoices, onCaption, onToggleChoice, onClassify, onSave, onPublish }: {
  draft: SourceConceptDraft; captions: string[]; choices: number[];
  editable: boolean; canPublish: boolean; busy: string; dirty: boolean; supportsMultiple?: boolean; published?: boolean;
  metadataEnabled?: boolean; canClassify?: boolean; onClassify?: () => void;
  upgradeAvailable?: boolean; canAddChoices?: boolean; captionChoiceUpgrade?: SourceCaptionChoiceUpgrade; onAddChoices?: () => void;
  onCaption: (index: number, caption: string) => void; onToggleChoice: (index: number) => void;
  onSave: () => void; onPublish: () => void;
}) {
  const [editingCaptions, setEditingCaptions] = useState<number[]>([]);
  const count = choices.length;
  const batchUnavailable = !supportsMultiple && count > 1;
  const missingMetadata = draft.options.some(option => !sourceConceptHasMetadata(option));
  const selectedMetadataReady = choices.every(index => !!draft.options[index] && sourceConceptHasMetadata(draft.options[index]));
  const groups = groupSourceConceptOptions(draft.options);
  const showUpgrade = !published && upgradeAvailable && needsSourceCaptionOptions(draft, 3);
  const upgradeProcessing = captionChoiceUpgrade?.lease_active === true;
  const upgradeExhausted = captionChoiceUpgrade?.status === 'failed' && captionChoiceUpgrade.attempt_count >= 3 && !captionChoiceUpgrade.can_upgrade;
  return <div className="source-review source-concept-review">
    <h3>Choose funny captions</h3><p className="source-help">{published ? 'This draft has been published.' : 'Check the captions you want to publish. Use Edit caption if you want to change the wording.'}</p>
    {showUpgrade && <div className="source-caption-classification source-caption-choice-upgrade">
      <button type="button" className="button button-quiet" disabled={!editable || !canAddChoices || !metadataEnabled || dirty || !!busy || upgradeProcessing || captionChoiceUpgrade?.can_upgrade === false || !onAddChoices} onClick={onAddChoices}>{busy === 'Adding caption choices…' ? busy : 'Add caption choices'}</button>
      <p className="source-help" role={upgradeProcessing ? 'status' : undefined}>{upgradeProcessing ? 'Caption choices are being added. Your existing captions remain saved.'
        : upgradeExhausted ? 'Caption choices could not be added after three attempts. Your saved captions remain available for review.'
        : captionChoiceUpgrade?.can_upgrade === false ? 'Caption choices cannot be added to this draft right now. Refresh drafts to check again.'
        : 'Adds enough captions to give each image three choices. Existing images, captions, and your selections are kept. AI also assigns styles and keywords.'}</p>
      {captionChoiceUpgrade?.status === 'failed' && captionChoiceUpgrade.can_upgrade && <p className="source-help">The last attempt to add choices failed. {captionChoiceUpgrade.attempt_count} of 3 attempts used; you can try again.</p>}
      {dirty && <p className="source-help">Save your caption changes before adding choices.</p>}
      {!metadataEnabled && <p className="source-help">Automatic caption styles and keywords need to be enabled before adding caption choices.</p>}
    </div>}
    <fieldset disabled={!editable}><legend className="sr-only">Select funny captions for each saved image</legend>{groups.map((group, imageIndex) => <article className={`source-concept-option${group.options.some(({ index }) => choices.includes(index)) ? ' selected' : ''}`} key={group.image.image_id}>
      <div className="source-concept-image"><img src={group.image.image_url} alt={`Meme image ${group.image.image_id}`} loading="lazy" /></div>
      <div className="source-concept-content">
        <div className="source-concept-option-heading"><h4>Image {imageIndex + 1}</h4>{group.image.image_id === draft.recommended_image_id && <span className="source-suggestion-recommended">Recommended image</span>}</div>
        <div className="source-suggestion-identity"><span>Image ID</span><code>{group.image.image_id}</code></div>
        <p className="source-suggestion-reason">{group.image.reason}</p>
        <p className="source-help">Each checked caption becomes a meme with this image.</p>
        <div className="source-concept-caption-options">{group.options.map(({ option, index }, captionIndex) => <div className={`source-concept-caption-option${choices.includes(index) ? ' selected' : ''}`} key={index} data-option-index={index}>
          <div className="source-concept-option-heading source-concept-caption-heading"><label className="source-caption-choice"><input type="checkbox" name={`concept-choice-${draft.id}-${index}`} checked={choices.includes(index)} onChange={() => onToggleChoice(index)} /><span className="source-concept-caption-text">{captions[index] ?? option.caption}</span></label>{editable && !published && <button type="button" className="text-link source-caption-edit-toggle" aria-label={`Edit caption ${captionIndex + 1} for image ${imageIndex + 1}`} aria-expanded={editingCaptions.includes(index)} aria-controls={`concept-caption-editor-${draft.id}-${index}`} onClick={() => setEditingCaptions(current => toggleSourceConceptChoice(current, index))}>Edit caption</button>}{published && choices.includes(index) && <span className="source-suggestion-recommended">Published</span>}</div>
          {(captions[index] ?? option.caption) === option.caption && !!option.keywords?.length && <div className="source-caption-keywords" role="list" aria-label="Caption keywords">{option.keywords.filter(keyword => option.keyword_ids?.includes(keyword.id)).map(keyword => <span role="listitem" key={keyword.id}>{keyword.name}</span>)}</div>}
          {editable && !published && <div id={`concept-caption-editor-${draft.id}-${index}`} className="source-caption-editor" hidden={!editingCaptions.includes(index)}>
            <label className="source-concept-caption" htmlFor={`concept-caption-${draft.id}-${index}`}><span className="sr-only">Caption {captionIndex + 1} for image {imageIndex + 1}</span><textarea id={`concept-caption-${draft.id}-${index}`} value={captions[index] ?? option.caption} rows={2} maxLength={560} onChange={event => onCaption(index, event.target.value)} /></label>
            <span className="source-caption-count">{[...(captions[index] ?? option.caption)].length}/280</span>
          </div>}
        </div>)}</div>
      </div>
    </article>)}</fieldset>
    {!published && (missingMetadata || metadataEnabled) && <div className="source-caption-classification">
      {missingMetadata && <p className="source-help">{metadataEnabled ? 'AI needs to assign a style and relevant keywords to these captions before publishing. The images and wording stay the same.' : 'Automatic caption styles and keywords still need to be enabled for this Admin panel.'}</p>}
      {metadataEnabled && <button type="button" className="button button-quiet" disabled={!editable || !canClassify || dirty || !onClassify} onClick={onClassify}>{busy === 'Assigning styles and keywords…' ? busy : missingMetadata ? 'Assign styles and keywords' : 'Refresh classification'}</button>}
    </div>}
    {(!published || count > 0) && <p className="source-help" role="status">{count} {count === 1 ? 'caption' : 'captions'} {published ? 'published' : 'selected'}</p>}
    {batchUnavailable && !published && <p className="source-notice">Publishing several captions still needs to be enabled. You can publish one caption now.</p>}
    <div className="source-review-actions"><button type="button" className="button button-quiet" disabled={!editable || !dirty} onClick={onSave}>{busy === 'Saving draft…' ? busy : 'Save draft changes'}</button><button type="button" className="button button-dark" disabled={!editable || !canPublish || !metadataEnabled || !selectedMetadataReady || dirty || count === 0 || batchUnavailable} onClick={onPublish}>{busy === 'Publishing selected memes…' ? busy : `Publish ${count} selected ${count === 1 ? 'meme' : 'memes'}`}</button></div>
    {dirty && <p className="source-help">Save your changes before publishing or generating another draft.</p>}
    {!published && <p className="source-help">Publishing finishes this draft. Only the checked captions and their images will appear in Humor Project Personal.</p>}
  </div>;
}
