// Impressum, Datenschutzerklärung, AGB, Auftragsverarbeitungsvertrag und Cookie-Hinweise.
//
// ENTWÜRFE. Sie sind sorgfältig nach dem Stand von Dezember 2026 geschrieben (DDG, DSGVO/BDSG, TDDDG, BGB-AGB-Recht im
// Unternehmensverkehr, Data Act, DSA, KI-Verordnung), ersetzen aber keine anwaltliche Prüfung. Vor dem Verkaufsstart
// einmal von einer Kanzlei für IT-Recht prüfen lassen.
//
// Die Angaben zum Betreiber kommen vom Server (Umgebungsvariablen LEGAL_*); hier muss dafür nichts geändert werden.
// Der deutsche Text ist der verbindliche. Wer etwas am Inhalt ändert, zählt LEGAL_VERSION hoch (und TERMS_VERSION /
// AVV_VERSION auf dem Server, wenn AGB oder AVV betroffen sind).
import type { Operator } from '../lib/types';

export type Section = { h?: string; p: string[] };
export type LegalCfg = { app: string; trialDays: number; storageGb: number; archiveDays: number; avvVersion: string; termsVersion: string };

export const LEGAL_VERSION = '20. Dezember 2026';

const fill = (o: Operator) => ({
  name: o.name || '[Firmenname]',
  address: o.address || '[Straße, PLZ Ort]',
  email: o.email || '[E-Mail]',
  phone: o.phone || '[Telefon]',
  rep: o.representative || '[Inhaber/in bzw. vertretungsberechtigte Person]',
  register: o.register || '',
  vat: o.vatId || '',
  wid: o.wId || '',
  mail: o.mailProvider || '[E-Mail-Dienstleister eintragen: Name, Sitz]',
  authority: o.supervisory || '',
});

// ─────────────────────────── Impressum ───────────────────────────

export function imprint(o: Operator, c: LegalCfg): Section[] {
  const f = fill(o);
  return [
    { h: 'Angaben gemäß § 5 DDG', p: [f.name, `Inhaber/in bzw. vertreten durch: ${f.rep}`, f.address] },
    { h: 'Kontakt', p: [`E-Mail: ${f.email}`, `Telefon: ${f.phone}`] },
    ...(f.register ? [{ h: 'Registereintrag', p: [f.register] }] : []),
    ...(f.vat || f.wid ? [{ h: 'Steuerliche Kennzeichen', p: [
      ...(f.vat ? [`Umsatzsteuer-Identifikationsnummer gemäß § 27a UStG: ${f.vat}`] : []),
      ...(f.wid ? [`Wirtschafts-Identifikationsnummer gemäß § 139c AO: ${f.wid}`] : []),
    ] }] : []),
    { h: 'Verantwortlich für den Inhalt gemäß § 18 Abs. 2 MStV', p: [`${f.rep}, ${f.address}`] },
    { h: 'Zentrale Kontaktstelle nach Art. 11 und 12 der Verordnung (EU) 2022/2065 (Digital Services Act)', p: [
      `Für Behörden der Mitgliedstaaten, die Europäische Kommission, das Europäische Gremium für digitale Dienste und für Nutzerinnen und Nutzer ist unsere zentrale Kontaktstelle per E-Mail erreichbar: ${f.email}. Die Kommunikation ist auf Deutsch und Englisch möglich.`,
      `Meldungen über mutmaßlich rechtswidrige Inhalte (Art. 16 DSA) richten Sie bitte an dieselbe Adresse. Nennen Sie dabei den genauen Ort des Inhalts, die Gründe, weshalb Sie ihn für rechtswidrig halten, sowie Ihren Namen und Ihre E-Mail-Adresse. Wir bestätigen den Eingang und teilen Ihnen unsere Entscheidung mit.`,
    ] },
    { h: 'Angebot nur für Unternehmer', p: [
      `${c.app} richtet sich ausschließlich an Unternehmer im Sinne des § 14 BGB, an juristische Personen des öffentlichen Rechts und an öffentlich-rechtliche Sondervermögen. Verträge mit Verbrauchern (§ 13 BGB) schließen wir nicht. Alle genannten Preise verstehen sich zuzüglich der gesetzlichen Umsatzsteuer.`,
    ] },
    { h: 'Verbraucherstreitbeilegung', p: [
      'Wir sind nicht bereit und nicht verpflichtet, an Streitbeilegungsverfahren vor einer Verbraucherschlichtungsstelle teilzunehmen.',
    ] },
    { h: 'Keine Steuer- und Rechtsberatung', p: [
      `${c.app} ist eine Software. Sie ersetzt weder eine Steuerberatung noch eine Rechtsberatung. Inhalte dieser Website und Ausgaben der Software, auch solche der KI-Funktionen, sind keine Beratung im Einzelfall.`,
    ] },
    { h: 'Haftung für Inhalte und Links', p: [
      'Die Inhalte dieser Website erstellen wir mit Sorgfalt. Für eigene Inhalte sind wir nach den allgemeinen Gesetzen verantwortlich (§ 7 Abs. 1 DDG). Eine Pflicht, übermittelte oder gespeicherte fremde Informationen allgemein zu überwachen, besteht nicht (Art. 8 DSA).',
      'Soweit diese Website auf Seiten Dritter verweist, haben wir auf deren Inhalte keinen Einfluss; verantwortlich ist der jeweilige Anbieter. Bei Bekanntwerden von Rechtsverletzungen entfernen wir solche Verweise umgehend.',
    ] },
    { h: 'Urheberrecht und Marken', p: [
      `Texte, Abbildungen, Videos, Bildschirmfotos und die Software selbst sind urheberrechtlich geschützt. Jede Verwertung außerhalb der gesetzlichen Schranken bedarf unserer vorherigen Zustimmung in Textform. „${c.app}“ und das zugehörige Logo sind Kennzeichen des Betreibers. Namen und Marken Dritter (zum Beispiel DATEV, ELSTER, ZUGFeRD, Stripe) gehören ihren jeweiligen Inhabern und werden nur beschreibend genannt; eine Verbindung zu diesen Unternehmen besteht nicht.`,
    ] },
    { p: [`Stand: ${LEGAL_VERSION}`] },
  ];
}

// ─────────────────────────── Datenschutzerklärung ───────────────────────────

export function privacy(o: Operator, c: LegalCfg): Section[] {
  const f = fill(o);
  const app = c.app;
  return [
    { p: [
      `Diese Erklärung beschreibt, welche personenbezogenen Daten wir verarbeiten, wenn Sie unsere Website besuchen, ein Konto anlegen oder ${app} im Browser oder als App nutzen, zu welchen Zwecken das geschieht und welche Rechte Sie haben.`,
    ] },
    { h: '1. Verantwortlicher', p: [
      `Verantwortlicher im Sinne der Datenschutz-Grundverordnung (DSGVO) ist: ${f.name}, ${f.address}, E-Mail: ${f.email}, Telefon: ${f.phone}.`,
      'Fragen zum Datenschutz und Anträge zu Ihren Rechten richten Sie bitte an die genannte E-Mail-Adresse.',
    ] },
    { h: '2. Zwei Rollen: eigene Verarbeitung und Verarbeitung im Auftrag', p: [
      'Eigene Verarbeitung: Für die Daten, die wir für den Betrieb der Website, für Ihr Kundenkonto, für die Abrechnung und für die Sicherheit des Dienstes benötigen, sind wir selbst verantwortlich. Davon handelt diese Erklärung.',
      `Verarbeitung im Auftrag: Für alles, was unsere Kunden in ${app} speichern (zum Beispiel Rechnungen, Belege, Daten ihrer eigenen Kunden und Lieferanten, Personalunterlagen, Arbeitszeiten, Fahrten, Dokumente und E-Mails), ist der jeweilige Kunde verantwortlich. Wir verarbeiten diese Daten ausschließlich in seinem Auftrag und nach seiner Weisung auf Grundlage eines Vertrags nach Art. 28 DSGVO (abrufbar unter „AVV“). Wenn Sie als Kunde, Lieferant oder Beschäftigter eines unserer Kunden betroffen sind, wenden Sie sich mit Ihren Anliegen bitte zuerst an dieses Unternehmen; wir unterstützen es bei der Bearbeitung.`,
    ] },
    { h: '3. Besuch der Website', p: [
      'Beim Aufruf unserer Seiten verarbeitet der Server technisch notwendige Daten: IP-Adresse, Datum und Uhrzeit, aufgerufene Adresse, übertragene Datenmenge, Statuscode, Browser- und Betriebssystemkennung. Zweck ist die Auslieferung der Seite, die Stabilität und die Abwehr von Angriffen. Rechtsgrundlage ist Art. 6 Abs. 1 lit. f DSGVO; unser berechtigtes Interesse liegt im sicheren Betrieb.',
      'Sicherheitsrelevante Ereignisse (zum Beispiel fehlgeschlagene Anmeldungen, abgewiesene Zugriffe) speichern wir mit IP-Adresse für 90 Tage und löschen sie danach. Protokolle des Hosting-Dienstleisters werden nach dessen Standardfristen gelöscht.',
      'Wir setzen keine Analyse- oder Werbedienste ein, binden keine Schriftarten, Karten oder Videos von Drittservern ein und verwenden keine Social-Media-Plugins. Die Erklärvideos auf der Website liegen auf unserem eigenen Server; beim Abspielen werden keine Daten an Dritte übertragen.',
    ] },
    { h: '4. Registrierung und Kundenkonto', p: [
      'Bei der Registrierung verarbeiten wir: Firmenname, Ihren Namen, E-Mail-Adresse, Passwort (ausschließlich als Hash gespeichert), Land, Sprache, Zeitzone, gewählte Besteuerungsart sowie Zeitpunkt und Fassung Ihrer Zustimmung zu AGB und Auftragsverarbeitungsvertrag und Ihrer Bestätigung, als Unternehmer zu handeln. Rechtsgrundlage ist Art. 6 Abs. 1 lit. b DSGVO (Vertrag und vorvertragliche Maßnahmen).',
      'Zur Bestätigung Ihrer E-Mail-Adresse und für das Zurücksetzen des Passworts senden wir Ihnen E-Mails mit einem einmalig gültigen Link. Wenn Sie die Anmeldung in zwei Schritten aktivieren, speichern wir das dafür nötige Geheimnis verschlüsselt.',
      'Für weitere Nutzer Ihres Unternehmens (Team, Steuerberatung, Beschäftigte mit App-Zugang) verarbeiten wir Name, Anmeldekennung bzw. E-Mail-Adresse, Rolle, Berechtigungen und den Zeitpunkt der letzten Anmeldung.',
      'Anmeldesitzungen: Nach der Anmeldung setzen wir ein technisch notwendiges Cookie (siehe „Cookies und lokale Speicherung“). Zu jeder Sitzung speichern wir Beginn, Ablauf und die Browserkennung, um Sitzungen zu verwalten und missbräuchliche Zugriffe erkennen zu können.',
    ] },
    { h: '5. Abrechnung des Abonnements', p: [
      'Die Zahlung wickelt Stripe Payments Europe, Ltd., 1 Grand Canal Street Lower, Grand Canal Dock, Dublin, Irland, ab. Kartendaten und Bankverbindung geben Sie direkt bei Stripe ein; wir erhalten und speichern sie nicht. Wir speichern die Kundenkennung bei Stripe, das gebuchte Paket, den Abrechnungszeitraum und den Status des Abonnements. Stripe verarbeitet Zahlungsdaten auch in eigener Verantwortung (zum Beispiel zur Betrugsprävention) und kann Daten an verbundene Unternehmen in den USA übermitteln; Grundlage sind das EU-U.S. Data Privacy Framework und Standardvertragsklauseln. Näheres: stripe.com/de/privacy.',
      'Rechtsgrundlagen sind Art. 6 Abs. 1 lit. b DSGVO (Vertrag) und Art. 6 Abs. 1 lit. c DSGVO (steuer- und handelsrechtliche Aufbewahrungspflichten nach § 147 AO und § 257 HGB: Buchungsbelege acht Jahre, Bücher und Abschlüsse zehn Jahre).',
    ] },
    { h: '6. KI-Funktionen', p: [
      `Wenn Sie ein Dokument oder einen Beleg von der KI lesen, zusammenfassen, übersetzen, erklären oder beantworten lassen, übermittelt ${app} dieses eine Dokument, Ihre Frage bzw. Vorgabe und – für Antwortentwürfe – Name und Anschrift Ihres Unternehmens als Absender für die einzelne Anfrage an den Dienstleister Anthropic, PBC, 548 Market Street, San Francisco, CA 94104, USA. Das geschieht nur, wenn Sie die Funktion selbst auslösen bzw. – beim automatischen Auslesen neuer Belege – wenn Ihr Paket diese Funktion enthält und Sie einen Beleg erfassen.`,
      'Anthropic verarbeitet die Daten als unser Unterauftragsverarbeiter in den USA. Grundlage der Übermittlung sind die EU-Standardvertragsklauseln (Art. 46 Abs. 2 lit. c DSGVO), die Teil der Auftragsverarbeitungsvereinbarung mit Anthropic sind. Nach den kommerziellen Bedingungen von Anthropic werden über die Programmierschnittstelle übermittelte Inhalte nicht zum Training der Modelle verwendet und nur für einen begrenzten Zeitraum zu Sicherheitszwecken gespeichert.',
      'Wir speichern je Anfrage die Art der Funktion, den Zeitpunkt, den auslösenden Nutzer und den Umfang (Token), um die Kontingente zu berechnen und Missbrauch zu verhindern. Eine ausschließlich automatisierte Entscheidung mit rechtlicher Wirkung (Art. 22 DSGVO) findet nicht statt: Die KI liefert Vorschläge, die Sie prüfen und selbst übernehmen oder verwerfen.',
      'Rechtsgrundlage ist für unsere Kunden Art. 6 Abs. 1 lit. b DSGVO; für Daten Dritter in den Dokumenten entscheidet der Kunde als Verantwortlicher über die Zulässigkeit.',
    ] },
    { h: '7. E-Mails und Firmenpostfach', p: [
      `Systemnachrichten (Bestätigungs- und Passwort-Links, Hinweise zur Zahlung, Einladungen) versenden wir über: ${f.mail}.`,
      `Wenn Sie Ihr Firmenpostfach mit ${app} verbinden, ruft die Software Ihre E-Mails direkt bei Ihrem E-Mail-Anbieter ab und versendet in Ihrem Namen. Die Zugangsdaten bzw. Zugriffstoken speichern wir zusätzlich verschlüsselt. Ihr E-Mail-Anbieter ist dabei Ihr eigener Dienstleister, nicht unser Unterauftragsverarbeiter. Bei der Anmeldung über Microsoft werden Sie zu Microsoft weitergeleitet; wir erhalten nur die Zugriffstoken, nicht Ihr Passwort.`,
    ] },
    { h: '8. Erinnerungen, Push-Mitteilungen und Wecker', p: [
      'Wenn Sie Mitteilungen einschalten, speichern wir die Kennung, die Ihr Browser oder Betriebssystem dafür vergibt. Mitteilungen laufen über den Push-Dienst des jeweiligen Herstellers (zum Beispiel Apple, Google, Mozilla, Microsoft); übertragen werden nur Titel und Text der Erinnerung. Sie können Mitteilungen jederzeit in der App oder im Gerät abschalten. In den Apps für iOS und Android werden Wecker lokal auf dem Gerät gestellt.',
    ] },
    { h: '9. Zeiterfassung am Einsatzort (Hinweise für Beschäftigte unserer Kunden)', p: [
      'Verantwortlicher für die Zeiterfassung ist Ihr Arbeitgeber, der die Software einsetzt. Er entscheidet über Zweck, Umfang und Einstellungen und informiert Sie darüber; die App zeigt Ihnen vor der ersten Nutzung einen Hinweis mit den bei Ihrem Arbeitgeber geltenden Einstellungen. Wir verarbeiten diese Daten in seinem Auftrag.',
      'Verarbeitet werden: Name und Anmeldekennung, Beginn und Ende jeder Arbeitszeit, der zugewiesene Einsatzort, der Standort des Geräts im Moment des Beginns und des Endes (Koordinaten, Genauigkeit, Entfernung zum Einsatzort) bzw. der am Einsatzort gescannte Code. Hat der Arbeitgeber die Anwesenheitsprüfung eingeschaltet, prüft die App während der laufenden Arbeitszeit in Abständen, ob sich das Gerät am Einsatzort befindet; gespeichert wird dabei nur, ob und wann der Einsatzort verlassen und wieder betreten wurde oder kein Signal vorlag – keine Wegstrecke und kein Bewegungsprofil. Außerhalb einer laufenden Arbeitszeit wird kein Standort erhoben.',
      'Die Koordinaten von Beginn und Ende werden nach der vom Arbeitgeber eingestellten Frist gelöscht (Voreinstellung: sechs Monate). Die Arbeitszeiten selbst bewahrt der Arbeitgeber so lange auf, wie es das Arbeitszeit- und Mindestlohnrecht verlangt.',
    ] },
    { h: '10. Fahrtenbuch', p: [
      'Im Fahrtenbuch verarbeitet der Kunde zu jeder Fahrt: Fahrzeug und Kennzeichen, Fahrer, Datum, Uhrzeiten, Kilometerstände, Start, Ziel, Zweck und aufgesuchten Geschäftspartner; bei Fahrzeugen mit Fahrtenbuchauflage zusätzlich die Anschrift des Fahrers. Einträge werden nicht gelöscht, Änderungen und Stornierungen werden mit Zeitpunkt, Person und Grund protokolliert, weil das Steuerrecht eine geschlossene, nachvollziehbare Form verlangt. Eine Ortung des Fahrzeugs findet nicht statt; die Angaben trägt der Fahrer bzw. das Büro selbst ein. Verantwortlicher ist der Kunde.',
    ] },
    { h: '11. Adresssuche für Einsatzorte', p: [
      'Damit ein Einsatzort auf der Karte gefunden wird, sendet der Server die eingegebene Anschrift des Einsatzortes an den Suchdienst Nominatim der OpenStreetMap Foundation (St John’s Innovation Centre, Cowley Road, Cambridge, Vereinigtes Königreich). Übermittelt wird nur die Anschrift, keine Angabe zu Personen und nicht die IP-Adresse der Nutzer. Für das Vereinigte Königreich besteht ein Angemessenheitsbeschluss der Europäischen Kommission. Rechtsgrundlage ist Art. 6 Abs. 1 lit. f DSGVO (einfache Einrichtung der Einsatzorte).',
    ] },
    { h: '12. Cookies und lokale Speicherung', p: [
      'Wir verwenden ausschließlich technisch notwendige Speicherungen, für die nach § 25 Abs. 2 Nr. 2 TDDDG keine Einwilligung erforderlich ist: ein Cookie für die Anmeldung sowie Einträge im lokalen Speicher des Browsers für Sprache, Währung, Klingelton und ähnliche Einstellungen. Es gibt kein Tracking, keine Profilbildung und keine Werbung. Einzelheiten stehen in den „Cookie-Hinweisen“.',
    ] },
    { h: '13. Apps für iOS und Android', p: [
      'Die Apps greifen nur mit Ihrer Erlaubnis auf Funktionen des Geräts zu: Kamera (Belege und Dokumente fotografieren, Codes scannen), Standort (Zeiterfassung, nur während einer laufenden Arbeitszeit; im Hintergrund nur, wenn die Anwesenheitsprüfung eingeschaltet ist und Sie dies erlaubt haben), Mitteilungen und Wecker, Dateien (Belege hochladen, Exporte speichern). Sie können jede Erlaubnis in den Einstellungen des Geräts widerrufen.',
      'Beim Herunterladen der App verarbeitet der Betreiber des jeweiligen App-Stores (Apple bzw. Google) Daten in eigener Verantwortung; darauf haben wir keinen Einfluss.',
    ] },
    { h: '14. Empfänger und Dienstleister', p: [
      'Hosting: Render Services, Inc., 525 Brannan Street, San Francisco, CA 94107, USA; Anwendung, Datenbanken und Dateien liegen im Rechenzentrum Frankfurt am Main. Ein Zugriff aus den USA (zum Beispiel für Wartung) ist nicht ausgeschlossen; Grundlage sind Standardvertragsklauseln und, soweit der Anbieter zertifiziert ist, das EU-U.S. Data Privacy Framework.',
      'Zahlung: Stripe Payments Europe, Ltd., Irland (siehe Abschnitt 5).',
      'KI-Funktionen: Anthropic, PBC, USA (siehe Abschnitt 6).',
      `E-Mail-Versand von Systemnachrichten: ${f.mail}.`,
      'Adresssuche: OpenStreetMap Foundation, Vereinigtes Königreich (siehe Abschnitt 11).',
      'Push-Dienste der Browser- und Gerätehersteller (siehe Abschnitt 8).',
      'Darüber hinaus geben wir Daten nur weiter, wenn wir gesetzlich dazu verpflichtet sind (zum Beispiel an Finanzbehörden oder auf gerichtliche Anordnung) oder soweit es zur Durchsetzung unserer Ansprüche erforderlich ist (Rechtsanwälte, Inkasso). Wir verkaufen keine Daten.',
    ] },
    { h: '15. Speicherdauer', p: [
      'Kontodaten und Inhalte bleiben gespeichert, solange Ihr Konto besteht.',
      `Konten ohne laufendes Abonnement, die ${c.archiveDays} Tage nicht genutzt wurden, werden archiviert (nicht mehr online abrufbar) und bei der nächsten Anmeldung wiederhergestellt.`,
      'Wenn der Inhaber das Konto löscht, werden alle Inhalte des Unternehmens sofort und endgültig gelöscht; Sicherungskopien werden innerhalb von 14 Tagen überschrieben. Bitte laden Sie vorher Ihre Daten herunter – Ihre eigenen gesetzlichen Aufbewahrungspflichten bleiben bestehen.',
      'Abrechnungsunterlagen zu Ihrem Abonnement bewahren wir nach den gesetzlichen Fristen auf (acht bzw. zehn Jahre). Sicherheitsprotokolle löschen wir nach 90 Tagen, Nachweise über Zustimmungen drei Jahre nach Vertragsende.',
    ] },
    { h: '16. Ihre Rechte', p: [
      'Sie haben das Recht auf Auskunft (Art. 15 DSGVO), Berichtigung (Art. 16), Löschung (Art. 17), Einschränkung der Verarbeitung (Art. 18), Datenübertragbarkeit (Art. 20; ein vollständiger Export steht unter Einstellungen → Datensicherung bereit) und darauf, eine erteilte Einwilligung jederzeit mit Wirkung für die Zukunft zu widerrufen (Art. 7 Abs. 3).',
      'Widerspruchsrecht: Soweit wir Daten auf Grundlage berechtigter Interessen (Art. 6 Abs. 1 lit. f DSGVO) verarbeiten, können Sie aus Gründen, die sich aus Ihrer besonderen Situation ergeben, jederzeit widersprechen (Art. 21 DSGVO).',
      `Sie können sich bei einer Datenschutz-Aufsichtsbehörde beschweren (Art. 77 DSGVO), insbesondere an Ihrem Wohnort, Ihrem Arbeitsplatz oder am Ort des mutmaßlichen Verstoßes.${f.authority ? ` Für uns zuständig ist: ${f.authority}.` : ''}`,
    ] },
    { h: '17. Pflicht zur Bereitstellung, automatisierte Entscheidungen', p: [
      'Die Angaben bei der Registrierung sind für den Vertragsschluss erforderlich; ohne sie können wir kein Konto einrichten. Wir treffen keine Entscheidungen, die ausschließlich auf automatisierter Verarbeitung beruhen und Ihnen gegenüber rechtliche Wirkung entfalten, und bilden keine Profile.',
    ] },
    { h: '18. Sicherheit', p: [
      'Die Übertragung erfolgt ausschließlich verschlüsselt (TLS). Jedes Unternehmen hat eine eigene Datenbank und eigene Dateiordner. Passwörter werden nur als Hash gespeichert, Zugangsdaten zu Postfächern und Geheimnisse der Zwei-Schritt-Anmeldung zusätzlich verschlüsselt. Die vollständige Liste der technischen und organisatorischen Maßnahmen steht in Anlage 2 des Auftragsverarbeitungsvertrags.',
    ] },
    { h: '19. Änderungen dieser Erklärung', p: [
      'Wir passen diese Erklärung an, wenn sich die Software, die eingesetzten Dienstleister oder die Rechtslage ändern. Es gilt die jeweils hier veröffentlichte Fassung. Über wesentliche Änderungen, insbesondere neue Dienstleister, informieren wir Kunden per E-Mail.',
      `Stand: ${LEGAL_VERSION}`,
    ] },
  ];
}

// ─────────────────────────── Cookie-Hinweise ───────────────────────────

export function cookies(_o: Operator, c: LegalCfg): Section[] {
  return [
    { p: [
      `${c.app} speichert auf Ihrem Gerät nur, was für den Betrieb unbedingt erforderlich ist. Dafür ist nach § 25 Abs. 2 Nr. 2 TDDDG keine Einwilligung nötig; deshalb gibt es auch kein Einwilligungsfenster. Es gibt kein Tracking, keine Reichweitenmessung, keine Werbung und keine Speicherungen von Drittanbietern.`,
    ] },
    { h: 'Cookie', p: [
      'gt_session – hält Sie nach der Anmeldung angemeldet. Inhalt: eine zufällige Sitzungskennung. Nur für unseren Server lesbar (HttpOnly), nur verschlüsselt übertragen. Laufzeit: 30 Tage, in der App für Beschäftigte 180 Tage; wird bei der Abmeldung gelöscht.',
    ] },
    { h: 'Lokaler Speicher des Browsers', p: [
      'gt-lang – die gewählte Sprache der Oberfläche.',
      'gt-currency – die Währung Ihres Unternehmens für die Anzeige von Beträgen.',
      'gt-scan-filter – der zuletzt gewählte Filter beim Fotografieren von Belegen.',
      'nv-ringtone, nv-fired – der gewählte Klingelton für Erinnerungen und welche Erinnerungen auf diesem Gerät bereits geklingelt haben.',
      'gt-site-link (nur für die Dauer des Besuchs) – der am Einsatzort gescannte Code, bis die Arbeitszeit begonnen wurde.',
      'gt-cookie-note – dass Sie diesen Hinweis auf der Startseite gelesen haben.',
      'Diese Einträge bleiben auf Ihrem Gerät, werden nicht an Dritte übertragen und können jederzeit über die Einstellungen Ihres Browsers gelöscht werden.',
    ] },
    { h: 'Zahlung', p: [
      'Zum Abschluss eines Abonnements werden Sie auf eine Seite von Stripe weitergeleitet. Dort setzt Stripe eigene, für die Zahlung und Betrugsprävention erforderliche Cookies; dafür gelten die Hinweise von Stripe.',
    ] },
    { h: 'Apps', p: [
      'Die Apps für iOS und Android verwenden dieselben Speicherungen innerhalb der App. Es werden keine Werbe-Kennungen des Geräts ausgelesen.',
    ] },
    { p: [`Stand: ${LEGAL_VERSION}`] },
  ];
}

// ─────────────────────────── AGB ───────────────────────────

export function terms(o: Operator, c: LegalCfg): Section[] {
  const f = fill(o);
  const app = c.app;
  return [
    { p: [`Fassung ${c.termsVersion || LEGAL_VERSION}`] },
    { h: '§ 1 Geltungsbereich, Vertragspartner', p: [
      `(1) Diese Allgemeinen Geschäftsbedingungen gelten für alle Verträge über die Nutzung der Software ${app} („Software“) im Browser und in den Apps für iOS und Android zwischen ${f.name}, ${f.address} („Anbieter“) und dem Kunden.`,
      '(2) Das Angebot richtet sich ausschließlich an Unternehmer im Sinne des § 14 BGB, juristische Personen des öffentlichen Rechts und öffentlich-rechtliche Sondervermögen. Verträge mit Verbrauchern (§ 13 BGB) werden nicht geschlossen. Der Kunde bestätigt bei der Registrierung, in Ausübung seiner gewerblichen oder selbstständigen beruflichen Tätigkeit zu handeln. Der Anbieter darf geeignete Nachweise verlangen (zum Beispiel Umsatzsteuer-Identifikationsnummer oder Gewerbeanmeldung).',
      '(3) Abweichende, entgegenstehende oder ergänzende Bedingungen des Kunden werden nicht Vertragsbestandteil, auch wenn der Anbieter ihnen nicht ausdrücklich widerspricht.',
      '(4) Es gilt folgende Rangfolge: individuelle Vereinbarungen in Textform, der Vertrag zur Auftragsverarbeitung (für den Datenschutz), diese AGB, die Leistungsbeschreibung auf der Website zum Zeitpunkt des Vertragsschlusses.',
      '(5) Vertragssprache ist Deutsch. Übersetzungen der Software, der Website und dieser Bedingungen dienen nur dem Verständnis; maßgeblich ist die deutsche Fassung.',
    ] },
    { h: '§ 2 Vertragsgegenstand', p: [
      '(1) Der Anbieter stellt dem Kunden die Software für die Dauer des Vertrags zur Nutzung über das Internet bereit (Software as a Service) und speichert die vom Kunden eingegebenen Daten. Der Funktionsumfang richtet sich nach dem gebuchten Paket und der Leistungsbeschreibung auf der Website zum Zeitpunkt des Vertragsschlusses. Übergabepunkt ist der Anschluss des Rechenzentrums an das Internet.',
      `(2) Je Unternehmen steht Speicherplatz von ${c.storageGb} GB zur Verfügung, soweit im Paket nichts anderes genannt ist.`,
      '(3) Nicht geschuldet sind: die Überlassung des Quellcodes, die Anbindung an das Internet, die Endgeräte des Kunden, Einrichtung, Schulung, Datenübernahme und individuelle Anpassungen. Hilfe erhält der Kunde über die Erklärvideos und Hilfetexte; Anfragen per E-Mail beantwortet der Anbieter in angemessener Frist. Ein Anspruch auf telefonische Betreuung oder bestimmte Reaktionszeiten besteht nicht.',
      '(4) Die Software ist ein Werkzeug für die Vorbereitung der Buchhaltung und die Organisation des Betriebs. Der Anbieter erbringt keine Steuerberatung, keine Hilfeleistung in Steuersachen im Sinne des Steuerberatungsgesetzes und keine Rechtsdienstleistung. Er prüft die Eingaben des Kunden nicht auf inhaltliche Richtigkeit.',
      '(5) Für die Apps gelten zusätzlich die Bedingungen des jeweiligen App-Stores. Der Abschluss und die Verwaltung des Abonnements erfolgen ausschließlich über die Website.',
    ] },
    { h: '§ 3 Registrierung, Vertragsschluss, Testphase', p: [
      `(1) Mit Abschluss der Registrierung kommt ein Nutzungsvertrag über eine kostenlose Testphase von ${c.trialDays} Tagen zustande. In der Testphase stehen alle Funktionen zur Verfügung; Zahlungsdaten sind nicht erforderlich.`,
      '(2) Die Testphase endet automatisch und geht nicht in einen kostenpflichtigen Vertrag über. Danach ist der Zugang auf Abonnement, Datenexport und Kontoverwaltung beschränkt, bis der Kunde ein Paket bucht.',
      '(3) Der kostenpflichtige Vertrag kommt zustande, wenn der Kunde ein Paket auswählt und den Bestellvorgang beim Zahlungsdienstleister abschließt. Bucht der Kunde während der Testphase, beginnt der erste Abrechnungszeitraum mit deren Ende.',
      '(4) Je Unternehmen wird eine Testphase gewährt. Mehrfache Registrierungen, um die Testphase zu verlängern, sind unzulässig.',
      '(5) Der Anbieter speichert den Zeitpunkt und die Fassung der akzeptierten Bedingungen. Die jeweils geltende Fassung ist in der Software und auf der Website abrufbar.',
    ] },
    { h: '§ 4 Pakete, Nutzer, Kontingente, Paketwechsel', p: [
      '(1) Welche Funktionen, wie viele Büro-Nutzer und wie viele Beschäftigte mit App-Zugang ein Paket umfasst, ergibt sich aus der Leistungsbeschreibung. Zusätzliche App-Zugänge für Beschäftigte können im Paket „Team“ gegen das dort genannte Entgelt hinzugebucht werden. Der Lesezugang für die Steuerberatung ist kostenlos und zählt nicht als Nutzer.',
      '(2) Zugänge sind personengebunden. Die Weitergabe eines Zugangs an mehrere Personen ist unzulässig.',
      '(3) Für KI-Funktionen gelten Kontingente je Unternehmen (ein monatliches Volumen, eine Höchstzahl von Anfragen je Tag und, im kleinsten Paket, eine Höchstzahl von Dokumenten je Monat). Nicht genutzte Kontingente verfallen am Monatsende. Der Anbieter darf technische Grenzen setzen, die den stabilen Betrieb für alle Kunden sichern (zum Beispiel Dateigrößen, Anfragen je Minute).',
      '(4) Der Kunde kann das Paket jederzeit wechseln. Ein größeres Paket gilt sofort; berechnet wird nur die Differenz für den verbleibenden Abrechnungszeitraum. Bei einem Wechsel in ein kleineres Paket wird der zu viel gezahlte Betrag anteilig auf die nächste Rechnung angerechnet. Voraussetzung für ein kleineres Paket ist, dass die Zahl der Nutzer und der App-Zugänge dessen Grenzen nicht überschreitet.',
    ] },
    { h: '§ 5 Preise, Zahlung, Verzug, Preisanpassung', p: [
      '(1) Es gelten die bei der Bestellung angezeigten Preise. Alle Preise verstehen sich netto zuzüglich der jeweils geltenden gesetzlichen Umsatzsteuer.',
      '(2) Das Entgelt wird je nach Wahl monatlich oder jährlich im Voraus fällig. Die Zahlung erfolgt über den Zahlungsdienstleister Stripe mit den dort angebotenen Zahlungsarten. Rechnungen werden elektronisch bereitgestellt; der Kunde stimmt dem Empfang elektronischer Rechnungen zu.',
      '(3) Schlägt eine Zahlung fehl, darf der Anbieter den Einzug wiederholen. Der Kunde trägt die Kosten einer von ihm zu vertretenden Rücklastschrift. Im Verzug gelten die gesetzlichen Regeln (§ 288 BGB: Verzugszinsen und Pauschale).',
      '(4) Ist der Kunde trotz Mahnung mit Fristsetzung von mindestens 14 Tagen in Verzug, darf der Anbieter den Zugang bis zum Ausgleich sperren. Der Datenexport bleibt möglich. Die Pflicht zur Zahlung besteht während der Sperre fort.',
      '(5) Der Kunde kann nur mit unbestrittenen oder rechtskräftig festgestellten Forderungen aufrechnen. Ein Zurückbehaltungsrecht steht ihm nur wegen Gegenansprüchen aus diesem Vertrag zu.',
      '(6) Der Anbieter darf die Preise höchstens einmal je Kalenderjahr nach billigem Ermessen an die Entwicklung seiner Kosten anpassen (insbesondere für Rechenzentrum, KI-Dienste, Zahlungsabwicklung, Personal, Lizenzen sowie Steuern und Abgaben). Kostensenkungen berücksichtigt er in gleicher Weise. Eine Erhöhung kündigt er mindestens sechs Wochen im Voraus in Textform an; sie wird frühestens zum nächsten Abrechnungszeitraum wirksam, bei jährlicher Zahlung zur nächsten Verlängerung. Der Kunde kann den Vertrag bis zum Wirksamwerden der Erhöhung zu diesem Zeitpunkt kündigen; darauf weist der Anbieter in der Ankündigung hin.',
    ] },
    { h: '§ 6 Laufzeit und Kündigung', p: [
      '(1) Bei monatlicher Zahlung läuft der Vertrag auf unbestimmte Zeit und kann vom Kunden jederzeit zum Ende des laufenden Abrechnungsmonats gekündigt werden.',
      '(2) Bei jährlicher Zahlung beträgt die Laufzeit zwölf Monate. Sie verlängert sich jeweils um weitere zwölf Monate, wenn der Kunde nicht vor Ablauf kündigt.',
      '(3) Der Kunde kündigt unter „Abonnement verwalten“ oder in Textform. Bereits gezahlte Entgelte für den laufenden Abrechnungszeitraum werden bei ordentlicher Kündigung durch den Kunden nicht erstattet; der Zugang bleibt bis zu dessen Ende bestehen.',
      '(4) Der Anbieter kann mit einer Frist von zwei Monaten zum Ende eines Abrechnungszeitraums kündigen. Im Voraus gezahlte Entgelte für die Zeit nach dem Vertragsende erstattet er anteilig.',
      '(5) Das Recht zur außerordentlichen Kündigung aus wichtigem Grund bleibt unberührt. Ein wichtiger Grund liegt für den Anbieter insbesondere vor, wenn der Kunde mit einem Betrag in Höhe von zwei Monatsentgelten länger als 30 Tage in Verzug ist, falsche Angaben zu seiner Eigenschaft als Unternehmer gemacht hat, trotz Abmahnung erheblich gegen § 8 oder § 9 verstößt oder die Software in einer Weise nutzt, die den Betrieb oder die Daten anderer Kunden gefährdet.',
      '(6) Die Rechte des Kunden nach § 17 (Anbieterwechsel) bleiben unberührt.',
    ] },
    { h: '§ 7 Verfügbarkeit, Wartung, Weiterentwicklung', p: [
      '(1) Der Anbieter stellt die Software mit einer Verfügbarkeit von 99 % im Monatsmittel am Übergabepunkt bereit.',
      '(2) Nicht als Ausfall zählen: angekündigte oder zur Abwehr akuter Gefahren notwendige Wartungsarbeiten (möglichst zwischen 20:00 und 6:00 Uhr), Störungen außerhalb des Einflussbereichs des Anbieters (höhere Gewalt, Ausfälle des Internets, der App-Stores, der Push-Dienste oder des E-Mail-Anbieters des Kunden) sowie Störungen, die der Kunde zu vertreten hat.',
      '(3) KI-Funktionen, die Adresssuche und die Zahlungsabwicklung werden von Dritten erbracht. Der Anbieter bindet sie sorgfältig ein, sagt für sie aber keine bestimmte Verfügbarkeit zu. Die Software bleibt auch ohne sie nutzbar.',
      '(4) Der Anbieter entwickelt die Software weiter und darf Funktionen ändern, ergänzen oder ersetzen, soweit der Vertragszweck gewahrt bleibt. Entfällt eine wesentliche Funktion des gebuchten Pakets ersatzlos, kündigt er dies mindestens sechs Wochen vorher in Textform an; der Kunde kann dann zum Zeitpunkt der Änderung kündigen und erhält im Voraus gezahlte Entgelte anteilig zurück.',
      '(5) Als Vorschau oder Test gekennzeichnete Funktionen werden ohne Zusage bereitgestellt und können jederzeit geändert oder eingestellt werden.',
    ] },
    { h: '§ 8 Pflichten des Kunden', p: [
      '(1) Der Kunde hält Zugangsdaten geheim, verwendet sichere Passwörter, schützt seine Geräte und meldet einen Verdacht auf Missbrauch unverzüglich. Die Anmeldung in zwei Schritten wird empfohlen. Handlungen der von ihm zugelassenen Nutzer werden dem Kunden zugerechnet.',
      '(2) Der Kunde ist allein verantwortlich für Inhalt, Richtigkeit und Vollständigkeit seiner Eingaben und Unterlagen sowie für die Einhaltung der für ihn geltenden steuer-, handels-, arbeits- und datenschutzrechtlichen Pflichten. Dazu gehören insbesondere die Ordnungsmäßigkeit der Buchführung und der Aufbewahrung (GoBD, § 147 AO, § 257 HGB), die Pflichtangaben auf Rechnungen (§§ 14, 14a UStG), die Pflichten zur elektronischen Rechnung, Meldungen und Erklärungen gegenüber Behörden, die Aufzeichnung der Arbeitszeit und die Führung eines Fahrtenbuchs.',
      '(3) Der Kunde prüft die von der Software berechneten oder vorgeschlagenen Werte (zum Beispiel Steuerbeträge, Auswertungen, Zahlen für die Umsatzsteuer-Voranmeldung, Exportdateien für die Steuerberatung) vor der Verwendung auf Plausibilität.',
      '(4) Der Kunde sichert seine Daten in angemessenen Abständen über die Exportfunktionen, insbesondere vor dem Ende des Vertrags. Die Software ist nach Vertragsende kein Archiv; die gesetzlichen Aufbewahrungspflichten erfüllt der Kunde selbst.',
      '(5) Unzulässig ist es, rechtswidrige Inhalte oder Schadsoftware zu speichern oder zu versenden; Sicherheits- und Nutzungsgrenzen zu umgehen; die Software automatisiert in einem Umfang abzufragen, der den Betrieb beeinträchtigt; sie Dritten außerhalb des eigenen Unternehmens zu überlassen oder weiterzuvermieten; sie zu dekompilieren oder nachzubauen, soweit das Gesetz dies nicht zwingend erlaubt; ohne Zustimmung Last- oder Eindringtests durchzuführen.',
      '(6) Setzt der Kunde die Zeiterfassung mit Standortprüfung, die Anwesenheitsprüfung, das Fahrtenbuch oder die Personalfunktionen ein, ist er als Arbeitgeber dafür verantwortlich, dass dies rechtmäßig geschieht. Er informiert seine Beschäftigten nach Art. 13 DSGVO, wählt nur erforderliche und verhältnismäßige Einstellungen, beteiligt einen bestehenden Betriebsrat (§ 87 Abs. 1 Nr. 6 BetrVG) und führt, soweit erforderlich, eine Datenschutz-Folgenabschätzung durch. Hinweistexte, die die Software dafür bereitstellt, sind Arbeitshilfen und keine Rechtsberatung.',
      '(7) Ob eine Behörde Unterlagen aus der Software anerkennt (zum Beispiel das Finanzamt ein Fahrtenbuch oder einen Arbeitszeitnachweis), entscheidet die Behörde im Einzelfall. Der Anbieter sagt eine solche Anerkennung nicht zu.',
      '(8) Der Kunde stellt den Anbieter von Ansprüchen Dritter frei, die auf einer von ihm zu vertretenden rechtswidrigen Nutzung der Software, auf seinen Inhalten oder auf einer Verletzung dieser Pflichten beruhen, und trägt die angemessenen Kosten der Rechtsverteidigung.',
      '(9) Bei einem konkreten Verdacht auf eine erhebliche Pflichtverletzung, auf Missbrauch eines Zugangs oder auf rechtswidrige Inhalte darf der Anbieter den betroffenen Zugang oder Inhalt vorübergehend sperren. Er berücksichtigt dabei die Interessen des Kunden, informiert ihn unverzüglich mit Begründung und hebt die Sperre auf, sobald der Verdacht ausgeräumt ist.',
    ] },
    { h: '§ 9 KI-Funktionen', p: [
      '(1) Die Software enthält Funktionen, die auf Sprachmodellen eines Drittanbieters beruhen (zum Beispiel Lesen, Zusammenfassen und Übersetzen von Dokumenten, Auslesen von Belegen, Fragen zu einem Dokument, Entwürfe für Antwortschreiben). Sie sind in der Oberfläche als KI gekennzeichnet.',
      '(2) Ausgaben der KI werden automatisch erzeugt und können unrichtig, unvollständig oder veraltet sein. Sie sind Lese-, Übersetzungs- und Formulierungshilfen und keine Rechts-, Steuer- oder sonstige Beratung. Der Kunde prüft jede Ausgabe, bevor er sie verwendet, insbesondere Fristen, Beträge, ausgelesene Belegdaten und Entwürfe für Schreiben.',
      '(3) Entwürfe für Schreiben werden nie automatisch versendet. Über Inhalt und Versand entscheidet allein der Kunde. In Angelegenheiten mit rechtlichen Folgen (zum Beispiel Bußgeldbescheide, Fristen, Kündigungen, Widersprüche) holt der Kunde bei Bedarf fachkundigen Rat ein.',
      '(4) Der Kunde gibt nur Inhalte in die KI-Funktionen, zu deren Verarbeitung er berechtigt ist. Er nutzt sie nicht für Zwecke, die die Verordnung (EU) 2024/1689 als verboten oder als hochriskant einstuft (insbesondere nicht zur Auswahl, Bewertung oder Überwachung von Beschäftigten), und versucht nicht, Schutzmechanismen zu umgehen.',
      '(5) Ein Anspruch auf ein bestimmtes Modell oder einen bestimmten Dienstleister besteht nicht. Für einen Wechsel des Dienstleisters gilt das Verfahren des Vertrags zur Auftragsverarbeitung.',
    ] },
    { h: '§ 10 Nutzungsrechte, Daten des Kunden', p: [
      '(1) Der Kunde erhält für die Dauer des Vertrags das einfache, nicht übertragbare und nicht unterlizenzierbare Recht, die Software im Umfang des gebuchten Pakets für eigene betriebliche Zwecke zu nutzen. Alle weiteren Rechte an Software, Dokumentation, Gestaltung und Kennzeichen verbleiben beim Anbieter.',
      '(2) Die Daten des Kunden bleiben seine Daten. Der Anbieter nutzt sie nur, soweit es für die Erbringung der Leistung erforderlich ist. Statistische Angaben über die Nutzung, die keinen Rückschluss auf den Kunden oder auf Personen zulassen, darf der Anbieter zur Verbesserung der Software verwenden.',
      '(3) Anregungen des Kunden zur Software darf der Anbieter ohne Vergütung umsetzen.',
    ] },
    { h: '§ 11 Mängel', p: [
      '(1) Der Kunde meldet Mängel in Textform und beschreibt sie so, dass sie nachvollzogen werden können. Der Anbieter beseitigt Mängel in angemessener Frist; die Art der Beseitigung bestimmt er. Als Beseitigung gilt auch eine zumutbare Umgehungslösung.',
      '(2) Die verschuldensunabhängige Haftung für Mängel, die bereits bei Vertragsschluss vorhanden waren (§ 536a Abs. 1 Alt. 1 BGB), ist ausgeschlossen.',
      '(3) Eine Minderung setzt voraus, dass der Kunde den Mangel angezeigt hat. Eine Kündigung wegen Nichtgewährung des vertragsgemäßen Gebrauchs ist erst zulässig, wenn der Anbieter den Mangel innerhalb einer angemessenen Frist nicht beseitigt hat.',
      '(4) Für die kostenlose Testphase gelten für Mängel die Regeln der Leihe entsprechend (§§ 599, 600 BGB): Der Anbieter hat nur Vorsatz und grobe Fahrlässigkeit zu vertreten.',
    ] },
    { h: '§ 12 Haftung', p: [
      '(1) Der Anbieter haftet unbeschränkt bei Vorsatz und grober Fahrlässigkeit, bei Verletzung von Leben, Körper oder Gesundheit, nach dem Produkthaftungsgesetz sowie im Umfang einer von ihm übernommenen Garantie.',
      '(2) Bei leichter Fahrlässigkeit haftet der Anbieter nur, wenn eine wesentliche Vertragspflicht verletzt ist, also eine Pflicht, deren Erfüllung die ordnungsgemäße Durchführung des Vertrags überhaupt erst ermöglicht und auf deren Einhaltung der Kunde regelmäßig vertrauen darf. In diesem Fall ist die Haftung auf den vertragstypischen, bei Vertragsschluss vorhersehbaren Schaden begrenzt.',
      '(3) Im Übrigen ist die Haftung des Anbieters ausgeschlossen.',
      '(4) Für den Verlust von Daten haftet der Anbieter im Rahmen der vorstehenden Absätze nur in Höhe des Aufwands, der für die Wiederherstellung erforderlich wäre, wenn der Kunde seine Daten in angemessenen Abständen über die Exportfunktionen gesichert hätte.',
      '(5) Während der kostenlosen Testphase haftet der Anbieter nur für Vorsatz und grobe Fahrlässigkeit; Absatz 1 bleibt unberührt.',
      '(6) Die vorstehenden Regelungen gelten auch zugunsten der gesetzlichen Vertreter, Beschäftigten und Erfüllungsgehilfen des Anbieters.',
      '(7) Ansprüche des Kunden verjähren in einem Jahr ab dem gesetzlichen Verjährungsbeginn; das gilt nicht in den Fällen des Absatzes 1.',
      '(8) Keine Partei haftet für die Nichterfüllung ihrer Pflichten, soweit diese auf Umständen beruht, die sie nicht zu vertreten hat und die sie mit zumutbarer Sorgfalt nicht abwenden konnte (höhere Gewalt).',
    ] },
    { h: '§ 13 Datenschutz, Vertraulichkeit, Berufsgeheimnisse', p: [
      '(1) Soweit der Anbieter für den Kunden personenbezogene Daten verarbeitet, gilt der Vertrag zur Auftragsverarbeitung nach Art. 28 DSGVO („AVV“). Er wird mit der Registrierung geschlossen und ist Bestandteil dieses Vertrags.',
      '(2) Beide Parteien behandeln vertrauliche Informationen der anderen Partei, die ihnen im Zusammenhang mit dem Vertrag bekannt werden, vertraulich und verwenden sie nur für dessen Durchführung. Die Pflicht gilt drei Jahre über das Vertragsende hinaus; für Geschäftsgeheimnisse gilt sie, solange diese geheim sind. Ausgenommen sind Informationen, die allgemein bekannt sind, rechtmäßig von Dritten erlangt wurden oder aufgrund Gesetzes oder behördlicher Anordnung offengelegt werden müssen.',
      '(3) Unterliegt der Kunde einer beruflichen Schweigepflicht (§ 203 StGB), verpflichtet sich der Anbieter, fremde Geheimnisse nur insoweit zur Kenntnis zu nehmen, wie es für die Leistung erforderlich ist, und alle von ihm eingesetzten Personen und weiteren Dienstleister in Textform zur Verschwiegenheit zu verpflichten und über die Strafbarkeit einer Verletzung zu belehren.',
      '(4) Der Anbieter nennt den Kunden nur mit dessen Zustimmung als Referenz.',
    ] },
    { h: '§ 14 Schutzrechte Dritter', p: [
      'Macht ein Dritter geltend, die vertragsgemäße Nutzung der Software verletze seine Schutzrechte, informiert der Kunde den Anbieter unverzüglich und überlässt ihm die Abwehr. Der Anbieter wird nach seiner Wahl das Nutzungsrecht verschaffen, die Software so ändern, dass sie keine Rechte mehr verletzt, oder – wenn beides nicht zumutbar ist – den Vertrag beenden und im Voraus gezahlte Entgelte anteilig erstatten. Für Schadensersatz gilt § 12.',
    ] },
    { h: '§ 15 Daten nach Vertragsende', p: [
      '(1) Der Kunde kann seine Daten während der Laufzeit jederzeit selbst exportieren (§ 17 Abs. 5).',
      '(2) Nach dem Ende des Vertrags oder der Testphase bleibt das Konto gesperrt bestehen; Abonnement, Datenexport und Kontoverwaltung bleiben erreichbar. Der Kunde kann das Konto jederzeit selbst löschen; damit werden alle Inhalte endgültig gelöscht, Sicherungskopien innerhalb von 14 Tagen überschrieben.',
      `(3) Konten ohne laufendes Abonnement, die ${c.archiveDays} Tage nicht genutzt wurden, werden archiviert und bei der nächsten Anmeldung wiederhergestellt.`,
      '(4) Der Anbieter darf ein Konto ohne laufendes Abonnement frühestens zwölf Monate nach Vertragsende endgültig löschen, wenn er dies mindestens 30 Tage vorher per E-Mail an die Adresse des Inhabers angekündigt hat.',
    ] },
    { h: '§ 16 Änderungen dieser Bedingungen', p: [
      '(1) Der Anbieter darf diese Bedingungen ändern, wenn ein sachlicher Grund vorliegt (insbesondere Änderungen der Rechtslage oder der Rechtsprechung, neue oder geänderte Funktionen, Schließen von Regelungslücken) und das Verhältnis von Leistung und Gegenleistung nicht zum Nachteil des Kunden verschoben wird.',
      '(2) Änderungen teilt der Anbieter mindestens sechs Wochen vor ihrem Wirksamwerden in Textform mit. Sie gelten als angenommen, wenn der Kunde nicht innerhalb von sechs Wochen nach Zugang in Textform widerspricht; darauf und auf die Folgen des Schweigens weist der Anbieter in der Mitteilung besonders hin.',
      '(3) Widerspricht der Kunde, gilt die bisherige Fassung fort. Der Anbieter kann den Vertrag dann mit einer Frist von einem Monat zum Ende eines Abrechnungszeitraums kündigen und erstattet im Voraus gezahlte Entgelte anteilig.',
    ] },
    { h: '§ 17 Anbieterwechsel, Datenexport und Löschung (Verordnung (EU) 2023/2854 – Data Act)', p: [
      '(1) Der Kunde kann jederzeit verlangen, zu einem anderen Anbieter eines gleichartigen Dienstes oder in eine eigene IT-Umgebung zu wechseln oder seine exportierbaren Daten und digitalen Vermögenswerte löschen zu lassen. Die Mitteilung erfolgt in Textform an die im Impressum genannte E-Mail-Adresse.',
      '(2) Die Ankündigungsfrist beträgt höchstens zwei Monate. Daran schließt sich ein Übergangszeitraum von höchstens 30 Kalendertagen an, in dem der Anbieter den Kunden und von ihm beauftragte Dritte beim Wechsel angemessen unterstützt, den Dienst unverändert weiter erbringt, ein hohes Sicherheitsniveau aufrechterhält und über ihm bekannte Risiken für die unterbrechungsfreie Nutzung informiert. Ist der Übergangszeitraum technisch nicht einzuhalten, teilt der Anbieter dies innerhalb von 14 Arbeitstagen nach dem Wechselverlangen mit Begründung mit und nennt einen längeren Zeitraum von höchstens sieben Monaten. Der Kunde kann den Übergangszeitraum einmal um einen für ihn angemessenen Zeitraum verlängern.',
      '(3) Nach dem Übergangszeitraum kann der Kunde seine Daten mindestens weitere 30 Kalendertage abrufen. Danach löscht der Anbieter alle exportierbaren Daten und digitalen Vermögenswerte des Kunden, soweit keine gesetzliche Pflicht zur Aufbewahrung besteht.',
      '(4) Der Vertrag gilt als beendet, sobald der Wechsel vollzogen ist oder – bei verlangter Löschung – die Ankündigungsfrist abgelaufen ist; der Anbieter bestätigt die Beendigung. Bis dahin angefallene Entgelte bleiben geschuldet. Entgelte, die für eine fest vereinbarte Laufzeit (jährliche Zahlung) bereits gezahlt wurden, werden bei einem Wechsel vor Ablauf dieser Laufzeit nicht erstattet. Wechselentgelte erhebt der Anbieter nicht.',
      '(5) Exportierbar sind alle Daten, die der Kunde eingegeben oder hochgeladen hat, und die daraus erzeugten Unterlagen. Die Software stellt sie in gängigen, strukturierten und maschinenlesbaren Formaten bereit: vollständige Datensicherung des Unternehmens als ZIP-Archiv mit der Datenbank (SQLite) und allen Dateien in ihrem Originalformat; Buchungslisten, Arbeitszeitnachweise und Fahrtenbücher als CSV und PDF; Rechnungen als PDF mit eingebetteten Rechnungsdaten nach EN 16931 (ZUGFeRD) und als XRechnung (XML); Buchungsstapel im DATEV-Format (EXTF). Nicht exportierbar sind die Software selbst und Daten, die allein die interne Funktionsweise des Dienstes betreffen.',
      '(6) Die Daten werden im Rechenzentrum Frankfurt am Main gespeichert. Der Hosting-Dienstleister hat seinen Sitz in den USA; zum Schutz vor einem unzulässigen staatlichen Zugriff aus einem Drittland bestehen vertragliche Zusagen des Dienstleisters, Verschlüsselung der Übertragung und die im Vertrag zur Auftragsverarbeitung beschriebenen Maßnahmen.',
    ] },
    { h: '§ 18 Speicherung fremder Inhalte, Meldungen (Verordnung (EU) 2022/2065 – Digital Services Act)', p: [
      '(1) Der Anbieter speichert Inhalte im Auftrag des Kunden und überwacht sie nicht allgemein. Inhalte, die gegen Gesetze oder gegen § 8 Abs. 5 verstoßen, dürfen nicht gespeichert werden.',
      '(2) Meldungen über mutmaßlich rechtswidrige Inhalte nimmt die im Impressum genannte zentrale Kontaktstelle entgegen. Der Anbieter prüft sie zeitnah, sorgfältig und ohne Willkür.',
      '(3) Sperrt oder entfernt der Anbieter einen Inhalt oder beschränkt er ein Konto, teilt er dem Kunden die Entscheidung mit einer klaren Begründung mit (Tatsachen, Rechtsgrundlage oder verletzte Vertragsbestimmung, Hinweis auf Rechtsbehelfe). Der Kunde kann der Entscheidung per E-Mail an die Kontaktstelle widersprechen; über den Widerspruch entscheidet eine Person, nicht allein ein automatisches Verfahren. Der Rechtsweg bleibt offen.',
    ] },
    { h: '§ 19 Übertragung des Vertrags', p: [
      'Der Anbieter darf den Vertrag mit allen Rechten und Pflichten auf ein mit ihm verbundenes Unternehmen oder auf einen Rechtsnachfolger übertragen, der den Dienst fortführt (zum Beispiel bei Gründung einer Gesellschaft). Er kündigt die Übertragung mindestens vier Wochen vorher in Textform an. Der Kunde kann den Vertrag dann zum Zeitpunkt der Übertragung kündigen und erhält im Voraus gezahlte Entgelte anteilig zurück.',
    ] },
    { h: '§ 20 Schlussbestimmungen', p: [
      '(1) Es gilt das Recht der Bundesrepublik Deutschland unter Ausschluss des UN-Kaufrechts.',
      '(2) Ist der Kunde Kaufmann, juristische Person des öffentlichen Rechts oder öffentlich-rechtliches Sondervermögen, oder hat er keinen allgemeinen Gerichtsstand in Deutschland, ist ausschließlicher Gerichtsstand der Sitz des Anbieters. Der Anbieter darf auch am Sitz des Kunden klagen.',
      '(3) Erklärungen nach diesem Vertrag bedürfen der Textform (zum Beispiel E-Mail), soweit nicht eine strengere Form gesetzlich vorgeschrieben ist. Mitteilungen des Anbieters gehen an die im Konto hinterlegte E-Mail-Adresse des Inhabers; der Kunde hält sie aktuell.',
      '(4) Sollte eine Bestimmung dieser Bedingungen unwirksam sein oder werden, bleibt die Wirksamkeit der übrigen Bestimmungen unberührt. An die Stelle der unwirksamen Bestimmung tritt die gesetzliche Regelung.',
      `(5) Anbieter: ${f.name}, ${f.address}, E-Mail: ${f.email}.`,
    ] },
  ];
}

// ─────────────────────────── Auftragsverarbeitungsvertrag ───────────────────────────

/** Data-processing agreement (Art. 28 GDPR) with its annexes — accepted by the owner at sign-up. */
export function avv(o: Operator, c: LegalCfg): Section[] {
  const f = fill(o);
  const app = c.app;
  return [
    { p: [`Fassung ${c.avvVersion}. Dieser Vertrag wird zwischen dem Kunden („Verantwortlicher“) und ${f.name}, ${f.address} („Auftragsverarbeiter“) geschlossen. Er kommt mit der Registrierung zustande und konkretisiert die datenschutzrechtlichen Pflichten aus dem Nutzungsvertrag über ${app}.`] },
    { h: '§ 1 Gegenstand und Dauer', p: [
      `(1) Der Auftragsverarbeiter stellt dem Verantwortlichen die Software ${app} bereit und verarbeitet dabei personenbezogene Daten im Auftrag und nach Weisung des Verantwortlichen (Art. 28 DSGVO).`,
      '(2) Der Vertrag gilt für die Dauer des Nutzungsvertrags und darüber hinaus, solange der Auftragsverarbeiter noch Daten des Verantwortlichen speichert.',
    ] },
    { h: '§ 2 Art und Zweck der Verarbeitung, Daten, betroffene Personen', p: [
      '(1) Zweck: Speichern, Anzeigen, Auswerten, Versenden und Exportieren der Buchhaltungs-, Geschäfts- und Personalunterlagen des Verantwortlichen (Rechnungen und Angebote, Belege, Kundenverwaltung, Kassenbuch, Kontoauszüge, Dokumente und Verträge, Erinnerungen, Firmenpostfach, Personalakten, Arbeitszeiterfassung mit Prüfung des Einsatzortes, Einsatzplanung, Fahrtenbuch) sowie – auf Auslösung durch den Verantwortlichen – das Lesen, Übersetzen und Beantworten von Dokumenten mit KI.',
      '(2) Arten von Daten: Namen und Kontaktdaten; Rechnungs-, Zahlungs- und Belegdaten; Bankverbindungen; Vertrags- und Dokumentinhalte; Inhalte von E-Mails; Beschäftigtendaten (Stammdaten, Vertragsdaten, Lohn- und Abrechnungsdaten, Steuer- und Sozialversicherungsmerkmale, Abwesenheiten, Arbeitszeiten, Standort bei Beginn und Ende der Arbeitszeit, Anwesenheit am Einsatzort, Fahrten mit Dienstfahrzeugen); Anmelde- und Protokolldaten der Nutzer.',
      '(3) Besondere Kategorien (Art. 9 DSGVO) können enthalten sein, soweit der Verantwortliche sie speichert, zum Beispiel Angaben zu Krankheit in Personalunterlagen oder Angaben zur Religionszugehörigkeit in Lohnunterlagen.',
      '(4) Betroffene Personen: Kunden, Lieferanten, Geschäftspartner und deren Ansprechpartner, Beschäftigte und Bewerber des Verantwortlichen, Nutzer der Software, in Dokumenten genannte Dritte.',
    ] },
    { h: '§ 3 Weisungen', p: [
      '(1) Der Auftragsverarbeiter verarbeitet die Daten ausschließlich auf dokumentierte Weisung des Verantwortlichen, auch in Bezug auf Übermittlungen in ein Drittland, es sei denn, er ist nach Unionsrecht oder dem Recht eines Mitgliedstaats zu einer Verarbeitung verpflichtet; in diesem Fall teilt er dies vor der Verarbeitung mit, soweit das Recht dies nicht verbietet.',
      '(2) Weisungen sind dieser Vertrag, der Nutzungsvertrag und die Bedienung der Software durch den Verantwortlichen und seine Nutzer. Weitere Weisungen erteilt der Verantwortliche in Textform.',
      '(3) Hält der Auftragsverarbeiter eine Weisung für rechtswidrig, weist er den Verantwortlichen unverzüglich darauf hin und darf die Ausführung aussetzen, bis sie bestätigt oder geändert ist.',
    ] },
    { h: '§ 4 Pflichten des Auftragsverarbeiters', p: [
      '(1) Vertraulichkeit: Alle zur Verarbeitung befugten Personen sind zur Vertraulichkeit verpflichtet oder unterliegen einer gesetzlichen Verschwiegenheitspflicht. Die Pflicht besteht nach Ende ihrer Tätigkeit fort.',
      '(2) Sicherheit: Der Auftragsverarbeiter trifft die in Anlage 2 beschriebenen technischen und organisatorischen Maßnahmen nach Art. 32 DSGVO. Er darf sie weiterentwickeln, solange das Schutzniveau nicht sinkt.',
      '(3) Unterstützung: Er unterstützt den Verantwortlichen mit geeigneten Funktionen der Software und auf Anfrage dabei, Anträge betroffener Personen zu beantworten (Auskunft, Berichtigung, Löschung, Einschränkung, Datenübertragbarkeit, Widerspruch) und die Pflichten nach Art. 32 bis 36 DSGVO zu erfüllen. Anträge betroffener Personen, die bei ihm eingehen, leitet er unverzüglich weiter und beantwortet sie nicht selbst.',
      '(4) Verletzungen des Schutzes personenbezogener Daten meldet er dem Verantwortlichen unverzüglich, nachdem sie ihm bekannt geworden sind, möglichst innerhalb von 48 Stunden, mit den Angaben nach Art. 33 Abs. 3 DSGVO, soweit sie vorliegen, und reicht fehlende Angaben nach.',
      '(5) Er führt ein Verzeichnis der Verarbeitungstätigkeiten nach Art. 30 Abs. 2 DSGVO und arbeitet auf Anfrage mit der Aufsichtsbehörde zusammen.',
      '(6) Er verarbeitet die Daten nicht für eigene Zwecke. § 10 Abs. 2 Satz 3 der AGB (Statistik ohne Personenbezug) bleibt unberührt.',
    ] },
    { h: '§ 5 Pflichten des Verantwortlichen', p: [
      '(1) Der Verantwortliche ist für die Rechtmäßigkeit der Verarbeitung und für die Wahrung der Rechte der betroffenen Personen verantwortlich. Er stellt sicher, dass für alle Daten, die er in der Software verarbeitet, eine Rechtsgrundlage besteht, und informiert die betroffenen Personen.',
      '(2) Für die Zeiterfassung mit Standortprüfung, die Anwesenheitsprüfung und das Fahrtenbuch gilt § 8 Abs. 6 der AGB.',
      '(3) Er vergibt Zugänge und Berechtigungen in eigener Verantwortung und entzieht sie, wenn sie nicht mehr benötigt werden.',
    ] },
    { h: '§ 6 Unterauftragsverarbeiter', p: [
      '(1) Der Verantwortliche erteilt die allgemeine Genehmigung, weitere Auftragsverarbeiter einzusetzen. Die bei Vertragsschluss eingesetzten stehen in Anlage 1.',
      '(2) Über jede beabsichtigte Hinzuziehung oder Ersetzung informiert der Auftragsverarbeiter mindestens 30 Tage vorher per E-Mail. Der Verantwortliche kann aus wichtigem datenschutzrechtlichem Grund innerhalb von 14 Tagen widersprechen. Lässt sich der Widerspruch nicht ausräumen, kann jede Partei den Nutzungsvertrag zum Zeitpunkt der Änderung kündigen; im Voraus gezahlte Entgelte werden anteilig erstattet.',
      '(3) Der Auftragsverarbeiter erlegt jedem Unterauftragsverarbeiter vertraglich dieselben Datenschutzpflichten auf, die in diesem Vertrag festgelegt sind, und haftet dem Verantwortlichen für dessen Pflichtverletzungen.',
    ] },
    { h: '§ 7 Übermittlung in Drittländer', p: [
      '(1) Die Daten werden in einem Rechenzentrum in der Europäischen Union (Frankfurt am Main) gespeichert.',
      '(2) Soweit Unterauftragsverarbeiter ihren Sitz in einem Drittland haben oder von dort zugreifen können, erfolgt die Übermittlung nur, wenn die Voraussetzungen der Art. 44 ff. DSGVO erfüllt sind: auf Grundlage eines Angemessenheitsbeschlusses (einschließlich des EU-U.S. Data Privacy Framework für zertifizierte Empfänger) oder der Standardvertragsklauseln der Europäischen Kommission mit den erforderlichen ergänzenden Maßnahmen.',
      '(3) KI-Funktionen: Inhalte, die der Verantwortliche an die KI gibt, werden für die einzelne Anfrage an den in Anlage 1 genannten Dienstleister in den USA übermittelt. Der Verantwortliche löst jede dieser Übermittlungen selbst aus bzw. hat sie mit der Wahl des Pakets eingerichtet; er kann die Funktionen jederzeit ungenutzt lassen.',
    ] },
    { h: '§ 8 Nachweise und Kontrollen', p: [
      '(1) Der Auftragsverarbeiter stellt dem Verantwortlichen auf Anfrage alle Informationen zur Verfügung, die zum Nachweis der Einhaltung dieses Vertrags und des Art. 28 DSGVO erforderlich sind, insbesondere eine aktuelle Beschreibung der Maßnahmen nach Anlage 2 und vorhandene Nachweise der Unterauftragsverarbeiter (Zertifikate, Prüfberichte).',
      '(2) Reichen diese Informationen im Einzelfall nicht aus, ermöglicht er Überprüfungen einschließlich Inspektionen durch den Verantwortlichen oder einen von ihm beauftragten, zur Verschwiegenheit verpflichteten Prüfer. Sie finden nach Ankündigung mit einer Frist von mindestens 30 Tagen zu den üblichen Geschäftszeiten und ohne Störung des Betriebs statt, höchstens einmal je Kalenderjahr, es sei denn, es besteht ein konkreter Anlass. Einblick in Daten anderer Kunden wird nicht gewährt.',
      '(3) Jede Partei trägt ihre eigenen Kosten. Für Unterstützungsleistungen, die über einen Arbeitstag je Kalenderjahr hinausgehen und nicht auf einem Verstoß des Auftragsverarbeiters beruhen, kann er eine angemessene Vergütung verlangen.',
    ] },
    { h: '§ 9 Löschung und Rückgabe', p: [
      '(1) Der Verantwortliche kann seine Daten jederzeit vollständig exportieren (Einstellungen → Datensicherung) und einzelne Daten oder das gesamte Konto selbst löschen.',
      '(2) Nach Ende des Nutzungsvertrags löscht der Auftragsverarbeiter die Daten des Verantwortlichen nach dessen Wahl bzw. nach den Regeln der §§ 15 und 17 der AGB, sofern keine gesetzliche Pflicht zur Speicherung besteht. Sicherungskopien werden innerhalb von 14 Tagen nach der Löschung überschrieben.',
    ] },
    { h: '§ 10 Haftung, Schlussbestimmungen', p: [
      '(1) Für die Haftung gelten Art. 82 DSGVO und im Verhältnis der Parteien die Regelungen der AGB.',
      '(2) Bei Widersprüchen zwischen diesem Vertrag und den AGB geht für Fragen des Datenschutzes dieser Vertrag vor.',
      '(3) Änderungen dieses Vertrags teilt der Auftragsverarbeiter nach dem Verfahren des § 16 der AGB mit.',
      '(4) Es gilt deutsches Recht.',
    ] },
    { h: 'Anlage 1 – Unterauftragsverarbeiter', p: [
      'Render Services, Inc., 525 Brannan Street, San Francisco, CA 94107, USA – Hosting der Anwendung, der Datenbanken und der Dateien; Speicherort Frankfurt am Main. Übermittlungsgrundlage für Zugriffe aus den USA: Standardvertragsklauseln und, soweit zertifiziert, EU-U.S. Data Privacy Framework.',
      'Anthropic, PBC, 548 Market Street, San Francisco, CA 94104, USA – KI-Funktionen (Lesen, Zusammenfassen, Übersetzen, Erklären, Auslesen von Belegen, Antwortentwürfe); nur für Inhalte, die der Verantwortliche an die KI gibt. Übermittlungsgrundlage: Standardvertragsklauseln. Keine Verwendung der Inhalte zum Training der Modelle nach den kommerziellen Bedingungen des Dienstleisters.',
      `E-Mail-Versand von Systemnachrichten (Bestätigungs- und Passwort-Links, Einladungen, Zahlungshinweise): ${f.mail}.`,
      'OpenStreetMap Foundation, Cambridge, Vereinigtes Königreich – Adresssuche für Einsatzorte; übermittelt wird nur die Anschrift des Einsatzortes. Angemessenheitsbeschluss für das Vereinigte Königreich.',
      'Push-Dienste der Browser- und Gerätehersteller (Apple, Google, Mozilla, Microsoft) – Zustellung von Erinnerungen; übertragen werden nur Titel und Text.',
      'Kein Unterauftragsverarbeiter, sondern eigener Verantwortlicher bzw. eigener Dienstleister des Kunden: Stripe Payments Europe, Ltd., Irland (Abrechnung des Abonnements; erhält keine Buchhaltungsinhalte) und der E-Mail-Anbieter, bei dem der Kunde sein Firmenpostfach führt (die Software ruft die E-Mails dort im Auftrag des Kunden ab).',
    ] },
    { h: 'Anlage 2 – Technische und organisatorische Maßnahmen (Art. 32 DSGVO)', p: [
      'Trennung: Jedes Unternehmen hat eine eigene Datenbank und eigene Dateiordner. Jede Anfrage wird serverseitig fest dem Unternehmen des angemeldeten Nutzers zugeordnet; ein Zugriff auf Daten anderer Unternehmen ist technisch ausgeschlossen.',
      'Zutritt: Die Systeme stehen in Rechenzentren des Hosting-Dienstleisters mit Zutrittskontrolle; der Auftragsverarbeiter betreibt keine eigenen Server.',
      'Zugang: Anmeldung mit E-Mail-Adresse bzw. Anmeldekennung und Passwort (nur als bcrypt-Hash gespeichert), Bestätigung der E-Mail-Adresse, optionale Anmeldung in zwei Schritten (TOTP), Sperre nach wiederholten Fehlversuchen, begrenzte Sitzungsdauer.',
      'Zugriff: Rollen (Inhaber, Team, Steuerberatung nur lesend, Beschäftigte nur eigene Zeiterfassung und Fahrten); der Inhaber legt je Person die Bereiche fest; der Server prüft jede Anfrage gegen Rolle, Berechtigung und gebuchtes Paket.',
      'Weitergabe: Übertragung ausschließlich verschlüsselt (TLS); Zugangsdaten zu Postfächern, Zugriffstoken und Geheimnisse der Zwei-Schritt-Anmeldung zusätzlich verschlüsselt gespeichert (AES-256-GCM); Schutz gegen Cross-Site-Request-Forgery; restriktive Content-Security-Policy.',
      'Eingabe: Änderungsprotokoll im Kundenkonto (wer hat was wann geändert); ausgestellte Rechnungen werden unveränderlich gespeichert; Änderungen an Arbeitszeiten und Fahrten nur mit Begründung und mit Protokoll der alten und neuen Werte.',
      'Verfügbarkeit: tägliche Sicherung mit 14 Tagen Aufbewahrung, vollständiger Export und Wiederherstellung durch den Kunden, Überwachung von Fehlern und Speicherplatz, Begrenzung der Anfragen je Zeitraum.',
      'Schutz vor Schadinhalten: hochgeladene Dateien werden auf ihren tatsächlichen Typ geprüft; E-Mails und XML-Dateien werden ohne aktive Inhalte verarbeitet; ausgehende Verbindungen zu internen Netzen sind gesperrt.',
      'KI: Übermittlung nur einzelner, vom Nutzer ausgelöster Anfragen; Kontingente je Unternehmen; Ausgaben werden als Vorschlag angezeigt und nie automatisch versendet oder verbucht.',
      'Datensparsamkeit: keine Analyse- und Werbedienste; Standort nur bei Beginn und Ende der Arbeitszeit bzw. als Anwesenheitsstatus, keine Wegstrecken; Löschung der Koordinaten nach der eingestellten Frist; Sicherheitsprotokolle 90 Tage.',
      'Organisation: Zugriff des Betreibers auf Kundendaten nur zur Fehlerbehebung und auf Anfrage des Kunden; Verpflichtung aller eingesetzten Personen auf Vertraulichkeit; Verfahren für die Meldung von Datenschutzverletzungen; regelmäßige Überprüfung der Maßnahmen und automatisierte Tests vor jeder Veröffentlichung.',
    ] },
    { h: 'Anlage 3 – Kontakt', p: [
      `Auftragsverarbeiter: ${f.name}, ${f.address}, E-Mail: ${f.email}.`,
      'Verantwortlicher: der Inhaber des Kundenkontos unter der dort hinterlegten E-Mail-Adresse. Weisungsberechtigt sind der Inhaber und die von ihm benannten Personen.',
    ] },
  ];
}

export const TITLES: Record<string, string> = {
  imprint: 'Impressum',
  privacy: 'Datenschutzerklärung',
  terms: 'Allgemeine Geschäftsbedingungen (AGB)',
  avv: 'Vertrag zur Auftragsverarbeitung (AVV)',
  cookies: 'Cookie-Hinweise',
};
