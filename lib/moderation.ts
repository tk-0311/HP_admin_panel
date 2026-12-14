export const MODERATION_PAGE_SIZE = 25;
export type ReviewFilter = 'needs_review' | 'all';
export type ReportTarget = 'all' | 'meme' | 'comment';
export type ReviewAction = 'keep' | 'delete';
export type ReviewOutcome = 'kept' | 'deleted' | 'unavailable';
export type ModerationComment = {
  id: string; generation_id: string; content: string; created_at: string;
  author_id: string | null; author_name: string; meme_caption: string; image_url: string | null;
  needs_review: boolean; report_count: number; open_report_count: number; reviewed_at: string | null; reviewed_by: string | null;
};
export type ContentReport = {
  id: string; target_type: 'meme' | 'comment'; target_id: string; generation_id: string | null;
  reason: string; details: string; status: 'needs_review' | 'reviewed'; created_at: string;
  reporter_id: string | null; reporter_name: string; target_content: string; meme_caption: string;
  image_url: string | null; target_available: boolean; reviewed_at: string | null;
  reviewed_by: string | null; reviewer_name: string | null; review_note: string; review_action: ReviewOutcome | null;
};
export type ModerationPage<T> = { items: T[]; total: number; limit: number; offset: number; has_more: boolean; setupRequired?: boolean; message?: string };
export class ModerationInputError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}
export function moderationId(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) throw new ModerationInputError('Choose a valid comment, meme or report.');
  return value.toLowerCase();
}
export function moderationQuery(params: URLSearchParams, reports: boolean) {
  const allowed = new Set(['filter', 'q', 'offset', 'generation_id', ...(reports ? ['target'] : [])]);
  for (const key of params.keys()) if (!allowed.has(key) || params.getAll(key).length !== 1) throw new ModerationInputError('Invalid review filters.');
  const filter = params.get('filter') || 'needs_review', query = (params.get('q') || '').trim(), offsetText = params.get('offset') || '0', target = params.get('target') || 'all';
  const offset = Number(offsetText);
  if (!['needs_review', 'all'].includes(filter) || query.length > 200 || !/^(0|[1-9][0-9]*)$/.test(offsetText) || !Number.isSafeInteger(offset) || offset > 100000 || !['all', 'meme', 'comment'].includes(target)) throw new ModerationInputError('Invalid review filters.');
  return { filter: filter as ReviewFilter, query, offset, target: target as ReportTarget, generationId: params.has('generation_id') ? moderationId(params.get('generation_id')) : null };
}
export function reviewNote(value: unknown): string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ModerationInputError('Send valid review details.');
  const row = value as Record<string, unknown>;
  if (Object.keys(row).some(key => key !== 'note') || (row.note !== undefined && typeof row.note !== 'string')) throw new ModerationInputError('Send valid review details.');
  const note = typeof row.note === 'string' ? row.note.trim() : '';
  if (note.length > 1000) throw new ModerationInputError('Keep the review note under 1,000 characters.');
  return note;
}
export function moderationReview(value: unknown, reports: boolean): { action: ReviewAction; note: string; expectedReviewedAt: string | null } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ModerationInputError('Send valid review details.');
  const row = value as Record<string, unknown>;
  const action = Object.hasOwn(row, 'action') ? row.action : 'keep';
  if (action !== 'keep' && action !== 'delete') throw new ModerationInputError('Choose whether to keep or delete the content.');
  const requiresReviewedAt = !reports && action === 'delete';
  const allowed = requiresReviewedAt ? ['action', 'note', 'expected_reviewed_at'] : ['action', 'note'];
  if (Object.keys(row).some(key => !allowed.includes(key))) throw new ModerationInputError('Send valid review details.');
  const note = reviewNote({ note: row.note });
  if (!reports && note) throw new ModerationInputError('Comment reviews do not accept a note.');
  let expectedReviewedAt: string | null = null;
  if (requiresReviewedAt && row.expected_reviewed_at !== null) {
    const timestamp = row.expected_reviewed_at;
    if (typeof timestamp !== 'string' || !/^(?!0000)\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?(?:Z|[+-](?:0\d|1[0-5]):[0-5]\d)$/.test(timestamp)) {
      throw new ModerationInputError('Reload this comment before deleting it.');
    }
    const day = timestamp.slice(0, 10), midnight = new Date(`${day}T00:00:00Z`);
    if (!Number.isFinite(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== day) throw new ModerationInputError('Reload this comment before deleting it.');
    // Preserve the database's fractional precision for its concurrency check.
    expectedReviewedAt = timestamp;
  }
  return { action, note, expectedReviewedAt };
}
export function moderationDate(value: string, includeTime = false): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: 'short', day: 'numeric', ...(includeTime ? { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' as const } : {}) }).format(date);
}
