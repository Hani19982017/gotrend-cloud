// E-invoices (EN 16931), the format Germany makes mandatory between businesses step by step until 2028.
//
// Writing: every invoice and cancellation invoice that is issued gets its data as structured XML
// (UN/CEFACT Cross Industry Invoice). The XML is embedded in the PDF — that is ZUGFeRD / Factur-X, profile EN 16931:
// people read the PDF, programs read the XML, one file for both. For public authorities the same XML can be
// downloaded on its own as XRechnung.
// Reading (einvoice-import.js): XML invoices of suppliers (XRechnung, ZUGFeRD, Peppol/UBL) become receipts.
//
// Checked against the official rules: XML schema, the EN 16931 schematron and the German XRechnung schematron
// (test/einvoice.test.js keeps the structure in check; docs/LAUNCH.md says how to run the official validators).
import { computeTotals } from './calc.js';
import { countryOf, currencyOf, countryInfo, namesOf, COUNTRY_CODES, smallRefOf } from './countries.js';
import { i18n } from './pdf/invoice-i18n.js';

export const GUIDELINE_EN16931 = 'urn:cen.eu:en16931:2017';
export const GUIDELINE_XRECHNUNG = 'urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0';
const PROCESS_PEPPOL = 'urn:fdc:peppol.eu:2017:poacc:billing:01:1.0';

// ───────────── Countries: what a person typed ("Deutschland", "Germany", "ألمانيا") → ISO code ─────────────
const ISO_CODES = ('AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW').split(' ');
let nameIndex = null;
function countryIndex() {
  if (nameIndex) return nameIndex;
  nameIndex = new Map();
  for (const lang of ['de', 'en', 'fr', 'ar', 'nl', 'es', 'it', 'pl', 'tr']) {
    let dn;
    try { dn = new Intl.DisplayNames([lang], { type: 'region' }); } catch { continue; }
    for (const code of ISO_CODES) {
      const n = dn.of(code);
      if (n && n !== code && !nameIndex.has(n.toLowerCase())) nameIndex.set(n.toLowerCase(), code);
    }
  }
  // the countries the app knows by more names (every language spoken there)
  for (const code of COUNTRY_CODES) for (const n of namesOf(code)) nameIndex.set(n, code);
  for (const [n, c] of [['uk', 'GB'], ['united kingdom', 'GB'], ['great britain', 'GB'], ['england', 'GB'], ['usa', 'US'], ['u.s.a.', 'US'], ['united states', 'US'],
    ['vereinigte staaten', 'US'], ['holland', 'NL'], ['schweiz', 'CH'], ['türkei', 'TR'], ['türkiye', 'TR'], ['uae', 'AE'], ['vae', 'AE'], ['الإمارات', 'AE'], ['سوريا', 'SY'], ['السعودية', 'SA']]) {
    nameIndex.set(n, c);
  }
  return nameIndex;
}
/** ISO 3166 code of a country as people write it; `fallback` when it is empty or unknown. */
export function countryCode(name, fallback = 'DE') {
  const raw = String(name || '').trim();
  if (!raw) return fallback;
  if (/^[A-Za-z]{2}$/.test(raw) && ISO_CODES.includes(raw.toUpperCase())) return raw.toUpperCase();
  return countryIndex().get(raw.toLowerCase()) || fallback;
}

// ───────────── Units (UN/ECE Recommendation 20) ─────────────
const UNITS = {
  'stk.': 'H87', stk: 'H87', 'stück': 'H87', pcs: 'H87', pc: 'H87', piece: 'H87', 'std.': 'HUR', std: 'HUR', h: 'HUR', hrs: 'HUR', stunde: 'HUR', stunden: 'HUR', hour: 'HUR',
  pauschal: 'LS', flat: 'LS', monat: 'MON', monate: 'MON', month: 'MON', months: 'MON', tag: 'DAY', tage: 'DAY', day: 'DAY', days: 'DAY',
  woche: 'WEE', wochen: 'WEE', week: 'WEE', jahr: 'ANN', jahre: 'ANN', year: 'ANN', min: 'MIN', 'min.': 'MIN', km: 'KMT', m: 'MTR', 'm²': 'MTK', m2: 'MTK', qm: 'MTK',
  'm³': 'MTQ', m3: 'MTQ', kg: 'KGM', g: 'GRM', t: 'TNE', l: 'LTR', liter: 'LTR', ml: 'MLT', 'kwh': 'KWH', paket: 'XPK', karton: 'XCT', set: 'SET', paar: 'PR',
};
/** Code for a unit as written on the invoice; anything unknown is "one" (C62), which every reader accepts. */
export const unitCode = (unit) => UNITS[String(unit || '').trim().toLowerCase()] || 'C62';

// ───────────── Small helpers ─────────────
const esc = (v) => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const clean = (v, max = 500) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const money = (cents) => (Math.round(cents) / 100).toFixed(2);
const d102 = (iso) => String(iso || '').replace(/-/g, '').slice(0, 8);
const num = (n, digits = 4) => String(Number(Number(n).toFixed(digits)));
const el = (name, value, attrs = '') => (value === '' || value === null || value === undefined ? '' : `<${name}${attrs}>${esc(value)}</${name}>`);
const date = (name, iso, ns = 'udt') => (iso ? `<${name}><${ns}:DateTimeString format="102">${d102(iso)}</${ns}:DateTimeString></${name}>` : '');

/** The VAT number of a German company starts with DE; a tax number ("Steuernummer") is anything else. */
const isVatId = (v) => /^[A-Z]{2}[0-9A-Z+*]{2,13}$/.test(String(v || '').replace(/\s/g, '').toUpperCase());

/**
 * How the invoice is taxed, in the words of the standard:
 * S standard rate · E exempt (small business, 0 % lines) · AE reverse charge · O outside the scope (service abroad)
 */
function taxCategories(inv, settings) {
  const mode = inv.tax_mode || settings.tax.mode;
  const treatment = mode === 'standard' ? inv.tax_treatment || 'auto' : 'auto';
  const lang = 'de';
  const t = i18n(lang);
  const home = countryOf(settings);
  if (mode !== 'standard') {
    const ref = smallRefOf(settings);
    return { mode, treatment, of: () => ({ code: 'E', rate: 0 }), reason: { E: countryInfo(home).notRegistered && t.notRegistered ? t.notRegistered : t.small(ref, home) }, reasonCode: {} };
  }
  if (treatment === 'reverse_charge') return { mode, treatment, of: () => ({ code: 'AE', rate: 0 }), reason: { AE: t.reverseCharge(home) }, reasonCode: { AE: 'VATEX-EU-AE' } };
  if (treatment === 'export') return { mode, treatment, of: () => ({ code: 'O', rate: 0 }), reason: { O: t.export(home) }, reasonCode: { O: 'VATEX-EU-O' } };
  return {
    mode, treatment,
    of: (rate) => (Number(rate) > 0 ? { code: 'S', rate: Number(rate) } : { code: 'E', rate: 0 }),
    reason: { E: 'Umsatzsteuerfrei (steuerbefreite Leistung)' },
    reasonCode: {},
  };
}

/**
 * What is missing for a valid e-invoice, in the user's words (Arabic keys, translated by the app).
 * `xrechnung`: the stricter German rules for the stand-alone XML (public authorities).
 */
export function eInvoiceProblems(inv, settings, { xrechnung = false } = {}) {
  const c = settings.company || {};
  const b = inv.client || {};
  const out = [];
  if (!clean(c.name)) out.push('اسم الشركة ناقص (الإعدادات ← بيانات الشركة)');
  if (!clean(c.city) || !clean(c.zip)) out.push('عنوان الشركة ناقص: الرمز البريدي والمدينة (الإعدادات ← بيانات الشركة)');
  if (!clean(c.vatId) && !clean(c.taxNumber)) out.push('الرقم الضريبي للشركة ناقص (الإعدادات ← الضريبة والترقيم)');
  if (!clean(b.company) && !clean(b.contact)) out.push('اسم العميل ناقص');
  const mode = inv.tax_mode || settings.tax.mode;
  const treatment = mode === 'standard' ? inv.tax_treatment || 'auto' : 'auto';
  if (treatment === 'reverse_charge') {
    if (!isVatId(c.vatId)) out.push('فاتورة «Reverse Charge» بدها رقم ضريبة القيمة المضافة تبع شركتك');
    if (!isVatId(b.vat_id)) out.push('فاتورة «Reverse Charge» بدها رقم ضريبة القيمة المضافة تبع العميل');
  }
  if (xrechnung) {
    if (!clean(c.phone)) out.push('رقم تلفون الشركة ناقص (الإعدادات ← بيانات الشركة)');
    if (!clean(c.email)) out.push('إيميل الشركة ناقص (الإعدادات ← بيانات الشركة)');
    if (!clean(b.email)) out.push('إيميل العميل ناقص (صفحة العميل)');
    if (!clean(b.city) || !clean(b.zip)) out.push('عنوان العميل ناقص: الرمز البريدي والمدينة');
    if (settings.company && !clean(c.iban) && inv.kind !== 'storno') out.push('الآيبان ناقص (الإعدادات ← بيانات الشركة)');
  }
  return out;
}

/**
 * The invoice as CII XML.
 * @param {object} inv       invoice row with parsed `items` and `client` (snapshot)
 * @param {object} settings  the company's settings
 * @param {object} [opts]    { profile: 'en16931' | 'xrechnung', related: { number, issue_date } (cancellations) }
 */
export function buildInvoiceXml(inv, settings, opts = {}) {
  const profile = opts.profile === 'xrechnung' ? 'xrechnung' : 'en16931';
  const company = settings.company || {};
  const client = inv.client || {};
  const home = countryOf(settings);
  const currency = currencyOf(settings);
  const tax = taxCategories(inv, settings);
  const isStorno = inv.kind === 'storno';
  // A cancellation invoice is a credit note in the standard: same lines with positive amounts (type 381),
  // pointing to the invoice it cancels.
  const sign = isStorno ? -1 : 1;
  const items = (inv.items || []).map((it) => ({ ...it, price_cents: sign * it.price_cents, total_cents: sign * it.total_cents }));
  const totals = computeTotals(items, tax.mode, tax.treatment);
  const lang = 'de';
  const t = i18n(lang);

  // ── lines ──
  const lines = items.map((it, i) => {
    const cat = tax.of(it.tax_rate);
    const [name, ...rest] = String(it.description || '').split('\n');
    // quantity × price must give the line amount: a line typed with a negative price (a discount) keeps its sign in the quantity
    const negative = it.price_cents < 0;
    const qty = negative ? -Math.abs(it.qty) : it.qty;
    const price = Math.abs(it.price_cents);
    return `<ram:IncludedSupplyChainTradeLineItem>`
      + `<ram:AssociatedDocumentLineDocument><ram:LineID>${i + 1}</ram:LineID></ram:AssociatedDocumentLineDocument>`
      + `<ram:SpecifiedTradeProduct>${el('ram:Name', clean(name, 200) || `Position ${i + 1}`)}${el('ram:Description', clean(rest.join(' '), 1000))}</ram:SpecifiedTradeProduct>`
      + `<ram:SpecifiedLineTradeAgreement><ram:NetPriceProductTradePrice><ram:ChargeAmount>${money(price)}</ram:ChargeAmount></ram:NetPriceProductTradePrice></ram:SpecifiedLineTradeAgreement>`
      + `<ram:SpecifiedLineTradeDelivery><ram:BilledQuantity unitCode="${unitCode(it.unit)}">${num(qty)}</ram:BilledQuantity></ram:SpecifiedLineTradeDelivery>`
      + `<ram:SpecifiedLineTradeSettlement>`
      + `<ram:ApplicableTradeTax><ram:TypeCode>VAT</ram:TypeCode><ram:CategoryCode>${cat.code}</ram:CategoryCode>${cat.code === 'O' ? '' : `<ram:RateApplicablePercent>${num(cat.rate, 2)}</ram:RateApplicablePercent>`}</ram:ApplicableTradeTax>`
      + `<ram:SpecifiedTradeSettlementLineMonetarySummation><ram:LineTotalAmount>${money(it.total_cents)}</ram:LineTotalAmount></ram:SpecifiedTradeSettlementLineMonetarySummation>`
      + `</ram:SpecifiedLineTradeSettlement>`
      + `</ram:IncludedSupplyChainTradeLineItem>`;
  }).join('');

  // ── VAT breakdown: one group per category and rate ──
  const groups = new Map();
  for (const it of items) {
    const cat = tax.of(it.tax_rate);
    const key = `${cat.code}|${cat.rate}`;
    const g = groups.get(key) || { ...cat, base: 0 };
    g.base += it.total_cents;
    groups.set(key, g);
  }
  let taxTotal = 0;
  const breakdown = [...groups.values()].sort((a, b) => b.rate - a.rate).map((g) => {
    const amount = g.code === 'S' ? Math.round((g.base * g.rate) / 100) : 0;
    taxTotal += amount;
    return `<ram:ApplicableTradeTax>`
      + `<ram:CalculatedAmount>${money(amount)}</ram:CalculatedAmount><ram:TypeCode>VAT</ram:TypeCode>`
      + el('ram:ExemptionReason', g.code === 'S' ? '' : clean(tax.reason[g.code], 500))
      + `<ram:BasisAmount>${money(g.base)}</ram:BasisAmount><ram:CategoryCode>${g.code}</ram:CategoryCode>`
      + el('ram:ExemptionReasonCode', tax.reasonCode[g.code] || '')
      // the rate is always named in the breakdown (German rule BR-DE-14); on the lines "outside the scope" has none
      + `<ram:RateApplicablePercent>${num(g.rate, 2)}</ram:RateApplicablePercent>`
      + `</ram:ApplicableTradeTax>`;
  }).join('');
  const net = totals.net_cents;
  const grand = net + taxTotal;

  // ── parties ──
  const sellerCountry = countryCode(company.country, home);
  const vat = String(company.vatId || '').replace(/\s/g, '').toUpperCase();
  const taxNo = clean(company.taxNumber, 60);
  // "outside the scope of VAT": the standard wants no VAT numbers on such an invoice (BR-O-2), the tax number stays
  const noVatIds = [...groups.values()].some((g) => g.code === 'O');
  const sellerContact = clean(company.owner || company.name, 120);
  // The standard wants one identifier a program can recognise the seller by (BR-CO-26): the VAT number, or — for a
  // small business with a tax number only, and on invoices that may not carry VAT numbers — the seller's own number.
  const sellerId = vat && !noVatIds ? '' : taxNo || vat;
  const seller = `<ram:SellerTradeParty>`
    + el('ram:ID', sellerId)
    + el('ram:Name', clean(company.name, 200))
    + (company.owner && company.owner !== company.name ? el('ram:Description', `Inhaber: ${clean(company.owner, 120)}`) : '')
    + (sellerContact || company.phone || company.email
      ? `<ram:DefinedTradeContact>${el('ram:PersonName', sellerContact)}`
        + (company.phone ? `<ram:TelephoneUniversalCommunication>${el('ram:CompleteNumber', clean(company.phone, 60))}</ram:TelephoneUniversalCommunication>` : '')
        + (company.email ? `<ram:EmailURIUniversalCommunication>${el('ram:URIID', clean(company.email, 150))}</ram:EmailURIUniversalCommunication>` : '')
        + `</ram:DefinedTradeContact>` : '')
    + `<ram:PostalTradeAddress>${el('ram:PostcodeCode', clean(company.zip, 20))}${el('ram:LineOne', clean(company.street, 200))}${el('ram:CityName', clean(company.city, 100))}<ram:CountryID>${sellerCountry}</ram:CountryID></ram:PostalTradeAddress>`
    + (company.email ? `<ram:URIUniversalCommunication>${el('ram:URIID', clean(company.email, 150), ' schemeID="EM"')}</ram:URIUniversalCommunication>` : '')
    + (vat && !noVatIds ? `<ram:SpecifiedTaxRegistration>${el('ram:ID', vat, ' schemeID="VA"')}</ram:SpecifiedTaxRegistration>` : '')
    + (taxNo ? `<ram:SpecifiedTaxRegistration>${el('ram:ID', taxNo, ' schemeID="FC"')}</ram:SpecifiedTaxRegistration>` : '')
    + `</ram:SellerTradeParty>`;

  const buyerName = clean(client.company || client.contact, 200);
  const buyerVat = String(client.vat_id || '').replace(/\s/g, '').toUpperCase();
  const buyer = `<ram:BuyerTradeParty>`
    + el('ram:ID', clean(client.customer_no, 40))
    + el('ram:Name', buyerName)
    + (client.contact && client.company && client.contact !== client.company ? `<ram:DefinedTradeContact>${el('ram:PersonName', clean(client.contact, 120))}</ram:DefinedTradeContact>` : '')
    + `<ram:PostalTradeAddress>${el('ram:PostcodeCode', clean(client.zip, 20))}${el('ram:LineOne', clean(client.street, 200))}${el('ram:CityName', clean(client.city, 100))}<ram:CountryID>${countryCode(client.country, home)}</ram:CountryID></ram:PostalTradeAddress>`
    + (client.email ? `<ram:URIUniversalCommunication>${el('ram:URIID', clean(client.email, 150), ' schemeID="EM"')}</ram:URIUniversalCommunication>` : '')
    + (isVatId(buyerVat) && !noVatIds ? `<ram:SpecifiedTaxRegistration>${el('ram:ID', buyerVat, ' schemeID="VA"')}</ram:SpecifiedTaxRegistration>` : '')
    + `</ram:BuyerTradeParty>`;

  // Buyer reference: the routing number of a public authority (Leitweg-ID); XRechnung always wants one,
  // so a customer without it gets the customer number.
  const buyerRef = clean(client.buyer_reference, 100) || (profile === 'xrechnung' ? clean(client.customer_no, 40) || 'n/a' : '');

  // ── delivery, payment ──
  const serviceFrom = inv.service_from || null;
  const serviceTo = inv.service_to || null;
  const period = serviceFrom && serviceTo && serviceFrom !== serviceTo;
  const deliveryDate = period ? null : serviceFrom || serviceTo || inv.issue_date;
  const iban = String(company.iban || '').replace(/\s/g, '').toUpperCase();
  // (a credit note says how the amount comes back: the standard wants payment terms whenever an amount is due)
  const dueText = isStorno ? 'Gutschrift: Der Betrag wird verrechnet oder erstattet.'
    : inv.due_date ? `Zahlbar bis ${inv.due_date.split('-').reverse().join('.')} ohne Abzug.` : 'Zahlbar sofort ohne Abzug.';
  const paymentMeans = `<ram:SpecifiedTradeSettlementPaymentMeans>`
    + `<ram:TypeCode>${iban ? '58' : '1'}</ram:TypeCode>`
    + (iban ? `<ram:PayeePartyCreditorFinancialAccount>${el('ram:IBANID', iban)}${el('ram:AccountName', clean(company.accountHolder || company.name, 70))}</ram:PayeePartyCreditorFinancialAccount>` : '')
    + (iban && company.bic ? `<ram:PayeeSpecifiedCreditorFinancialInstitution>${el('ram:BICID', clean(company.bic, 11).replace(/\s/g, ''))}</ram:PayeeSpecifiedCreditorFinancialInstitution>` : '')
    + `</ram:SpecifiedTradeSettlementPaymentMeans>`;

  // ── notes: what a person would read on the paper and a program should not lose ──
  const notes = [];
  if (inv.title) notes.push(clean(inv.title, 300));
  if (isStorno) notes.push(`${t.stornoRef(opts.related?.number || '', (opts.related?.issue_date || '').split('-').reverse().join('.'))}${inv.cancel_reason ? `. ${t.reason}: ${clean(inv.cancel_reason, 300)}` : ''}`);
  const taxNote = Object.values(tax.reason)[0];
  if (taxNote && [...groups.values()].some((g) => g.code !== 'S') && (tax.mode !== 'standard' || tax.treatment !== 'auto')) notes.push(clean(taxNote, 500));
  const notesXml = notes.filter(Boolean).map((n) => `<ram:IncludedNote>${el('ram:Content', n)}</ram:IncludedNote>`).join('');

  const related = isStorno && opts.related?.number
    ? `<ram:InvoiceReferencedDocument>${el('ram:IssuerAssignedID', opts.related.number)}${date('ram:FormattedIssueDateTime', opts.related.issue_date, 'qdt')}</ram:InvoiceReferencedDocument>` : '';

  return `<?xml version="1.0" encoding="UTF-8"?>\n`
    + `<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" xmlns:qdt="urn:un:unece:uncefact:data:standard:QualifiedDataType:100" xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100" xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">`
    + `<rsm:ExchangedDocumentContext>`
    + (profile === 'xrechnung' ? `<ram:BusinessProcessSpecifiedDocumentContextParameter><ram:ID>${PROCESS_PEPPOL}</ram:ID></ram:BusinessProcessSpecifiedDocumentContextParameter>` : '')
    + `<ram:GuidelineSpecifiedDocumentContextParameter><ram:ID>${profile === 'xrechnung' ? GUIDELINE_XRECHNUNG : GUIDELINE_EN16931}</ram:ID></ram:GuidelineSpecifiedDocumentContextParameter>`
    + `</rsm:ExchangedDocumentContext>`
    + `<rsm:ExchangedDocument>${el('ram:ID', inv.number)}<ram:TypeCode>${isStorno ? '381' : '380'}</ram:TypeCode>${date('ram:IssueDateTime', inv.issue_date)}${notesXml}</rsm:ExchangedDocument>`
    + `<rsm:SupplyChainTradeTransaction>`
    + lines
    + `<ram:ApplicableHeaderTradeAgreement>${el('ram:BuyerReference', buyerRef)}${seller}${buyer}</ram:ApplicableHeaderTradeAgreement>`
    + `<ram:ApplicableHeaderTradeDelivery>${deliveryDate ? `<ram:ActualDeliverySupplyChainEvent>${date('ram:OccurrenceDateTime', deliveryDate)}</ram:ActualDeliverySupplyChainEvent>` : ''}</ram:ApplicableHeaderTradeDelivery>`
    + `<ram:ApplicableHeaderTradeSettlement>`
    + el('ram:PaymentReference', inv.number)
    + `<ram:InvoiceCurrencyCode>${currency}</ram:InvoiceCurrencyCode>`
    + paymentMeans
    + breakdown
    + (period ? `<ram:BillingSpecifiedPeriod>${date('ram:StartDateTime', serviceFrom)}${date('ram:EndDateTime', serviceTo)}</ram:BillingSpecifiedPeriod>` : '')
    + `<ram:SpecifiedTradePaymentTerms>${el('ram:Description', dueText)}${isStorno ? '' : date('ram:DueDateDateTime', inv.due_date)}</ram:SpecifiedTradePaymentTerms>`
    + `<ram:SpecifiedTradeSettlementHeaderMonetarySummation>`
    + `<ram:LineTotalAmount>${money(net)}</ram:LineTotalAmount>`
    + `<ram:TaxBasisTotalAmount>${money(net)}</ram:TaxBasisTotalAmount>`
    + `<ram:TaxTotalAmount currencyID="${currency}">${money(taxTotal)}</ram:TaxTotalAmount>`
    + `<ram:GrandTotalAmount>${money(grand)}</ram:GrandTotalAmount>`
    + `<ram:DuePayableAmount>${money(grand)}</ram:DuePayableAmount>`
    + `</ram:SpecifiedTradeSettlementHeaderMonetarySummation>`
    + related
    + `</ram:ApplicableHeaderTradeSettlement>`
    + `</rsm:SupplyChainTradeTransaction>`
    + `</rsm:CrossIndustryInvoice>\n`;
}

/** The same data as XRechnung (the German profile): only the name of the rule set and the buyer reference differ. */
export function toXRechnung(xml, { buyerReference = 'n/a' } = {}) {
  let out = String(xml);
  if (out.includes(GUIDELINE_XRECHNUNG)) return out;
  out = out.replace(`<ram:GuidelineSpecifiedDocumentContextParameter><ram:ID>${GUIDELINE_EN16931}</ram:ID>`,
    `<ram:BusinessProcessSpecifiedDocumentContextParameter><ram:ID>${PROCESS_PEPPOL}</ram:ID></ram:BusinessProcessSpecifiedDocumentContextParameter><ram:GuidelineSpecifiedDocumentContextParameter><ram:ID>${GUIDELINE_XRECHNUNG}</ram:ID>`);
  if (!out.includes('<ram:BuyerReference>')) {
    out = out.replace('<ram:ApplicableHeaderTradeAgreement>', `<ram:ApplicableHeaderTradeAgreement><ram:BuyerReference>${esc(buyerReference)}</ram:BuyerReference>`);
  }
  return out;
}

/** XMP block that tells PDF readers "this PDF carries a Factur-X / ZUGFeRD invoice" (profile EN 16931). */
export const FACTURX_XMP = `
        <rdf:Description rdf:about="" xmlns:pdfaExtension="http://www.aiim.org/pdfa/ns/extension/" xmlns:pdfaSchema="http://www.aiim.org/pdfa/ns/schema#" xmlns:pdfaProperty="http://www.aiim.org/pdfa/ns/property#">
            <pdfaExtension:schemas>
                <rdf:Bag>
                    <rdf:li rdf:parseType="Resource">
                        <pdfaSchema:schema>Factur-X PDFA Extension Schema</pdfaSchema:schema>
                        <pdfaSchema:namespaceURI>urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#</pdfaSchema:namespaceURI>
                        <pdfaSchema:prefix>fx</pdfaSchema:prefix>
                        <pdfaSchema:property>
                            <rdf:Seq>
                                <rdf:li rdf:parseType="Resource">
                                    <pdfaProperty:name>DocumentFileName</pdfaProperty:name>
                                    <pdfaProperty:valueType>Text</pdfaProperty:valueType>
                                    <pdfaProperty:category>external</pdfaProperty:category>
                                    <pdfaProperty:description>The name of the embedded XML document</pdfaProperty:description>
                                </rdf:li>
                                <rdf:li rdf:parseType="Resource">
                                    <pdfaProperty:name>DocumentType</pdfaProperty:name>
                                    <pdfaProperty:valueType>Text</pdfaProperty:valueType>
                                    <pdfaProperty:category>external</pdfaProperty:category>
                                    <pdfaProperty:description>The type of the hybrid document in capital letters, e.g. INVOICE or ORDER</pdfaProperty:description>
                                </rdf:li>
                                <rdf:li rdf:parseType="Resource">
                                    <pdfaProperty:name>Version</pdfaProperty:name>
                                    <pdfaProperty:valueType>Text</pdfaProperty:valueType>
                                    <pdfaProperty:category>external</pdfaProperty:category>
                                    <pdfaProperty:description>The actual version of the standard applying to the embedded XML document</pdfaProperty:description>
                                </rdf:li>
                                <rdf:li rdf:parseType="Resource">
                                    <pdfaProperty:name>ConformanceLevel</pdfaProperty:name>
                                    <pdfaProperty:valueType>Text</pdfaProperty:valueType>
                                    <pdfaProperty:category>external</pdfaProperty:category>
                                    <pdfaProperty:description>The conformance level of the embedded XML document</pdfaProperty:description>
                                </rdf:li>
                            </rdf:Seq>
                        </pdfaSchema:property>
                    </rdf:li>
                </rdf:Bag>
            </pdfaExtension:schemas>
        </rdf:Description>
        <rdf:Description rdf:about="" xmlns:fx="urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#">
            <fx:DocumentType>INVOICE</fx:DocumentType>
            <fx:DocumentFileName>factur-x.xml</fx:DocumentFileName>
            <fx:Version>1.0</fx:Version>
            <fx:ConformanceLevel>EN 16931</fx:ConformanceLevel>
        </rdf:Description>
        `;
