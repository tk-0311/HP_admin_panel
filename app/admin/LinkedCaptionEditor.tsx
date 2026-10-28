'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { imageFileError } from '../../lib/caption-generation';
import { libraryImageUrl, type ImageLinkedRecord, type LibraryImage } from '../../lib/image-library';
import type { SavedImage } from '../../lib/saved-images';
import SavedImagePicker from './SavedImagePicker';

export default function LinkedCaptionEditor({ image, record, csrf, onCancel, onSaved, onBusyChange }: {
  image: LibraryImage; record: ImageLinkedRecord | null; csrf: string;
  onCancel: () => void; onSaved: (imageChanged: boolean) => void; onBusyChange: (busy: boolean) => void;
}) {
  const [caption, setCaption] = useState(record?.content ?? ''), [style, setStyle] = useState(record?.style ?? 'dry');
  const [file, setFile] = useState<File | null>(null), [savedImage, setSavedImage] = useState<SavedImage | null>(null);
  const [showPicker, setShowPicker] = useState(false), [preview, setPreview] = useState(libraryImageUrl(image));
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const fileInput = useRef<HTMLInputElement>(null), textInput = useRef<HTMLTextAreaElement>(null), inFlight = useRef(false);
  useEffect(() => { textInput.current?.focus(); }, []);
  useEffect(() => {
    if (!file) { setPreview(savedImage?.previewUrl ?? libraryImageUrl(image)); return; }
    const url = URL.createObjectURL(file); setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file, savedImage, image]);
  async function save(event: FormEvent) {
    event.preventDefault(); if (inFlight.current) return;
    inFlight.current = true; setBusy(true); onBusyChange(true); setError('');
    const form = new FormData(); form.set('caption', caption); form.set('style', style);
    if (file) form.set('image', file); else if (savedImage) form.set('savedImageId', savedImage.id);
    try {
      const response = await fetch(`/api/images/${image.id}/captions${record ? `/${record.id}` : ''}`, { method: record ? 'PUT' : 'POST', headers: { 'X-CSRF-Token': csrf }, body: form });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not save this caption.');
      onSaved(result.imageChanged);
    } catch (cause) { setError((cause as Error).message); }
    finally { inFlight.current = false; setBusy(false); onBusyChange(false); }
  }
  return <form className="linked-caption-editor" onSubmit={save} aria-label={record ? 'Edit linked caption' : 'Create linked caption'}>
    <h3>{record ? 'Edit caption and photo' : 'Create a caption'}</h3>
    <label>Caption<textarea ref={textInput} value={caption} maxLength={280} required rows={4} disabled={busy} onChange={event => setCaption(event.target.value)} /></label>
    <label>Humor style<select value={style} disabled={busy} onChange={event => setStyle(event.target.value)}><option value="dry">Dry</option><option value="wholesome">Wholesome</option><option value="absurd">Absurd</option></select></label>
    <div className="linked-caption-photo"><img src={preview} alt="Photo for this caption" /><p>{file || savedImage ? 'The selected photo will be used for this caption only.' : 'This caption uses the image shown above.'}</p></div>
    <label>Upload a different photo<input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={event => {
      const next = event.target.files?.[0] ?? null, issue = next && imageFileError(next.size, next.type);
      setError(issue || ''); if (issue) { event.target.value = ''; return; }
      setFile(next); setSavedImage(null);
    }} /></label>
    <p>JPEG, PNG, or WebP · up to 3 MB.</p>
    <div className="form-actions"><button type="button" className="button button-quiet" disabled={busy} aria-expanded={showPicker} onClick={() => setShowPicker(value => !value)}>{showPicker ? 'Hide saved images' : 'Choose a saved photo'}</button>
      {(file || savedImage) && <button type="button" className="button button-quiet" disabled={busy} onClick={() => { setFile(null); setSavedImage(null); if (fileInput.current) fileInput.current.value = ''; }}>Keep current image</button>}</div>
    {showPicker && <SavedImagePicker searchByUuid selectedId={savedImage?.id} disabled={busy} onSelect={selected => { setSavedImage(selected); setFile(null); setShowPicker(false); setError(''); if (fileInput.current) fileInput.current.value = ''; }} />}
    {!record && <p>New captions publish under your admin account.</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="form-actions"><button type="button" className="button button-quiet" disabled={busy} onClick={onCancel}>Cancel editing</button><button className="button button-dark" disabled={busy || !caption.trim()}>{busy ? 'Saving…' : record ? 'Save caption' : 'Publish caption'}</button></div>
  </form>;
}
