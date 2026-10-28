'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { IMAGE_BUCKETS, libraryImageUrl, type ImageBucket, type LibraryImage } from '../../lib/image-library';
import { IMAGE_TYPES, imageFileError, type ImageType } from '../../lib/caption-generation';
import ImageLinkedRecords from './ImageLinkedRecords';
import SavedImagePicker from './SavedImagePicker';
import type { SavedImage } from '../../lib/saved-images';

function ImagePreview({ image }: { image: LibraryImage }) {
  const [failed, setFailed] = useState(false), [attempt, setAttempt] = useState(0);
  return failed ? <button className="button button-quiet" onClick={() => { setFailed(false); setAttempt(value => value + 1); }}>Retry preview</button>
    : <img src={`${libraryImageUrl(image)}&retry=${attempt}`} alt={image.name.split('/').at(-1) ?? 'Stored image'} loading="lazy" onError={() => setFailed(true)} />;
}

export default function ImagesPanel({ csrf }: { csrf: string }) {
  const [bucket, setBucket] = useState<ImageBucket>('caption-images');
  const [search, setSearch] = useState(''), [offset, setOffset] = useState(0), [revision, setRevision] = useState(0);
  const [images, setImages] = useState<LibraryImage[]>([]), [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false);
  const [error, setError] = useState(''), [message, setMessage] = useState('');
  const [editing, setEditing] = useState<LibraryImage | null>(null), [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState('');
  const [existingImage, setExistingImage] = useState<SavedImage | null>(null), [showExisting, setShowExisting] = useState(false);
  const [linkedImage, setLinkedImage] = useState<LibraryImage | null>(null);
  const fileInput = useRef<HTMLInputElement>(null), inFlight = useRef(false);

  useEffect(() => {
    if (!file) { setPreview(existingImage?.previewUrl ?? ''); return; }
    const url = URL.createObjectURL(file); setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file, existingImage]);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError('');
    void (async () => {
      try {
        const query = new URLSearchParams({ bucket, q: search, offset: String(offset) });
        const response = await fetch(`/api/images?${query}`, { cache: 'no-store', signal: controller.signal });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Could not load images.');
        setImages(result.images); setTotal(result.total);
      } catch (cause) { if (!controller.signal.aborted) setError((cause as Error).message); }
      finally { if (!controller.signal.aborted) setLoading(false); }
    })();
    return () => controller.abort();
  }, [bucket, search, offset, revision]);

  function resetEditor() { setEditing(null); setFile(null); setExistingImage(null); setShowExisting(false); if (fileInput.current) fileInput.current.value = ''; }
  function selectFile(value: File | null) {
    setError('');
    setExistingImage(null);
    if (value) {
      const issue = imageFileError(value.size, value.type);
      if (issue) { setError(issue); setFile(null); if (fileInput.current) fileInput.current.value = ''; return; }
      if (editing && value.type !== editing.mime) { setError('Choose a replacement in the same image format.'); setFile(null); if (fileInput.current) fileInput.current.value = ''; return; }
    }
    setFile(value);
  }
  async function mutate(path: string, method: string, body: FormData | { sourceImageId: string } | undefined, success: string | ((result: { reused?: boolean; relinked?: boolean; updated?: number }) => string), saved: (result: { reused?: boolean; relinked?: boolean; name?: string }) => void) {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError(''); setMessage('');
    try {
      const selected = body && !(body instanceof FormData);
      const response = await fetch(path, { method, headers: { 'X-CSRF-Token': csrf, ...(selected ? { 'Content-Type': 'application/json' } : {}) }, body: selected ? JSON.stringify(body) : body as FormData | undefined });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not save this image.');
      saved(result); setMessage(typeof success === 'function' ? success(result) : success); setRevision(value => value + 1);
    } catch (cause) { setError((cause as Error).message); }
    finally { inFlight.current = false; setBusy(false); }
  }
  function save(event: FormEvent) {
    event.preventDefault(); if (!file && !(editing && existingImage)) return;
    if (editing?.references && !window.confirm(existingImage ? `Switch ${editing.references} linked record(s) to the selected saved image? The original image will remain stored.` : `Replace this image everywhere it is used? ${editing.references} linked record(s) will use the replacement photo.`)) return;
    const form = new FormData(); if (file) form.set('image', file); form.set('bucket', bucket);
    void mutate(editing ? `/api/images/${editing.id}` : '/api/images', editing ? 'PUT' : 'POST', existingImage ? { sourceImageId: existingImage.id } : form,
      result => result.relinked ? `${result.updated ?? 0} linked record(s) now use the selected saved image. No duplicate file was created; the original remains stored.` : result.reused ? 'This image is already saved. No duplicate file was created.' : editing ? 'Image replaced. Linked photos may take a short time to refresh.' : 'Image uploaded.',
      () => { resetEditor(); setSearch(''); setOffset(0); });
  }
  function remove(image: LibraryImage) {
    if (!window.confirm(`Permanently delete ${image.name.split('/').at(-1)} from Supabase Storage? This cannot be undone.`)) return;
    void mutate(`/api/images/${image.id}`, 'DELETE', undefined, 'Image deleted from Supabase Storage.', () => {
      if (editing?.id === image.id) resetEditor();
      if (images.length === 1 && offset > 0) setOffset(value => Math.max(0, value - 24));
    });
  }

  return <div className="image-library">
    <div className="toolbar panel image-library-toolbar">
      <label>Image bucket<select value={bucket} disabled={busy} onChange={event => { setBucket(event.target.value as ImageBucket); setOffset(0); resetEditor(); }}>{IMAGE_BUCKETS.map(value => <option key={value}>{value}</option>)}</select></label>
      <label>Search storage paths<input type="search" value={search} maxLength={200} disabled={busy} placeholder="Find an image…" onChange={event => { setSearch(event.target.value); setOffset(0); resetEditor(); }} /></label>
      <button className="button button-quiet" disabled={busy || loading} onClick={() => setRevision(value => value + 1)}>Refresh images</button>
    </div>
    <form className="panel image-library-editor" onSubmit={save} aria-labelledby="image-editor-title">
      <div><h2 id="image-editor-title">{editing ? 'Replace image' : 'Upload an image'}</h2>
        <p>{editing ? `Replacing ${editing.name}. Its storage path and linked captions stay connected.` : `Upload a photo to ${bucket}. This saves the image without creating a caption.`}</p>
        {editing && <p>{editing.references ? `Used by ${editing.references} caption, draft, profile, or post record(s). Replacing it changes the photo for those records.` : 'This image is not linked to a caption, draft, profile, or post.'}</p>}
        <label htmlFor="library-image-file">{editing ? `New file (${editing.mime})` : 'Choose a photo'}<input ref={fileInput} id="library-image-file" type="file" accept={editing?.mime ?? IMAGE_TYPES.join(',')} disabled={busy} onChange={event => selectFile(event.target.files?.[0] ?? null)} /></label>
        <p>JPEG, PNG, or WebP · up to 3 MB. Identical uploads reuse the saved image, even with a different filename. Replacements use the same file format.</p>
        {editing && <><button type="button" className="button button-quiet" disabled={busy} aria-expanded={showExisting} onClick={() => setShowExisting(value => !value)}>{showExisting ? 'Hide saved images' : 'Replace with an existing image'}</button>
          {showExisting && <SavedImagePicker key={editing.id} searchByUuid bucket={editing.bucket} excludeId={editing.id} selectedId={existingImage?.id} disabled={busy} onSelect={selectedImage => { setExistingImage(selectedImage); setFile(null); setShowExisting(false); setError(''); if (fileInput.current) fileInput.current.value = ''; }} />}
          {existingImage && <p>The linked records will use this saved image. The original file stays in the library.</p>}</>}
        <div className="signup-domain-actions"><button className="button button-dark" disabled={busy || (!file && !existingImage)}>{busy ? 'Saving…' : editing ? 'Save replacement' : 'Upload image'}</button>{editing && <button type="button" className="button button-quiet" disabled={busy} onClick={resetEditor}>Cancel replacement</button>}</div>
      </div>
      {preview && <img className="image-library-upload-preview" src={preview} alt="Selected photo preview" />}
    </form>
    {error && <p className="form-error" role="alert">{error}</p>}
    {message && <p className="signup-domain-message" role="status">{message}</p>}
    <p className="chain-response-help">Images in use are protected from deletion. Remove their linked captions, drafts, profile photos, or posts first.</p>
    <div className="image-library-grid" aria-label="Stored images" aria-busy={loading}>
      {!loading && !images.length && <p className="panel empty-state">{search ? 'No images match your search.' : 'No images in this bucket yet.'}</p>}
      {images.map(image => <article className="panel image-library-card" key={`${image.id}-${image.updatedAt}`}>
        <div className="image-library-preview"><ImagePreview image={image} /></div>
        <div className="image-library-card-copy"><h2>{image.name.split('/').at(-1)}</h2><p className="image-library-path">{image.name}</p>
          <p className="image-library-path">Image ID: {image.id}</p>
          <p>{image.mime || 'Image'} · {image.size === null ? 'Size unknown' : `${Math.max(1, Math.round(image.size / 1024)).toLocaleString()} KB`}</p>
          <p>Updated {new Date(image.updatedAt).toLocaleString()}</p>
          <button type="button" className="image-reference-toggle" aria-haspopup="dialog" aria-label={`Manage captions and linked records for ${image.name.split('/').at(-1)}`} onClick={() => setLinkedImage(image)}>
            {image.references ? `In use · ${image.references} linked record(s)` : 'Not in use · Manage captions'}
          </button>
          <div className="image-library-actions"><a className="text-link" href={libraryImageUrl(image)} target="_blank" rel="noopener noreferrer">View image ↗</a>
            <button className="text-link" disabled={busy || !IMAGE_TYPES.includes(image.mime as ImageType)} onClick={() => { resetEditor(); setEditing(image); setError(''); fileInput.current?.scrollIntoView({ behavior: 'auto', block: 'center' }); fileInput.current?.focus(); }}>Replace</button>
            <button className="text-link signup-domain-delete" disabled={busy || image.references > 0} title={image.references ? 'Remove linked records before deleting this image.' : undefined} onClick={() => remove(image)}>Delete</button></div>
        </div>
      </article>)}
    </div>
    {linkedImage && <ImageLinkedRecords key={linkedImage.id} image={linkedImage} csrf={csrf} revision={revision} onClose={() => setLinkedImage(null)} onChanged={() => setRevision(value => value + 1)} />}
    <div className="request-pagination"><span role="status">{loading ? 'Loading images…' : `${total ? offset + 1 : 0}–${Math.min(offset + images.length, total)} of ${total} images`}</span><div>
      <button className="button button-secondary" disabled={busy || loading || offset === 0} onClick={() => { setOffset(value => Math.max(0, value - 24)); resetEditor(); }}>Previous</button>
      <button className="button button-secondary" disabled={busy || loading || offset + images.length >= total} onClick={() => { setOffset(value => value + 24); resetEditor(); }}>Next</button>
    </div></div>
  </div>;
}
