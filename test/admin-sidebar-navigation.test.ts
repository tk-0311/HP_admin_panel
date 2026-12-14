import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { test } from 'node:test';
import AdminSidebarNav from '../app/admin/AdminSidebarNav';
import {
  ADMIN_VIEW_LABELS, COMMENTS_PATH, REPORTS_PATH, COMMUNITY_INSIGHTS_PATH, IMAGES_PATH, KEYWORDS_PATH, PROMPT_STUDIO_URL, RESPONSE_HISTORY_PATH,
  SIGNUP_DOMAINS_PATH, SOURCES_PATH, WHITELISTED_EMAILS_PATH, type AdminView,
} from '../lib/admin-navigation';

const destinationByView: Record<AdminView, string> = {
  overview: '/admin#overview', media: '/admin#media', comments: COMMENTS_PATH, reports: REPORTS_PATH, images: IMAGES_PATH, keywords: KEYWORDS_PATH,
  sources: SOURCES_PATH, 'prompt-responses': RESPONSE_HISTORY_PATH, models: '/admin#models',
  people: '/admin#people', signals: COMMUNITY_INSIGHTS_PATH, operations: '/admin#operations',
  'signup-domains': SIGNUP_DOMAINS_PATH, 'whitelisted-emails': WHITELISTED_EMAILS_PATH,
};
function render(currentView: AdminView | '' = '', mediaCount = 43) {
  return renderToStaticMarkup(createElement(AdminSidebarNav, { currentView, mediaCount, onPromptStudioClick: () => {} }));
}
function anchors(markup: string) { return [...markup.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)]; }
function attribute(markup: string, name: string) { return markup.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`))?.[1]; }

test('the sidebar retains all internal destinations, the external Studio entry and the generation count', () => {
  const markup = render('media', 128), links = anchors(markup);
  assert.equal(links.length, 15);
  assert.deepEqual(links.map(link => attribute(link[1], 'href')).sort(), [...Object.values(destinationByView), PROMPT_STUDIO_URL].sort());
  assert.match(markup, /<nav class="main-nav" aria-label="Main navigation">/);
  assert.match(markup, /<span class="nav-count" id="media-nav-count">128<\/span>/);
  assert.equal((markup.match(/id="media-nav-count"/g) ?? []).length, 1);
  assert.doesNotMatch(markup, /nav-subitem|nav-ping/);
});

test('every current Admin route selects exactly one matching link, including each People destination', () => {
  for (const view of Object.keys(ADMIN_VIEW_LABELS) as AdminView[]) {
    const markup = render(view), selected = anchors(markup).filter(link => attribute(link[1], 'aria-current') === 'page');
    assert.equal(selected.length, 1, view);
    assert.equal(attribute(selected[0][1], 'href'), destinationByView[view], view);
    assert.equal(attribute(selected[0][1], 'class'), 'nav-item active', view);
    assert.equal((markup.match(/class="nav-item active"/g) ?? []).length, 1, view);
  }
  assert.doesNotMatch(render(), /aria-current=|nav-item active/);
});

test('all destinations use the same icon and label slots with accessible names in compact navigation', () => {
  for (const link of anchors(render())) {
    assert.equal(attribute(link[1], 'class'), 'nav-item');
    assert.ok(attribute(link[1], 'aria-label'));
    assert.ok(attribute(link[1], 'title'));
    assert.match(link[2], /<span class="nav-icon"><svg width="20" height="20" viewBox="0 0 24 24"/);
    assert.match(link[2], /stroke-width="1.7"/);
    assert.match(link[2], /aria-hidden="true" focusable="false"/);
    assert.match(link[2], /<span class="nav-label">[^<]+<\/span>/);
  }
  assert.match(render(), /aria-label="All people" title="All people"/);
});

test('group headers have uniform native disclosure semantics and no destination icon duplication', () => {
  const markup = render('signup-domains');
  const groups = [...markup.matchAll(/<details([^>]*)>([\s\S]*?)<\/details>/g)];
  assert.equal(groups.length, 4);
  assert.deepEqual(groups.map(group => group[2].match(/<summary[^>]*aria-label="([^"]+)"/)?.[1]), ['Content', 'AI tools', 'People', 'Insights']);
  assert.equal(groups.filter(group => attribute(group[1], 'data-active-group') === 'true').length, 1);
  for (const group of groups) {
    assert.match(group[1], /class="nav-group" open=""/);
    const summary = group[2].match(/<summary([^>]*)>([\s\S]*?)<\/summary>/)!;
    assert.equal(attribute(summary[1], 'class'), 'nav-group-toggle');
    assert.match(summary[2], /class="nav-group-label"/);
    assert.match(summary[2], /class="nav-group-chevron"/);
    assert.doesNotMatch(summary[2], /class="nav-icon"|role="button"/);
  }
});

test('Prompt Studio keeps its external-link safety and existing notice-dialog target', () => {
  const link = anchors(render()).find(link => attribute(link[1], 'href') === PROMPT_STUDIO_URL)!;
  assert.equal(attribute(link[1], 'target'), '_blank');
  assert.equal(attribute(link[1], 'rel'), 'noopener noreferrer');
  assert.equal(attribute(link[1], 'aria-label'), 'Open Prompt Studio in a new tab');
  assert.equal(attribute(link[1], 'aria-haspopup'), 'dialog');
  assert.equal(attribute(link[1], 'aria-controls'), 'prompt-studio-notice');
  assert.match(link[2], /class="nav-external-icon"/);
  assert.doesNotMatch(link[1], /aria-current=/);
});
