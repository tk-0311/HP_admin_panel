import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COMMENTS_PATH, REPORTS_PATH, COMMUNITY_INSIGHTS_PATH, KEYWORDS_PATH, SOURCES_PATH, RESPONSE_HISTORY_PATH, adminDestination, adminLoginPath, adminSignInPath, adminView } from '../lib/admin-navigation';

test('the responses route resolves correctly on direct load and reload without a fragment', () => {
  const generationId = '11111111-1111-4111-8111-111111111111';
  for (const [path, view] of [[COMMENTS_PATH, 'comments'], [REPORTS_PATH, 'reports']]) {
    assert.equal(adminView(path, ''), view);
    assert.equal(adminDestination(`/admin#${view}`), path);
    assert.equal(adminDestination(`${path}?generation_id=${generationId}`), `${path}?generation_id=${generationId}`);
    assert.equal(adminDestination(`${path}?generation_id=bad`), '/admin');
    assert.equal(adminDestination(`${path}?generation_id=${generationId}&next=https://attacker.example`), '/admin');
  }
  assert.equal(adminView('/admin/images', '#overview'), 'images');
  assert.equal(adminView('/admin/images/', ''), 'images');
  assert.equal(adminDestination('/admin#images'), '/admin/images');
  assert.equal(adminDestination('/admin/images'), '/admin/images');
  assert.equal(adminView(KEYWORDS_PATH, '#overview'), 'keywords');
  assert.equal(adminView(`${KEYWORDS_PATH}/`, ''), 'keywords');
  assert.equal(adminDestination('/admin#keywords'), KEYWORDS_PATH);
  assert.equal(adminView(SOURCES_PATH, '#overview'), 'sources');
  assert.equal(adminView(`${SOURCES_PATH}/`, ''), 'sources');
  assert.equal(adminDestination('/admin#sources'), SOURCES_PATH);
  assert.equal(adminDestination(SOURCES_PATH), SOURCES_PATH);
  assert.equal(adminDestination(KEYWORDS_PATH), KEYWORDS_PATH);
  assert.equal(adminView('/admin/signup-domains', ''), 'signup-domains');
  assert.equal(adminDestination('/admin#signup-domains'), '/admin/signup-domains');
  assert.equal(adminDestination('/admin/signup-domains'), '/admin/signup-domains');
  assert.equal(adminView('/admin/whitelisted-emails', ''), 'whitelisted-emails');
  assert.equal(adminDestination('/admin#whitelisted-emails'), '/admin/whitelisted-emails');
  assert.equal(adminDestination('/admin/whitelisted-emails'), '/admin/whitelisted-emails');
  assert.equal(adminView(RESPONSE_HISTORY_PATH, ''), 'prompt-responses');
  assert.equal(adminView(`${RESPONSE_HISTORY_PATH}/`, ''), 'prompt-responses');
  assert.equal(adminView(RESPONSE_HISTORY_PATH, '#overview'), 'prompt-responses');
  assert.equal(adminView('/admin', '#prompt-responses'), 'prompt-responses');
  assert.equal(adminDestination('/admin#prompt-responses'), RESPONSE_HISTORY_PATH);
});

test('Community Insights has a direct route and preserves legacy sign-in destinations', () => {
  assert.equal(adminView(COMMUNITY_INSIGHTS_PATH, ''), 'signals');
  assert.equal(adminView(`${COMMUNITY_INSIGHTS_PATH}/`, '#overview'), 'signals');
  assert.equal(adminDestination('/admin#signals'), COMMUNITY_INSIGHTS_PATH);
  assert.equal(adminDestination(COMMUNITY_INSIGHTS_PATH), COMMUNITY_INSIGHTS_PATH);
  assert.equal(new URL(adminLoginPath(COMMUNITY_INSIGHTS_PATH), 'https://admin.example').searchParams.get('next'), COMMUNITY_INSIGHTS_PATH);
});

test('other dashboard views still follow the URL, including browser back and forward', () => {
  for (const view of ['media', 'models', 'overview', 'prompt-responses']) {
    assert.equal(adminView('/admin', `#${view}`), view);
  }
  assert.equal(adminView('/admin', '#prompts'), 'overview');
  assert.equal(adminView('/admin', '#unknown'), 'overview');
  assert.equal(adminView('/admin', '#__proto__'), 'overview');
});

test('sign-in preserves valid admin destinations and rejects external or malformed return URLs', () => {
  const login = new URL(adminLoginPath(RESPONSE_HISTORY_PATH, 'forbidden'), 'https://admin.example');
  assert.equal(login.pathname, '/login');
  assert.equal(login.searchParams.get('next'), RESPONSE_HISTORY_PATH);
  assert.equal(login.searchParams.get('error'), 'forbidden');
  const signIn = new URL(adminSignInPath(login.searchParams.get('next')), login.origin);
  assert.equal(signIn.pathname, '/auth/google');
  assert.equal(signIn.searchParams.get('next'), RESPONSE_HISTORY_PATH);
  assert.equal(adminDestination('/admin#prompts'), '/admin#prompts');
  const keywordLogin = new URL(adminLoginPath(KEYWORDS_PATH), 'https://admin.example');
  assert.equal(keywordLogin.searchParams.get('next'), KEYWORDS_PATH);
  assert.equal(new URL(adminSignInPath(KEYWORDS_PATH), keywordLogin.origin).searchParams.get('next'), KEYWORDS_PATH);
  assert.equal(new URL(adminLoginPath(SOURCES_PATH), keywordLogin.origin).searchParams.get('next'), SOURCES_PATH);
  assert.equal(new URL(adminSignInPath(SOURCES_PATH), keywordLogin.origin).searchParams.get('next'), SOURCES_PATH);
  for (const value of [null, undefined, ['bad'], 'https://attacker.example', '//attacker.example', '/admin/../login', '/admin#unknown', '/admin#constructor', '/admin/prompts/responses?next=https://attacker.example', 'javascript:alert(1)']) {
    assert.equal(adminDestination(value), '/admin');
    assert.equal(adminSignInPath(value), '/auth/google');
  }
});
