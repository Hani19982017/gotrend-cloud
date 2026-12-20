// Messages of the server that carry a value (a date, a number, a file type): recognised by their Arabic wording and
// rebuilt in the screen's language with the value put back in. The German text stands here next to each pattern;
// every other language lists its texts in the same order (locales/<lang>.json → "p").
export const PATTERNS: [RegExp, string][] = [
  [/^الكشف فيه أكتر من (\d+) حركة\. نزّلو على فترات أقصر$/, 'Der Auszug hat mehr als $1 Umsätze. Bitte in kürzeren Zeiträumen herunterladen'],
  [/^نوع الملف مو مدعوم: (.+)\. المسموح: صور أو PDF$/, 'Dateityp nicht unterstützt: $1. Erlaubt sind Bilder oder PDF'],
  [/^ما فيك ترجع الترقيم لورا\. أصغر رقم مسموح: (.+)$/, 'Der Nummernkreis kann nicht zurückgesetzt werden. Kleinste erlaubte Nummer: $1'],
  [/^تاريخ غير صحيح: (.+)$/, 'Ungültiges Datum: $1'],
  [/^نوع الملف مو مدعوم: (.+)\. المسموح: صور، PDF، أو ملفات الكاسة \(CSV، Excel، ZIP، XML، TXT\)$/, 'Dateityp nicht unterstützt: $1. Erlaubt sind Bilder, PDF oder Kassendateien (CSV, Excel, ZIP, XML, TXT)'],
  [/^رقم ضريبة القيمة المضافة مو صحيح \(مثلاً (.+)\)$/, 'Die USt-IdNr. ist ungültig (z. B. $1)'],
  [/^عنوان الإيميل مو صحيح: (.+)$/, 'Ungültige E-Mail-Adresse: $1'],
  [/^الصندوق مقفل لحد (.+)\. سجّل الحركة بتاريخ بعدو$/, 'Die Kasse ist bis $1 abgeschlossen. Bitte mit einem späteren Datum erfassen'],
  [/^الكاش المعدود مختلف عن الدفتر بـ (.+)\. سجّل الفرق كحركة \(دخل أو صرف\) وبعدين اقفل$/, 'Das gezählte Bargeld weicht um $1 vom Kassenbuch ab. Differenz als Buchung (Einnahme oder Ausgabe) erfassen und dann abschließen'],
  [/^عندك (\d+) عامل مفعّل دخولهم\. وقّف دخول (\d+) منهم أول، أو زيد عدد العمال$/, 'Bei $1 Mitarbeitern ist der App-Zugang aktiv. Bitte zuerst bei $2 den Zugang entfernen oder mehr Mitarbeiter buchen'],
  [/^باقتك فيها (\d+) مستندات بالشهر للذكاء الاصطناعي، وخلصوا لهالشهر\. بباقة الأعمال ما في عدد محدد$/, 'Ihr Paket enthält $1 KI-Dokumente im Monat, und sie sind für diesen Monat aufgebraucht. Im Paket Business gibt es keine feste Zahl'],
  [/^عندك (\d+) مستخدمين بالمكتب، وهالباقة فيها (\d+) مع صاحب الحساب\. احذف (\d+) منهم أول من «الفريق»، أو اختار باقة أكبر$/, 'Sie haben $1 Büro-Nutzer, dieses Paket enthält $2 einschließlich Kontoinhaber. Bitte zuerst $3 davon unter „Team“ entfernen oder ein größeres Paket wählen'],
];
