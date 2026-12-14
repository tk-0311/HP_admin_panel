'use client';

import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { CommunityInsights, CommunityMeme, InsightMetrics, InsightsMemeFilter, InsightsPurpose, InsightsWindow } from '../../lib/community-insights';
import { COMMENTS_PATH } from '../../lib/admin-navigation';
import { createOperationsResource, emptyOperationsResource, observeOperationsVisibility } from '../../lib/operations-resource';

const sections = [['overview', 'Overview'], ['memes', 'Memes'], ['styles', 'Styles & topics'], ['prompts', 'Prompts'], ['people', 'People']] as const;
type Section = typeof sections[number][0];
const purposes: Record<InsightsPurpose, string> = { news: 'News', event: 'Events', general: 'General captions' };
const windows: Record<InsightsWindow, string> = { all: 'All time', '7d': 'Published in last 7 days', '30d': 'Published in last 30 days' };
const number = (value: number) => new Intl.NumberFormat('en-US').format(value);
export const insightPercent = (value: number | null) => value === null ? '—' : `${new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 }).format(value)}%`;
const titleCase = (value: string) => value.replaceAll('_', ' ').replace(/^./, character => character.toUpperCase());
function date(value: string, time = false) {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? '—' : new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: 'short', day: 'numeric', ...(time ? { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' as const } : {}) }).format(parsed);
}

type InsightsError = Error & { setupRequired?: boolean };
/** Read-only loader. Error responses never become an empty or zero-valued snapshot. */
export async function fetchCommunityInsights(path: string, signal: AbortSignal, transport: typeof fetch = fetch): Promise<CommunityInsights> {
  const response = await transport(path, { signal, credentials: 'same-origin', cache: 'no-store' });
  let body: unknown;
  try { body = await response.json(); } catch { throw new Error('Community Insights returned an unreadable response. Please retry.'); }
  if (!response.ok) {
    const failure = body && typeof body === 'object' ? body as { error?: unknown; setupRequired?: unknown } : {};
    throw Object.assign(new Error(typeof failure.error === 'string' ? failure.error : 'Could not load Community Insights. Please retry.'), { setupRequired: failure.setupRequired === true });
  }
  return body as CommunityInsights;
}

function MemeImage({ meme }: { meme: CommunityMeme }) {
  const [failed, setFailed] = useState('');
  return meme.image_url && failed !== meme.image_url ? <img src={meme.image_url} alt="" loading="lazy" onError={() => setFailed(meme.image_url!)} /> : <span className="ci-image-placeholder" aria-hidden="true">▧</span>;
}

export function CommunityMemeTable({ memes, onOpen }: { memes: CommunityMeme[]; onOpen: (meme: CommunityMeme, source: HTMLElement) => void }) {
  return <div className="ci-table-scroll"><table className="ci-meme-table"><thead><tr><th scope="col">Meme</th><th scope="col">Caption</th><th scope="col">Likes</th><th scope="col">Dislikes</th><th scope="col">Approval</th><th scope="col">Votes</th><th scope="col">Comments</th></tr></thead><tbody>{memes.map(meme => <tr key={meme.id}>
    <td><button type="button" className="ci-thumbnail" aria-label={`Open meme: ${meme.caption}`} onClick={event => onOpen(meme, event.currentTarget)}><MemeImage meme={meme} /></button></td>
    <td><button type="button" className="ci-caption-link" onClick={event => onOpen(meme, event.currentTarget)}>{meme.caption}</button><code className="ci-meme-id" title={meme.id}>{meme.id}</code></td>
    <td>{number(meme.likes)}</td><td>{number(meme.dislikes)}</td><td>{insightPercent(meme.approval)}</td><td>{number(meme.votes)}</td><td>{number(meme.comments)}</td>
  </tr>)}</tbody></table></div>;
}

function FeedbackLabel({ votes }: { votes: number }) {
  return <span className="ci-feedback-label">{votes === 0 ? 'No votes yet' : votes < 5 ? 'More feedback needed' : 'Feedback available'}</span>;
}

function Breakdown({ rows, label }: { rows: (InsightMetrics & { name: string; id: string; active?: boolean })[]; label: string }) {
  return rows.length ? <div className="ci-table-scroll"><table className="ci-breakdown-table"><thead><tr><th scope="col">{label}</th><th scope="col">Memes</th><th scope="col">Likes</th><th scope="col">Dislikes</th><th scope="col">Approval</th><th scope="col">Votes</th><th scope="col">Comments</th></tr></thead><tbody>{rows.map(row => <tr key={row.id}><td><strong>{row.name}</strong>{row.active === false && <span className="ci-muted"> · Inactive</span>}</td><td>{number(row.memes)}</td><td>{number(row.likes)}</td><td>{number(row.dislikes)}</td><td><span className="ci-breakdown-approval"><span className="ci-track" aria-hidden="true"><i style={{ width: `${row.approval ?? 0}%` }} /></span>{insightPercent(row.approval)}</span></td><td>{number(row.votes)}</td><td>{number(row.comments)}</td></tr>)}</tbody></table></div> : <p className="ci-empty">No {label.toLowerCase()} feedback is available for this publication window.</p>;
}

export function CommunityInsightsOverview({ data, onOpen, onSection, onPurpose }: { data: CommunityInsights; onOpen: (meme: CommunityMeme, source: HTMLElement) => void; onSection: (section: Section) => void; onPurpose: (purpose: InsightsPurpose) => void }) {
  return <>
    <div className="ci-kpis"><article className="ci-kpi"><span>Reactions</span><strong>{number(data.totals.votes)}</strong><p>{number(data.totals.likes)} likes <span aria-hidden="true">·</span> {number(data.totals.dislikes)} dislikes</p></article><article className="ci-kpi"><span>Approval</span><strong>{insightPercent(data.totals.approval)}</strong><p>Share of current votes that are likes</p></article><article className="ci-kpi"><span>Total voters</span><strong>{number(data.totals.distinct_voters)}</strong><p>Accounts that left a current vote</p></article><article className="ci-kpi"><span>Comments</span><strong>{number(data.totals.total_comments)}</strong><p>Across {number(data.coverage.memes_with_comments)} {data.coverage.memes_with_comments === 1 ? 'meme' : 'memes'}</p></article></div>
    <div className="ci-overview-grid"><article className="ci-panel"><div className="ci-panel-heading"><h2>Meme performance</h2><p>Compare approval alongside vote counts.</p></div>{data.featured_memes.length ? <CommunityMemeTable memes={data.featured_memes} onOpen={onOpen} /> : <p className="ci-empty">No published memes in this window yet.</p>}<div className="ci-panel-footer"><span>{data.totals.max_votes === 0 ? 'No meme in this window has received a vote yet.' : data.totals.max_votes < 5 ? `Early feedback · no meme has more than ${number(data.totals.max_votes)} ${data.totals.max_votes === 1 ? 'vote' : 'votes'}.` : 'Vote counts give approval percentages context.'}</span><button type="button" className="ci-text-button" onClick={() => onSection('memes')}>Explore all memes →</button></div></article>
      <article className="ci-panel ci-coverage"><h2>Feedback coverage</h2><p>{number(data.totals.distinct_voters)} voters · {number(data.totals.votes)} votes</p><div className="ci-ring" role="img" aria-label={data.coverage.feedback_percent === null ? 'No published memes in this window.' : `${insightPercent(data.coverage.feedback_percent)} of published memes have votes.`} style={{ background: `conic-gradient(#91a374 0 ${data.coverage.feedback_percent ?? 0}%, #e4e6df ${data.coverage.feedback_percent ?? 0}% 100%)` }}><div><strong>{insightPercent(data.coverage.feedback_percent)}</strong><span>have votes</span></div></div><dl className="ci-coverage-legend"><div><dt><i aria-hidden="true" />With votes</dt><dd>{number(data.coverage.memes_with_votes)}</dd></div><div><dt><i className="ci-pale" aria-hidden="true" />Without votes</dt><dd>{number(data.coverage.memes_without_votes)}</dd></div></dl><p className="ci-coverage-total">{number(data.totals.published_memes)} published memes</p></article></div>
    <div className="ci-overview-bottom"><article className="ci-panel"><div className="ci-panel-heading"><h2>Styles &amp; topics</h2><p>Approval with its current vote sample.</p></div><div className="ci-style-preview">{data.styles.map(style => <div className="ci-style-preview-row" key={style.style}><span>{titleCase(style.style)}</span><span className="ci-track" aria-hidden="true"><i style={{ width: `${style.approval ?? 0}%` }} /></span><strong>{insightPercent(style.approval)}</strong><small>{number(style.votes)} votes</small></div>)}{!data.styles.length && <p className="ci-empty">No style data in this window yet.</p>}</div><div className="ci-panel-footer"><span>{insightPercent(data.coverage.keyword_percent)} keyword coverage</span><button type="button" className="ci-text-button" onClick={() => onSection('styles')}>Explore styles &amp; topics →</button></div></article>
      <article className="ci-panel"><div className="ci-panel-heading"><h2>Prompts</h2><p>Follow revisions within the same purpose.</p></div><p className="ci-attribution-count">{number(data.coverage.attributed_memes)} of {number(data.totals.published_memes)} memes have saved prompt attribution.</p><div className="ci-purpose-links">{(Object.keys(purposes) as InsightsPurpose[]).map(purpose => <button type="button" key={purpose} onClick={() => onPurpose(purpose)}><span className="ci-purpose-chip">{purposes[purpose]}</span><span>{number(data.prompts.filter(prompt => prompt.purpose === purpose).length)} saved revision groups</span><span aria-hidden="true">→</span></button>)}</div></article></div>
  </>;
}

export default function CommunityInsightsPanel() {
  const [section, setSection] = useState<Section>('overview'), [window, setWindow] = useState<InsightsWindow>('all');
  const [filter, setFilter] = useState<InsightsMemeFilter>('all'), [minimum, setMinimum] = useState<0 | 5>(0), [search, setSearch] = useState(''), [query, setQuery] = useState(''), [offset, setOffset] = useState(0);
  const [breakdown, setBreakdown] = useState<'styles' | 'topics'>('styles'), [purpose, setPurpose] = useState<InsightsPurpose>('news');
  const [resource, setResource] = useState(emptyOperationsResource<CommunityInsights>), [setupRequired, setSetupRequired] = useState(false), [selected, setSelected] = useState<CommunityMeme | null>(null), [copyMessage, setCopyMessage] = useState('');
  const request = useRef<ReturnType<typeof createOperationsResource<CommunityInsights>> | null>(null), loader = useRef<((signal: AbortSignal) => Promise<CommunityInsights>) | null>(null);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]), dialog = useRef<HTMLDialogElement>(null), opener = useRef<HTMLElement | null>(null);
  const params = new URLSearchParams({ window, filter, min_votes: String(minimum), q: query, offset: String(offset) });
  const path = `/api/community-insights?${params}`;

  useEffect(() => { const timer = setTimeout(() => { setQuery(search.trim()); setOffset(0); }, 250); return () => clearTimeout(timer); }, [search]);
  useEffect(() => {
    const current = createOperationsResource<CommunityInsights>(setResource);
    request.current = current; setSetupRequired(false);
    const load = async (signal: AbortSignal) => {
      try {
        const data = await fetchCommunityInsights(path, signal);
        if (!signal.aborted && request.current === current) {
          setSetupRequired(false);
          if (data.memes.offset > 0 && data.memes.items.length === 0 && data.memes.total <= data.memes.offset) setOffset(Math.max(0, Math.floor(Math.max(0, data.memes.total - 1) / data.memes.limit) * data.memes.limit));
        }
        return data;
      }
      catch (error) { if (!signal.aborted && request.current === current) setSetupRequired((error as InsightsError)?.setupRequired === true); throw error; }
    };
    loader.current = load;
    const refresh = () => { void current.refresh(path, load); };
    refresh();
    const stop = observeOperationsVisibility(document, refresh, (callback, milliseconds) => { const timer = globalThis.setInterval(callback, milliseconds); return () => globalThis.clearInterval(timer); });
    return () => { stop(); current.dispose(); if (request.current === current) { request.current = null; loader.current = null; } };
  }, [path]);
  useEffect(() => { setSelected(null); dialog.current?.close(); }, [window]);
  useEffect(() => { if (selected && !dialog.current?.open) dialog.current?.showModal(); }, [selected]);
  const refresh = useCallback(() => { if (loader.current) void request.current?.refresh(path, loader.current, true); }, [path]);
  const data = resource.key === path ? resource.data : null;
  const loading = resource.key !== path || resource.loading;
  const error = resource.key === path ? resource.error : '';
  function openSection(next: Section, focus = false) { setSection(next); if (focus) tabs.current[sections.findIndex(([id]) => id === next)]?.focus(); }
  function navigateTabs(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = event.key === 'ArrowRight' ? (index + 1) % sections.length : event.key === 'ArrowLeft' ? (index + sections.length - 1) % sections.length : event.key === 'Home' ? 0 : event.key === 'End' ? sections.length - 1 : null;
    if (next !== null) { event.preventDefault(); openSection(sections[next][0], true); }
  }
  function openMeme(meme: CommunityMeme, source: HTMLElement) { opener.current = source; setSelected(meme); }
  function panel(id: Section, content: ReactNode) { return <section role="tabpanel" id={`ci-panel-${id}`} aria-labelledby={`ci-tab-${id}`} tabIndex={0} hidden={section !== id}>{content}</section>; }
  function chooseFilter(next: InsightsMemeFilter) { setFilter(next); setOffset(0); if (next === 'without_votes') setMinimum(0); }
  async function copyId(id: string) { try { await navigator.clipboard.writeText(id); setCopyMessage('Prompt ID copied.'); } catch { setCopyMessage('Select the full Prompt ID to copy it.'); } }
  const promptRows = data?.prompts.filter(prompt => prompt.purpose === purpose) ?? [];

  return <div className="community-insights">
    <div className="ci-page-heading"><h1>Community <em>Insights</em></h1><div className="ci-heading-controls"><div><label className="ci-sr-only" htmlFor="ci-window">Publication window</label><select id="ci-window" value={window} onChange={event => { setWindow(event.target.value as InsightsWindow); setOffset(0); }}>{(Object.keys(windows) as InsightsWindow[]).map(value => <option value={value} key={value}>{windows[value]}</option>)}</select><button type="button" className="ci-button" onClick={refresh} disabled={loading}>↻ Refresh</button></div><p className="ci-freshness">{data ? `Snapshot · ${date(data.generated_at, true)}` : loading ? 'Loading snapshot…' : 'Snapshot unavailable'}</p></div></div>
    <div className="ci-tabs" role="tablist" aria-label="Community insight sections">{sections.map(([id, label], index) => <button type="button" role="tab" key={id} id={`ci-tab-${id}`} aria-controls={`ci-panel-${id}`} aria-selected={section === id} tabIndex={section === id ? 0 : -1} ref={element => { tabs.current[index] = element; }} onClick={() => openSection(id)} onKeyDown={event => navigateTabs(event, index)}>{label}</button>)}</div>
    <p className="ci-method-note">{window === 'all' ? 'Current feedback on all published memes.' : `Current feedback on memes published in the last ${window === '7d' ? '7' : '30'} days.`} Votes can change or be removed; these counts are not a history of voting actions.</p>
    {error && <div className="ci-error" role="alert"><strong>{setupRequired ? 'Community Insights setup is pending' : 'Community Insights could not refresh'}</strong><p>{error}{data ? ' Showing the last successful snapshot.' : ''}</p><button type="button" className="ci-text-button" disabled={loading} onClick={refresh}>Retry</button></div>}
    {!data && !error && <section className="ci-panel ci-empty" role="status">{loading ? 'Loading community insights…' : 'Community insights have not loaded yet.'}</section>}
    {!data && sections.map(([id]) => <section key={id} role="tabpanel" id={`ci-panel-${id}`} aria-labelledby={`ci-tab-${id}`} tabIndex={0} hidden={section !== id} />)}
    {data && <div className="ci-content" aria-busy={loading}>
      {panel('overview', <CommunityInsightsOverview data={data} onOpen={openMeme} onSection={next => openSection(next, true)} onPurpose={next => { setPurpose(next); openSection('prompts', true); }} />)}
      {panel('memes', <><div className="ci-meme-controls"><div className="ci-segmented" role="group" aria-label="Meme feedback filter"><button type="button" aria-pressed={filter === 'all'} onClick={() => chooseFilter('all')}>All memes</button><button type="button" aria-pressed={filter === 'without_votes'} onClick={() => chooseFilter('without_votes')}>Memes without votes <span>{number(data.coverage.memes_without_votes)}</span></button></div><label className="ci-minimum"><input type="checkbox" checked={minimum === 5} onChange={event => { setMinimum(event.target.checked ? 5 : 0); if (event.target.checked) setFilter('all'); setOffset(0); }} />At least 5 votes</label></div><div className="ci-meme-search"><label className="ci-sr-only" htmlFor="ci-meme-search">Search meme captions or IDs</label><input id="ci-meme-search" type="search" maxLength={200} placeholder="Search captions or meme IDs…" value={search} onChange={event => setSearch(event.target.value)} /></div><article className="ci-panel"><div className="ci-panel-heading"><h2>{filter === 'without_votes' ? 'Memes without votes' : 'Published meme feedback'}</h2><p>Each approval percentage is shown with its vote count.</p></div>{data.memes.items.length ? <CommunityMemeTable memes={data.memes.items} onOpen={openMeme} /> : <p className="ci-empty">{minimum === 5 && data.totals.memes_with_five_votes === 0 ? 'No meme in this publication window has five votes yet. Lower the threshold to explore the available feedback.' : filter === 'without_votes' ? 'No memes without votes match these filters.' : 'No published memes match these filters.'}</p>}<div className="ci-pagination"><span>{data.memes.items.length ? `${number(data.memes.offset + 1)}–${number(data.memes.offset + data.memes.items.length)} of ${number(data.memes.total)} memes` : data.memes.total ? `0 of ${number(data.memes.total)} memes` : '0 memes'}</span><div><button type="button" className="ci-button" disabled={loading || offset === 0} onClick={() => setOffset(Math.max(0, offset - data.memes.limit))}>Previous</button><button type="button" className="ci-button" disabled={loading || !data.memes.has_more} onClick={() => setOffset(offset + data.memes.limit)}>Next</button></div></div></article></>)}
      {panel('styles', <><div className="ci-segmented ci-breakdown-switch" role="group" aria-label="Style or topic breakdown"><button type="button" aria-pressed={breakdown === 'styles'} onClick={() => setBreakdown('styles')}>Styles</button><button type="button" aria-pressed={breakdown === 'topics'} onClick={() => setBreakdown('topics')}>Topics</button></div><article className="ci-panel"><div className="ci-panel-heading"><h2>{breakdown === 'styles' ? 'Styles' : 'Topics'}</h2><p>Compare published meme counts, approval and the amount of feedback.</p></div><Breakdown label={breakdown === 'styles' ? 'Style' : 'Topic'} rows={breakdown === 'styles' ? data.styles.map(row => ({ ...row, id: row.style, name: titleCase(row.style) })) : data.topics.map(row => ({ ...row, id: row.keyword_id }))} /></article>{breakdown === 'topics' && <p className="ci-method-note">{number(data.coverage.keyword_memes)} of {number(data.totals.published_memes)} memes have keywords ({insightPercent(data.coverage.keyword_percent)}). A meme can have several topics; topic totals overlap and should not be added together.</p>}<p className="ci-method-note">Approval describes votes received. Exposure and views are not measured.</p></>)}
      {panel('prompts', <><div className="ci-prompt-toolbar"><div><h2>Prompt feedback</h2><p>Review saved revisions within the same purpose.</p></div><label>Purpose<select value={purpose} onChange={event => setPurpose(event.target.value as InsightsPurpose)}>{(Object.keys(purposes) as InsightsPurpose[]).map(value => <option value={value} key={value}>{purposes[value]}</option>)}</select></label></div><article className="ci-panel"><div className="ci-table-scroll"><table className="ci-prompt-table"><thead><tr><th scope="col">Prompt</th><th scope="col">Revision used</th><th scope="col">Memes</th><th scope="col">Likes</th><th scope="col">Dislikes</th><th scope="col">Votes</th><th scope="col">Approval</th><th scope="col">Feedback</th></tr></thead><tbody>{promptRows.map(prompt => <tr key={`${prompt.chain_id}-${prompt.revision}-${prompt.purpose}`}><td><strong>{prompt.chain_name}</strong><div className="ci-prompt-id"><code>{prompt.chain_id}</code><button type="button" className="ci-text-button" aria-label={`Copy ID for ${prompt.chain_name}`} onClick={() => copyId(prompt.chain_id)}>Copy ID</button></div></td><td>{number(prompt.revision)}</td><td>{number(prompt.memes)}</td><td>{number(prompt.likes)}</td><td>{number(prompt.dislikes)}</td><td>{number(prompt.votes)}</td><td>{insightPercent(prompt.approval)}</td><td><FeedbackLabel votes={prompt.votes} /></td></tr>)}{!promptRows.length && <tr><td colSpan={8} className="ci-empty">No published memes have saved prompt attribution for {purposes[purpose].toLowerCase()} in this window.</td></tr>}</tbody></table></div></article><p className="ci-method-note">{number(data.coverage.attributed_memes)} of {number(data.totals.published_memes)} memes have saved prompt attribution ({insightPercent(data.coverage.attributed_percent)}). {number(data.coverage.unattributed_memes)} are unattributed. A meme linked to multiple saved revisions can appear in several rows; global totals count it once.</p><p className="ci-method-note">The saved prompt ID and revision used for publication define each group. Current Admin assignments do not change its history. Small feedback samples do not establish a winning prompt.</p><p className="ci-copy-message" role="status">{copyMessage}</p></>)}
      {panel('people', <><div className="ci-people-grid"><article className="ci-panel"><span>Total voters</span><strong>{number(data.people.voters)}</strong><p>Accounts with a current vote on a meme in this window.</p></article><article className="ci-panel"><span>Total commenters</span><strong>{number(data.people.commenters)}</strong><p>Accounts that commented on a meme in this window.</p></article><article className="ci-panel"><span>Publishing creators</span><strong>{number(data.people.creators)}</strong><p>Accounts with a published meme in this window.</p></article></div><article className="ci-panel ci-participation"><h2>Community participation</h2><dl><div><dt>Participating accounts</dt><dd>{number(data.people.participants)}</dd></div><div><dt>Both voted and commented</dt><dd>{number(data.people.voter_commenter_overlap)}</dd></div><div><dt>Registered profiles · all time</dt><dd>{number(data.people.registered_profiles)}</dd></div></dl><p>Voters, commenters and creators overlap. Participating accounts count each account once across those groups.</p><p>These are recorded contributions, not visitor counts or return visits.</p></article></>)}
    </div>}
    <dialog ref={dialog} className="ci-dialog" aria-labelledby="ci-detail-title" onClose={() => { setSelected(null); if (opener.current?.isConnected) opener.current.focus(); }}>
      {selected && <><div className="ci-dialog-heading"><h2 id="ci-detail-title">Meme feedback</h2><button type="button" className="ci-dialog-close" aria-label="Close meme feedback" onClick={() => dialog.current?.close()}>×</button></div><div className="ci-dialog-body"><div className="ci-detail-image"><MemeImage meme={selected} /></div><h3>{selected.caption}</h3><dl className="ci-detail-meta"><dt>Meme ID</dt><dd><code>{selected.id}</code></dd><dt>Creator</dt><dd>{selected.author_name}</dd><dt>Published</dt><dd>{date(selected.created_at, true)}</dd><dt>Style</dt><dd>{titleCase(selected.style)}</dd><dt>Likes / dislikes</dt><dd>{number(selected.likes)} / {number(selected.dislikes)}</dd><dt>Votes / approval</dt><dd>{number(selected.votes)} / {insightPercent(selected.approval)}</dd><dt>Comments</dt><dd>{number(selected.comments)}</dd></dl><FeedbackLabel votes={selected.votes} /><div className="ci-dialog-actions"><a className="ci-text-button" href={`${COMMENTS_PATH}?generation_id=${encodeURIComponent(selected.id)}`}>View this meme’s comments →</a><button type="button" className="ci-button" onClick={() => dialog.current?.close()}>Close</button></div></div></>}
    </dialog>
  </div>;
}
