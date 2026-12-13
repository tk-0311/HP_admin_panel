import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createClient } from '@supabase/supabase-js';
import ModerationPanel, { ModerationReviewButton, ModerationReviewHistory } from '../app/admin/ModerationPanel';
import { moderationDate, moderationQuery, reviewNote, type ContentReport, type ModerationComment } from '../lib/moderation';
import { moderationAdminResponse } from '../lib/moderation-server';

const id = '11111111-1111-4111-8111-111111111111', other = '22222222-2222-4222-8222-222222222222';
const at = '2026-12-13T01:30:00Z';
const comment = { id, generation_id: other, content: 'A comment', created_at: at, author_id: id, author_name: 'Member', meme_caption: 'A meme', image_path: 'owner/image.png', needs_review: true, open_report_count: 2, reviewed_at: null, reviewed_by: null };
const report = { id, target_type: 'comment', target_id: other, generation_id: other, reason: 'spam', details: '', status: 'needs_review', created_at: at, reporter_id: null, reporter_name: 'Unknown user', target_content: 'A comment', meme_caption: 'A meme', image_path: null, target_available: false, reviewed_at: null, reviewed_by: null, reviewer_name: null, review_note: '' };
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
