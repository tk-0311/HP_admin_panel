import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createClient } from '@supabase/supabase-js';
import ModerationPanel, { ModerationReviewActions, ModerationReviewButton, ModerationReviewHistory } from '../app/admin/ModerationPanel';
import { moderationDate, moderationQuery, reviewNote, type ContentReport, type ModerationComment } from '../lib/moderation';
import { moderationAdminResponse } from '../lib/moderation-server';

const id = '11111111-1111-4111-8111-111111111111', other = '22222222-2222-4222-8222-222222222222';
const at = '2026-12-13T01:30:00Z';
const comment = { id, generation_id: other, content: 'A comment', created_at: at, author_id: id, author_name: 'Member', meme_caption: 'A meme', image_path: 'owner/image.png', needs_review: true, open_report_count: 2, reviewed_at: null, reviewed_by: null };
const report = { id, target_type: 'comment', target_id: other, generation_id: other, reason: 'spam', details: '', status: 'needs_review', created_at: at, reporter_id: null, reporter_name: 'Unknown user', target_content: 'A comment', meme_caption: 'A meme', image_path: null, target_available: false, reviewed_at: null, reviewed_by: null, reviewer_name: null, review_note: '', review_action: null };
function fixture(data: unknown, error?: { code: string }) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const client = createClient('https://project.supabase.co', 'test-key', { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: async (input, init) => {
    const url = new URL(String(input));
    assert.ok(url.pathname.startsWith('/rest/v1/rpc/admin_'));
    calls.push({ name: url.pathname.split('/').at(-1)!, args: JSON.parse(String(init?.body ?? '{}')) });
    return Response.json(error ?? data, { status: error ? 400 : 200 });
  } } });
  return { client, calls };
}
const page = (item: unknown) => ({ items: [item], total: 1, limit: 25, offset: 0, has_more: false });
function request(path: string, method = 'GET', body?: unknown) { return new Request(`https://admin.example${path}`, { method, ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) }); }

test('comments default to Needs review and pass only bounded filters to the Admin RPC', async () => {
  const f = fixture(page(comment));
  const response = await moderationAdminResponse(request(`/api/comments?generation_id=${other}&q=Member`), f.client), data = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(f.calls, [{ name: 'admin_list_caption_comments', args: { p_filter: 'needs_review', p_query: 'Member', p_limit: 25, p_offset: 0, p_generation_id: other } }]);
  assert.equal(data.items[0].image_url, `/api/caption-images/${other}`);
  assert.equal(data.items[0].open_report_count, 2);
  assert.equal(data.items[0].report_count, 2, 'older response falls back to open reports');
  assert.equal(data.items[0].image_path, undefined);
  assert.match(response.headers.get('cache-control') ?? '', /private, no-store/);
});
test('comment review eligibility follows open reports, not a legacy unchecked flag', async () => {
  const unreported = fixture(page({ ...comment, needs_review: true, report_count: 0, open_report_count: 0 }));
  const unreportedData = await (await moderationAdminResponse(request('/api/comments?filter=all'), unreported.client)).json();
  assert.equal(unreportedData.items[0].needs_review, false);
  assert.equal(unreportedData.items[0].report_count, 0);
  const reported = fixture(page({ ...comment, needs_review: false, report_count: 5, open_report_count: 1 }));
  const reportedData = await (await moderationAdminResponse(request('/api/comments'), reported.client)).json();
  assert.equal(reportedData.items[0].needs_review, true);
  assert.equal(reportedData.items[0].report_count, 5);
  const invalid = fixture(page({ ...comment, report_count: 1, open_report_count: 2 }));
  assert.equal((await moderationAdminResponse(request('/api/comments'), invalid.client)).status, 502);
});
test('review cells have one status button for reported content and remain blank for unreported comments', () => {
  const noReports: ModerationComment = { ...comment, image_url: null, needs_review: false, report_count: 0, open_report_count: 0 };
  const render = (item: ModerationComment | ContentReport) => renderToStaticMarkup(createElement(ModerationReviewButton, { item, busy: false, onOpen: () => {} }));
  assert.equal(render(noReports), '');
  const pending = render({ ...noReports, report_count: 2, open_report_count: 1 });
  assert.equal((pending.match(/<button\b/g) ?? []).length, 1);
  assert.match(pending, />Needs review<\/button>/);
  assert.doesNotMatch(pending, /<span|View details|>Review</);
  const reviewed = render({ ...noReports, report_count: 2 });
  assert.match(reviewed, />Reviewed<\/button>/);
  const reportItem = { ...report, target_type: 'comment', status: 'needs_review', image_url: null } as ContentReport;
  assert.match(render(reportItem), />Needs review<\/button>/);
  assert.match(render({ ...reportItem, status: 'reviewed' }), />Reviewed<\/button>/);
});
test('unreported comment detail suppresses review history even when legacy review metadata exists', () => {
  const noReports: ModerationComment = { ...comment, image_url: null, needs_review: false, report_count: 0, open_report_count: 0, reviewed_at: at, reviewed_by: other };
  assert.equal(renderToStaticMarkup(createElement(ModerationReviewHistory, { item: noReports })), '');
  const reported = renderToStaticMarkup(createElement(ModerationReviewHistory, { item: { ...noReports, report_count: 2, open_report_count: 1 } }));
  assert.match(reported, /2 reports · 1 open/);
  assert.match(reported, /Last reviewed/);
});
test('Admin history keeps the recorded decision distinct from current content availability', async () => {
  const reviewed = { ...report, target_type: 'meme' as const, status: 'reviewed' as const, reviewed_at: at, reviewer_name: 'Moderator', review_note: 'Reviewed in context.', image_path: 'owner/image.png' };
  const { review_action: _legacyAction, ...legacy } = reviewed;
  const receipts = [{ ...reviewed, review_action: 'kept' }, { ...reviewed, review_action: 'deleted' }, { ...reviewed, review_action: 'unavailable' }, legacy];
  for (const [i, expected] of ['Kept', 'Deleted', 'Already unavailable', 'Not recorded'].entries()) {
    const response = await moderationAdminResponse(request('/api/reports?filter=all'), fixture(page(receipts[i])).client);
    assert.equal(response.status, 200);
    const { items: [item] } = await response.json() as { items: ContentReport[] };
    assert.equal(item.target_content, report.target_content);
    assert.equal(item.image_url, null);
    const history = renderToStaticMarkup(createElement(ModerationReviewHistory, { item }));
    assert.match(history, new RegExp(`Decision:</strong> ${expected}`));
    assert.match(history, /Moderator/);
    assert.match(history, /Reviewed in context\./);
    const badge = renderToStaticMarkup(createElement(ModerationReviewButton, { item, busy: false, onOpen: () => {} }));
    assert.match(badge, new RegExp(`>${i === 3 ? 'Reviewed' : expected}</button>`));
  }
  for (const invalid of [{ ...report, review_action: 'deleted' }, { ...reviewed, review_action: 'other' }]) {
    const response = await moderationAdminResponse(request('/api/reports?filter=all'), fixture(page(invalid)).client);
    assert.equal(response.status, 502);
  }
});
test('invalid/duplicate query fields are rejected before any RPC, including a Reviewed-only filter', async () => {
  for (const suffix of ['filter=reviewed', 'filter=all&filter=needs_review', 'offset=-1', 'offset=100001', 'generation_id=bad', 'q=' + 'a'.repeat(201), 'target=meme']) {
    const f = fixture(page(comment)), response = await moderationAdminResponse(request(`/api/comments?${suffix}`), f.client);
    assert.equal(response.status, 400, suffix); assert.equal(f.calls.length, 0);
  }
  assert.equal(moderationQuery(new URLSearchParams('filter=all'), false).filter, 'all');
});
test('report pages retain unavailable content and deleted-account metadata for review', async () => {
  const f = fixture(page(report)), response = await moderationAdminResponse(request('/api/reports?target=comment&filter=all'), f.client);
  const body = await response.json();
  assert.equal(response.status, 200); assert.equal(body.items[0].target_available, false); assert.equal(body.items[0].reporter_id, null);
  assert.equal(f.calls[0].name, 'admin_list_content_reports'); assert.equal(f.calls[0].args.p_target_type, 'comment');
});
test('missing setup has a persistent empty-state marker and permission failures stay failures', async () => {
  const missing = fixture(null, { code: 'PGRST202' });
  const response = await moderationAdminResponse(request('/api/comments'), missing.client), data = await response.json();
  assert.equal(response.status, 200); assert.equal(data.setupRequired, true); assert.deepEqual(data.items, []);
  const denied = fixture(null, { code: '42501' });
  assert.equal((await moderationAdminResponse(request('/api/reports'), denied.client)).status, 403);
});
test('comment review resolves reports through one guarded RPC and accepts an old nullable reviewer receipt', async () => {
  const f = fixture({ id, reviewed_at: at, reviewed_by: null, resolved_reports: 2 });
  const response = await moderationAdminResponse(request(`/api/comments/${id}/review`, 'POST', {}), f.client);
  assert.equal(response.status, 200);
  assert.deepEqual(f.calls, [{ name: 'admin_review_caption_comment', args: { p_comment_id: id } }]);
  const data = await response.json(); assert.equal(data.resolved_reports, 2); assert.equal(data.reviewed_by, null);
});
test('report review sends the optional note and returns the same-target resolution receipt', async () => {
  const f = fixture({ id, status: 'reviewed', reviewed_at: at, reviewed_by: other, resolved_reports: 3 });
  const response = await moderationAdminResponse(request(`/api/reports/${id}/review`, 'POST', { note: ' Checked in context. ' }), f.client);
  assert.equal(response.status, 200);
  assert.deepEqual(f.calls, [{ name: 'admin_review_content_report', args: { p_report_id: id, p_review_note: 'Checked in context.' } }]);
  assert.equal((await response.json()).resolved_reports, 3);
});
test('an explicit keep decision uses the existing review operation', async () => {
  const f = fixture({ id, status: 'reviewed', reviewed_at: at, reviewed_by: other, resolved_reports: 2, review_action: 'kept' });
  const response = await moderationAdminResponse(request(`/api/reports/${id}/review`, 'POST', { action: 'keep', note: 'Reviewed in context.' }), f.client);
  assert.equal(response.status, 200);
  assert.deepEqual(f.calls, [{ name: 'admin_review_content_report', args: { p_report_id: id, p_review_note: 'Reviewed in context.' } }]);
  const data = await response.json();
  assert.equal(data.content_deleted, undefined);
  assert.equal(data.review_action, 'kept');
});
test('a retry of a keep decision returns the saved result when another moderator already deleted the item', async () => {
  const f = fixture({ id, status: 'reviewed', reviewed_at: at, reviewed_by: other, resolved_reports: 0, review_action: 'deleted' });
  const response = await moderationAdminResponse(request(`/api/reports/${id}/review`, 'POST', { action: 'keep' }), f.client);
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.review_action, 'deleted');
  assert.equal(data.resolved_reports, 0);
});
test('deletion uses one guarded RPC with report identity or a precise comment review marker', async () => {
  const receipt = { id, status: 'reviewed', reviewed_at: at, reviewed_by: other, resolved_reports: 2, content_deleted: true, review_action: 'deleted' };
  const expectedAt = '2026-12-13T01:30:00.123456+00:00';
  for (const [path, body, args] of [
    [`/api/reports/${id}/review`, { action: 'delete', note: ' Confirmed. ' }, { p_report_id: id, p_comment_id: null, p_expected_reviewed_at: null, p_review_note: 'Confirmed.' }],
    [`/api/comments/${id}/review`, { action: 'delete', expected_reviewed_at: expectedAt }, { p_report_id: null, p_comment_id: id, p_expected_reviewed_at: expectedAt, p_review_note: '' }],
    [`/api/comments/${id}/review`, { action: 'delete', expected_reviewed_at: null }, { p_report_id: null, p_comment_id: id, p_expected_reviewed_at: null, p_review_note: '' }],
  ] as const) {
    const f = fixture(receipt);
    const response = await moderationAdminResponse(request(path, 'POST', body), f.client);
    assert.equal(response.status, 200);
    assert.deepEqual(f.calls, [{ name: 'admin_delete_reported_content', args }]);
    assert.deepEqual(await response.json(), receipt);
  }
});
test('malformed, stale, and unavailable deletions cannot report success', async () => {
  const reportPath = `/api/reports/${id}/review`, commentPath = `/api/comments/${id}/review`;
  const receipt = { id, status: 'reviewed', reviewed_at: at, reviewed_by: other, resolved_reports: 2, content_deleted: true, review_action: 'deleted' };
  const invalid = fixture(receipt);
  for (const [path, body] of [
    [reportPath, { action: 'remove' }],
    [reportPath, { action: 'delete', target_id: other, target_type: 'meme' }],
    [reportPath, { action: 'delete', expected_reviewed_at: null }],
    [commentPath, { action: 'delete' }],
    [commentPath, { action: 'delete', expected_reviewed_at: '2026-02-30T01:30:00Z' }],
    [commentPath, { action: 'delete', expected_reviewed_at: null, note: 'Unsupported' }],
  ] as const) assert.equal((await moderationAdminResponse(request(path, 'POST', body), invalid.client)).status, 400);
  assert.equal(invalid.calls.length, 0);

  for (const [code, status] of [['42501', 403], ['P0002', 404], ['40001', 409], ['PGRST202', 503]] as const) {
    const f = fixture(null, { code });
    const response = await moderationAdminResponse(request(reportPath, 'POST', { action: 'delete' }), f.client);
    assert.equal(response.status, status);
    assert.equal(f.calls.length, 1);
    if (status === 503) assert.equal((await response.json()).setupRequired, true);
  }
  for (const invalidReceipt of [{ ...receipt, content_deleted: false }, { ...receipt, resolved_reports: 0 }, { ...receipt, review_action: 'kept' }]) {
    assert.equal((await moderationAdminResponse(request(reportPath, 'POST', { action: 'delete' }), fixture(invalidReceipt).client)).status, 502);
  }
});
test('review detail offers decisions only while reported content needs review', () => {
  const reportItem = { ...report, target_type: 'comment', status: 'needs_review', image_url: null } as ContentReport;
  const commentItem = { ...comment, image_url: null, report_count: 2 };
  const render = (item: ContentReport | ModerationComment) => renderToStaticMarkup(createElement(ModerationReviewActions, { item, busy: false, onClose: () => {}, onReview: () => {} }));
  for (const item of [{ ...reportItem, target_available: true }, commentItem]) {
    assert.match(render(item), />Keep content<\/button>/);
    assert.match(render(item), />Delete content<\/button>/);
  }
  assert.match(render(reportItem), />Resolve report<\/button>/);
  for (const item of [reportItem, { ...reportItem, status: 'reviewed' as const }, { ...commentItem, open_report_count: 0 }]) {
    assert.doesNotMatch(render(item), /Keep content|Delete content/);
  }
});
test('review methods, oversized notes and malformed RPC receipts fail closed', async () => {
  const f = fixture({ id: other, reviewed_at: at, reviewed_by: id, resolved_reports: 0 });
  assert.equal((await moderationAdminResponse(request(`/api/comments/${id}/review`, 'GET'), f.client)).status, 405);
  assert.equal(f.calls.length, 0);
  assert.equal((await moderationAdminResponse(request(`/api/comments/${id}/review`, 'POST', { note: 'Not accepted for comments' }), f.client)).status, 400);
  assert.equal((await moderationAdminResponse(request(`/api/reports/${id}/review`, 'POST', { note: 'a'.repeat(1001) }), f.client)).status, 400);
  assert.equal(f.calls.length, 0);
  assert.equal((await moderationAdminResponse(request(`/api/comments/${id}/review`, 'POST', {}), f.client)).status, 502);
  assert.throws(() => reviewNote({ note: 'okay', action: 'delete' }));
});
test('comment UI retains the requested six columns, date-only rows and only two review filters', () => {
  const markup = renderToStaticMarkup(createElement(ModerationPanel, { mode: 'comments', csrf: 'test' }));
  assert.deepEqual([...markup.matchAll(/<th>([^<]+)<\/th>/g)].map(match => match[1]), ['ID', 'Comment', 'Meme ID', 'Author', 'Date', 'Review']);
  assert.match(markup, /value="needs_review"[^>]*>Needs review/);
  assert.match(markup, /value="all">All comments/);
  assert.doesNotMatch(markup, /<option[^>]*>Reviewed<\/option>/);
  assert.match(moderationDate(at), /Dec 12, 2026/); assert.doesNotMatch(moderationDate(at), /PM|AM|EST|EDT/);
  assert.match(moderationDate(at, true), /PM.*EST/);
});
