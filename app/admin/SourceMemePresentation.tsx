export type SourceChain = { id: string; name: string; revision: number };
export type SourceCaptionDraft = { id: string; revision: number; captions: string[]; style: string; image_path: string; image_url: string };
export type SourceConceptOption = { image_id: string; image_path: string; image_updated_at: string; image_url: string; caption: string; reason: string; style?: 'dry' | 'wholesome' | 'absurd'; keyword_ids?: string[]; keywords?: { id: string; name: string }[] };
export type SourceConceptDraft = { id: string; revision: number; options: SourceConceptOption[]; recommended_image_id: string };
export type SourceConceptPublication = { draft_id: string; choice_index: number; generation_id: string | null; published_style: 'dry' | 'wholesome' | 'absurd' };
export type SourceDraft = SourceCaptionDraft | SourceConceptDraft;
export type SourceCaptionChoiceUpgrade = { status: null | 'processing' | 'completed' | 'failed'; attempt_count: number; lease_active: boolean; can_upgrade: boolean };
type SourceJobBase = { id: string; status: string; chain_id: string; chain_revision: number; error: string | null; published_generation_id: string | null; owner_user_id: string; can_manage: boolean; retryable?: boolean; manual_retryable?: boolean; attempt_count?: number; lease_expires_at?: string | null; lease_active?: boolean; publications?: SourceConceptPublication[]; caption_choice_upgrade?: SourceCaptionChoiceUpgrade };
export type SourceJob = SourceJobBase & (
  { generation_mode?: 'caption'; image_id: string; image_path: string; draft: SourceCaptionDraft | null }
  | { generation_mode: 'concept'; image_id: string | null; image_path: string | null; draft: SourceConceptDraft | null }
);
export type SourceItem = { id: string; kind: 'event' | 'article'; title: string; url: string; body: string; location: string | null; published_at: string | null; published_on?: string | null; starts_at: string | null; ends_at: string | null; event_status: string | null; revision: number; status: string; eligible: boolean; auto_eligible?: boolean; deleted_at?: string | null; can_delete?: boolean; can_restore?: boolean; latest_job: SourceJob | null };
export type SourceDraftSettings = { revision: number; article_chain_id: string | null; event_chain_id: string | null; auto_enabled: boolean };
export type SourceQueueCapabilities = { version: 2; event_window_days: 14; article_expiry_days: null; manual_future_events: true; source_deletion: true };
export type SourcePage = { items: SourceItem[]; total: number; offset: number; limit: number; chains: SourceChain[]; concept_chains?: SourceChain[]; concept_setup_required?: boolean; settings?: SourceDraftSettings | null; automation_setup_required?: boolean; multi_publish_setup_required?: boolean; caption_options_per_image?: 1 | 3; caption_metadata?: boolean; caption_choice_upgrades?: boolean; queue_capabilities?: SourceQueueCapabilities | null; queue_setup_required?: boolean };
export type SourceView = 'sources' | 'drafts' | 'history' | 'queue' | 'deleted';

export function sourceLifecycleRequest(item: Pick<SourceItem, 'id' | 'revision'>, action: 'delete' | 'restore') {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(item.id)
    || !Number.isInteger(item.revision) || item.revision < 1 || item.revision > 2147483647
    || !['delete', 'restore'].includes(action)) throw new Error('Refresh this source before continuing.');
  return { url: `/api/source-memes/${item.id}${action === 'restore' ? '/restore' : ''}`,
    method: action === 'restore' ? 'POST' : 'DELETE', body: { expected_revision: item.revision } };
}

export function sourceConceptSelectionKey(job: SourceJob | null): string | null {
  return job?.generation_mode === 'concept' ? `${job.id}:${job.attempt_count ?? 1}` : null;
}

export function sourceCaptionChoiceUpgradeCapabilities(item: SourceItem, enabled = false, history = false) {
  const job = item.latest_job;
  const counts = new Map<string, number>();
  if (job?.generation_mode === 'concept') job.draft?.options.forEach(option => counts.set(option.image_id, (counts.get(option.image_id) ?? 0) + 1));
  const available = enabled && item.eligible && sourceCapabilities(item, history).edit && [...counts.values()].some(count => count < 3);
  const processing = job?.caption_choice_upgrade?.lease_active === true;
  return { available, processing, canUpgrade: available && !processing && job?.caption_choice_upgrade?.can_upgrade !== false };
}

const statuses: Record<string, string> = { ready: 'Queued for draft', waiting: 'Waiting', manual_ready: 'Manual generation available', expired: 'Outside the window', skipped: 'Skipped', deleted: 'Deleted source', generating: 'Generating', processing: 'Generating', queued: 'Queued for draft', failed: 'Generation failed', draft_ready: 'Ready for review', published: 'Published', rejected: 'Rejected', stale: 'Source changed', source_changed: 'Source changed' };
export function sourceCapabilities(item: SourceItem, history = false) {
  const job = item.latest_job;
  const manage = !history && !item.deleted_at && item.status !== 'deleted' && (!job || job.can_manage);
  const processing = !!job && ['processing', 'queued', 'generating'].includes(job.status);
  const pending = processing && job?.lease_active !== false;
  const retry = !!job && (job.status === 'failed' ? job.retryable !== false : processing && job.retryable === true);
  const concept = job?.generation_mode === 'concept';
  const exhausted = concept && (job.attempt_count ?? 0) >= 3 && job.retryable === false;
  const manualRetry = concept && job.manual_retryable === true && !pending
    && ['failed', 'stale', 'processing', 'queued', 'generating'].includes(job.status);
  const generate = item.eligible && manage && !pending && (!job || (concept && !job.draft && (retry || manualRetry)));
  const regenerate = item.eligible && manage && !!job && concept && !pending
    && ((!exhausted && (['draft_ready', 'failed', 'stale'].includes(job.status) || processing))
      || (manualRetry && !!job.draft && job.status === 'stale'));
  const edit = manage && !!job?.draft && job.status === 'draft_ready';
  const skip = manage && !pending && item.status !== 'skipped' && (!job || ['draft_ready', 'failed', 'stale'].includes(job.status) || (processing && job.lease_active === false));
  return { manage, pending, generate, regenerate, edit, publish: edit && item.eligible, skip };
}
export function sourceStatus(item: SourceItem) { return item.status || item.latest_job?.status || 'waiting'; }
export function statusLabel(status: string) { return statuses[status] ?? ({ CONFIRMED: 'Confirmed', TENTATIVE: 'Tentative', CANCELLED: 'Cancelled', CANCELED: 'Cancelled' } as Record<string, string>)[status] ?? status.replaceAll('_', ' '); }
export function sourceLink(value: string): string | null {
  try { const url = new URL(value); return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : null; }
  catch { return null; }
}
export function sourceDate(item: SourceItem): string {
  const value = item.kind === 'event' ? item.starts_at : item.published_at;
  if (value && !Number.isNaN(new Date(value).getTime())) return new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric', ...(item.kind === 'event' ? { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' } as const : {}) }).format(new Date(value));
  if (item.kind === 'article' && item.published_on && /^\d{4}-\d{2}-\d{2}$/.test(item.published_on)) {
    const date = new Date(`${item.published_on}T12:00:00Z`);
    if (!Number.isNaN(date.getTime())) return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' }).format(date);
  }
  return item.kind === 'event' ? 'Event time unavailable' : 'Publication date unavailable';
}
export function SourcePreview({ item, compact = false }: { item: SourceItem; compact?: boolean }) {
  const link = sourceLink(item.url);
  return <div className="source-preview">
    <div className="source-meta"><span>{item.kind === 'event' ? 'EVENT' : 'ARTICLE'}</span><span>{sourceDate(item)}</span></div>
    {!compact && <h2>{item.title}</h2>}
    <div className="source-item-id"><span>Source ID</span><code>{item.id}</code></div>
    {item.location && <p className="source-location">{item.location}</p>}
    {item.kind === 'event' && item.event_status && !['scheduled', 'EventScheduled'].includes(item.event_status) && <p className="source-event-note">Event status: {statusLabel(item.event_status)}</p>}
    {!compact && <>
      {link && <a className="text-link source-original" href={link} target="_blank" rel="noopener noreferrer">Read original source ↗</a>}
      <details className="source-body"><summary>Read gathered source text</summary><p>{item.body || 'No source text is available.'}</p></details>
    </>}
  </div>;
}
