'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import type { Keyword, KeywordMeme, KeywordListResult, KeywordMemePage } from '../../lib/keywords';
import './KeywordsPanel.css';

type Editor = { name: string; description: string; active: boolean };
type Modal = { type: 'keyword'; keyword: Keyword | null }
  | { type: 'memes'; keywordId: string | null; offset: number }
  | { type: 'pair'; meme: KeywordMeme; keywordId: string | null; offset: number };

class KeywordRequestError extends Error {
  constructor(message: string, public status: number, public setupRequired = false) { super(message); }
}

async function requestJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, { ...init, cache: 'no-store' });
  let result;
  try { result = await response.json(); }
  catch { throw new KeywordRequestError('The keyword service returned an invalid response. Please refresh and try again.', response.status); }
  if (!response.ok) throw new KeywordRequestError(result.error || 'Could not complete this keyword request.', response.status, result.setupRequired === true);
  return result as T;
}

function PairImage({ meme }: { meme: KeywordMeme }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (!meme.image_url || failedUrl === meme.image_url) return <div className="keyword-image-unavailable">Image unavailable{meme.image_url && <button className="text-link" type="button" onClick={() => setFailedUrl(null)}>Retry</button>}</div>;
  return <img src={meme.image_url} alt="Photo paired with this caption" loading="lazy" onError={() => setFailedUrl(meme.image_url)} />;
}

export default function KeywordsPanel({ csrf }: { csrf: string }) {
  const [keywords, setKeywords] = useState<Keyword[]>([]);
  const [search, setSearch] = useState(''), [status, setStatus] = useState('all');
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [setupRequired, setSetupRequired] = useState(false);
  const [error, setError] = useState(''), [message, setMessage] = useState(''), [modalError, setModalError] = useState('');
  const [modal, setModal] = useState<Modal | null>(null);
  const [editor, setEditor] = useState<Editor>({ name: '', description: '', active: true });
  const [selection, setSelection] = useState<string[]>([]);
  const [memes, setMemes] = useState<KeywordMeme[]>([]), [memesTotal, setMemesTotal] = useState(0), [memesLimit, setMemesLimit] = useState(12);
  const [memesLoading, setMemesLoading] = useState(false), [memesError, setMemesError] = useState('');
  const [expanded, setExpanded] = useState(false), [selectedBrowse, setSelectedBrowse] = useState<string | null>(null), [visibleCount, setVisibleCount] = useState(1);
  const inFlight = useRef(false), dialog = useRef<HTMLDialogElement>(null), opener = useRef<HTMLElement | null>(null);
  const searchInput = useRef<HTMLInputElement>(null), previewBar = useRef<HTMLDivElement>(null), measure = useRef<HTMLDivElement>(null);
  const mounted = useRef(true);
  const unavailable = busy || loading || setupRequired;

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const loadCatalog = useCallback(async (signal?: AbortSignal) => {
    setLoading(true); setError('');
    try {
      const result = await requestJson<KeywordListResult>('/api/keywords', { signal });
      if (signal?.aborted || !mounted.current) return;
      if (!Array.isArray(result.keywords)) throw new Error('Could not read the keyword catalog.');
      setKeywords(result.keywords); setSetupRequired(result.setupRequired === true);
    } catch (cause) {
      if (signal?.aborted || !mounted.current) return;
      const issue = cause as KeywordRequestError;
      setSetupRequired(issue.setupRequired === true);
      if (issue.setupRequired) setKeywords([]);
      else setError(issue.message);
    } finally { if (!signal?.aborted && mounted.current) setLoading(false); }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadCatalog(controller.signal);
    return () => controller.abort();
  }, [loadCatalog]);

  useEffect(() => {
    if (selectedBrowse && !keywords.some(keyword => keyword.id === selectedBrowse && keyword.active)) setSelectedBrowse(null);
  }, [keywords, selectedBrowse]);

  useLayoutEffect(() => {
    const measureChoices = () => {
      if (!previewBar.current || !measure.current) return;
      const probe = measure.current.querySelector<HTMLElement>('[data-more-probe]');
      const available = Math.max(0, previewBar.current.clientWidth - (probe?.getBoundingClientRect().width ?? 70) - 8);
      const choices = Array.from(measure.current.querySelectorAll<HTMLElement>('[data-measure-chip]'));
      let used = 0, count = 0;
      for (const choice of choices) {
        const next = used + (count ? 8 : 0) + choice.getBoundingClientRect().width;
        if (next > available || count === 5) break;
        used = next; count++;
      }
      setVisibleCount(choices.length ? Math.max(1, count) : 0);
    };
    measureChoices();
    const observer = new ResizeObserver(measureChoices);
    if (previewBar.current) observer.observe(previewBar.current);
    return () => observer.disconnect();
  }, [keywords]);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (modal) {
      if (!element.open) element.showModal();
      (element.querySelector<HTMLElement>('input:not(:disabled),textarea:not(:disabled)') ?? element.querySelector<HTMLElement>('button'))?.focus();
    } else if (element.open) element.close();
  }, [modal]);

  const memeKeywordId = modal?.type === 'memes' ? modal.keywordId : undefined;
  const memeOffset = modal?.type === 'memes' ? modal.offset : undefined;
  useEffect(() => {
    if (memeOffset === undefined) return;
    const controller = new AbortController();
    setMemesLoading(true); setMemesError(''); setMemes([]);
    void (async () => {
      try {
        const query = new URLSearchParams({ offset: String(memeOffset) });
        if (memeKeywordId) query.set('keywordId', memeKeywordId);
        const result = await requestJson<KeywordMemePage>(`/api/keyword-memes?${query}`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (!Array.isArray(result.memes)) throw new Error('Could not read keyword assignments.');
        if (!result.memes.length && memeOffset > 0) {
          const lastPage = result.total ? Math.floor((result.total - 1) / result.limit) * result.limit : 0;
          setModal({ type: 'memes', keywordId: memeKeywordId ?? null, offset: lastPage });
          return;
        }
        setMemes(result.memes); setMemesTotal(result.total); setMemesLimit(result.limit);
      } catch (cause) { if (!controller.signal.aborted) setMemesError((cause as Error).message); }
      finally { if (!controller.signal.aborted) setMemesLoading(false); }
    })();
    return () => controller.abort();
  }, [memeKeywordId, memeOffset]);

  function open(view: Modal, trigger?: HTMLElement) {
    if (!modal) opener.current = trigger ?? (document.activeElement as HTMLElement | null);
    setModalError('');
    if (view.type === 'keyword') setEditor(view.keyword ? { name: view.keyword.name, description: view.keyword.description, active: view.keyword.active } : { name: '', description: '', active: true });
    if (view.type === 'pair') setSelection(view.meme.keywords.map(keyword => keyword.id));
    setModal(view);
  }

  function close() { if (!busy) { setModal(null); setModalError(''); } }

  async function mutate(path: string, method: string, body: unknown, success: string, saved: () => void) {
    if (inFlight.current || unavailable) return;
    inFlight.current = true; setBusy(true); setError(''); setModalError(''); setMessage('');
    try {
      await requestJson(path, { method, headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body: JSON.stringify(body) });
      if (!mounted.current) return;
      saved(); setMessage(success); await loadCatalog();
    } catch (cause) {
      if (!mounted.current) return;
      const issue = cause as KeywordRequestError;
      if (modal) setModalError(issue.message); else setError(issue.message);
      if (issue.setupRequired) setSetupRequired(true);
      if (issue.status === 409) {
        await loadCatalog();
        if (modal) setModalError(`${issue.message} Close this dialog and reopen it to review the latest changes before saving.`);
        else setError(issue.message);
      }
    } finally { inFlight.current = false; if (mounted.current) setBusy(false); }
  }

  function saveKeyword(event: FormEvent) {
    event.preventDefault(); if (modal?.type !== 'keyword') return;
    const name = editor.name.trim().replace(/\s+/g, ' '), description = editor.description.trim();
    if (!name || !description) { setModalError('Enter a keyword name and a short definition.'); return; }
    if (keywords.some(keyword => keyword.id !== modal.keyword?.id && keyword.name.toLowerCase() === name.toLowerCase())) { setModalError('This keyword already exists. Choose another name.'); return; }
    const row = modal.keyword;
    void mutate(row ? `/api/keywords/${row.id}` : '/api/keywords', row ? 'PUT' : 'POST', { name, description, active: editor.active, ...(row ? { revision: row.revision } : {}) }, `${name} ${row ? 'updated' : 'added'}.`, () => setModal(null));
  }

  function toggle(keyword: Keyword) {
    void mutate(`/api/keywords/${keyword.id}`, 'PUT', { name: keyword.name, description: keyword.description, active: !keyword.active, revision: keyword.revision }, `${keyword.name} ${keyword.active ? 'deactivated. Existing meme assignments are preserved.' : 'activated.'}`, () => {});
  }

  function move(keyword: Keyword, direction: -1 | 1) {
    const currentIds = keywords.map(item => item.id), from = currentIds.indexOf(keyword.id), to = from + direction;
    if (to < 0 || to >= currentIds.length) return;
    const ids = [...currentIds]; [ids[from], ids[to]] = [ids[to], ids[from]];
    void mutate('/api/keywords/reorder', 'POST', { ids, expected_ids: currentIds }, `${keyword.name} moved ${direction < 0 ? 'up' : 'down'}.`, () => {});
  }

  function remove(keyword: Keyword) {
    if (keyword.usage_count || !window.confirm(`Delete the unused keyword “${keyword.name}”?`)) return;
    void mutate(`/api/keywords/${keyword.id}`, 'DELETE', { revision: keyword.revision }, `${keyword.name} deleted.`, () => setModal(null));
  }

  function choose(id: string) {
    setModalError('');
    if (selection.includes(id)) setSelection(current => current.filter(value => value !== id));
    else if (selection.length < 4) setSelection(current => [...current, id]);
    else setModalError('Choose up to four relevant keywords.');
  }

  function savePair(event: FormEvent) {
    event.preventDefault(); if (modal?.type !== 'pair') return;
    const view = modal;
    void mutate(`/api/keyword-memes/${view.meme.id}`, 'PUT', { keyword_ids: selection, expected_keyword_ids: view.meme.keywords.map(keyword => keyword.id) }, 'Keywords saved for this image-and-caption pair.', () => setModal({ type: 'memes', keywordId: view.keywordId, offset: view.offset }));
  }

  const query = search.trim().toLowerCase();
  const filtered = keywords.filter(keyword => (status === 'all' || keyword.active === (status === 'active')) && `${keyword.name} ${keyword.description}`.toLowerCase().includes(query));
  const active = keywords.filter(keyword => keyword.active);
  const selected = keywords.find(keyword => keyword.id === selectedBrowse);
  const viewedKeyword = modal && modal.type !== 'keyword' ? keywords.find(keyword => keyword.id === modal.keywordId) : null;
  const hasMore = active.length > visibleCount;
  const chip = (keyword: Keyword) => <button key={keyword.id} className={`keyword-preview-chip${selectedBrowse === keyword.id ? ' selected' : ''}`} type="button" title={keyword.name} aria-pressed={selectedBrowse === keyword.id} onClick={() => setSelectedBrowse(current => current === keyword.id ? null : keyword.id)}>{keyword.name}</button>;

  return <div className="keyword-panel">
    <div className="page-heading"><div><span className="eyebrow">A LITTLE ORDER. BETTER DISCOVERY.</span><h1>Keywords</h1><p className="heading-sub">Give every meme a place to be found.</p></div><button className="button button-dark" type="button" disabled={unavailable} onClick={event => open({ type: 'keyword', keyword: null }, event.currentTarget)}><span aria-hidden="true">＋</span>Add keyword</button></div>
    {setupRequired && <section className="panel keyword-setup" aria-labelledby="keyword-setup-title"><h2 id="keyword-setup-title">Keyword management is not available yet</h2><p>The database setup for this feature is pending. Your existing captions and generation tools remain available.</p><button type="button" className="button button-quiet" disabled={loading} onClick={() => void loadCatalog()}>Check again</button></section>}
    {error && <p className="form-error keyword-page-error" role="alert">{error}</p>}
    <p className="keyword-message" role="status" aria-live="polite">{message}</p>
    <section className="keyword-catalog" aria-label="Keyword catalog" aria-busy={loading}>
      <div className="keyword-toolbar"><label className="keyword-search"><span className="keyword-sr">Search keywords</span><input ref={searchInput} type="search" value={search} placeholder="Search keywords…" maxLength={220} onChange={event => setSearch(event.target.value)} disabled={unavailable} /></label><label><span className="keyword-sr">Filter keyword status</span><select value={status} disabled={unavailable} onChange={event => setStatus(event.target.value)}><option value="all">All statuses</option><option value="active">Active</option><option value="inactive">Inactive</option></select></label><span className="keyword-total">{loading ? 'Loading…' : `${filtered.length} ${filtered.length === 1 ? 'keyword' : 'keywords'}`}</span><button type="button" className="text-link" disabled={busy || loading} onClick={() => void loadCatalog()}>Refresh</button></div>
      <table className="keyword-table"><thead><tr><th className="keyword-order-column">Order</th><th>Keyword</th><th className="keyword-usage-column">Memes</th><th className="keyword-status-column">Status</th><th className="keyword-edit-column"><span className="keyword-sr">Actions</span></th></tr></thead><tbody>
        {filtered.map(keyword => { const index = keywords.findIndex(item => item.id === keyword.id); return <tr key={keyword.id} className={keyword.active ? '' : 'keyword-inactive'}><td><div className="keyword-order"><span>{index + 1}</span><button type="button" className="keyword-icon" aria-label={`Move ${keyword.name} up`} disabled={unavailable || index === 0} onClick={() => move(keyword, -1)}>⌃</button><button type="button" className="keyword-icon" aria-label={`Move ${keyword.name} down`} disabled={unavailable || index === keywords.length - 1} onClick={() => move(keyword, 1)}>⌄</button></div></td><td><button className="keyword-name" type="button" disabled={unavailable} onClick={event => open({ type: 'keyword', keyword }, event.currentTarget)}>{keyword.name}</button><span className="keyword-description">{keyword.description}</span></td><td><button className="text-link keyword-usage" type="button" disabled={unavailable} aria-label={`View ${keyword.usage_count} memes using ${keyword.name}`} onClick={event => open({ type: 'memes', keywordId: keyword.id, offset: 0 }, event.currentTarget)}>{keyword.usage_count}<span aria-hidden="true">↗</span></button></td><td><button className={`keyword-status${keyword.active ? ' active' : ''}`} aria-pressed={keyword.active} aria-label={`${keyword.active ? 'Deactivate' : 'Activate'} ${keyword.name}`} type="button" disabled={unavailable} onClick={() => toggle(keyword)}><span aria-hidden="true">●</span>{keyword.active ? 'Active' : 'Inactive'}</button></td><td><button className="keyword-icon keyword-edit" type="button" aria-label={`Edit ${keyword.name}`} disabled={unavailable} onClick={event => open({ type: 'keyword', keyword }, event.currentTarget)}>✎</button></td></tr>; })}
        {!filtered.length && <tr><td className="keyword-empty" colSpan={5}>{loading ? 'Loading the keyword catalog…' : setupRequired ? 'The keyword catalog will appear after setup.' : search || status !== 'all' ? 'No keywords match these filters.' : 'No keywords yet. Add your first broad topic to get started.'}</td></tr>}
      </tbody></table>
      <div className="keyword-catalog-foot"><span>AI keyword selection can use this active catalog.</span><span>{active.length} active · {keywords.length - active.length} inactive</span></div>
    </section>
    {!setupRequired && <section className="panel keyword-preview" aria-labelledby="keyword-preview-title"><div className="keyword-preview-heading"><div><span className="eyebrow">BROWSING CHOICES</span><h2 id="keyword-preview-title">Browsing preview</h2></div><span>Follows your keyword order</span></div><div className="keyword-preview-bar" ref={previewBar}><div className="keyword-preview-primary" role="group" aria-label="Preview keywords">{active.slice(0, visibleCount).map(chip)}{!active.length && <p className="keyword-preview-result">No active keywords</p>}</div><button className="button button-quiet keyword-preview-more" type="button" hidden={!hasMore} aria-expanded={expanded && hasMore} aria-controls="keyword-more-choices" onClick={() => setExpanded(value => !value)}>{expanded ? 'Less' : 'More…'}</button></div><div id="keyword-more-choices" className="keyword-extra-choices" role="group" aria-label="More preview keywords" hidden={!expanded || !hasMore}>{active.slice(visibleCount).map(chip)}</div><div className="keyword-preview-footer"><p className="keyword-preview-result" role="status">{selected ? `${selected.usage_count} ${selected.usage_count === 1 ? 'meme' : 'memes'} · ${selected.name}` : 'All memes · no keyword selected'}</p><button className="text-link" type="button" disabled={unavailable} onClick={event => open({ type: 'memes', keywordId: selectedBrowse, offset: 0 }, event.currentTarget)}>View matching memes <span aria-hidden="true">↗</span></button></div></section>}
    <div className="keyword-measure" ref={measure} aria-hidden="true"><span data-more-probe className="button button-quiet keyword-preview-more">More…</span>{active.map(keyword => <span key={keyword.id} data-measure-chip className="keyword-preview-chip">{keyword.name}</span>)}</div>
    <dialog className="keyword-dialog" ref={dialog} aria-labelledby="keyword-dialog-title" onCancel={event => { event.preventDefault(); close(); }} onClose={() => { if (opener.current?.isConnected) opener.current.focus(); else searchInput.current?.focus(); }} onClick={event => { if (event.target === event.currentTarget) { const rect = event.currentTarget.getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close(); } }}>
      {modal && <><div className="keyword-dialog-heading"><div><span className="eyebrow">{modal.type === 'keyword' ? 'KEYWORD CATALOG' : 'IMAGE-AND-CAPTION PAIRS'}</span><h2 id="keyword-dialog-title">{modal.type === 'keyword' ? modal.keyword ? 'Edit keyword' : 'Add keyword' : modal.type === 'pair' ? 'Edit meme keywords' : viewedKeyword?.name ?? 'All memes'}</h2><p>{modal.type === 'keyword' ? modal.keyword ? 'A label change keeps existing meme assignments.' : 'A broad topic that helps people find the right meme.' : modal.type === 'pair' ? 'These choices apply to this pair only.' : 'View and manage the keywords assigned to each meme.'}</p></div><button className="keyword-icon keyword-close" type="button" aria-label="Close keyword dialog" disabled={busy} onClick={close}>×</button></div>
      {modal.type === 'keyword' && <form onSubmit={saveKeyword}><div className="keyword-dialog-body"><label className="keyword-field"><span>Keyword name</span><input name="name" value={editor.name} onChange={event => setEditor(current => ({ ...current, name: event.target.value }))} maxLength={32} required disabled={busy} placeholder="e.g. Academics" /><small>Keep it broad, short, and easy to recognize.</small></label><label className="keyword-field"><span>Meaning for AI</span><textarea name="description" value={editor.description} onChange={event => setEditor(current => ({ ...current, description: event.target.value }))} maxLength={220} rows={3} required disabled={busy} placeholder="What belongs in this topic?" /><small>This definition explains which memes belong in the topic.</small></label><label className="keyword-check"><input type="checkbox" checked={editor.active} disabled={busy} onChange={event => setEditor(current => ({ ...current, active: event.target.checked }))} /><span>Active<small>Available for new assignments. Inactive keywords stay on existing memes.</small></span></label>{modalError && <p className="form-error" role="alert">{modalError}</p>}</div><div className="keyword-dialog-footer">{modal.keyword && modal.keyword.usage_count === 0 && <button className="text-link keyword-delete" type="button" disabled={busy} onClick={() => remove(modal.keyword!)}>Delete unused keyword</button>}<button className="button button-quiet" type="button" disabled={busy} onClick={close}>Cancel</button><button className="button button-dark" type="submit" disabled={busy}>{busy ? 'Saving…' : modal.keyword ? 'Save changes' : 'Add keyword'}</button></div></form>}
      {modal.type === 'memes' && <><div className="keyword-memes" aria-busy={memesLoading}>{memesError && <p className="form-error" role="alert">{memesError}</p>}{memes.map(meme => <article className="keyword-meme" key={meme.id}><div className="keyword-meme-image"><PairImage meme={meme} /></div><div><p className="keyword-meme-caption">{meme.caption}</p><div className="keyword-meme-tags">{meme.keywords.map(keyword => <span className={keyword.active ? '' : 'inactive'} key={keyword.id}>{keyword.name}{!keyword.active && ' · inactive'}</span>)}{!meme.keywords.length && <span className="inactive">No keywords assigned</span>}</div><div className="keyword-meme-meta"><span>{meme.style}</span><button className="text-link" type="button" disabled={busy || loading} onClick={() => open({ type: 'pair', meme, keywordId: modal.keywordId, offset: modal.offset })}>Edit keywords</button></div></div></article>)}{!memes.length && !memesError && <p className="keyword-empty">{memesLoading ? 'Loading memes…' : 'No memes use this keyword yet.'}</p>}</div><div className="keyword-dialog-footer keyword-meme-pagination"><span>{memesLoading ? 'Loading…' : `${memesTotal ? modal.offset + 1 : 0}–${Math.min(modal.offset + memes.length, memesTotal)} of ${memesTotal} memes`}</span><button type="button" className="button button-quiet" disabled={memesLoading || modal.offset === 0} onClick={() => setModal({ ...modal, offset: Math.max(0, modal.offset - memesLimit) })}>Previous</button><button type="button" className="button button-quiet" disabled={memesLoading || modal.offset + memes.length >= memesTotal} onClick={() => setModal({ ...modal, offset: modal.offset + memesLimit })}>Next</button></div></>}
      {modal.type === 'pair' && <form onSubmit={savePair}><div className="keyword-dialog-body"><button className="text-link keyword-back" type="button" disabled={busy} onClick={() => open({ type: 'memes', keywordId: modal.keywordId, offset: modal.offset })}>← Back to memes</button><div className="keyword-pair-image"><PairImage meme={modal.meme} /></div><p className="keyword-meme-caption">{modal.meme.caption}</p><div className="keyword-selection-heading"><strong>Keywords</strong><span>{selection.length} selected · aim for 2–4</span></div><div className="keyword-options">{keywords.map(keyword => <label className={`keyword-option${selection.includes(keyword.id) ? ' selected' : ''}`} key={keyword.id}><input type="checkbox" checked={selection.includes(keyword.id)} disabled={busy || (!keyword.active && !modal.meme.keywords.some(value => value.id === keyword.id))} onChange={() => choose(keyword.id)} /><span>{keyword.name}{!keyword.active && ' · inactive'}</span></label>)}</div><p className="keyword-hint">Choose only relevant topics. Fewer than two is fine when appropriate.</p>{modalError && <p className="form-error" role="alert">{modalError}</p>}</div><div className="keyword-dialog-footer"><button className="button button-quiet" type="button" disabled={busy} onClick={close}>Cancel</button><button className="button button-dark" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save keywords'}</button></div></form>}
      </>}
    </dialog>
  </div>;
}
