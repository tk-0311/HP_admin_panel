'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { imageFileError } from '../../lib/caption-generation';
import { CAPTION_STYLE_LABELS, CAPTION_STYLE_ORDER, captionChoicesForStyle, captionStyleForKey, type CaptionStyle } from '../../lib/caption-choices';
import { draftOptions } from '../../lib/caption-drafts';
import { libraryImageUrl, type ImageLinkedRecord, type LibraryImage } from '../../lib/image-library';
import type { SavedImage } from '../../lib/saved-images';
import SavedImagePicker from './SavedImagePicker';

export default function LinkedDraftEditor({ image, record, csrf, onCancel, onSaved, onBusyChange }: {
  image: LibraryImage; record: ImageLinkedRecord | null; csrf: string;
  onCancel: () => void; onSaved: (imageChanged: boolean) => void; onBusyChange: (busy: boolean) => void;
}) {
  const [captions, setCaptions] = useState(record?.captions ?? Array<string>(9).fill(''));
  const [style, setStyle] = useState(record?.style ?? 'mixed'), [activeStyle, setActiveStyle] = useState<CaptionStyle>('dry');
  const [file, setFile] = useState<File | null>(null), [savedImage, setSavedImage] = useState<SavedImage | null>(null);
  const [showPicker, setShowPicker] = useState(false), [preview, setPreview] = useState(libraryImageUrl(image));
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const fileInput = useRef<HTMLInputElement>(null), heading = useRef<HTMLHeadingElement>(null), inFlight = useRef(false);
  const tabId = useId(), tabs = useRef<Partial<Record<CaptionStyle, HTMLButtonElement | null>>>({});
  const allStyles = captions.length === 9;
  const visible = allStyles ? captionChoicesForStyle(captions, activeStyle) : captions.map((caption, index) => ({ caption, index }));
  useEffect(() => { heading.current?.focus(); }, []);
  useEffect(() => {
    if (!file) { setPreview(savedImage?.previewUrl ?? libraryImageUrl(image)); return; }
    const url = URL.createObjectURL(file); setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file, savedImage, image]);
  async function save(event: FormEvent) {
    event.preventDefault(); if (inFlight.current) return;
    let payload;
    try { payload = draftOptions(captions, style); } catch (cause) { setError((cause as Error).message); return; }
    inFlight.current = true; setBusy(true); onBusyChange(true); setError('');
    const form = new FormData(); form.set('captions', JSON.stringify(payload.captions)); form.set('style', payload.style);
    if (file) form.set('image', file); else if (savedImage) form.set('savedImageId', savedImage.id);
    try {
      const response = await fetch(`/api/images/${image.id}/drafts${record ? `/${record.id}` : ''}`, { method: record ? 'PUT' : 'POST', headers: { 'X-CSRF-Token': csrf }, body: form });
      const result = await response.json(); if (!response.ok) throw new Error(result.error || 'Could not save this draft.');
      onSaved(result.imageChanged);
    } catch (cause) { setError((cause as Error).message); }
    finally { inFlight.current = false; setBusy(false); onBusyChange(false); }
  }
  return <form className="linked-caption-editor" onSubmit={save} aria-label={record ? 'Edit linked draft' : 'Create linked draft'}>
    <h3 ref={heading} tabIndex={-1}>{record ? 'Edit draft and photo' : 'Create a draft'}</h3>
    {record?.publishedId ? <p className="draft-publication-note">Published caption ID: <code>{record.publishedId}</code>. Draft edits change the saved options and photo; the published caption stays unchanged.</p> : <p>This draft is unpublished. Saving these options does not publish a caption.</p>}
    {allStyles ? <>
      <div role="tablist" aria-label="Draft humor style" className="caption-style-tabs">{CAPTION_STYLE_ORDER.map(value => <button key={value} ref={element => { tabs.current[value] = element; }} type="button" role="tab" id={`${tabId}-${value}`} aria-selected={activeStyle === value} aria-controls={`${tabId}-options`} tabIndex={activeStyle === value ? 0 : -1} disabled={busy} onClick={() => setActiveStyle(value)} onKeyDown={event => {
        const next = captionStyleForKey(value, event.key); if (next) { event.preventDefault(); setActiveStyle(next); tabs.current[next]?.focus(); }
      }}>{CAPTION_STYLE_LABELS[value]}</button>)}</div>
      <p role="status">{captions.filter(option => option.trim()).length} of 9 options filled. Edit three per style.</p>
    </> : <label>Humor style<select value={style} disabled={busy} onChange={event => setStyle(event.target.value)}>{CAPTION_STYLE_ORDER.map(value => <option key={value} value={value}>{CAPTION_STYLE_LABELS[value]}</option>)}</select></label>}
    <div className="draft-option-editors" role={allStyles ? 'tabpanel' : undefined} id={`${tabId}-options`} aria-labelledby={allStyles ? `${tabId}-${activeStyle}` : undefined}>
      {visible.map(({ caption, index }, position) => <label key={index}>{allStyles ? CAPTION_STYLE_LABELS[activeStyle] : 'Caption'} option {position + 1}<textarea value={caption} maxLength={280} required rows={3} disabled={busy} onChange={event => { const value = event.target.value; setCaptions(current => current.map((option, optionIndex) => optionIndex === index ? value : option)); }} /></label>)}
    </div>
    <p>Each option must be distinct and contain 1–280 characters.</p>
    <div className="linked-caption-photo"><img src={preview} alt="Photo for this draft" /><p>{file || savedImage ? 'The selected photo will be used for this draft only.' : 'This draft uses the image shown above.'}</p></div>
    <label>Upload a different draft photo<input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={event => {
      const next = event.target.files?.[0] ?? null, issue = next && imageFileError(next.size, next.type);
      setError(issue || ''); if (issue) { event.target.value = ''; return; } setFile(next); setSavedImage(null);
    }} /></label>
    <p>JPEG, PNG, or WebP · up to 3 MB.</p>
    <div className="form-actions"><button type="button" className="button button-quiet" disabled={busy} aria-expanded={showPicker} onClick={() => setShowPicker(value => !value)}>{showPicker ? 'Hide saved images' : 'Choose a saved draft photo'}</button>{(file || savedImage) && <button type="button" className="button button-quiet" disabled={busy} onClick={() => { setFile(null); setSavedImage(null); if (fileInput.current) fileInput.current.value = ''; }}>Keep current image</button>}</div>
    {showPicker && <SavedImagePicker searchByUuid selectedId={savedImage?.id} disabled={busy} onSelect={selected => { setSavedImage(selected); setFile(null); setShowPicker(false); setError(''); if (fileInput.current) fileInput.current.value = ''; }} />}
    {!record && <p>New drafts are saved under your admin account and count toward its daily draft allowance.</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="form-actions"><button type="button" className="button button-quiet" disabled={busy} onClick={onCancel}>Cancel editing draft</button><button className="button button-dark" disabled={busy || captions.some(option => !option.trim())}>{busy ? 'Saving…' : record ? 'Save draft' : 'Create draft'}</button></div>
  </form>;
}
