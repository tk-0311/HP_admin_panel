'use client';

import { useEffect, useRef, useState } from 'react';
import { libraryImageUrl, type ImageLinkedRecord, type LibraryImage } from '../../lib/image-library';
import LinkedCaptionEditor from './LinkedCaptionEditor';
import LinkedDraftEditor from './LinkedDraftEditor';

const labels = { caption: 'Caption post', draft: 'Caption draft', profile: 'Profile photo', post: 'Community post', chain_run: 'Prompt Studio input', chain_step: 'Prompt Studio output' };

export default function ImageLinkedRecords({ image, csrf, revision, onClose, onChanged }: { image: LibraryImage; csrf: string; revision: number; onClose: () => void; onChanged: () => void }) {
  const imageId = image.id, dialog = useRef<HTMLDialogElement>(null);
  const [records, setRecords] = useState<ImageLinkedRecord[]>([]), [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0), [retry, setRetry] = useState(0);
  const [loading, setLoading] = useState(true), [error, setError] = useState('');
  const [editor, setEditor] = useState<ImageLinkedRecord | 'new' | 'new-draft' | null>(null), [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(''), [mutationError, setMutationError] = useState('');
  const inFlight = useRef(false);
  useEffect(() => {
    const element = dialog.current, previous = document.activeElement as HTMLElement | null;
    element?.showModal();
    const previousOverflow = document.body.style.overflow; document.body.style.overflow = 'hidden';
    return () => { element?.close(); document.body.style.overflow = previousOverflow; previous?.focus(); };
  }, []);
  useEffect(() => {
    const controller = new AbortController(); setLoading(true); setError('');
    void (async () => {
      try {
        const response = await fetch(`/api/images/${encodeURIComponent(imageId)}/links?offset=${offset}`, { cache: 'no-store', signal: controller.signal });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Could not load linked posts.');
        setRecords(result.records); setTotal(result.total);
      } catch (cause) { if (!controller.signal.aborted) setError((cause as Error).message); }
      finally { if (!controller.signal.aborted) setLoading(false); }
    })();
    return () => controller.abort();
  }, [imageId, offset, retry, revision]);

  function changed(success: string) {
    setEditor(null); setMutationError(''); setMessage(success);
    if (records.length === 1 && offset > 0) setOffset(value => Math.max(0, value - 20));
    setRetry(value => value + 1); onChanged();
  }
  async function remove(record: ImageLinkedRecord) {
    const draft = record.kind === 'draft';
    if (inFlight.current || busy || !window.confirm(draft ? 'Delete this saved draft and all its options? Any published caption and the stored photo will remain.' : 'Delete this published caption? Its votes and comments will also be removed. The stored photo will remain.')) return;
    inFlight.current = true; setBusy(true); setMutationError(''); setMessage('');
    try {
      const response = await fetch(`/api/images/${imageId}/${draft ? 'drafts' : 'captions'}/${record.id}`, { method: 'DELETE', headers: { 'X-CSRF-Token': csrf } });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || `Could not delete this ${draft ? 'draft' : 'caption'}.`);
      changed(draft ? 'Draft deleted. Any published caption and the photo remain.' : 'Caption deleted. The photo remains in your library.');
    } catch (cause) { setMutationError((cause as Error).message); }
    finally { inFlight.current = false; setBusy(false); }
  }

  return <dialog ref={dialog} className="image-linked-dialog" aria-labelledby="linked-records-title" onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <header className="image-linked-dialog-header"><div><h2 id="linked-records-title">Captions and linked records</h2><p>Image ID: <code>{image.id}</code></p></div><button type="button" className="button button-quiet" disabled={busy} onClick={onClose} aria-label="Close linked captions">Close ×</button></header>
    <div className="image-linked-dialog-body">
    <div className="image-linked-overview"><img src={libraryImageUrl(image)} alt="Image used by the linked records" /><div><p>Create and manage captions, drafts, and their photos.</p><p>Profile, community-post and Prompt Studio usage is shown for reference.</p>
      {image.bucket === 'caption-images' && <div className="form-actions"><button type="button" className="button button-dark" disabled={busy || editor !== null} onClick={() => { setEditor('new'); setMessage(''); setMutationError(''); }}>Create caption</button><button type="button" className="button button-quiet" disabled={busy || editor !== null} onClick={() => { setEditor('new-draft'); setMessage(''); setMutationError(''); }}>Create draft</button></div>}
    </div></div>
    {message && <p role="status" className="signup-domain-message">{message}</p>}
    {mutationError && <p role="alert" className="form-error">{mutationError}</p>}
    {editor && (editor === 'new-draft' || (typeof editor === 'object' && editor.kind === 'draft')
      ? <LinkedDraftEditor key={typeof editor === 'object' ? editor.id : 'new-draft'} image={image} record={typeof editor === 'object' ? editor : null} csrf={csrf} onBusyChange={setBusy} onCancel={() => setEditor(null)} onSaved={imageChanged => changed(imageChanged ? 'Draft saved with its new photo. Any published caption stays unchanged.' : editor === 'new-draft' ? 'Draft created without publishing a caption.' : 'Draft updated. Any published caption stays unchanged.')} />
      : <LinkedCaptionEditor key={typeof editor === 'object' ? editor.id : 'new'} image={image} record={typeof editor === 'object' ? editor : null} csrf={csrf} onBusyChange={setBusy} onCancel={() => setEditor(null)} onSaved={imageChanged => changed(imageChanged ? 'Caption saved with its new photo. Its link has moved to that image.' : editor === 'new' ? 'Caption created.' : 'Caption updated.')} />)}
    <section className="image-linked-records" aria-label="Linked posts and records" aria-busy={loading}>
    <h3>Linked records</h3>
    {loading ? <p role="status">Loading linked posts…</p> : error ? <div role="alert"><p>{error}</p><button className="text-link" onClick={() => setRetry(value => value + 1)}>Try again</button></div> : <>
      {!records.length && <p>No linked records on this page. Refresh images if the usage count has changed.</p>}
      <ul>{records.map(record => <li key={`${record.kind}-${record.id}-${record.position ?? 0}`}>
        <div className="image-linked-heading"><strong>{labels[record.kind]}</strong><span>{record.status}</span></div>
        <p className="image-linked-meta">{record.creator}{record.style && ` · ${record.style}`}{record.createdAt && <> · <time dateTime={record.createdAt}>{new Date(record.createdAt).toLocaleString()}</time></>}</p>
        {record.content && <p className="image-linked-content">{record.content}</p>}
        {record.kind === 'caption' && <div className="form-actions"><button type="button" className="button button-quiet" disabled={busy || editor !== null} onClick={() => { setEditor(record); setMessage(''); setMutationError(''); }}>Edit caption / change image</button><button type="button" className="text-link signup-domain-delete" disabled={busy || editor !== null} onClick={() => remove(record)}>Delete caption</button></div>}
        {record.kind === 'draft' && <><div className="form-actions"><button type="button" className="button button-quiet" disabled={busy || editor !== null} onClick={() => { setEditor(record); setMessage(''); setMutationError(''); }}>Edit draft / change image</button><button type="button" className="text-link signup-domain-delete" disabled={busy || editor !== null} onClick={() => remove(record)}>Delete draft</button></div>{record.publishedId && <p className="draft-publication-note">Published caption: <code>{record.publishedId}</code>. Draft changes leave that caption intact.</p>}</>}
        {record.captions && <details><summary>Read {record.captions.length} saved caption options</summary><ol>{record.captions.map((caption, index) => <li key={index}>{caption}</li>)}</ol></details>}
        {record.truncated && <p>Showing the first 10,000 characters.</p>}
        <details className="image-linked-id"><summary>Record details</summary><p>ID: {record.id}</p>{record.position != null && <p>Step: {record.position+1}</p>}{record.kind === 'draft' && record.publishedId && <p>Published post: {record.publishedId}</p>}</details>
      </li>)}</ul>
      <div className="image-linked-pagination"><span role="status">{total ? offset + 1 : 0}–{Math.min(offset + records.length, total)} of {total} records</span>
        <div><button className="text-link" disabled={busy || editor !== null || offset === 0} onClick={() => setOffset(value => Math.max(0, value - 20))}>Previous records</button><button className="text-link" disabled={busy || editor !== null || offset + records.length >= total} onClick={() => setOffset(value => value + 20)}>Next records</button></div>
      </div>
    </>}
  </section></div></dialog>;
}
