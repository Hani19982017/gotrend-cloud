// The front page for search engines and AI assistants.
// A visitor's browser builds the marketing page itself (client/src/pages/Landing.tsx). Crawlers and assistants that do
// not run scripts would see an empty page, so for "/" the server sends the same texts as plain, well-structured HTML
// inside the page, with a real title, description, canonical address and structured data (schema.org: the product
// with its price, the questions and answers). Every other address of the app stays out of search engines.
// The texts come from the same file the page uses: client/src/landing/content.json.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_URL } from './notify.js';
import { aiEnabled } from './ai.js';
import { plansEnabled, planLabels, includedWorkers, workerSeatsSold, usersOfPlan } from './plans.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const CONTENT_FILE = path.join(here, '..', 'client', 'src', 'landing', 'content.json');

let content = null;
try { content = JSON.parse(fs.readFileSync(CONTENT_FILE, 'utf8')); } catch { content = null; }

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const priceLabel = () => process.env.PRICE_LABEL || '99 €';
const MAX_USERS = () => Math.max(1, Number(process.env.MAX_USERS_PER_COMPANY || 3));
const numberOf = (label) => {
  const n = Number(String(label).replace(/[^\d.,]/g, '').replace(/\.(?=\d{3})/g, '').replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : null;
};
const priceNumber = () => numberOf(priceLabel());
/** The three packages with their price labels when the server sells them, otherwise null (one price for everything). */
const packs = () => (plansEnabled() ? { ...planLabels(), included: includedWorkers(), seats: workerSeatsSold(), users: { start: usersOfPlan('start'), business: usersOfPlan('business'), team: usersOfPlan('team') } } : null);
function fill(s) {
  const n = priceNumber();
  return String(s ?? '')
    .replaceAll('{price}', priceLabel())
    .replaceAll('{users}', String(MAX_USERS()))
    .replaceAll('{day}', n ? `${(n / 30).toFixed(2).replace('.', ',')} €` : '')
    .replace(/\{(start|business|team|worker)\}/g, (m, k) => packs()?.[k]?.month ?? m)
    .replaceAll('{included}', String(includedWorkers()))
    .replaceAll('{aidocs}', String(Number(process.env.AI_DOCS_START || 5)));
}
/** The answer to a question: the one written for the packages where there is one and they are sold. */
const answer = (f) => fill(packs() && f.ap ? f.ap : f.a);
/** JSON for a <script type="application/ld+json"> block: nothing in it may end the block. */
const ld = (o) => `<script type="application/ld+json">${JSON.stringify(o).replace(/</g, '\\u003c')}</script>`;

function parts() {
  const c = content.de;
  const ai = aiEnabled();
  const features = c.features.items.filter((f) => f.needs !== 'ai' || ai);
  const priceItems = c.pricing.items.filter((_, i) => i !== c.pricing.aiIndex || ai);
  return { c, features, priceItems };
}

/** What a package contains (without the AI line on a server that has no AI). */
const points = (x) => x.points.filter((_, i) => aiEnabled() || !(x.ai || []).includes(i)).map(fill);

function pricingHtml(c, priceItems, n) {
  const pk = packs();
  const list = (items) => `<ul>${items.map((x) => `<li>${esc(fill(x))}</li>`).join('')}</ul>`;
  if (!pk) return `<section id="pricing"><h2>${esc(c.pricing.title)}</h2><p>${esc(c.pricing.sub)}</p><p><strong>${esc(priceLabel())}</strong> ${esc(c.pricing.per)}${n ? ` – ${esc(fill(c.pricing.frame))}` : ''}</p>${list(priceItems)}<p><a href="/signup">${esc(c.pricing.cta)}</a> – ${esc(c.pricing.note)}</p></section>`;
  const k = c.pricing.packages;
  return `<section id="pricing"><h2>${esc(k.title)}</h2><p>${esc(k.sub)}</p>${k.list.map((x) => `<article><h3>${esc(x.name)} – ${esc(pk[x.id].month)} ${esc(c.pricing.per)} ${esc(k.net)}</h3><p>${esc(x.who)}</p>${x.base ? `<p>${esc(x.base)}</p>` : ''}${list(points(x))}${x.id === 'team' && pk.included > 0 ? `<p>${esc(fill(pk.seats ? k.worker : k.workerIncluded))}</p>` : ''}</article>`).join('')}<p><a href="/signup">${esc(c.pricing.cta)}</a> – ${esc(c.pricing.note)}</p></section>`;
}

function staticBody() {
  const { c, features, priceItems } = parts();
  const n = priceNumber();
  const list = (items) => `<ul>${items.map((x) => `<li>${esc(fill(x))}</li>`).join('')}</ul>`;
  const cards = (items) => items.map((x) => `<article><h3>${esc(x.title)}</h3><p>${esc(fill(x.text))}</p></article>`).join('');
  return `<div lang="de" dir="ltr">
<header><p><strong>NIVO SMART</strong></p><nav aria-label="Navigation"><a href="/">${esc(c.nav.home)}</a> <a href="#features">${esc(c.nav.features)}</a> <a href="#einvoice">${esc(c.nav.einvoice)}</a> <a href="#security">${esc(c.nav.security)}</a> <a href="#pricing">${esc(c.nav.pricing)}</a> <a href="#faq">${esc(c.nav.faq)}</a> <a href="/login">${esc(c.nav.login)}</a> <a href="/signup">${esc(c.nav.cta)}</a></nav></header>
<main>
<section><p>${esc(c.hero.badge)}</p><h1>${esc(c.hero.title)}</h1><p>${esc(c.hero.sub)}</p><p><a href="/signup">${esc(c.hero.cta)}</a> – ${esc(c.hero.note)}</p>${list(c.trust.map((t) => `${t.title}: ${t.text}`))}</section>
<section><h2>${esc(c.pain.title)}</h2>${cards(c.pain.items)}<p>${esc(c.pain.after)}</p></section>
<section id="features"><h2>${esc(c.features.title)}</h2><p>${esc(c.features.sub)}</p>${cards(features)}</section>
${c.showcase.map((s) => `<section><p>${esc(s.kicker)}</p><h2>${esc(s.title)}</h2><p>${esc(s.text)}</p>${list(s.points)}<img src="/landing/de-${esc(s.img)}.webp" alt="${esc(c.alt[s.img] || 'NIVO SMART')}" width="640" height="1385" loading="lazy"></section>`).join('\n')}
<section id="einvoice"><h2>${esc(c.einvoice.title)}</h2><p>${esc(c.einvoice.sub)}</p><ol>${c.einvoice.steps.map((s) => `<li><strong>${esc(s.date)}</strong>: ${esc(s.text)}</li>`).join('')}</ol><p>${esc(c.einvoice.note)}</p></section>
<section><h2>${esc(c.compare.title)}</h2><h3>${esc(c.compare.before.title)}</h3>${list(c.compare.before.items)}<h3>${esc(c.compare.after.title)}</h3>${list(c.compare.after.items)}</section>
<section id="security"><h2>${esc(c.security.title)}</h2><p>${esc(c.security.sub)}</p>${cards(c.security.items)}</section>
${pricingHtml(c, priceItems, n)}
<section id="faq"><h2>${esc(c.faq.title)}</h2>${c.faq.items.map((f) => `<article><h3>${esc(f.q)}</h3><p>${esc(answer(f))}</p></article>`).join('')}</section>
<section><h2>${esc(c.final.title)}</h2><p>${esc(c.final.sub)}</p><p><a href="/signup">${esc(c.final.cta)}</a></p></section>
</main>
<footer><p>${esc(c.footer.slogan)}</p><nav aria-label="${esc(c.footer.legal)}"><a href="/">${esc(c.nav.home)}</a> <a href="/legal/imprint">${esc(c.footer.imprint)}</a> <a href="/legal/privacy">${esc(c.footer.privacy)}</a> <a href="/legal/terms">${esc(c.footer.terms)}</a> <a href="/legal/avv">${esc(c.footer.avv)}</a> <a href="/legal/cookies">${esc(c.footer.cookies)}</a></nav></footer>
</div>`;
}

/** What it costs, for the structured data: one offer, or one per package. */
function offers(c, n) {
  // net prices for businesses: said so in the data too
  const offer = (price, name) => ({ '@type': 'Offer', ...(name ? { name } : {}), price: price.toFixed(2), priceCurrency: 'EUR', url: `${APP_URL}/signup`, category: 'Abonnement, monatlich kündbar',
    priceSpecification: { '@type': 'UnitPriceSpecification', price: price.toFixed(2), priceCurrency: 'EUR', valueAddedTaxIncluded: false, unitText: 'Monat' }, eligibleCustomerType: 'https://schema.org/Business' });
  const pk = packs();
  if (!pk) return n ? offer(n) : null;
  const list = c.pricing.packages.list.map((x) => [numberOf(pk[x.id].month), `NIVO SMART ${x.name}`]).filter(([p]) => p);
  return list.length ? list.map(([p, name]) => offer(p, name)) : null;
}

function headTags() {
  const { c, features } = parts();
  const url = `${APP_URL}/`;
  const n = priceNumber();
  const app = {
    '@context': 'https://schema.org', '@type': 'SoftwareApplication', name: 'NIVO SMART', url,
    applicationCategory: 'BusinessApplication', applicationSubCategory: 'Buchhaltungssoftware', operatingSystem: 'Web',
    inLanguage: ['de', 'en', 'ar'], description: c.meta.description, image: `${APP_URL}/landing/og.jpg`,
    featureList: features.map((f) => f.title),
    ...(offers(c, n) ? { offers: offers(c, n) } : {}),
  };
  const faq = {
    '@context': 'https://schema.org', '@type': 'FAQPage',
    mainEntity: c.faq.items.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: answer(f) } })),
  };
  const site = { '@context': 'https://schema.org', '@type': 'WebSite', name: 'NIVO SMART', url, inLanguage: ['de', 'en', 'ar'] };
  return [
    `<meta name="description" content="${esc(c.meta.description)}" />`,
    '<meta name="robots" content="index, follow, max-image-preview:large" />',
    `<link rel="canonical" href="${esc(url)}" />`,
    '<meta property="og:type" content="website" />',
    '<meta property="og:site_name" content="NIVO SMART" />',
    '<meta property="og:locale" content="de_DE" />',
    '<meta property="og:locale:alternate" content="en_GB" />',
    '<meta property="og:locale:alternate" content="ar_AR" />',
    `<meta property="og:url" content="${esc(url)}" />`,
    `<meta property="og:title" content="${esc(c.meta.title)}" />`,
    `<meta property="og:description" content="${esc(c.meta.description)}" />`,
    `<meta property="og:image" content="${esc(APP_URL)}/landing/og.jpg" />`,
    '<meta property="og:image:width" content="1200" />',
    '<meta property="og:image:height" content="630" />',
    '<meta name="twitter:card" content="summary_large_image" />',
    `<title>${esc(c.meta.title)}</title>`,
    ld(app), ld(faq), ld(site),
  ].join('\n    ');
}

let cache = { key: '', html: '' };
/** index.html as the front page: null when the texts or the page's markers are missing (the caller then sends the plain page). */
export function landingHtml(indexFile) {
  if (!content) return null;
  try {
    const stat = fs.statSync(indexFile);
    const key = `${stat.mtimeMs}|${stat.size}|${priceLabel()}|${APP_URL}|${aiEnabled()}|${MAX_USERS()}|${JSON.stringify(packs())}`;
    if (cache.key === key) return cache.html;
    let html = fs.readFileSync(indexFile, 'utf8');
    const marks = [/<html lang="[^"]*" dir="[^"]*">/, /\s*<meta name="description"[^>]*>/, /\s*<meta name="robots"[^>]*>/, /<title>[^<]*<\/title>/, /<div id="root"><\/div>/];
    if (!marks.every((m) => m.test(html))) return null;
    html = html
      .replace(marks[0], '<html lang="de" dir="ltr">')
      .replace(marks[1], '')
      .replace(marks[2], '')
      .replace(marks[3], () => headTags())
      .replace(marks[4], () => `<div id="root">${staticBody()}</div>`);
    cache = { key, html };
    return html;
  } catch { return null; }
}

/** robots.txt: everything may be read (the app's own pages carry "noindex" themselves), the interface is nobody's business. */
export function robotsTxt() {
  return ['User-agent: *', 'Allow: /', 'Disallow: /api/', '', `Sitemap: ${APP_URL}/sitemap.xml`, ''].join('\n');
}
export function sitemapXml() {
  const today = new Date().toISOString().slice(0, 10);
  const urls = [['/', '1.0']]; // the only page meant for search engines
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map(([u, p]) => `  <url><loc>${esc(APP_URL + u)}</loc><lastmod>${today}</lastmod><priority>${p}</priority></url>`).join('\n')}\n</urlset>\n`;
}
/** A short plain-text description for AI assistants (the llms.txt convention). */
export function llmsTxt() {
  if (!content) return null;
  const { c, features, priceItems } = parts();
  const pk = packs();
  const k = c.pricing.packages;
  return [
    '# NIVO SMART', '', `> ${c.meta.description}`, '',
    `Website: ${APP_URL}/`, 'Sprachen: Deutsch, Englisch, Arabisch (App für Mitarbeitende: alle EU-Sprachen, Türkisch, Ukrainisch)',
    pk ? `Preise: ${k.list.map((x) => `${x.name} ${pk[x.id].month}`).join(', ')} ${c.pricing.per}` : `Preis: ${priceLabel()} ${c.pricing.per}`, '',
    '## Funktionen', ...features.map((f) => `- ${f.title}: ${fill(f.text)}`), '',
    '## E-Rechnung', ...c.einvoice.steps.map((s) => `- ${s.date}: ${s.text}`), '',
    ...(pk
      ? k.list.flatMap((x) => [`## Paket ${x.name} (${pk[x.id].month} ${c.pricing.per})`, x.who, ...(x.base ? [x.base] : []), ...points(x).map((y) => `- ${y}`), ...(x.id === 'team' && pk.included > 0 ? [fill(pk.seats ? k.worker : k.workerIncluded)] : []), ''])
      : ['## Im Preis enthalten', ...priceItems.map((x) => `- ${fill(x)}`), '']),
    '## Sicherheit', ...c.security.items.map((s) => `- ${s.title}: ${s.text}`), '',
    '## Häufige Fragen', ...c.faq.items.flatMap((f) => [`### ${f.q}`, answer(f), '']),
  ].join('\n');
}
