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
process.env.SHOW_PACKAGES = '0'; // most tests here describe the one-price server; the packages have their own tests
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

test('the page is written the same way in German, Arabic and English', () => {
  const all = JSON.parse(fs.readFileSync(new URL('../client/src/landing/content.json', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(all).sort(), ['ar', 'de', 'en']);
  const shape = (o) => (Array.isArray(o) ? o.map(shape) : o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, shape(v)])) : typeof o);
  const marks = (o) => (Array.isArray(o) ? o.map(marks) : o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, marks(v)])) : typeof o === 'string' ? (o.match(/\{[a-z]+\}/g) || []).sort().join() : o);
  for (const l of ['ar', 'en']) {
    assert.deepEqual(shape(all[l]), shape(all.de), `${l}: same parts as German`);
    assert.deepEqual(marks(all[l]), marks(all.de), `${l}: same placeholders as German`);
  }
});

test('with the three packages sold, the page, its structured data and the summary show them', () => {
  const env = { STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_PRICE_START: 'p1', STRIPE_PRICE_BUSINESS: 'p2', STRIPE_PRICE_TEAM: 'p3', STRIPE_PRICE_WORKER: 'p4' };
  Object.assign(process.env, env);
  try {
    fs.writeFileSync(INDEX, PAGE);
    const html = landingHtml(INDEX);
    const price = html.slice(html.indexOf('<section id="pricing">'), html.indexOf('</section>', html.indexOf('<section id="pricing">')));
    for (const x of ['Start – 19,99 € pro Monat zzgl. USt.', 'Business – 49,99 €', 'Team – 99,99 €', '10 Mitarbeitende in der Zeiterfassung inklusive, jede weitere Person 3 € pro Monat', 'Fahrtenbuch', 'Monat, Quartal oder Jahr', 'nur an Unternehmer']) assert.ok(price.includes(x), x);
    assert.ok(!price.includes('Ein Preis. Alles drin.'));
    assert.ok(!price.includes('mit KI'), 'no AI line on a server without AI');
    const blocks = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
    const app = blocks.find((b) => b['@type'] === 'SoftwareApplication');
    assert.deepEqual(app.offers.map((o) => [o.name, o.price]), [['NIVO SMART Start', '19.99'], ['NIVO SMART Business', '49.99'], ['NIVO SMART Team', '99.99']]);
    assert.ok(app.offers.every((o) => o.priceSpecification.valueAddedTaxIncluded === false), 'net prices');
    const faq = blocks.find((b) => b['@type'] === 'FAQPage');
    assert.ok(faq.mainEntity.some((q) => q.acceptedAnswer.text.includes('Start für 19,99 €, Business für 49,99 € und Team für 99,99 €')));
    assert.ok(!/\{aidocs\}/.test(html), 'the number of AI documents is filled in');
    assert.ok(!/\{(start|business|team|worker|included|price)\}/.test(html), 'no placeholder left');
    assert.ok(llmsTxt().includes('## Paket Team (99,99 € pro Monat)'));
    // without a price for extra workers, the page does not promise one
    delete process.env.STRIPE_PRICE_WORKER;
    assert.ok(landingHtml(INDEX).includes('10 Mitarbeitende in der Zeiterfassung inklusive.'));
  } finally {
    for (const k of Object.keys(env)) delete process.env[k];
  }
  assert.ok(landingHtml(INDEX).includes('Ein Preis. Alles drin.'), 'one price again');
});

test('the three packages are shown before the prices exist at Stripe (nothing can be bought yet)', () => {
  delete process.env.SHOW_PACKAGES;
  try {
    fs.writeFileSync(INDEX, PAGE);
    const html = landingHtml(INDEX);
    for (const x of ['Start – 19,99 € pro Monat zzgl. USt.', 'Business – 49,99 €', 'Team – 99,99 €', 'jede weitere Person 3 € pro Monat']) assert.ok(html.includes(x), x);
    assert.ok(!html.includes('Ein Preis. Alles drin.'));
    assert.ok(!/\{(start|business|team|worker|included|price|aidocs)\}/.test(html), 'no placeholder left');
  } finally {
    process.env.SHOW_PACKAGES = '0';
  }
});
