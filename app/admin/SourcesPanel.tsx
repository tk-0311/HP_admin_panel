'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { draftOptions } from '../../lib/caption-drafts';
import { SourcePreview, sourceCapabilities, sourceCaptionChoiceUpgradeCapabilities, sourceConceptSelectionKey, sourceLifecycleRequest, sourceStatus, statusLabel, type SourceChain, type SourceDraftSettings as Settings, type SourceItem, type SourcePage, type SourceView } from './SourceMemePresentation';
import SourceDraftSettings, { type SourceDraftSettingsInput } from './SourceDraftSettings';
import SourceConceptDraftReview, { needsSourceCaptionOptions, sourceConceptPublishPayload, toggleSourceConceptChoice, validateSourceConceptCaptions } from './SourceConceptDraftReview';
import { SOURCE_DRAFT_SETTINGS_CHANGED, SOURCE_DRAFTS_UPDATED, SOURCE_DRAFT_RUNNER_STATE, type SourceDraftBrowserState } from '../../lib/source-draft-browser-runner';
import './SourcesPanel.css';

class SourceRequestError extends Error {
  constructor(message: string, public setupRequired = false) { super(message); }
}
async function requestJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, { ...init, cache: 'no-store' });
  let data;
  try { data = await response.json(); }
  catch { throw new SourceRequestError('News & Events returned an unreadable response. Please try again.'); }
  if (!response.ok) throw new SourceRequestError(data.error || 'This request could not be completed.', data.setup_required === true || data.setupRequired === true);
  return data as T;
}

function SourceImage({ url }: { url: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [url]);
  if (!url || failed) return <div className="source-image-placeholder"><p>This image could not load.</p><button className="text-link" type="button" onClick={() => setFailed(false)}>Retry image</button></div>;
  return <img src={url} alt="Meme image for the selected source" onError={() => setFailed(true)} />;
}

function rowKey(item: SourceItem) { return `${item.id}:${item.latest_job?.id ?? ''}`; }
const emptyConceptChains: SourceChain[] = [];
type PanelView = Exclude<SourceView, 'queue'>;
const sourceTabs = [
  { view: 'drafts', label: 'Drafts to review' },
  { view: 'sources', label: 'All sources' },
  { view: 'history', label: 'History' },
] as const;
const emptyStates: Record<PanelView, { title: string; description: string }> = {
  drafts: { title: 'No drafts waiting for review', description: 'Saved drafts will appear here as sources are processed. Choose the Events and Articles prompt chains above to enable automatic preparation.' },
  sources: { title: 'No sources gathered yet', description: 'Gathered news and events appear here, including sources outside the automatic window.' },
  history: { title: 'Your meme history starts here', description: 'Published memes and previous generation jobs appear here.' },
  deleted: { title: 'No deleted sources', description: 'Deleted sources will appear here so you can restore them.' },
};

export function SourceEditor({ item, chains, settings, setupRequired, supportsMultiple = true, captionOptionsPerImage = 1, metadataEnabled = false, captionChoiceUpgrades = false, sourceDeletionEnabled = false, deleted = false, initialConceptChoices, csrf, history, refreshing, onChanged, onFailure, onBusy, onDirty, onConceptChoicesChange }: {
  item: SourceItem; chains: SourceChain[]; settings: Settings | null; setupRequired: boolean; csrf: string; history: boolean; refreshing: boolean;
  supportsMultiple?: boolean; captionOptionsPerImage?: 1 | 3; metadataEnabled?: boolean; captionChoiceUpgrades?: boolean; sourceDeletionEnabled?: boolean; deleted?: boolean; initialConceptChoices?: number[]; onConceptChoicesChange?: (choices: number[]) => void;
  onChanged: (message: string) => void; onFailure: (message: string) => void; onBusy: (busy: boolean) => void; onDirty?: (dirty: boolean) => void;
}) {
  const job = item.latest_job;
  const conceptDraft = job?.generation_mode === 'concept' ? job.draft : null;
  const legacyDraft = job && job.generation_mode !== 'concept' ? job.draft : null;
  const draft = conceptDraft ?? legacyDraft;
  const savedCaptions = conceptDraft?.options.map(option => option.caption) ?? legacyDraft?.captions ?? [];
  const publications = job?.generation_mode === 'concept' ? job.publications ?? [] : [];
  const [captions, setCaptions] = useState(savedCaptions), [choice, setChoice] = useState<number | null>(null);
  const [conceptChoices, setConceptChoices] = useState<number[]>(() => job?.status === 'published'
    ? publications.map(publication => publication.choice_index).sort((a, b) => a - b)
    : initialConceptChoices ?? []);
  const [busy, setBusy] = useState(''), [error, setError] = useState('');
  const inFlight = useRef(false), mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const permissions = sourceCapabilities(item, history);
  const dirty = !!draft && JSON.stringify(captions) !== JSON.stringify(savedCaptions);
  useEffect(() => { onDirty?.(dirty); }, [dirty, onDirty]);
  useEffect(() => () => onDirty?.(false), [onDirty]);
  function changeCaption(index: number, caption: string) {
    const next = captions.map((text, position) => position === index ? caption : text);
    // Update the parent's guard synchronously, before a background event can
    // request a refresh between this input event and React's next effect.
    onDirty?.(!!draft && JSON.stringify(next) !== JSON.stringify(savedCaptions));
    setCaptions(next); setError('');
  }
  function toggleConceptChoice(index: number) {
    const next = toggleSourceConceptChoice(conceptChoices, index);
    setConceptChoices(next); onConceptChoicesChange?.(next);
  }
  const choiceUpgrade = sourceCaptionChoiceUpgradeCapabilities(item, captionChoiceUpgrades, history);
  const actionBlocked = !!busy || permissions.pending || choiceUpgrade.processing || refreshing;
  const assignedId = item.kind === 'event' ? settings?.event_chain_id : settings?.article_chain_id;
  const assignedChain = chains.find(chain => chain.id === assignedId);
  const generationReady = !setupRequired && !!settings && !!assignedChain;
  const canGenerate = permissions.generate && (!job || job.generation_mode === 'concept');
  const canRegenerate = permissions.regenerate && job?.generation_mode === 'concept';
  const getCaptionOptions = !!conceptDraft && !choiceUpgrade.available && canRegenerate && needsSourceCaptionOptions(conceptDraft, captionOptionsPerImage);
  const isDeleted = deleted || !!item.deleted_at || item.status === 'deleted';

  async function mutate(path: string, method: string, body: unknown, label: string, success: string, afterSuccess?: () => void) {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(label); setError(''); onBusy(true);
    try {
      const result = await requestJson<{ warning?: string }>(path, { method, headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body: JSON.stringify(body) });
      onChanged(result.warning ? `${success} ${result.warning}` : success);
      afterSuccess?.();
    } catch (cause) {
      if (mounted.current) {
        if (label === 'Generating draft…' || label === 'Adding caption choices…') onFailure((cause as Error).message);
        else setError((cause as Error).message);
      }
    } finally { inFlight.current = false; if (mounted.current) setBusy(''); onBusy(false); }
  }
  function generate(regenerate = false) {
    if (!generationReady) { setError('Save a prompt chain for this source type before generating a draft.'); return; }
    void mutate(`/api/source-memes/${item.id}/generate`, 'POST', { expected_revision: item.revision, ...(regenerate ? { regenerate: true } : {}) }, 'Generating draft…', 'Draft saved. Review the image and caption options before publishing.');
  }
  function save() {
    if (!draft || !job) return;
    let validated: string[];
    try { validated = conceptDraft ? validateSourceConceptCaptions(captions, conceptDraft.options.length) : draftOptions(captions, legacyDraft!.style).captions; }
    catch (cause) { setError((cause as Error).message); return; }
    void mutate(`/api/source-memes/jobs/${job.id}/draft`, 'PUT', { captions: validated, expected_revision: draft.revision, ...(conceptDraft ? { generation_mode: 'concept' } : {}) }, 'Saving draft…', 'Draft changes saved.');
  }
  function publish() {
    if (!draft || !job || dirty) return;
    if (conceptDraft) {
      try {
        if (!metadataEnabled) throw new Error('Automatic caption styles and keywords still need to be enabled before publishing.');
        const input = sourceConceptPublishPayload(conceptDraft, conceptChoices);
        if (!supportsMultiple && input.choice_indices.length > 1) throw new Error('Publishing several captions still needs to be enabled. Select one caption to publish now.');
        void mutate(`/api/source-memes/jobs/${job.id}/publish`, 'POST', input, 'Publishing selected memes…', `${input.choice_indices.length} selected ${input.choice_indices.length === 1 ? 'meme' : 'memes'} published to Humor Project Personal.`);
      } catch (cause) { setError((cause as Error).message); }
      return;
    }
    if (choice === null) return;
    void mutate(`/api/source-memes/jobs/${job.id}/publish`, 'POST', { choice_index: choice, expected_revision: draft.revision }, 'Publishing selected caption…', 'Published to Humor Project Personal.');
  }
  function classify() {
    if (!conceptDraft || !job || dirty || actionBlocked || !metadataEnabled || !permissions.edit || !item.eligible) return;
    void mutate(`/api/source-memes/jobs/${job.id}/metadata`, 'POST', { expected_revision: conceptDraft.revision }, 'Assigning styles and keywords…', 'Styles and keywords assigned.');
  }
  function addChoices() {
    if (!conceptDraft || !job || dirty || actionBlocked || !metadataEnabled || !choiceUpgrade.canUpgrade) return;
    void mutate(`/api/source-memes/jobs/${job.id}/choices`, 'POST', { expected_revision: conceptDraft.revision }, 'Adding caption choices…', 'Caption choices added. Your existing captions and selections are kept.');
  }
  function changeSource(action: 'delete' | 'restore') {
    if (!sourceDeletionEnabled || actionBlocked || dirty || !(action === 'delete' ? item.can_delete : item.can_restore)) return;
    try {
      const request = sourceLifecycleRequest(item, action);
      void mutate(request.url, request.method, request.body,
        action === 'restore' ? 'Restoring source…' : 'Deleting source…',
        action === 'restore' ? 'Source restored. Eligible sources can be prepared automatically.' : 'Source deleted. Choose Deleted under All sources to restore it.',
        action === 'restore' ? () => window.dispatchEvent(new Event(SOURCE_DRAFT_SETTINGS_CHANGED)) : undefined);
    } catch (cause) { setError((cause as Error).message); }
  }

  if (isDeleted) return <section className="panel source-detail" aria-labelledby="source-detail-title" aria-busy={!!busy}>
    <div className="source-detail-heading"><span className="eyebrow" id="source-detail-title">DELETED SOURCE</span><span className="source-status">Deleted source</span></div>
    <SourcePreview item={item} />
    <p className="source-notice">This source is removed from automatic generation. Saved drafts and published memes are kept.</p>
    {sourceDeletionEnabled && <button className="button button-dark" type="button" disabled={actionBlocked || !item.can_restore} onClick={() => changeSource('restore')}>{busy === 'Restoring source…' ? busy : 'Restore source'}</button>}
    {error && <div className="source-action-error" role="alert">{error}</div>}
    {busy && <p className="source-operation" role="status"><span className="source-loading-dot" />{busy}</p>}
  </section>;

  return <section className="panel source-detail" aria-labelledby="source-detail-title" aria-busy={!!busy}>
    <div className="source-detail-heading"><span className="eyebrow" id="source-detail-title">SOURCE / MEME WORKSPACE</span><span className={`source-status source-status-${sourceStatus(item)}`}>{statusLabel(sourceStatus(item))}</span></div>
    <SourcePreview item={item} />
    {job && <p className="source-job-meta"><span>{chains.find(chain => chain.id === job.chain_id)?.name ?? 'Saved prompt chain'} · revision {job.chain_revision}</span><span className="source-chain-id"><span>Chain ID</span><code>{job.chain_id}</code></span></p>}
    {history ? <p className="source-notice">This is a history entry. Open All sources or Drafts to review to manage the current version.</p> : !permissions.manage && <p className="source-notice">This older draft can only be managed by the admin who generated it.</p>}
    {!item.eligible && <p className="source-notice">This source is outside the current generation window or is unavailable. Its draft cannot be published.</p>}
    {job?.error && <div className="source-job-error" role="alert"><strong>The last generation failed.</strong><p>{job.error}</p></div>}
    {job?.status === 'stale' && <p className="source-notice">This draft uses an earlier version of the source. Generate another draft to use the current story.</p>}
    {permissions.pending && <div className="source-notice" role="status"><span className="source-loading-dot" />A draft is being generated. It will be saved for review when it finishes.</div>}
    {sourceDeletionEnabled && item.kind === 'event' && item.eligible && item.auto_eligible === false && !draft && !history && <p className="source-help">Automatic preparation starts when this event is within 14 days. You can generate its draft now.</p>}
    {(canGenerate || canRegenerate) && <div className="source-generation-config">
      <h3>{getCaptionOptions ? 'Get more caption choices' : draft ? 'Generate another draft' : 'Prepare a draft'}</h3>
      {setupRequired ? <p className="source-notice">Draft generation still needs to be enabled for this Admin panel.</p>
        : assignedChain ? <p className="source-help">Uses {assignedChain.name}.<span className="source-chain-id"><span>Chain ID</span><code>{assignedChain.id}</code></span></p>
        : <p className="source-notice">Choose and save the {item.kind === 'event' ? 'Events' : 'Articles'} prompt chain above to generate this draft.</p>}
      {canGenerate && <button type="button" className="button button-dark" disabled={actionBlocked || !generationReady || dirty} onClick={() => generate()}>{busy === 'Generating draft…' ? busy : job ? 'Retry draft generation' : 'Generate draft now'}</button>}
      {!canGenerate && canRegenerate && <button type="button" className="button button-quiet" disabled={actionBlocked || !generationReady || dirty} onClick={() => generate(true)}>{busy === 'Generating draft…' ? busy : getCaptionOptions ? 'Generate caption options' : 'Generate another draft'}</button>}
      {getCaptionOptions && <p className="source-help">Generates a new draft with fresh image and caption choices.</p>}
    </div>}
    {conceptDraft && <SourceConceptDraftReview draft={conceptDraft} captions={captions} choices={conceptChoices} editable={!actionBlocked && permissions.edit} canPublish={!actionBlocked && permissions.publish} busy={busy} dirty={dirty} supportsMultiple={supportsMultiple} published={job?.status === 'published'} metadataEnabled={metadataEnabled} canClassify={!actionBlocked && permissions.edit && item.eligible} upgradeAvailable={choiceUpgrade.available} canAddChoices={!actionBlocked && choiceUpgrade.canUpgrade} captionChoiceUpgrade={job?.caption_choice_upgrade}
      onCaption={changeCaption} onToggleChoice={toggleConceptChoice} onClassify={classify} onAddChoices={addChoices} onSave={save} onPublish={publish} />}
    {legacyDraft && <div className="source-review">
      <h3>Review caption options</h3><div className="source-review-image"><SourceImage url={legacyDraft.image_url} /></div>
      <p className="source-help">Edit the wording, save your changes, and choose one caption to publish.</p>
      <fieldset disabled={actionBlocked || !permissions.edit}><legend className="sr-only">Choose a caption to publish</legend>{captions.map((caption, index) => <div className={`source-caption-option${choice === index ? ' selected' : ''}`} key={index}><label className="source-caption-choice"><input type="radio" name={`source-caption-${job?.id}`} checked={choice === index} onChange={() => setChoice(index)} /><span>{legacyDraft.style === 'mixed' ? ['Dry', 'Wholesome', 'Absurd'][Math.floor(index / 3)] : statusLabel(legacyDraft.style)} · option {index % 3 + 1}</span></label><label className="sr-only" htmlFor={`source-option-${legacyDraft.id}-${index}`}>Caption option {index + 1}</label><textarea id={`source-option-${legacyDraft.id}-${index}`} value={caption} rows={3} maxLength={560} onChange={event => changeCaption(index, event.target.value)} /><span className="source-caption-count">{[...caption].length}/280</span></div>)}</fieldset>
      <div className="source-review-actions"><button type="button" className="button button-quiet" disabled={actionBlocked || !permissions.edit || !dirty} onClick={save}>Save draft changes</button><button type="button" className="button button-dark" disabled={actionBlocked || !permissions.publish || dirty || choice === null} onClick={publish}>{busy === 'Publishing selected caption…' ? busy : 'Publish selected caption'}</button></div>
      {dirty && <p className="source-help">Save your changes before publishing.</p>}
      <p className="source-help">The selected image and caption will appear in the public Humor Project Personal feed.</p>
    </div>}
    {(job?.status === 'published' || job?.published_generation_id) && <div className="source-published"><strong>{publications.length > 1 ? `${publications.length} memes published to Humor Project Personal` : 'Published to Humor Project Personal'}</strong></div>}
    {!draft && job?.status !== 'published' && !job?.published_generation_id && !permissions.pending && <div className="source-draft-empty"><span aria-hidden="true">✳</span><p>Your saved meme draft will appear here.</p></div>}
    {error && <div className="source-action-error" role="alert">{error}</div>}
    {busy && <p className="source-operation" role="status"><span className="source-loading-dot" />{busy}</p>}
    {sourceDeletionEnabled && <div className="source-lifecycle"><button className="text-link source-delete" type="button" disabled={actionBlocked || dirty || !item.can_delete} onClick={() => changeSource('delete')}>{busy === 'Deleting source…' ? busy : 'Delete source'}</button><p className="source-help">Removes this source from the queue. Saved drafts and published memes are kept. Choose Deleted under All sources to restore it.</p></div>}
  </section>;
}

export default function SourcesPanel({ csrf }: { csrf: string }) {
  const [view, setView] = useState<PanelView>('drafts'), [kind, setKind] = useState('all');
  const [offset, setOffset] = useState(0), [page, setPage] = useState<SourcePage>({ items: [], total: 0, offset: 0, limit: 20, chains: [] });
  const [selectedId, setSelectedId] = useState<string | null>(null), [loading, setLoading] = useState(true), [busy, setBusy] = useState(false);
  const [conceptSelections, setConceptSelections] = useState<Record<string, number[]>>({});
  const [editorDirty, setEditorDirty] = useState(false), [runnerState, setRunnerState] = useState<SourceDraftBrowserState | null>(null);
  const busyRef = useRef(false), dirtyRef = useRef(false), loadingRef = useRef(true), deferredRefresh = useRef(false);
  loadingRef.current = loading;
  const reportBusy = useCallback((value: boolean) => { busyRef.current = value; setBusy(value); }, []);
  const reportDirty = useCallback((value: boolean) => { dirtyRef.current = value; setEditorDirty(value); }, []);
  const [error, setError] = useState(''), [actionError, setActionError] = useState(''), [message, setMessage] = useState(''), [setupRequired, setSetupRequired] = useState(false), [refresh, setRefresh] = useState(0);
  const load = useCallback(async (signal: AbortSignal) => {
    setLoading(true); setError('');
    try {
      const result = await requestJson<SourcePage>(`/api/source-memes?${new URLSearchParams({ view, kind, offset: String(offset) })}`, { signal });
      if (signal.aborted) return;
      if (!Array.isArray(result.items) || !Array.isArray(result.chains) || (result.concept_chains !== undefined && !Array.isArray(result.concept_chains))) throw new Error('The source list could not be read. Please retry.');
      if (!result.items.length && offset > 0) { setOffset(Math.max(0, offset - 20)); return; }
      setPage(result); setSetupRequired(false);
      setSelectedId(previous => result.items.some(item => rowKey(item) === previous) ? previous : result.items[0] ? rowKey(result.items[0]) : null);
    } catch (cause) {
      if (signal.aborted) return;
      setError((cause as Error).message); setSetupRequired((cause as SourceRequestError).setupRequired === true);
      setPage(previous => ({ ...previous, items: [], total: 0 })); setSelectedId(null);
    } finally { if (!signal.aborted) setLoading(false); }
  }, [view, kind, offset]);
  useEffect(() => { const controller = new AbortController(); void load(controller.signal); return () => controller.abort(); }, [load, refresh]);
  useEffect(() => {
    const updated = () => {
      if (busyRef.current || dirtyRef.current || loadingRef.current) { deferredRefresh.current = true; return; }
      deferredRefresh.current = false; setRefresh(value => value + 1);
    };
    const stateChanged = (event: Event) => {
      const detail = (event as CustomEvent<SourceDraftBrowserState>).detail;
      if (detail && ['running', 'waiting', 'error', 'signed_out'].includes(detail.status)) setRunnerState(detail);
    };
    window.addEventListener(SOURCE_DRAFTS_UPDATED, updated);
    window.addEventListener(SOURCE_DRAFT_RUNNER_STATE, stateChanged);
    return () => { window.removeEventListener(SOURCE_DRAFTS_UPDATED, updated); window.removeEventListener(SOURCE_DRAFT_RUNNER_STATE, stateChanged); };
  }, []);
  useEffect(() => {
    if (!busy && !editorDirty && !loading && deferredRefresh.current) {
      deferredRefresh.current = false; setRefresh(value => value + 1);
    }
  }, [busy, editorDirty, loading]);
  const visible = page.items;
  const selected = visible.find(item => rowKey(item) === selectedId) ?? visible[0];
  const selectionKey = sourceConceptSelectionKey(selected?.latest_job ?? null);
  const conceptChains = page.concept_chains ?? emptyConceptChains;
  const queueReady = page.queue_capabilities?.version === 2;
  const sourceDeletionEnabled = queueReady && page.queue_capabilities?.source_deletion === true;
  const activeTab = view === 'deleted' ? 'sources' : view;
  const empty = emptyStates[view];
  const automationSetupRequired = page.automation_setup_required === true || page.concept_setup_required === true || !page.settings;
  function changed(success: string) { deferredRefresh.current = false; setActionError(''); setMessage(success); setRefresh(value => value + 1); }
  function failed(message: string) { setMessage(''); setActionError(message); setRefresh(value => value + 1); }
  function changeView(next: PanelView) { setView(next); setOffset(0); setMessage(''); setActionError(''); }
  async function saveSettings(input: SourceDraftSettingsInput) {
    reportBusy(true);
    try {
      await requestJson('/api/source-memes/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }, body: JSON.stringify(input) });
      changed('Prompt choices saved.'); window.dispatchEvent(new Event(SOURCE_DRAFT_SETTINGS_CHANGED));
    } finally { reportBusy(false); }
  }

  return <div className="sources-panel">
    <div className="page-heading">
      <div><span className="eyebrow">CAMPUS STORIES / SOMETHING TO SAY</span><h1>News <em>&amp; Events.</em></h1></div>
      <button type="button" className="button button-quiet" disabled={loading || busy} onClick={() => setRefresh(value => value + 1)}>{view === 'drafts' ? 'Refresh drafts' : 'Refresh sources'}</button>
    </div>
    {!queueReady && <p className="source-ingestion-note">New articles and events arrive automatically after scraping. The current queue rules remain active until the updated setup is enabled.</p>}
    {!loading && (page.queue_setup_required || !queueReady) && <p className="source-notice">The updated news queue, 14-day event window and source deletion still need to be enabled. Existing drafts remain available for review.</p>}
    {!setupRequired && !error && <SourceDraftSettings key={page.settings?.revision ?? 'setup'} settings={page.settings ?? null} chains={conceptChains} setupRequired={automationSetupRequired} disabled={loading || busy} onSave={saveSettings} />}
    {!automationSetupRequired && page.settings?.auto_enabled && runnerState?.status === 'running' && <p className="source-help" role="status">Preparing drafts using your current Admin login. You can keep working while they are saved.</p>}
    {!automationSetupRequired && page.settings?.auto_enabled && runnerState?.status === 'waiting' && runnerState.message && <p className="source-help" role="status">{runnerState.message}</p>}
    {!automationSetupRequired && page.settings?.auto_enabled && (runnerState?.status === 'error' || runnerState?.status === 'signed_out') && <p className="source-notice" role="status">{runnerState.message}</p>}
    <div className="source-tabs" aria-label="News and events views">
      {sourceTabs.map(tab => <button className={activeTab === tab.view ? 'active' : ''} aria-pressed={activeTab === tab.view} disabled={busy} type="button" key={tab.view} onClick={() => changeView(tab.view)}>{tab.label}</button>)}
    </div>
    <div className="source-toolbar">
      <label>Source type<select value={kind} disabled={loading || busy} onChange={event => { setKind(event.target.value); setOffset(0); }}><option value="all">All sources</option><option value="event">Events</option><option value="article">News</option></select></label>
      {activeTab === 'sources' && (sourceDeletionEnabled || view === 'deleted') && <label>Source status
        <select value={view} disabled={loading || busy} onChange={event => changeView(event.target.value === 'deleted' ? 'deleted' : 'sources')}>
          <option value="sources">Active</option><option value="deleted" disabled={!sourceDeletionEnabled}>Deleted</option>
        </select>
      </label>}
      <span className="source-result-count">{page.total} {view === 'drafts' ? 'drafts' : 'sources'}</span>
    </div>
    {message && <p className="source-success" role="status">{message}</p>}
    {actionError && <p className="source-action-error" role="alert">{actionError}</p>}
    {loading && !!page.items.length && <p className="source-help" role="status">Refreshing drafts…</p>}
    {setupRequired ? <div className="panel source-setup" role="alert"><h2>News &amp; Events is awaiting setup</h2><p>{error}</p><p>Sources and draft review will appear here when this feature is available.</p><button type="button" className="button button-quiet" disabled={loading} onClick={() => setRefresh(value => value + 1)}>Check again</button></div>
      : error ? <div className="panel source-setup" role="alert"><h2>Drafts could not be loaded</h2><p>{error}</p><button type="button" className="button button-quiet" onClick={() => setRefresh(value => value + 1)}>Retry loading drafts</button></div>
      : loading && !page.items.length ? <div className="panel source-loading" role="status"><span className="source-loading-dot" />Loading {view === 'drafts' ? 'drafts' : 'sources'}…</div>
      : !visible.length ? <div className="panel source-empty"><span aria-hidden="true">▤</span><h2>{empty.title}</h2><p>{empty.description}</p>{view === 'drafts' && <button type="button" className="button button-dark" onClick={() => changeView('sources')}>Browse all sources</button>}</div>
      : <div className="source-workspace" aria-busy={loading}><div className="source-list" aria-label="Gathered sources">{visible.map(item => <button type="button" key={rowKey(item)} className={`panel source-card${selected && rowKey(selected) === rowKey(item) ? ' selected' : ''}`} disabled={busy || loading} aria-pressed={!!selected && rowKey(selected) === rowKey(item)} onClick={() => { setSelectedId(rowKey(item)); setMessage(''); setActionError(''); }}><div className="source-card-top"><span className={`source-status source-status-${sourceStatus(item)}`}>{statusLabel(sourceStatus(item))}</span><span aria-hidden="true">↗</span></div><h2>{item.title}</h2><SourcePreview item={item} compact /><p className="source-excerpt">{item.body.slice(0, 170)}{item.body.length > 170 ? '…' : ''}</p></button>)}</div>{selected && <SourceEditor key={`${rowKey(selected)}:${selected.latest_job?.draft?.revision ?? ''}:${selected.revision}`} item={selected} chains={[...conceptChains, ...page.chains]} settings={page.settings ?? null} setupRequired={automationSetupRequired} supportsMultiple={page.multi_publish_setup_required !== true} captionOptionsPerImage={page.caption_options_per_image ?? 1} metadataEnabled={page.caption_metadata === true} captionChoiceUpgrades={page.caption_choice_upgrades === true} sourceDeletionEnabled={sourceDeletionEnabled} deleted={view === 'deleted'} initialConceptChoices={selectionKey ? conceptSelections[selectionKey] : undefined} onConceptChoicesChange={choices => { if (selectionKey) setConceptSelections(current => ({ ...current, [selectionKey]: choices })); }} csrf={csrf} history={view === 'history'} refreshing={loading} onChanged={changed} onFailure={failed} onBusy={reportBusy} onDirty={reportDirty} />}</div>}
    {!setupRequired && !error && !loading && <div className="source-pagination"><span>{page.total ? offset + 1 : 0}–{Math.min(offset + page.items.length, page.total)} of {page.total}</span><div><button type="button" className="button button-quiet" disabled={busy || offset === 0} onClick={() => setOffset(value => Math.max(0, value - page.limit))}>Previous page</button><button type="button" className="button button-quiet" disabled={busy || offset + page.limit >= page.total} onClick={() => setOffset(value => value + page.limit)}>Next page</button></div></div>}
  </div>;
}
