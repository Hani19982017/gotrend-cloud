// The front page for search engines and AI assistants (server/landing-seo.js): the app's page with the marketing
// texts, a real title and structured data in it; robots.txt, sitemap and the plain-text summary. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gt-landing-data-')); // nothing is written into the project
process.env.NO_JOBS = '1';
process.env.APP_URL = 'https://app.example.test';
process.env.PRICE_LABEL = '99 €';
process.env.MAX_USERS_PER_COMPANY = '3';
delete process.env.ANTHROPIC_API_KEY;
const { landingHtml, robotsTxt, sitemapXml, llmsTxt } = await import('../server/landing-seo.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gt-landing-'));
const INDEX = path.join(dir, 'index.html');
const PAGE = `<!doctype html>
<html lang="ar" dir="rtl">
  <head>
    <meta name="description" content="short" />
    <meta name="robots" content="noindex, nofollow" />
    <title>NIVO SMART</title>
  </head>
  <body><div id="root"></div></body>
</html>`;

test('the front page carries title, description, canonical address, structured data and the texts', () => {
  fs.writeFileSync(INDEX, PAGE);
  const html = landingHtml(INDEX);
  assert.ok(html, 'a page is built');
  assert.match(html, /<html lang="de" dir="ltr">/);
  assert.match(html, /<meta name="robots" content="index, follow/);
  assert.doesNotMatch(html, /noindex/);
  assert.match(html, /<link rel="canonical" href="https:\/\/app\.example\.test\/" \/>/);
  assert.match(html, /<title>NIVO SMART – [^<]+<\/title>/);
  assert.equal((html.match(/<title>/g) || []).length, 1);
  assert.equal((html.match(/<meta name="description"/g) || []).length, 1);
  assert.equal((html.match(/<h1>/g) || []).length, 1, 'exactly one main heading');

  const blocks = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)].map((m) => JSON.parse(m[1]));
  const app = blocks.find((b) => b['@type'] === 'SoftwareApplication');
  assert.equal(app.offers.price, '99.00');
  assert.equal(app.offers.priceCurrency, 'EUR');
  assert.ok(!('aggregateRating' in app) && !('review' in app), 'no invented ratings');
  const faq = blocks.find((b) => b['@type'] === 'FAQPage');
  assert.ok(faq.mainEntity.length >= 6);
  for (const q of faq.mainEntity) assert.ok(q.name && q.acceptedAnswer.text && !/[{}]/.test(q.acceptedAnswer.text), 'every answer is filled in');

  const body = html.slice(html.indexOf('<div id="root">')).replace(/<script.*?<\/script>/gs, '');
  assert.doesNotMatch(body, /\{(price|users|day)\}/, 'no placeholder is left');
  assert.match(body, /99 €/);
  assert.match(body, /Bis zu 3 Nutzer/);
  assert.match(body, /href="\/legal\/imprint"/);
  assert.match(body, /<a href="\/">Start<\/a>/);
  // the AI is switched off here: its feature is not advertised
  assert.doesNotMatch(body, /KI liest/);
});

test('a page without the expected markers is left alone', () => {
  fs.writeFileSync(INDEX, '<!doctype html><html><head><title>x</title></head><body><div id="app"></div></body></html>');
  assert.equal(landingHtml(INDEX), null);
  assert.equal(landingHtml(path.join(dir, 'missing.html')), null);
});

test('robots.txt, sitemap and the summary for assistants', () => {
  const robots = robotsTxt();
  assert.match(robots, /^User-agent: \*$/m);
  assert.match(robots, /^Disallow: \/api\/$/m);
  assert.match(robots, /^Sitemap: https:\/\/app\.example\.test\/sitemap\.xml$/m);
  const map = sitemapXml();
  assert.match(map, /<loc>https:\/\/app\.example\.test\/<\/loc>/);
  assert.equal((map.match(/<url>/g) || []).length, 1, 'only the front page is offered to search engines');
  const llms = llmsTxt();
  assert.match(llms, /^# NIVO SMART$/m);
  assert.match(llms, /Preis: 99 € pro Monat/);
  assert.doesNotMatch(llms, /\{(price|users|day)\}/);
});
