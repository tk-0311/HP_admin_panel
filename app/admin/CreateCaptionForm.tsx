'use client';

import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { imageFileError } from '../../lib/caption-generation';

type Creator = { id: string; name: string };
type GeneratedOptions = { captions: string[]; model: string };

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
  const [preview, setPreview] = useState('');
  const [style, setStyle] = useState('dry');
  const [options, setOptions] = useState<GeneratedOptions | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [creatorId, setCreatorId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview);
  }, [preview]);

  function clearOptions() {
    setOptions(null);
    setSelected(null);
    setError('');
  }

  function chooseImage(event: ChangeEvent<HTMLInputElement>) {
    clearOptions();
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
    if (!image || busy) return;
    setBusy(true);
    clearOptions();
    const form = new FormData();
    form.set('image', image);
    form.set('style', style);
    try {
      const response = await fetch('/api/captions', {
        method: 'POST',
        headers: { 'X-CSRF-Token': csrf },
        body: form,
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Could not generate caption options.');
      if (!Array.isArray(result.captions) || result.captions.length !== 3 || typeof result.model !== 'string') {
        throw new Error('Gemini returned unusable caption options. Please try again.');
      }
      setOptions({ captions: result.captions, model: result.model });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not generate captions. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (!image || !options || selected === null || !creatorId || busy) return;
    setBusy(true);
    setError('');
    const form = new FormData();
    form.set('image', image);
    form.set('title', options.captions[selected]);
    form.set('creatorId', creatorId);
    form.set('type', style);
    form.set('model', options.model);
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
    <p id="caption-image-help" className="caption-form-help">JPEG, PNG, or WebP · up to 3 MB. Gemini will suggest captions based on the photo.</p>
    {preview && <div className="caption-image-preview">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={preview} alt="Selected photo for caption generation" onError={() => setError('This photo could not be opened. Choose another file.')} />
      <button type="button" className="button button-quiet" disabled={busy} onClick={() => {
        setImage(null);
        setPreview('');
        clearOptions();
        if (input.current) input.current.value = '';
      }}>Remove photo</button>
    </div>}
    <label>Humor style<select value={style} disabled={busy} onChange={event => { setStyle(event.target.value); clearOptions(); }}>
      <option value="dry">Dry</option><option value="absurd">Absurd</option><option value="wholesome">Wholesome</option>
    </select></label>
    <button type="button" className="button button-dark" disabled={busy || !image} onClick={generate}>
      {busy && !options ? 'Thinking of three good ones…' : options ? 'Generate three more' : 'Generate caption options'}
    </button>
    {options && <section className="caption-option-list" aria-labelledby="caption-option-title">
      <h3 id="caption-option-title">Choose a caption</h3>
      {options.captions.map((caption, index) => <label className="caption-option" key={`${index}-${caption}`}>
        <input type="radio" name="caption-choice" value={index} disabled={busy} checked={selected === index} onChange={() => setSelected(index)} />
        <span>{caption}</span>
      </label>)}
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
    <p className="caption-form-help" role="status">{busy ? (options ? 'Saving your caption and photo…' : 'Generating three caption options…') : ''}</p>
  </div>;
}
