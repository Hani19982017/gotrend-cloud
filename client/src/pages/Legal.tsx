// Impressum, Datenschutzerklärung and AGB — DRAFTS. They must be checked by a lawyer before launch.
// The operator's details come from the server (LEGAL_* environment variables), so nothing here has to be edited
// for the company data. The German text is the binding one.
import React from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Home } from 'lucide-react';
import { api } from '../lib/api';
import type { AuthState, Operator } from '../lib/types';
import { tr } from '../lib/i18n';
import { isNative } from '../lib/native';
import { Loading } from '../components/ui';

type Section = { h?: string; p: string[] };

const fill = (o: Operator) => ({
  name: o.name || '[Firmenname]',
  address: o.address || '[Straße, PLZ Ort]',
  email: o.email || '[E-Mail]',
  phone: o.phone || '[Telefon]',
  rep: o.representative || '[Vertretungsberechtigte Person]',
  register: o.register || '',
  vat: o.vatId || '',
});

function imprint(o: Operator, app: string): Section[] {
  const f = fill(o);
  return [
    { h: 'Angaben gemäß § 5 DDG', p: [f.name, f.address, `Vertreten durch: ${f.rep}`] },
    { h: 'Kontakt', p: [`E-Mail: ${f.email}`, `Telefon: ${f.phone}`] },
    ...(f.register ? [{ h: 'Registereintrag', p: [f.register] }] : []),
    ...(f.vat ? [{ h: 'Umsatzsteuer-ID', p: [`Umsatzsteuer-Identifikationsnummer gemäß § 27a UStG: ${f.vat}`] }] : []),
    { h: 'Verantwortlich für den Inhalt nach § 18 Abs. 2 MStV', p: [`${f.rep}, ${f.address}`] },
    { h: 'Hinweis', p: [`${app} ist eine Software für Unternehmen. Sie ersetzt keine Steuer- oder Rechtsberatung.`] },
  ];
}

function privacy(o: Operator, app: string): Section[] {
  const f = fill(o);
  return [
    { h: '1. Verantwortlicher', p: [`${f.name}, ${f.address}, E-Mail: ${f.email}. Für die Buchhaltungsdaten, die unsere Kunden in ${app} speichern (z. B. Daten ihrer eigenen Kunden), sind die Kunden selbst verantwortlich; wir verarbeiten diese Daten als Auftragsverarbeiter nach Art. 28 DSGVO auf Grundlage eines Auftragsverarbeitungsvertrags.`] },
    { h: '2. Welche Daten wir verarbeiten', p: [
      'Kontodaten: Name, E-Mail-Adresse, Firmenname, Passwort (nur als Hash gespeichert).',
      'Inhalte: Belege, Rechnungen, Angebote, Kundendaten, Verträge, Briefe und andere Dokumente, die Sie hochladen, sowie Erinnerungen.',
      'Zahlungsdaten: Die Zahlung des Abonnements wickelt Stripe ab; wir speichern keine Karten- oder Kontonummern, nur den Status des Abonnements.',
      'Technische Daten: IP-Adresse und Zeitpunkt von Anfragen in Server-Protokollen, Geräte-Kennung für Push-Benachrichtigungen, falls Sie diese aktivieren.',
    ] },
    { h: '3. Zwecke und Rechtsgrundlagen', p: [
      'Bereitstellung der Software und des Kundenkontos (Art. 6 Abs. 1 lit. b DSGVO).',
      'Abrechnung und Erfüllung gesetzlicher Aufbewahrungspflichten (Art. 6 Abs. 1 lit. b und c DSGVO).',
      'Sicherheit, Missbrauchsabwehr und Fehlerbehebung (Art. 6 Abs. 1 lit. f DSGVO).',
    ] },
    { h: '4. Empfänger und Dienstleister', p: [
      'Hosting: Render Services, Inc. (Rechenzentrum Frankfurt am Main). Übermittlungen in die USA auf Grundlage des EU-U.S. Data Privacy Framework bzw. von Standardvertragsklauseln.',
      'Zahlungen: Stripe Payments Europe, Ltd., Irland.',
      'KI-Funktionen: Wenn Sie ein Dokument von der KI lesen, übersetzen oder erklären lassen, wird dieses Dokument für die einzelne Anfrage an Anthropic, PBC (USA) übermittelt. Anthropic verwendet diese Daten nach seinen kommerziellen Bedingungen nicht zum Training seiner Modelle. Grundlage: Standardvertragsklauseln / Data Privacy Framework. Die KI-Funktionen sind freiwillig.',
      'E-Mail-Versand (Benachrichtigungen, Passwort-Links): [E-Mail-Dienstleister eintragen].',
      'Push-Benachrichtigungen: über die Push-Dienste Ihres Browsers bzw. Betriebssystems (z. B. Google, Apple, Mozilla). Es werden nur Titel und Text der Erinnerung übertragen.',
    ] },
    { h: '5. Speicherdauer', p: [
      'Ihre Daten bleiben gespeichert, solange Ihr Konto besteht.',
      'Konten ohne aktives Abonnement, die 3 Monate nicht genutzt wurden, werden archiviert (nicht mehr online abrufbar) und können auf Wunsch wiederhergestellt werden. [Löschfrist für archivierte Konten festlegen, z. B. 12 Monate.]',
      'Wenn Sie Ihr Konto löschen, werden alle Inhalte sofort und endgültig gelöscht; Sicherungskopien werden innerhalb von 14 Tagen überschrieben. Bitte laden Sie vorher eine vollständige Sicherung herunter — gesetzliche Aufbewahrungspflichten für Ihre Buchhaltung (z. B. nach § 147 AO) liegen bei Ihnen.',
    ] },
    { h: '6. Cookies', p: ['Wir verwenden nur ein technisch notwendiges Cookie für die Anmeldung. Es gibt kein Tracking und keine Werbung.'] },
    { h: '7. Ihre Rechte', p: [
      'Sie haben das Recht auf Auskunft, Berichtigung, Löschung, Einschränkung der Verarbeitung, Datenübertragbarkeit (vollständiger Export unter Einstellungen → Datensicherung) und Widerspruch.',
      'Sie können sich bei einer Datenschutz-Aufsichtsbehörde beschweren, z. B. bei der Behörde Ihres Bundeslandes.',
    ] },
    { h: '8. Kontakt', p: [`Fragen zum Datenschutz: ${f.email}`] },
  ];
}

function terms(o: Operator, app: string, price: string): Section[] {
  const f = fill(o);
  return [
    { h: '§ 1 Geltungsbereich', p: [`Diese Bedingungen gelten für die Nutzung von ${app} („Software“), angeboten von ${f.name}, ${f.address} („Anbieter“). Das Angebot richtet sich ausschließlich an Unternehmer im Sinne von § 14 BGB (Unternehmen, Selbständige, Freiberufler), nicht an Verbraucher.`] },
    { h: '§ 2 Vertragsschluss und Testphase', p: [
      'Mit der Registrierung kommt ein Nutzungsvertrag zustande. Die ersten 14 Tage sind kostenlos und ohne Angabe einer Zahlungsart.',
      'Die Testphase endet automatisch. Es entstehen keine Kosten, wenn Sie danach kein Abonnement abschließen; der Zugang wird dann gesperrt, Ihre Daten bleiben erhalten und können jederzeit exportiert werden.',
    ] },
    { h: '§ 3 Preise und Zahlung', p: [
      `Das Abonnement kostet ${price} pro Monat [zzgl. / inkl. gesetzlicher Umsatzsteuer — festlegen]. Es gibt nur ein monatliches Abonnement.`,
      'Die Zahlung erfolgt im Voraus für jeden Monat über Stripe (Karte, SEPA-Lastschrift oder andere angebotene Zahlungsarten). Wird das Abonnement während der Testphase abgeschlossen, erfolgt die erste Abbuchung am Ende der Testphase.',
      'Rechnungen werden elektronisch bereitgestellt.',
    ] },
    { h: '§ 4 Laufzeit und Kündigung', p: [
      'Das Abonnement verlängert sich jeweils um einen Monat und kann jederzeit zum Ende des laufenden Abrechnungsmonats gekündigt werden (unter „Abonnement verwalten“).',
      'Das Recht zur außerordentlichen Kündigung bleibt unberührt.',
    ] },
    { h: '§ 5 Leistungen', p: [
      'Der Anbieter stellt die Software über das Internet sowie über Apps für iOS und Android bereit. Angestrebt wird eine Verfügbarkeit von 99 % im Monatsmittel; Wartungsfenster werden nach Möglichkeit angekündigt.',
      'KI-Funktionen (Lesen, Übersetzen und Erklären von Dokumenten) liefern automatisch erzeugte Ergebnisse, die fehlerhaft sein können. Fristen und Beträge sind vor einer Entscheidung am Originaldokument zu prüfen. Die Nutzung der KI ist pro Monat begrenzt.',
      'Die Software ersetzt keine Steuerberatung und keine Rechtsberatung. Für die Ordnungsmäßigkeit der Buchführung (GoBD) und die Einhaltung von Aufbewahrungsfristen ist der Kunde verantwortlich.',
    ] },
    { h: '§ 6 Pflichten des Kunden', p: [
      'Der Kunde hält seine Zugangsdaten geheim und lädt nur Inhalte hoch, zu deren Verarbeitung er berechtigt ist.',
      'Der Kunde sichert seine Daten regelmäßig über die Exportfunktion.',
    ] },
    { h: '§ 7 Daten und Datenschutz', p: [
      'Für personenbezogene Daten, die der Kunde in der Software verarbeitet, gilt der Vertrag zur Auftragsverarbeitung nach Art. 28 DSGVO (abrufbar unter „AVV“), den der Kunde bei der Registrierung annimmt.',
      'Konten ohne aktives Abonnement, die 3 Monate nicht genutzt wurden, werden archiviert und auf Anfrage wiederhergestellt.',
    ] },
    { h: '§ 8 Haftung', p: [
      'Der Anbieter haftet unbeschränkt bei Vorsatz und grober Fahrlässigkeit sowie bei Verletzung von Leben, Körper oder Gesundheit. Bei leicht fahrlässiger Verletzung wesentlicher Vertragspflichten ist die Haftung auf den vertragstypischen, vorhersehbaren Schaden begrenzt, höchstens auf die in den letzten 12 Monaten gezahlten Entgelte. Im Übrigen ist die Haftung ausgeschlossen.',
    ] },
    { h: '§ 9 Änderungen', p: ['Änderungen dieser Bedingungen werden mindestens 30 Tage vorher per E-Mail angekündigt. Widerspricht der Kunde nicht, gelten sie als angenommen; im Fall des Widerspruchs kann jede Partei zum Wirksamwerden kündigen.'] },
    { h: '§ 10 Schlussbestimmungen', p: ['Es gilt deutsches Recht. Gerichtsstand ist der Sitz des Anbieters. Sollte eine Bestimmung unwirksam sein, bleibt der Rest wirksam.'] },
  ];
}

/** Data-processing agreement (Art. 28 GDPR) with its two annexes — accepted by the owner at sign-up. A DRAFT like the rest. */
function avv(o: Operator, app: string, version: string): Section[] {
  const f = fill(o);
  return [
    { p: [`Fassung ${version}. Dieser Vertrag wird zwischen dem Kunden („Verantwortlicher“) und ${f.name}, ${f.address} („Auftragsverarbeiter“) geschlossen. Er kommt mit der Registrierung bzw. mit der Bestätigung im Kundenkonto zustande und ergänzt die Allgemeinen Geschäftsbedingungen.`] },
    { h: '§ 1 Gegenstand und Dauer', p: [
      `Der Auftragsverarbeiter stellt dem Verantwortlichen die Software ${app} bereit und verarbeitet dabei personenbezogene Daten im Auftrag und nach Weisung des Verantwortlichen.`,
      'Der Vertrag gilt für die Dauer des Nutzungsvertrags.',
    ] },
    { h: '§ 2 Art und Zweck der Verarbeitung, Daten, betroffene Personen', p: [
      'Zweck: Speicherung, Anzeige, Auswertung und Export der Buchhaltungs- und Geschäftsunterlagen des Verantwortlichen (Rechnungen, Belege, Kundenverwaltung, Dokumente, Erinnerungen, E-Mails des Firmenpostfachs).',
      'Arten von Daten: Namen und Kontaktdaten, Rechnungs- und Zahlungsdaten, Vertrags- und Belegdaten, Inhalte hochgeladener Dokumente und E-Mails, Bankverbindungen auf Rechnungen und Belegen. Besondere Kategorien personenbezogener Daten (Art. 9 DSGVO) sind nicht Gegenstand des Auftrags.',
      'Betroffene Personen: Kunden, Lieferanten, Beschäftigte und sonstige Geschäftskontakte des Verantwortlichen.',
    ] },
    { h: '§ 3 Weisungen', p: [
      'Der Auftragsverarbeiter verarbeitet die Daten ausschließlich nach dokumentierter Weisung des Verantwortlichen. Die Nutzung der Funktionen der Software gilt als Weisung. Hält der Auftragsverarbeiter eine Weisung für rechtswidrig, weist er den Verantwortlichen unverzüglich darauf hin.',
    ] },
    { h: '§ 4 Pflichten des Auftragsverarbeiters', p: [
      'Vertraulichkeit: Alle zur Verarbeitung befugten Personen sind zur Vertraulichkeit verpflichtet.',
      'Sicherheit: Der Auftragsverarbeiter trifft die in Anlage 2 beschriebenen technischen und organisatorischen Maßnahmen nach Art. 32 DSGVO und entwickelt sie weiter; das Schutzniveau darf dabei nicht sinken.',
      'Unterstützung: Er unterstützt den Verantwortlichen bei der Erfüllung der Rechte betroffener Personen (Auskunft, Berichtigung, Löschung, Datenübertragbarkeit) sowie bei Datenschutz-Folgenabschätzungen und Meldepflichten.',
      'Datenschutzverletzungen meldet er dem Verantwortlichen unverzüglich, nachdem sie ihm bekannt geworden sind, mit den Angaben nach Art. 33 Abs. 3 DSGVO, soweit verfügbar.',
      'Nach Ende des Vertrags löscht er alle Daten des Verantwortlichen; der Verantwortliche kann sie vorher vollständig exportieren (Einstellungen → Datensicherung). Sicherungskopien werden innerhalb von 14 Tagen überschrieben.',
    ] },
    { h: '§ 5 Unterauftragsverarbeiter', p: [
      'Der Verantwortliche stimmt dem Einsatz der in Anlage 1 genannten Unterauftragsverarbeiter zu.',
      'Über die Hinzuziehung oder den Austausch eines Unterauftragsverarbeiters informiert der Auftragsverarbeiter mindestens 30 Tage vorher per E-Mail. Der Verantwortliche kann aus wichtigem Grund widersprechen; kann keine Lösung gefunden werden, darf er zum Zeitpunkt der Änderung kündigen.',
      'Unterauftragsverarbeitern werden dieselben Datenschutzpflichten auferlegt wie in diesem Vertrag.',
    ] },
    { h: '§ 6 Übermittlung in Drittländer', p: [
      'Die Daten werden in einem Rechenzentrum in der Europäischen Union (Frankfurt am Main) gespeichert. Soweit Unterauftragsverarbeiter ihren Sitz in den USA haben, erfolgt die Übermittlung auf Grundlage des EU-U.S. Data Privacy Framework oder der EU-Standardvertragsklauseln.',
    ] },
    { h: '§ 7 Nachweise und Kontrollen', p: [
      'Der Auftragsverarbeiter stellt dem Verantwortlichen auf Anfrage alle Informationen zur Verfügung, die zum Nachweis der Einhaltung dieses Vertrags erforderlich sind, und ermöglicht Überprüfungen nach angemessener Vorankündigung, vorrangig durch Vorlage von Unterlagen und Auskünften.',
    ] },
    { h: '§ 8 Haftung und Schlussbestimmungen', p: [
      'Für die Haftung gelten die Regelungen der Allgemeinen Geschäftsbedingungen und Art. 82 DSGVO. Bei Widersprüchen zwischen diesem Vertrag und den Allgemeinen Geschäftsbedingungen geht dieser Vertrag in Fragen des Datenschutzes vor. Es gilt deutsches Recht.',
    ] },
    { h: 'Anlage 1 – Unterauftragsverarbeiter', p: [
      'Render Services, Inc., USA – Hosting der Anwendung und der Datenbanken, Rechenzentrum Frankfurt am Main.',
      'Stripe Payments Europe, Ltd., Irland – Abrechnung des Abonnements (nur Konto- und Zahlungsdaten des Kunden selbst, keine Buchhaltungsinhalte).',
      'Anthropic, PBC, USA – KI-Funktionen (Lesen, Übersetzen und Erklären von Dokumenten); nur für Dokumente, die der Kunde ausdrücklich an die KI gibt. Keine Verwendung zum Training von Modellen.',
      'E-Mail-Versand von Systemnachrichten (Bestätigungs- und Passwort-Links, Benachrichtigungen): [E-Mail-Dienstleister eintragen].',
      'Push-Benachrichtigungen: Push-Dienste des jeweiligen Browsers oder Betriebssystems (Apple, Google, Mozilla); übertragen werden nur Titel und Text der Erinnerung.',
      'Verbindet der Kunde sein Firmenpostfach, ruft die Software die E-Mails direkt beim E-Mail-Anbieter des Kunden ab; dieser ist kein Unterauftragsverarbeiter des Anbieters.',
    ] },
    { h: 'Anlage 2 – Technische und organisatorische Maßnahmen', p: [
      'Trennung: Jedes Unternehmen hat eine eigene Datenbank und eigene Dateiordner; jede Anfrage wird fest dem Unternehmen des angemeldeten Nutzers zugeordnet.',
      'Zugang: Anmeldung mit E-Mail-Adresse und Passwort (nur als bcrypt-Hash gespeichert), Bestätigung der E-Mail-Adresse bei der Registrierung, optionale Zwei-Faktor-Anmeldung mit Authenticator-App, automatische Abmeldung nach 14 Tagen ohne Nutzung, Begrenzung von Anmeldeversuchen und Anfragen.',
      'Berechtigungen: Der Inhaber legt für jede weitere Person fest, welche Bereiche sie sehen darf (z. B. Belege ohne Einnahmen und Auswertungen); der Server prüft jede Anfrage.',
      'Übertragung: ausschließlich verschlüsselt (TLS). Zugangsdaten zu E-Mail-Postfächern werden zusätzlich verschlüsselt gespeichert (AES-256-GCM).',
      'Eingabekontrolle: Änderungsprotokoll im Kundenkonto (wer hat was wann geändert); ausgestellte Rechnungen sind unveränderlich gespeichert.',
      'Verfügbarkeit: tägliche Sicherung mit 14 Tagen Aufbewahrung, vollständiger Export und Wiederherstellung durch den Kunden, Überwachung von Fehlern und Speicherplatz mit Alarmierung des Betreibers.',
      'Schutz vor Schadinhalten: hochgeladene Dateien werden auf ihren tatsächlichen Typ geprüft; E-Mails und XML-Dateien werden ohne aktive Inhalte verarbeitet.',
      'Organisation: Zugriff des Betreibers auf Kundendaten nur zur Fehlerbehebung und auf Anfrage des Kunden.',
    ] },
  ];
}

const TITLES: Record<string, string> = { imprint: 'Impressum', privacy: 'Datenschutzerklärung', terms: 'Allgemeine Geschäftsbedingungen (AGB)', avv: 'Vertrag zur Auftragsverarbeitung (AVV)' };

export default function LegalPage() {
  const { page = 'imprint' } = useParams();
  const q = useQuery<AuthState>({ queryKey: ['auth'], queryFn: () => api('/auth/state') });
  if (q.isLoading) return <Loading />;
  const op: Operator = q.data?.flags?.operator || { name: '', address: '', email: '', phone: '', representative: '', register: '', vatId: '' };
  const app = q.data?.flags?.appName || 'NIVO SMART';
  const sections = page === 'privacy' ? privacy(op, app) : page === 'terms' ? terms(op, app, q.data?.flags?.price || '99 €')
    : page === 'avv' ? avv(op, app, q.data?.flags?.avvVersion || '') : imprint(op, app);
  return (
    <div className="mx-auto max-w-2xl px-5 py-8 pt-[max(2rem,env(safe-area-inset-top))]" dir="ltr" lang="de">
      {q.data?.user || isNative() ? (
        <Link to={q.data?.user ? '/settings' : '/login'} className="mb-6 inline-flex items-center gap-1.5 text-sm font-semibold text-brand-600">
          <ArrowRight className="size-4 rotate-180" /> {tr('رجوع')}
        </Link>
      ) : (
        <Link to="/" className="group mb-6 inline-flex items-center gap-1.5 text-sm font-semibold text-brand-600">
          <Home className="icon-pop size-4" /> {tr('الرئيسية')}
        </Link>
      )}
      <h1 className="mb-1 text-2xl font-bold">{TITLES[page] || TITLES.imprint}</h1>
      <p className="mb-6 text-sm text-gray-500" dir="auto">{tr('النص الألماني هو النص المعتمد.')}</p>
      {sections.map((s, i) => (
        <section key={i} className="mb-5">
          {s.h && <h2 className="mb-1.5 font-bold text-gray-900">{s.h}</h2>}
          {s.p.map((t, j) => <p key={j} className="mb-1.5 text-[15px] leading-relaxed text-gray-700">{t}</p>)}
        </section>
      ))}
    </div>
  );
}
