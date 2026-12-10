'use client';

import { useEffect, useId, useRef, useState, type ChangeEvent } from 'react';
import { failureLocation } from '../../lib/operations-diagnostics';
import { imageFileError } from '../../lib/caption-generation';
import SavedImagePicker from './SavedImagePicker';
import type { SavedImage } from '../../lib/saved-images';
import { CAPTION_STYLE_ORDER, CAPTION_STYLE_LABELS, captionChoicesForStyle, captionStyleAt, captionStyleForKey, validateAllCaptionOptions, type CaptionStyle } from '../../lib/caption-choices';

type Creator = { id: string; name: string };
type GeneratedOptions = { captions: string[]; model: string; imageDescription: string; warning?: string };

export default function CreateCaptionForm({
  csrf,
  users,
  onCancel,
  onSaved,
}: {
  csrf: string;
  users: Creator[];
  onCancel: () => void;
  onSaved: () => void;
}) {
  const [image, setImage] = useState<File | null>(null);
  const [savedImage, setSavedImage] = useState<SavedImage | null>(null), [showSaved, setShowSaved] = useState(false);
  const [preview, setPreview] = useState('');
  const [activeStyle, setActiveStyle] = useState<CaptionStyle>('dry');
  const [options, setOptions] = useState<GeneratedOptions | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [creatorId, setCreatorId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const pickerId = useId();
  const tabs = useRef<Partial<Record<CaptionStyle, HTMLButtonElement | null>>>({});

  useEffect(() => () => {
    if (preview.startsWith('blob:')) URL.revokeObjectURL(preview);
  }, [preview]);

  function clearOptions() {
    setOptions(null);
    setActiveStyle('dry');
    setSelected(null);
    setError('');
  }

  function chooseImage(event: ChangeEvent<HTMLInputElement>) {
    clearOptions();
    setSavedImage(null);
    const file = event.target.files?.[0];
    if (!file) {
      setImage(null);
      setPreview('');
      return;
    }
    const issue = imageFileError(file.size, file.type);
    if (issue) {
      setImage(null);
      setPreview('');
      event.target.value = '';
      setError(issue);
      return;
    }
    setImage(file);
    setPreview(URL.createObjectURL(file));
  }

  async function generate() {
    if ((!image && !savedImage) || busy) return;
    setBusy(true);
    clearOptions();
    const form = new FormData();
    if (image) form.set('image', image); else if (savedImage) form.set('savedImageId', savedImage.id);
    try {
      const response = await fetch('/api/captions', {
        method: 'POST',
        headers: { 'X-CSRF-Token': csrf },
        body: form,
      });
      const result = await response.json();
      if (!response.ok) throw new Error(`${result.failedLink ? `${failureLocation(result.failedLink)}: ` : ''}${result.error || 'Could not generate caption options.'}`);
      if (typeof result.model !== 'string' || typeof result.imageDescription !== 'string' || !result.imageDescription.trim() || result.imageDescription.length > 10000) {
        throw new Error('The AI model returned unusable caption options. Please try again.');
      }
      setOptions({ captions: validateAllCaptionOptions(result.captions), model: result.model, imageDescription: result.imageDescription, warning: typeof result.warning === 'string' ? result.warning : undefined });
      setError(typeof result.warning === 'string' ? result.warning : '');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not generate captions. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if ((!image && !savedImage) || !options || selected === null || !creatorId || busy) return;
    setBusy(true);
    setError('');
    const form = new FormData();
    if (image) form.set('image', image); else if (savedImage) form.set('savedImageId', savedImage.id);
    form.set('title', options.captions[selected]);
    form.set('creatorId', creatorId);
    form.set('type', captionStyleAt(selected)!);
    form.set('model', options.model);
    form.set('imageDescription', options.imageDescription);
    try {
      const response = await fetch('/api/media', {
        method: 'POST',
        headers: { 'X-CSRF-Token': csrf },
        body: form,
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not save this caption.');
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save this caption. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return <div id="create-caption-form" className="caption-create-form">
    <label>Photo<input ref={input} type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={chooseImage} aria-describedby="caption-image-help" /></label>
    <p id="caption-image-help" className="caption-form-help">JPEG, PNG, or WebP · up to 3 MB. AI will suggest captions based on the photo.</p>
    <button type="button" className="button button-quiet" disabled={busy} aria-expanded={showSaved} onClick={() => setShowSaved(value => !value)}>{showSaved ? 'Hide saved images' : 'Use an existing image'}</button>
    {showSaved && <SavedImagePicker selectedId={savedImage?.id} disabled={busy} onSelect={selectedImage => { clearOptions(); setSavedImage(selectedImage); setImage(null); setPreview(selectedImage.previewUrl); setShowSaved(false); if (input.current) input.current.value = ''; }} />}
    {preview && <div className="caption-image-preview">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={preview} alt="Selected photo for caption generation" onError={() => setError('This photo could not be opened. Choose another file.')} />
      <button type="button" className="button button-quiet" disabled={busy} onClick={() => {
        setImage(null);
        setSavedImage(null);
        setPreview('');
        clearOptions();
        if (input.current) input.current.value = '';
      }}>Remove photo</button>
    </div>}
    <p className="caption-form-help">Get three dry, three wholesome, and three absurd captions. Browse one style at a time.</p>
    <button type="button" className="button button-dark" disabled={busy || (!image && !savedImage)} onClick={generate}>
      {busy && !options ? 'Finding your flavor of funny…' : options ? 'Generate new captions' : 'Generate caption options'}
    </button>
    {options && <section className="caption-option-list" aria-labelledby="caption-option-title">
      <h3 id="caption-option-title">Choose a caption</h3>
      <div role="tablist" aria-label="Caption humor style" className="caption-style-tabs">
        {CAPTION_STYLE_ORDER.map(style => <button key={style} ref={element => { tabs.current[style] = element; }} type="button" role="tab" id={`${pickerId}-${style}`} aria-selected={activeStyle === style} aria-controls={`${pickerId}-options`} tabIndex={activeStyle === style ? 0 : -1} disabled={busy} onClick={() => setActiveStyle(style)} onKeyDown={event => {
          const next = captionStyleForKey(style, event.key);
          if (next) { event.preventDefault(); setActiveStyle(next); tabs.current[next]?.focus(); }
        }}>{CAPTION_STYLE_LABELS[style]}</button>)}
      </div>
      <div role="tabpanel" id={`${pickerId}-options`} aria-labelledby={`${pickerId}-${activeStyle}`} className="caption-style-options">
      {captionChoicesForStyle(options.captions, activeStyle).map(({ caption, index }) => <label className="caption-option" key={`${index}-${caption}`}>
        <input type="radio" name="caption-choice" value={index} disabled={busy} checked={selected === index} onChange={() => setSelected(index)} />
        <span>{caption}</span>
      </label>)}
      </div>
      {selected !== null && <div className="caption-selection-preview" role="status"><strong>Selected · {CAPTION_STYLE_LABELS[captionStyleAt(selected)!]}</strong><p>{options.captions[selected]}</p></div>}
      <label>Creator<select value={creatorId} disabled={busy} onChange={event => setCreatorId(event.target.value)} required>
        <option value="">Choose a creator</option>
        {users.map(user => <option key={user.id} value={user.id}>{user.name}</option>)}
      </select></label>
    </section>}
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="form-actions">
      <button type="button" className="button button-quiet" disabled={busy} onClick={onCancel}>Cancel</button>
      {options && <button type="button" className="button button-dark" disabled={busy || selected === null || !creatorId} onClick={save}>
        {busy ? 'Saving…' : 'Publish caption ↗'}
      </button>}
    </div>
    <p className="caption-form-help" role="status">{busy ? (options ? 'Saving your caption and photo…' : 'Generating three captions for each humor style…') : options ? 'Nine captions are ready. Browse three per style and choose your favorite.' : ''}</p>
  </div>;
}
