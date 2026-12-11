// Impressum, Datenschutzerklärung and AGB — DRAFTS. They must be checked by a lawyer before launch.
// The operator's details come from the server (LEGAL_* environment variables), so nothing here has to be edited
// for the company data. The German text is the binding one.
import React from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight } from 'lucide-react';
import { api } from '../lib/api';
import type { AuthState, Operator } from '../lib/types';
import { tr } from '../lib/i18n';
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
      'Für personenbezogene Daten, die der Kunde in der Software verarbeitet, schließen die Parteien einen Auftragsverarbeitungsvertrag nach Art. 28 DSGVO ab [AVV als Anlage beifügen].',
      'Konten ohne aktives Abonnement, die 3 Monate nicht genutzt wurden, werden archiviert und auf Anfrage wiederhergestellt.',
    ] },
    { h: '§ 8 Haftung', p: [
      'Der Anbieter haftet unbeschränkt bei Vorsatz und grober Fahrlässigkeit sowie bei Verletzung von Leben, Körper oder Gesundheit. Bei leicht fahrlässiger Verletzung wesentlicher Vertragspflichten ist die Haftung auf den vertragstypischen, vorhersehbaren Schaden begrenzt, höchstens auf die in den letzten 12 Monaten gezahlten Entgelte. Im Übrigen ist die Haftung ausgeschlossen.',
    ] },
    { h: '§ 9 Änderungen', p: ['Änderungen dieser Bedingungen werden mindestens 30 Tage vorher per E-Mail angekündigt. Widerspricht der Kunde nicht, gelten sie als angenommen; im Fall des Widerspruchs kann jede Partei zum Wirksamwerden kündigen.'] },
    { h: '§ 10 Schlussbestimmungen', p: ['Es gilt deutsches Recht. Gerichtsstand ist der Sitz des Anbieters. Sollte eine Bestimmung unwirksam sein, bleibt der Rest wirksam.'] },
  ];
}

const TITLES: Record<string, string> = { imprint: 'Impressum', privacy: 'Datenschutzerklärung', terms: 'Allgemeine Geschäftsbedingungen (AGB)' };

export default function LegalPage() {
  const { page = 'imprint' } = useParams();
  const q = useQuery<AuthState>({ queryKey: ['auth'], queryFn: () => api('/auth/state') });
  if (q.isLoading) return <Loading />;
  const op: Operator = q.data?.flags?.operator || { name: '', address: '', email: '', phone: '', representative: '', register: '', vatId: '' };
  const app = q.data?.flags?.appName || 'Go.Trend Buchhaltung';
  const sections = page === 'privacy' ? privacy(op, app) : page === 'terms' ? terms(op, app, q.data?.flags?.price || '99 €') : imprint(op, app);
  return (
    <div className="mx-auto max-w-2xl px-5 py-8 pt-[max(2rem,env(safe-area-inset-top))]" dir="ltr" lang="de">
      <Link to={q.data?.user ? '/settings' : '/login'} className="mb-6 inline-flex items-center gap-1.5 text-sm font-semibold text-brand-600">
        <ArrowRight className="size-4 rotate-180" /> {tr('رجوع')}
      </Link>
      <h1 className="mb-1 text-2xl font-bold">{TITLES[page] || TITLES.imprint}</h1>
      <p className="mb-6 text-sm text-gray-500" dir="rtl">{tr('النص الألماني هو النص المعتمد.')}</p>
      {sections.map((s, i) => (
        <section key={i} className="mb-5">
          {s.h && <h2 className="mb-1.5 font-bold text-gray-900">{s.h}</h2>}
          {s.p.map((t, j) => <p key={j} className="mb-1.5 text-[15px] leading-relaxed text-gray-700">{t}</p>)}
        </section>
      ))}
    </div>
  );
}
