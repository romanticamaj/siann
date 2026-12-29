// The one link that leaves the app (m5c-ui-feedback-window; UI redesign 11.1,
// "The status bar and About"; architecture spec, "Renderer hardening"): the
// source link, whose address is the running engine's about.source.url, the
// one About and the status bar show (the engine's SIANN_SOURCE_URL). The
// shell hands window.open to the user's browser only for that address or a
// path under it, over https; every other address is denied as before.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { sourceLinkAllowed } from '../../src/main/source-link';

const ABOUT = { name: 'siann-engine', source: { url: 'https://github.com/romanticamaj/siann', commit: 'abc' } };

test('the source address and the paths under it are handed over', () => {
  assert.equal(sourceLinkAllowed('https://github.com/romanticamaj/siann', ABOUT), true);
  assert.equal(sourceLinkAllowed('https://github.com/romanticamaj/siann/', ABOUT), true);
  assert.equal(sourceLinkAllowed('https://github.com/romanticamaj/siann/tree/abc', ABOUT), true);
  assert.equal(sourceLinkAllowed('https://github.com/romanticamaj/siann?tab=readme', ABOUT), true);
  // A source address with a trailing slash allows the same addresses.
  const slashed = { source: { url: 'https://github.com/romanticamaj/siann/' } };
  assert.equal(sourceLinkAllowed('https://github.com/romanticamaj/siann', slashed), true);
  assert.equal(sourceLinkAllowed('https://github.com/romanticamaj/siann/tree/abc', slashed), true);
});

test('another https address is denied: another origin, another path, a longer name, a path that climbs out, credentials', () => {
  for (const url of [
    'https://example.com/',
    'https://github.com/',
    'https://github.com/romanticamaj',
    'https://github.com/romanticamaj/siann-evil',
    'https://github.com/romanticamaj/siann/../other',
    'https://github.com/romanticamaj/siann/%2e%2e/other',
    'https://github.com.example.com/romanticamaj/siann',
    'https://github.com:444/romanticamaj/siann',
    'https://user:pw@github.com/romanticamaj/siann',
    'https://github.com@example.com/romanticamaj/siann',
  ]) {
    assert.equal(sourceLinkAllowed(url, ABOUT), false, url);
  }
});

test('http, file and every other scheme are denied, and so is what is not an address', () => {
  for (const url of ['http://github.com/romanticamaj/siann', 'file:///etc/passwd', 'siann://app/index.html', 'javascript:alert(1)', 'about:blank', '', 'not a url']) {
    assert.equal(sourceLinkAllowed(url, ABOUT), false, url);
  }
});

test('with no engine, no source address or one that is not https, nothing is handed over', () => {
  assert.equal(sourceLinkAllowed('https://github.com/romanticamaj/siann', null), false);
  assert.equal(sourceLinkAllowed('https://github.com/romanticamaj/siann', {}), false);
  assert.equal(sourceLinkAllowed('https://github.com/romanticamaj/siann', { source: { url: 7 } }), false);
  assert.equal(sourceLinkAllowed('http://example.org/src', { source: { url: 'http://example.org/src' } }), false);
  assert.equal(sourceLinkAllowed('https://example.org/src', { source: { url: 'not a url' } }), false);
  // A source address that is an origin alone allows that origin only.
  assert.equal(sourceLinkAllowed('https://example.org/src/x', { source: { url: 'https://example.org' } }), true);
  assert.equal(sourceLinkAllowed('https://example.org.evil.test/', { source: { url: 'https://example.org' } }), false);
});
