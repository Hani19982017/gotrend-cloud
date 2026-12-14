// Words for the documents that came after invoices and quotes: order confirmations, delivery notes and payment
// reminders. Titles and labels exist in all 24 invoice languages; the longer standard texts in German and English
// (every other language starts from the English one, and the company can write its own in the settings).

// [order title, delivery title, order no., delivery no., order date, delivery date, received note, signature]
const W = {
  de: ['Auftragsbestätigung', 'Lieferschein', 'Auftragsnr.', 'Lieferscheinnr.', 'Datum', 'Lieferdatum', 'Ware vollständig und in einwandfreiem Zustand erhalten.', 'Datum, Unterschrift'],
  en: ['Order Confirmation', 'Delivery Note', 'Order no.', 'Delivery note no.', 'Order date', 'Delivery date', 'Goods received complete and in good condition.', 'Date, signature'],
  fr: ['Confirmation de commande', 'Bon de livraison', 'N° de commande', 'N° de bon de livraison', 'Date de commande', 'Date de livraison', 'Marchandise reçue complète et en bon état.', 'Date, signature'],
  nl: ['Orderbevestiging', 'Pakbon', 'Ordernr.', 'Pakbonnr.', 'Orderdatum', 'Leverdatum', 'Goederen volledig en in goede staat ontvangen.', 'Datum, handtekening'],
  it: ["Conferma d'ordine", 'Documento di trasporto', 'N. ordine', 'N. DDT', 'Data ordine', 'Data di consegna', 'Merce ricevuta completa e in buono stato.', 'Data, firma'],
  es: ['Confirmación de pedido', 'Albarán', 'N.º de pedido', 'N.º de albarán', 'Fecha del pedido', 'Fecha de entrega', 'Mercancía recibida completa y en buen estado.', 'Fecha, firma'],
  pt: ['Confirmação de encomenda', 'Guia de remessa', 'N.º da encomenda', 'N.º da guia', 'Data da encomenda', 'Data de entrega', 'Mercadoria recebida completa e em bom estado.', 'Data, assinatura'],
  da: ['Ordrebekræftelse', 'Følgeseddel', 'Ordrenr.', 'Følgeseddelnr.', 'Ordredato', 'Leveringsdato', 'Varerne modtaget komplette og i god stand.', 'Dato, underskrift'],
  sv: ['Orderbekräftelse', 'Följesedel', 'Ordernr', 'Följesedelnr', 'Orderdatum', 'Leveransdatum', 'Varorna mottagna kompletta och i gott skick.', 'Datum, underskrift'],
  fi: ['Tilausvahvistus', 'Lähetyslista', 'Tilausnro', 'Lähetyslistan nro', 'Tilauspäivä', 'Toimituspäivä', 'Tavarat vastaanotettu täydellisinä ja hyväkuntoisina.', 'Päiväys, allekirjoitus'],
  et: ['Tellimuse kinnitus', 'Saateleht', 'Tellimuse nr', 'Saatelehe nr', 'Tellimuse kuupäev', 'Tarnekuupäev', 'Kaup on vastu võetud täielikult ja heas korras.', 'Kuupäev, allkiri'],
  lv: ['Pasūtījuma apstiprinājums', 'Pavadzīme', 'Pasūtījuma Nr.', 'Pavadzīmes Nr.', 'Pasūtījuma datums', 'Piegādes datums', 'Prece saņemta pilnā apjomā un labā stāvoklī.', 'Datums, paraksts'],
  lt: ['Užsakymo patvirtinimas', 'Važtaraštis', 'Užsakymo Nr.', 'Važtaraščio Nr.', 'Užsakymo data', 'Pristatymo data', 'Prekės gautos visos ir geros būklės.', 'Data, parašas'],
  pl: ['Potwierdzenie zamówienia', 'Dowód dostawy', 'Nr zamówienia', 'Nr dowodu dostawy', 'Data zamówienia', 'Data dostawy', 'Towar odebrano w komplecie i w dobrym stanie.', 'Data, podpis'],
  cs: ['Potvrzení objednávky', 'Dodací list', 'Č. objednávky', 'Č. dodacího listu', 'Datum objednávky', 'Datum dodání', 'Zboží převzato kompletní a v pořádku.', 'Datum, podpis'],
  sk: ['Potvrdenie objednávky', 'Dodací list', 'Č. objednávky', 'Č. dodacieho listu', 'Dátum objednávky', 'Dátum dodania', 'Tovar prevzatý kompletný a v poriadku.', 'Dátum, podpis'],
  sl: ['Potrditev naročila', 'Dobavnica', 'Št. naročila', 'Št. dobavnice', 'Datum naročila', 'Datum dobave', 'Blago prejeto v celoti in v brezhibnem stanju.', 'Datum, podpis'],
  hr: ['Potvrda narudžbe', 'Otpremnica', 'Br. narudžbe', 'Br. otpremnice', 'Datum narudžbe', 'Datum isporuke', 'Roba primljena u cijelosti i u ispravnom stanju.', 'Datum, potpis'],
  hu: ['Rendelés-visszaigazolás', 'Szállítólevél', 'Rendelésszám', 'Szállítólevél száma', 'Rendelés dátuma', 'Szállítás dátuma', 'Az árut hiánytalanul és kifogástalan állapotban átvettem.', 'Dátum, aláírás'],
  ro: ['Confirmare comandă', 'Aviz de însoțire', 'Nr. comandă', 'Nr. aviz', 'Data comenzii', 'Data livrării', 'Marfa a fost primită completă și în stare bună.', 'Data, semnătura'],
  bg: ['Потвърждение на поръчка', 'Стокова разписка', '№ на поръчка', '№ на стокова разписка', 'Дата на поръчка', 'Дата на доставка', 'Стоката е получена в пълен обем и в добро състояние.', 'Дата, подпис'],
  el: ['Επιβεβαίωση παραγγελίας', 'Δελτίο αποστολής', 'Αρ. παραγγελίας', 'Αρ. δελτίου αποστολής', 'Ημερομηνία παραγγελίας', 'Ημερομηνία παράδοσης', 'Τα εμπορεύματα παραλήφθηκαν πλήρη και σε καλή κατάσταση.', 'Ημερομηνία, υπογραφή'],
  mt: ["Konferma tal-ordni", 'Nota tal-kunsinna', "Nru tal-ordni", 'Nru tan-nota tal-kunsinna', "Data tal-ordni", 'Data tal-kunsinna', "Il-merkanzija waslet kompluta u f'kundizzjoni tajba.", 'Data, firma'],
  ga: ['Deimhniú ordaithe', 'Nóta seachadta', 'Uimh. ordaithe', 'Uimh. nóta seachadta', 'Dáta an ordaithe', 'Dáta seachadta', 'Fuarthas na hearraí iomlán agus i riocht maith.', 'Dáta, síniú'],
};

/** The words of order confirmations and delivery notes, merged into an invoice language's word list. */
export function withDocWords(t, lang) {
  const w = W[lang] || W.en;
  return {
    ...t,
    order: w[0],
    delivery: w[1],
    number: { ...t.number, order: w[2], delivery: w[3] },
    // the delivery note's own date is the plain "date" of the language (the delivery date has its own line)
    date: { ...t.date, order: w[4], delivery: t.date.storno },
    deliveryDate: w[5],
    received: w[6],
    signature: w[7],
  };
}

// Standard texts above and below the items, and the e-mail that carries the PDF (German, English).
export const DOC_TEXTS = {
  de: {
    orderIntro: 'Vielen Dank für Ihren Auftrag. Hiermit bestätigen wir Ihnen folgende Leistungen:',
    orderOutro: 'Bei Fragen zu Ihrem Auftrag sind wir gerne für Sie da.',
    deliveryIntro: 'Wir liefern Ihnen folgende Waren und Leistungen:',
    deliveryOutro: '',
    orderSubject: 'Auftragsbestätigung {number} – {company}',
    orderBody: '{greeting}\n\nvielen Dank für Ihren Auftrag. Anbei erhalten Sie unsere Auftragsbestätigung {number} über {total}.\n\nMit freundlichen Grüßen\n{sender}',
    deliverySubject: 'Lieferschein {number} – {company}',
    deliveryBody: '{greeting}\n\nanbei erhalten Sie den Lieferschein {number} zu Ihrer Lieferung.\n\nMit freundlichen Grüßen\n{sender}',
  },
  en: {
    orderIntro: 'Thank you for your order. We hereby confirm the following:',
    orderOutro: 'If you have any questions about your order, we are happy to help.',
    deliveryIntro: 'We are delivering the following goods and services:',
    deliveryOutro: '',
    orderSubject: 'Order confirmation {number} – {company}',
    orderBody: '{greeting}\n\nthank you for your order. Please find attached our order confirmation {number} for {total}.\n\nKind regards\n{sender}',
    deliverySubject: 'Delivery note {number} – {company}',
    deliveryBody: '{greeting}\n\nplease find attached the delivery note {number} for your delivery.\n\nKind regards\n{sender}',
  },
};
export const docText = (lang, key) => (DOC_TEXTS[lang] || DOC_TEXTS.en)[key] ?? DOC_TEXTS.en[key];

// ───────────── Payment reminders (German for German letters, English for every other language) ─────────────
// Placeholders: {number} {date} {due} {total} {open} {deadline}
export const DUNNING = {
  de: {
    title: { 1: 'Zahlungserinnerung', 2: '1. Mahnung', 3: '2. Mahnung' },
    intro: {
      1: 'sicher ist es Ihrer Aufmerksamkeit entgangen: Unsere Rechnung {number} vom {date} über {total} war am {due} fällig. Bis heute konnten wir leider keinen Zahlungseingang feststellen.',
      2: 'trotz unserer Zahlungserinnerung ist der Betrag unserer Rechnung {number} vom {date} über {total} weiterhin offen. Die Rechnung war am {due} fällig.',
      3: 'leider haben Sie auf unsere bisherigen Schreiben nicht reagiert. Unsere Rechnung {number} vom {date} über {total} ist seit dem {due} fällig; Sie befinden sich damit in Zahlungsverzug.',
    },
    outro: {
      1: 'Bitte überweisen Sie den offenen Betrag von {open} bis zum {deadline}. Sollten Sie die Zahlung bereits veranlasst haben, betrachten Sie dieses Schreiben bitte als gegenstandslos.',
      2: 'Bitte überweisen Sie den offenen Betrag von {open} bis zum {deadline}. Sollten Sie die Zahlung bereits veranlasst haben, betrachten Sie dieses Schreiben bitte als gegenstandslos.',
      3: 'Bitte überweisen Sie den Gesamtbetrag von {open} bis spätestens {deadline}. Andernfalls behalten wir uns weitere Schritte vor.',
    },
    invoice: 'Rechnung', invoiceDate: 'Rechnungsdatum', due: 'Fällig seit', deadline: 'Zahlbar bis', letterDate: 'Datum',
    claim: (n, d) => `Rechnung ${n} vom ${d}`,
    fee: 'Mahngebühr',
    flat: 'Verzugspauschale (§ 288 Abs. 5 BGB)',
    interest: (rate, days) => `Verzugszinsen ${rate} p. a. für ${days} Tage`,
    open: 'Offener Betrag',
    subject: (title, n) => `${title} zur Rechnung ${n}`,
    body: '{greeting}\n\nanbei erhalten Sie unser Schreiben zur Rechnung {number}. Der offene Betrag von {open} ist bis zum {deadline} zu zahlen.\n\nSollten Sie die Zahlung bereits veranlasst haben, betrachten Sie diese Nachricht bitte als gegenstandslos.\n\nMit freundlichen Grüßen\n{sender}',
  },
  en: {
    title: { 1: 'Payment reminder', 2: 'First reminder', 3: 'Second reminder' },
    intro: {
      1: 'This may have escaped your attention: our invoice {number} dated {date} for {total} was due on {due}. We have not yet received your payment.',
      2: 'Despite our payment reminder, the amount of our invoice {number} dated {date} for {total} is still outstanding. The invoice was due on {due}.',
      3: 'Unfortunately you have not responded to our previous letters. Our invoice {number} dated {date} for {total} has been due since {due}; payment is overdue.',
    },
    outro: {
      1: 'Please transfer the outstanding amount of {open} by {deadline}. If you have already paid, please disregard this letter.',
      2: 'Please transfer the outstanding amount of {open} by {deadline}. If you have already paid, please disregard this letter.',
      3: 'Please transfer the total amount of {open} by {deadline} at the latest. Otherwise we reserve the right to take further steps.',
    },
    invoice: 'Invoice', invoiceDate: 'Invoice date', due: 'Due since', deadline: 'Payable by', letterDate: 'Date',
    claim: (n, d) => `Invoice ${n} dated ${d}`,
    fee: 'Reminder fee',
    flat: 'Late payment flat fee (EU Directive 2011/7/EU)',
    interest: (rate, days) => `Default interest ${rate} p.a. for ${days} days`,
    open: 'Amount outstanding',
    subject: (title, n) => `${title}: invoice ${n}`,
    body: '{greeting}\n\nplease find attached our letter regarding invoice {number}. The outstanding amount of {open} is payable by {deadline}.\n\nIf you have already paid, please disregard this message.\n\nKind regards\n{sender}',
  },
};
export const dunningLang = (lang) => (lang === 'de' ? 'de' : 'en');
