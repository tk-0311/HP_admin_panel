'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { COMMENTS_PATH, REPORTS_PATH } from '../../lib/admin-navigation';
import { moderationDate, type ContentReport, type ModerationComment, type ModerationPage, type ReportTarget, type ReviewFilter } from '../../lib/moderation';

type Item = ModerationComment | ContentReport;
type Props = { csrf: string; mode: 'comments' | 'reports'; generationId?: string | null };
const isReport = (item: Item): item is ContentReport => 'target_type' in item;
const hasReports = (item: Item) => isReport(item) || item.report_count > 0;
const needsReview = (item: Item) => isReport(item) ? item.status === 'needs_review' : item.open_report_count > 0;
const initialPage: ModerationPage<Item> = { items: [], total: 0, offset: 0, limit: 25, has_more: false };
const reasonLabel = (reason: string) => reason.replaceAll('_', ' ').replace(/^./, c => c.toUpperCase());

export function ModerationReviewButton({ item, busy, onOpen }: { item: Item; busy: boolean; onOpen: (source: HTMLElement) => void }) {
  if (!hasReports(item)) return null;
  return <button type="button" className={`moderation-status moderation-review-button${needsReview(item) ? '' : ' checked'}`} disabled={busy} onClick={event => onOpen(event.currentTarget)}>{needsReview(item) ? 'Needs review' : 'Reviewed'}</button>;
}

export function ModerationReviewHistory({ item }: { item: Item }) {
  if (!hasReports(item)) return null;
  return <>{!isReport(item) && <p>{item.report_count} report{item.report_count === 1 ? '' : 's'} · {item.open_report_count} open</p>}{item.reviewed_at && <p className="moderation-help">Last reviewed {moderationDate(item.reviewed_at, true)}{isReport(item) && item.reviewer_name ? ` by ${item.reviewer_name}` : ''}.{isReport(item) && item.review_note ? ` Note: ${item.review_note}` : ''}</p>}</>;
}

export default function ModerationPanel({ csrf, mode, generationId = null }: Props) {
  const reports = mode === 'reports', base = reports ? '/api/reports' : '/api/comments';
  const [page, setPage] = useState<ModerationPage<Item>>(initialPage), [filter, setFilter] = useState<ReviewFilter>('needs_review'), [target, setTarget] = useState<ReportTarget>('all');
  const [search, setSearch] = useState(''), [query, setQuery] = useState(''), [offset, setOffset] = useState(0), [loading, setLoading] = useState(true), [error, setError] = useState(''), [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  const [selected, setSelected] = useState<Item | null>(null), [note, setNote] = useState(''), [detailError, setDetailError] = useState(''), [reload, setReload] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null), requestVersion = useRef(0), actionLock = useRef(false), opener = useRef<HTMLElement | null>(null);
  useEffect(() => { const timer = setTimeout(() => { setQuery(search.trim()); setOffset(0); }, 250); return () => clearTimeout(timer); }, [search]);
  const refresh = useCallback(() => setReload(value => value + 1), []);
  useEffect(() => {
    const controller = new AbortController(), version = ++requestVersion.current;
    const params = new URLSearchParams({ filter, q: query, offset: String(offset), ...(reports ? { target } : {}), ...(generationId ? { generation_id: generationId } : {}) });
    setLoading(true); setError('');
    fetch(`${base}?${params}`, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal })
      .then(async response => { const data = await response.json(); if (!response.ok) throw new Error(data.error || 'Could not load reviews.'); return data as ModerationPage<Item>; })
      .then(data => { if (version === requestVersion.current) { setPage(data); if (offset && !data.items.length && data.total <= offset) setOffset(Math.max(0, Math.floor(Math.max(0, data.total - 1) / data.limit) * data.limit)); } })
      .catch(cause => { if (!controller.signal.aborted && version === requestVersion.current) setError(cause instanceof Error ? cause.message : 'Could not load reviews.'); })
      .finally(() => { if (version === requestVersion.current && !controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [base, filter, query, offset, reports, target, generationId, reload]);
  useEffect(() => {
    if (!selected) return;
    setNote(''); setDetailError('');
    if (!dialog.current?.open) dialog.current?.showModal();
  }, [selected]);
  function open(item: Item, source: HTMLElement) { opener.current = source; setSelected(item); }
  function close() { if (actionLock.current) return; dialog.current?.close(); setSelected(null); opener.current?.focus(); }
  async function review(item: Item) {
    if (actionLock.current || !hasReports(item) || !needsReview(item)) return;
    actionLock.current = true; setBusy(true); setError(''); setDetailError(''); setMessage('');
    try {
      const response = await fetch(`${base}/${encodeURIComponent(item.id)}/review`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body: JSON.stringify(reports ? { note } : {}) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not save the review.');
      setMessage(data.resolved_reports ? `Reviewed. ${data.resolved_reports} open report${data.resolved_reports === 1 ? '' : 's'} resolved.` : reports ? 'Report reviewed.' : 'Comment reviewed.');
      setSelected(null); dialog.current?.close(); refresh();
      opener.current?.focus();
    } catch (cause) { const text = cause instanceof Error ? cause.message : 'Could not save the review.'; if (selected) setDetailError(text); else setError(text); }
    finally { actionLock.current = false; setBusy(false); }
  }
  const noun = reports ? 'reports' : 'comments';
  return <div className="moderation-panel">
    {generationId && <div className="moderation-context"><span>Meme ID <code>{generationId}</code></span><a className="text-link" href={reports ? REPORTS_PATH : COMMENTS_PATH}>Show all {noun}</a></div>}
    <div className="toolbar panel moderation-toolbar">
      <div className="search-box"><span aria-hidden="true">⌕</span><input type="search" aria-label={`Search ${noun}`} placeholder={`Search ${noun}, IDs or authors…`} value={search} maxLength={200} onChange={event => setSearch(event.target.value)} /></div>
      <div className="toolbar-right">
        {reports && <select aria-label="Report type" value={target} disabled={busy} onChange={event => { setTarget(event.target.value as ReportTarget); setOffset(0); }}><option value="all">All report types</option><option value="meme">Memes</option><option value="comment">Comments</option></select>}
        <select aria-label="Review status" value={filter} disabled={busy} onChange={event => { setFilter(event.target.value as ReviewFilter); setOffset(0); }}><option value="needs_review">Needs review</option><option value="all">All {noun}</option></select>
        <button type="button" className="button button-quiet" disabled={loading || busy} onClick={refresh}>Refresh</button>
      </div>
    </div>
    {error && <div className="moderation-error" role="alert">{error} <button className="text-link" type="button" onClick={refresh} disabled={loading}>Retry</button></div>}
    {message && <p className="moderation-message" role="status">{message}</p>}
    {page.setupRequired ? <section className="panel moderation-empty"><h2>Review setup is pending</h2><p>{page.message}</p><p>Comments and reports will appear here after the reporting migration is enabled.</p></section> : <section className="panel table-panel" aria-busy={loading}>
      <div className="table-scroll"><table className={`moderation-table ${reports ? 'report-table' : 'comment-table'}`}><thead>{reports ? <tr><th>ID</th><th>Type / reason</th><th>Reported content</th><th>Reporter</th><th>Date</th><th>Review</th></tr> : <tr><th>ID</th><th>Comment</th><th>Meme ID</th><th>Author</th><th>Date</th><th>Review</th></tr>}</thead><tbody>
        {page.items.map(item => <tr key={item.id}>
          <td><code className="moderation-ellipsis" title={item.id}>{item.id}</code></td>
          {isReport(item) ? <><td><span className="moderation-ellipsis">{item.target_type === 'meme' ? 'Meme' : 'Comment'} · {reasonLabel(item.reason)}</span></td><td><button className="moderation-content moderation-ellipsis" title={item.target_content} onClick={event => open(item, event.currentTarget)}>{item.target_content || (item.target_available ? 'View reported content' : 'Content no longer available')}</button></td><td><span className="moderation-ellipsis" title={item.reporter_name}>{item.reporter_name}</span></td></> : <><td><button className="moderation-content moderation-ellipsis" title={item.content} onClick={event => open(item, event.currentTarget)}>{item.content}</button></td><td><button className="moderation-content moderation-ellipsis moderation-id" title={item.generation_id} onClick={event => open(item, event.currentTarget)}>{item.generation_id}</button></td><td><span className="moderation-ellipsis" title={item.author_name}>{item.author_name}</span></td></>}
          <td><time dateTime={item.created_at.slice(0, 10)}>{moderationDate(item.created_at)}</time></td>
          <td><ModerationReviewButton item={item} busy={busy} onOpen={source => open(item, source)} /></td>
        </tr>)}
        {!page.items.length && <tr><td colSpan={6} className="moderation-empty">{loading ? `Loading ${noun}…` : error ? 'The review list could not be loaded.' : filter === 'needs_review' ? `No ${noun} need review.` : `No ${noun} match these filters.`}</td></tr>}
      </tbody></table></div>
      <div className="moderation-pagination"><span>{loading ? 'Refreshing…' : page.total ? `${page.offset + 1}–${Math.min(page.offset + page.items.length, page.total)} of ${page.total} ${noun}` : `0 ${noun}`}</span><div><button className="button button-quiet" disabled={loading || busy || !offset} onClick={() => setOffset(Math.max(0, offset - page.limit))}>Previous</button><button className="button button-quiet" disabled={loading || busy || !page.has_more} onClick={() => setOffset(offset + page.limit)}>Next</button></div></div>
    </section>}
    <p className="moderation-help">{reports ? 'Reviewing a report resolves open reports for the same content. Content stays published.' : 'Needs review includes comments with open reports.'} Dates use New York time.</p>
    <dialog ref={dialog} className="moderation-dialog" aria-labelledby="moderation-detail-title" onCancel={event => { if (busy) event.preventDefault(); else setSelected(null); }} onClose={() => { setSelected(null); opener.current?.focus(); }}>
      {selected && <><div className="moderation-detail-header"><h2 id="moderation-detail-title">{isReport(selected) ? 'Report details' : 'Comment details'}</h2><button type="button" className="icon-button" aria-label="Close details" disabled={busy} onClick={close}>×</button></div><div className="moderation-detail-body">
        {selected.image_url && <img className="moderation-meme-image" src={selected.image_url} alt="Meme associated with this review" />}
        <p className="moderation-meme-caption">{selected.meme_caption}</p>
        <dl className="moderation-detail-meta"><dt>{isReport(selected) ? 'Report ID' : 'Comment ID'}</dt><dd><code>{selected.id}</code></dd><dt>Meme ID</dt><dd><code>{selected.generation_id || 'No longer available'}</code></dd><dt>{isReport(selected) ? 'Reporter' : 'Author'}</dt><dd>{isReport(selected) ? selected.reporter_name : selected.author_name}</dd><dt>Submitted</dt><dd>{moderationDate(selected.created_at, true)}</dd></dl>
        <h3>{isReport(selected) ? 'Reported content' : 'Comment'}</h3><p className="moderation-full-content">{isReport(selected) ? selected.target_content || 'No content snapshot is available.' : selected.content}</p>
        {isReport(selected) && <><p><strong>Reason:</strong> {reasonLabel(selected.reason)}</p>{selected.details && <><h3>Report details</h3><p className="moderation-full-content">{selected.details}</p></>}{!selected.target_available && <p className="moderation-help">The reported content is no longer available. This report remains available for review.</p>}</>}
        <ModerationReviewHistory item={selected} />
        {selected.generation_id && isReport(selected) && selected.target_type === 'comment' && <a className="text-link" href={`${COMMENTS_PATH}?generation_id=${encodeURIComponent(selected.generation_id)}`}>View this meme’s comments →</a>}
        {isReport(selected) && needsReview(selected) && <label className="moderation-note">Review note <span>(optional)</span><textarea value={note} disabled={busy} maxLength={1000} rows={3} onChange={event => setNote(event.target.value)} /></label>}
        {detailError && <p className="moderation-error" role="alert">{detailError}</p>}
        <div className="form-actions"><button type="button" className="button button-quiet" disabled={busy} onClick={close}>Close</button>{hasReports(selected) && needsReview(selected) && <button type="button" className="button button-dark" disabled={busy} onClick={() => review(selected)}>{busy ? 'Saving…' : 'Mark reviewed'}</button>}</div>
      </div></>}
    </dialog>
  </div>;
}
