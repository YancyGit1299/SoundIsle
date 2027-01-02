// Regression checks for the header direct-download CTA (web-v20-team1, rc.18 teammate ZIP).
// Run with: node --test tests/download-button.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const html = readFileSync(new URL('../site/index.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const styleCssBytes = readFileSync(new URL('../site/style.css', import.meta.url));
const styleCss = styleCssBytes.toString('utf8').replace(/\r\n/g, '\n');

const VERSION = '0.2.0-rc.18';
const ZIP = 'SoundIsle-rc18-队友包.zip';
const HREF = '/downloads/SoundIsle-rc18-team.zip';
const TITLE = `下载 Windows 客户端 ${VERSION} 队友包（含队友身份，解压即用，约 84 MB）`;
const ARIA = `下载客户端：Windows ${VERSION} 队友包（含队友身份，解压即用，约 84 MB）`;
const CTA_TEXT = '下载客户端';
// The pre-release style.css must stay byte-identical so existing CSS cache entries remain valid.
const STYLE_BASELINE_SHA256 = '6e220cae2c65a8fd21721655190dff7f5ff1743648a602f20f29ed84e5f59ae5';

function attr(tag, name) {
  const match = tag.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`));
  return match ? match[1] : null;
}

function cssRuleBody(cssText, selector) {
  const marker = `${selector}{`;
  const start = cssText.indexOf(marker);
  if (start < 0) return '';
  let depth = 1;
  let i = start + marker.length;
  while (i < cssText.length && depth > 0) {
    if (cssText[i] === '{') depth++;
    else if (cssText[i] === '}') depth--;
    i++;
  }
  return depth === 0 ? cssText.slice(start + marker.length, i - 1) : '';
}

const headEnd = html.indexOf('</head>');
const head = headEnd >= 0 ? html.slice(0, headEnd) : '';
const inlineStyles = [...head.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(match => match[1]);
const ctaCss = inlineStyles.find(style => style.includes('.downloadClient')) || '';

const headerStart = html.indexOf('<header>');
const headerEnd = html.indexOf('</header>');
const header = headerStart >= 0 && headerEnd > headerStart
  ? html.slice(headerStart, headerEnd + '</header>'.length)
  : '';
const cta = header.match(/<a\b[^>]*\bid="downloadClient"[^>]*>[\s\S]*?<\/a>/);
const ctaOpen = cta ? cta[0].slice(0, cta[0].indexOf('>') + 1) : '';

test('header downloads the ready-to-use Windows 0.2.0-rc.18 teammate ZIP directly', () => {
  assert.ok(cta, 'a #downloadClient anchor exists in the shared header');
  assert.match(ctaOpen, /^<a\b/, 'download control is a real anchor, not a scripted button');
  assert.equal(attr(ctaOpen, 'href'), HREF, 'exact root-relative download URL');
  assert.equal(attr(ctaOpen, 'download'), ZIP, 'download attribute forces the ZIP filename');
  assert.equal(attr(ctaOpen, 'title'), TITLE, 'tooltip names the Windows client version and size');
  assert.equal(attr(ctaOpen, 'aria-label'), ARIA, 'accessible label carries version and size');
  assert.ok(attr(ctaOpen, 'aria-label').startsWith(CTA_TEXT), 'accessible label keeps the visible label as its prefix');
  assert.match(cta[0], new RegExp(`>${CTA_TEXT}</a>$`), 'visible button text is 下载客户端');
  assert.doesNotMatch(ctaOpen, /\bhidden\b/, 'the CTA itself is always rendered');
  assert.doesNotMatch(ctaOpen, /\btarget=|\bonclick=|javascript:/, 'direct download without JS or a popup target');
  assert.doesNotMatch(attr(ctaOpen, 'href') || '', /^https?:|^\/\//, 'same-origin path keeps the download attribute effective');
  assert.doesNotMatch(html, /rc\.19/i, 'the page does not target the unreleased rc.19 client');
  assert.doesNotMatch(html, /SoundIsle-Windows-x64-portable-0\.2\.0-rc\.18\.zip/, 'the public button must not point at the generic ZIP without a team config');
});

test('download CTA sits before 设置 in the shared header and serves both home and room views', () => {
  assert.ok(headerStart >= 0 && headerEnd > headerStart, 'shared <header> exists');
  const downloadAt = header.indexOf('id="downloadClient"');
  const settingsAt = header.indexOf('id="settings"');
  assert.ok(downloadAt > 0, 'download link is inside the shared header');
  assert.ok(settingsAt > downloadAt, 'download link appears before the 设置 button');
  assert.doesNotMatch(header, /^<header[^>]*\bhidden\b/, 'header itself is not hidden');
  const homeAt = html.indexOf('<main id="home"');
  const roomAt = html.indexOf('<main id="room"');
  assert.ok(homeAt > headerEnd, 'header precedes the home view');
  assert.ok(roomAt > headerEnd, 'the same header precedes the room view');
  assert.equal((html.match(/id="downloadClient"/g) || []).length, 1, 'one shared CTA rather than per-view duplicates');
  assert.ok(header.indexOf('id="serversOpen"') < downloadAt, 'CTA follows the optional server-management control');
});

test('download CTA styles are inline in index.html head and style.css stays untouched', () => {
  assert.equal(inlineStyles.length, 1, 'exactly one inline <style> block exists in head');
  assert.ok(ctaCss.length > 0, 'download CTA inline style section exists in head');
  assert.ok(html.indexOf('<style>') < headEnd, 'CTA style block is inside <head>');
  const base = cssRuleBody(ctaCss, '.downloadClient');
  assert.match(base, /display:inline-flex/);
  assert.match(base, /min-height:38px/);
  assert.match(base, /background:var\(--lime\)/);
  assert.match(base, /color:#15220d/);
  assert.match(base, /text-decoration:none/);
  assert.match(base, /white-space:nowrap/);
  assert.match(cssRuleBody(ctaCss, '.downloadClient:hover'), /color:#15220d/);
  assert.match(cssRuleBody(ctaCss, '.downloadClient:focus-visible'), /outline:2px solid var\(--accent\)/);
  assert.match(cssRuleBody(ctaCss, '.downloadClient svg'), /width:18px;height:18px/);
  const mobileAt = ctaCss.indexOf('@media(max-width:650px){');
  assert.ok(mobileAt >= 0, 'mobile media query exists for the CTA');
  assert.match(ctaCss.slice(mobileAt), /\.downloadClient\{min-height:36px;padding:0 9px;margin-right:5px;gap:5px;font-size:12px\}/, 'compact mobile sizing preserves header fit');
  assert.match(ctaCss.slice(mobileAt), /\.downloadClient svg\{width:15px;height:15px\}/);
  const narrowAt = ctaCss.indexOf('@media(max-width:390px){');
  assert.ok(narrowAt > mobileAt, 'narrow-phone breakpoint exists');
  const narrow = ctaCss.slice(narrowAt);
  assert.match(narrow, /\.bar:has\(\.downloadClient\) \.network span\{display:none\}/, 'status word yields space to the CTA instead of squeezing the brand');
  assert.match(narrow, /\.bar:has\(\.downloadClient\) \.network\{padding-right:8px\}/);
  assert.match(narrow, /\.downloadClient\{padding:0 8px;margin-right:4px;gap:4px\}/);
  assert.match(narrow, /\.bar:has\(#serversOpen:not\(\[hidden\]\)\) \.network\{display:none\}/, 'server-management button and CTA coexist without overflow');
  assert.match(narrow, /\.bar:has\(#serversOpen:not\(\[hidden\]\)\) \.downloadClient svg\{display:none\}/);
  const compactAt = ctaCss.indexOf('@media(max-width:370px){');
  assert.ok(compactAt > narrowAt, 'compact server-management breakpoint exists');
  assert.match(ctaCss.slice(compactAt), /\.bar:has\(#serversOpen:not\(\[hidden\]\)\) \.brand\{font-size:0;gap:0\}/, 'narrow wrapper windows show the brand mark only');
  const tinyAt = ctaCss.indexOf('@media(max-width:340px){');
  assert.ok(tinyAt > compactAt, 'tiny-phone breakpoint exists');
  assert.match(ctaCss.slice(tinyAt), /\.downloadClient\{padding:0 7px;gap:3px\}/);
  assert.equal(createHash('sha256').update(styleCssBytes).digest('hex'), STYLE_BASELINE_SHA256, 'style.css is byte-identical to the pre-release baseline');
  assert.doesNotMatch(styleCss, /downloadClient/, 'no CTA rules in cache-keyed style.css');
});

test('audio tag and cache-busting query stay on v18-schema3 for the UI-only release', () => {
  assert.match(html, /app\.js\?v=20270101-schema3/);
  assert.match(html, /performance\.js\?v=20270101-schema3/);
  assert.match(html, /style\.css\?v=20270101-schema3/);
  assert.match(html, /<p id="audioBeta"><b>网页音频诊断版 v18-schema3<\/b> · web-v18-schema3<\/p>/);
  assert.equal((html.match(/20270101-schema3/g) || []).length, 3, 'only the three existing static asset queries carry the cache version');
  assert.doesNotMatch(html, /v20-team1/, 'the package release id is not written into the page or audio diagnostics');
});
