import type { SupabaseClient } from '@supabase/supabase-js';
import { captionImageSource } from './caption-image';
import { MODERATION_PAGE_SIZE, ModerationInputError, moderationId, moderationQuery, moderationReview, type ContentReport, type ModerationComment, type ModerationPage, type ReviewOutcome } from './moderation';

const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };
const json = (data: unknown, status = 200) => Response.json(data, { status, headers });
const missingCodes = new Set(['PGRST202', 'PGRST205', '42883', '42P01']);
const setupMessage = 'Reporting and comment review are waiting for database setup.';
type RpcError = { code?: string };
function failure(error: RpcError, deleting = false) {
  if (missingCodes.has(error.code ?? '')) return json({ error: deleting ? 'Deleting reported content is waiting for database setup.' : setupMessage, setupRequired: true }, 503);
  if (error.code === '42501') return json({ error: 'Admin access required.' }, 403);
  if (error.code === 'P0002') return json({ error: 'The content or report is no longer available. Reload the list.' }, 404);
  if (error.code === '22023') return json({ error: 'Check the review filters or note.' }, 400);
  if (error.code === '40001') return json({ error: 'This item changed in another session. Reload and try again.' }, 409);
  return json({ error: 'Could not load or save the review. Please try again.' }, 502);
}
function record(value: unknown): Record<string, unknown> { if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid review response'); return value as Record<string, unknown>; }
function text(value: unknown): string { if (typeof value !== 'string') throw new Error('Invalid review response'); return value; }
function nullableText(value: unknown): string | null { return value === null ? null : text(value); }
function id(value: unknown): string { try { return moderationId(value); } catch { throw new Error('Invalid review response'); } }
function nullableId(value: unknown): string | null { return value === null ? null : id(value); }
function count(value: unknown): number { if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('Invalid review response'); return value; }
function bool(value: unknown): boolean { if (typeof value !== 'boolean') throw new Error('Invalid review response'); return value; }
function reviewOutcome(value: unknown): ReviewOutcome | null {
  if (value === undefined || value === null) return null;
  if (value === 'kept' || value === 'deleted' || value === 'unavailable') return value;
  throw new Error('Invalid review response');
}
function image(row: Record<string, unknown>): string | null { const generationId = nullableId(row.generation_id); return generationId && typeof row.image_path === 'string' && row.image_path ? captionImageSource(generationId, row.image_path) : null; }
function comment(value: unknown): ModerationComment {
  const row = record(value);
  const openReports = count(row.open_report_count), reportCount = row.report_count === undefined ? openReports : count(row.report_count);
  if (reportCount < openReports) throw new Error('Invalid review response');
  return { id: id(row.id), generation_id: id(row.generation_id), content: text(row.content), created_at: text(row.created_at), author_id: nullableId(row.author_id), author_name: text(row.author_name), meme_caption: text(row.meme_caption), image_url: image(row), needs_review: openReports > 0, report_count: reportCount, open_report_count: openReports, reviewed_at: nullableText(row.reviewed_at), reviewed_by: nullableId(row.reviewed_by) };
}
function report(value: unknown): ContentReport {
  const row = record(value);
  if (!['meme', 'comment'].includes(String(row.target_type)) || !['needs_review', 'reviewed'].includes(String(row.status))) throw new Error('Invalid review response');
  const outcome = reviewOutcome(row.review_action), available = bool(row.target_available);
  if (row.status === 'needs_review' && outcome !== null) throw new Error('Invalid review response');
  return { id: id(row.id), target_type: row.target_type as ContentReport['target_type'], target_id: id(row.target_id), generation_id: nullableId(row.generation_id), reason: text(row.reason), details: text(row.details), status: row.status as ContentReport['status'], created_at: text(row.created_at), reporter_id: nullableId(row.reporter_id), reporter_name: text(row.reporter_name), target_content: text(row.target_content), meme_caption: text(row.meme_caption), image_url: available ? image(row) : null, target_available: available, reviewed_at: nullableText(row.reviewed_at), reviewed_by: nullableId(row.reviewed_by), reviewer_name: nullableText(row.reviewer_name), review_note: text(row.review_note), review_action: outcome };
}
function page<T>(value: unknown, offset: number, parse: (row: unknown) => T): ModerationPage<T> {
  const row = record(value);
  if (!Array.isArray(row.items) || row.items.length > MODERATION_PAGE_SIZE || row.offset !== offset || row.limit !== MODERATION_PAGE_SIZE) throw new Error('Invalid review response');
  return { items: row.items.map(parse), total: count(row.total), offset, limit: MODERATION_PAGE_SIZE, has_more: bool(row.has_more) };
}
async function reviewBody(request: Request): Promise<unknown> {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) throw new ModerationInputError('Send review details as JSON.');
  const reader = request.body?.getReader();
  if (!reader) throw new ModerationInputError('Send review details.');
  const chunks: Uint8Array[] = []; let size = 0;
  try { while (true) { const next = await reader.read(); if (next.done) break; size += next.value.byteLength; if (size > 8192) { await reader.cancel(); throw new ModerationInputError('Review details are too large.', 413); } chunks.push(next.value); } }
  finally { reader.releaseLock(); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new ModerationInputError('Send valid JSON review details.'); }
}

// The parent route requires the signed-in Admin and checks CSRF/Origin for writes.
// Database RPCs independently enforce the Admin role.
export async function moderationAdminResponse(request: Request, client: Pick<SupabaseClient, 'rpc'>): Promise<Response> {
  try {
    const url = new URL(request.url), reports = url.pathname.startsWith('/api/reports'), base = reports ? '/api/reports' : '/api/comments';
    if (url.pathname === base) {
      if (request.method !== 'GET') return json({ error: 'Method not allowed.' }, 405);
      const query = moderationQuery(url.searchParams, reports);
      const args = { p_filter: query.filter, p_query: query.query, p_limit: MODERATION_PAGE_SIZE, p_offset: query.offset, p_generation_id: query.generationId, ...(reports ? { p_target_type: query.target } : {}) };
      const result = await client.rpc(reports ? 'admin_list_content_reports' : 'admin_list_caption_comments', args);
      if (result.error && missingCodes.has(result.error.code ?? '')) return json({ items: [], total: 0, offset: query.offset, limit: MODERATION_PAGE_SIZE, has_more: false, setupRequired: true, message: setupMessage });
      if (result.error) return failure(result.error);
      return json(reports ? page(result.data, query.offset, report) : page(result.data, query.offset, comment));
    }
    const match = url.pathname.match(new RegExp(`^${base}/([^/]+)/review$`));
    if (!match) return json({ error: 'Review route not found.' }, 404);
    if (request.method !== 'POST') return json({ error: 'Method not allowed.' }, 405);
    if (url.searchParams.size) throw new ModerationInputError('Invalid review filters.');
    const targetId = moderationId(match[1]);
    const { action, note, expectedReviewedAt } = moderationReview(await reviewBody(request), reports);
    const deleting = action === 'delete';
    const result = deleting ? await client.rpc('admin_delete_reported_content', {
      p_report_id: reports ? targetId : null,
      p_comment_id: reports ? null : targetId,
      p_expected_reviewed_at: expectedReviewedAt,
      p_review_note: note,
    }) : await client.rpc(reports ? 'admin_review_content_report' : 'admin_review_caption_comment', reports ? { p_report_id: targetId, p_review_note: note } : { p_comment_id: targetId });
    if (result.error) return failure(result.error, deleting);
    const saved = record(result.data);
    const resolvedReports = count(saved.resolved_reports), outcome = reviewOutcome(saved.review_action);
    if (id(saved.id) !== targetId || ((reports || deleting) && saved.status !== 'reviewed')
      || (deleting && (saved.content_deleted !== true || outcome !== 'deleted' || resolvedReports < 1))
      || (!deleting && outcome === 'deleted' && resolvedReports > 0)) throw new Error('Invalid review response');
    return json({ id: targetId, ...(reports || deleting ? { status: 'reviewed' } : {}), ...(deleting ? { content_deleted: true } : {}), reviewed_at: text(saved.reviewed_at), reviewed_by: nullableId(saved.reviewed_by), resolved_reports: resolvedReports, ...(Object.hasOwn(saved, 'review_action') ? { review_action: outcome } : {}) });
  } catch (error) {
    if (error instanceof ModerationInputError) return json({ error: error.message }, error.status);
    return json({ error: 'Comment and report review are unavailable. Please retry.' }, 502);
  }
}
