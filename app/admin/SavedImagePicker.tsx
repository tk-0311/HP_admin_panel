'use client';
import { useEffect, useRef, useState } from 'react';
import type { SavedImage } from '../../lib/saved-images';
import { replacementImageUuid } from '../../lib/image-library';
import './SavedImagePicker.css';

export default function SavedImagePicker({ selectedId, onSelect, disabled = false, bucket = 'caption-images', excludeId, searchByUuid = false }: { selectedId?: string; onSelect: (image: SavedImage) => void; disabled?: boolean; bucket?: string; excludeId?: string; searchByUuid?: boolean }) {
  const [images, setImages] = useState<SavedImage[]>([]), [offset, setOffset] = useState(0), [more, setMore] = useState(false);
  const [loading, setLoading] = useState(true), [error, setError] = useState(''), [retry, setRetry] = useState(0);
  const [uuidInput, setUuidInput] = useState(''), [uuidSearch, setUuidSearch] = useState(''), [searchError, setSearchError] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const params = new URLSearchParams({ bucket, offset: String(offset) }); if (excludeId) params.set('exclude', excludeId);
        if (uuidSearch) params.set('uuid', uuidSearch);
        const response = await fetch(`${uuidSearch ? '/api/images' : '/api/saved-images'}?${params}`, { cache: 'no-store', signal: controller.signal });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Could not load saved images.');
        setImages(result.images.slice(0, 10)); setMore(result.hasMore);
      } catch (cause) { if (!controller.signal.aborted) setError((cause as Error).message); }
      finally { if (!controller.signal.aborted) setLoading(false); }
    })();
    return () => controller.abort();
  }, [bucket, offset, excludeId, retry, uuidSearch]);
  function page(next: number) { setLoading(true); setError(''); setOffset(next); heading.current?.focus(); }
  function search() {
    try { const id = replacementImageUuid(uuidInput); setSearchError(''); setLoading(true); setError(''); setOffset(0); setUuidSearch(id); setRetry(value => value + 1); }
    catch (cause) { setSearchError((cause as Error).message); }
  }
  return <section className="saved-image-picker" aria-label="Choose an existing image" aria-busy={loading}>
    <h3 ref={heading} tabIndex={-1}>Choose an existing image</h3>
    <p>Showing up to 10 saved images at a time.</p>
    {searchByUuid && <div className="saved-image-picker-search">
      <label>Search replacement photo by UUID<input type="search" value={uuidInput} maxLength={41} disabled={disabled} placeholder="Image ID or filename UUID" onChange={event => { setUuidInput(event.target.value); setSearchError(''); }} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); search(); } }} /></label>
      <button type="button" disabled={disabled || !uuidInput.trim()} onClick={search}>Search UUID</button>
      {uuidSearch && <button type="button" disabled={disabled} onClick={() => { setUuidInput(''); setUuidSearch(''); setSearchError(''); setLoading(true); setError(''); setOffset(0); }}>Show all images</button>}
      <p>Use the image ID or UUID filename, such as a UUID ending in .jpg. Searches this image bucket.</p>
      {searchError && <p role="alert">{searchError}</p>}
    </div>}
    {loading ? <p role="status">Loading images…</p> : error ? <div role="alert"><p>{error}</p><button type="button" onClick={() => { setLoading(true); setError(''); setRetry(value => value + 1); }}>Try again</button></div> : <>
      {!images.length && <p>{uuidSearch ? 'No matching replacement images on this page.' : 'No available images on this page.'}</p>}
      <div className="saved-image-picker-grid">{images.map((image, index) => <button key={image.id} type="button" className="saved-image-choice" disabled={disabled} aria-pressed={selectedId === image.id} aria-label={`Choose saved image ${offset + index + 1}`} onClick={() => onSelect(image)}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={image.previewUrl} alt={`Saved photo ${offset + index + 1}`} loading="lazy" />
        <span>{selectedId === image.id ? 'Selected' : image.owned ? 'Your upload' : 'Saved image'}</span>
        {searchByUuid && <span className="saved-image-choice-id">{image.name.split('/').at(-1)}<br />ID: {image.id}</span>}
      </button>)}</div>
      <div className="saved-image-picker-pages"><span role="status">{images.length ? offset + 1 : 0}–{offset + images.length}</span><div>
        <button type="button" disabled={disabled || offset === 0} onClick={() => page(Math.max(0, offset - 10))}>Previous images</button>
        <button type="button" disabled={disabled || !more} onClick={() => page(offset + 10)}>More images</button>
      </div></div>
    </>}
  </section>;
}
