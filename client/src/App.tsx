import React, { Suspense, lazy, useCallback, useEffect } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from './lib/api';
import Layout from './components/Layout';
import { Loading } from './components/ui';
import { splashDone } from './components/Brand';
import Login from './pages/Login';
import MonthPage from './pages/Month';
import FolderPage from './pages/Folder';
import EntryPage from './pages/Entry';
import RegisterEntry from './pages/RegisterEntry';
import InvoicesPage from './pages/Invoices';
import ClientsPage from './pages/Clients';
import ClientDetail from './pages/ClientDetail';
import SettingsPage from './pages/Settings';
import RemindersPage from './pages/Reminders';
import { currentYm } from './lib/format';
import { tr, langChosen } from './lib/i18n';
import { startNative, isNative } from './lib/native';
import { syncPush } from './lib/push';
import { startWebAlarms } from './lib/alarm';
import type { AuthState, Entry, Feature, Permission } from './lib/types';
import { can, has, isWorker } from './lib/perm';
import { LanguageGate, PlanWall } from './components/Gates';
import { SITE_LINK_KEY } from './lib/sitelink';

const InvoiceEditor = lazy(() => import('./pages/InvoiceEditor'));
const InvoiceView = lazy(() => import('./pages/InvoiceView'));
const SettingsSection = lazy(() => import('./pages/SettingsSections'));
const ReportsPage = lazy(() => import('./pages/Reports'));
const MailPage = lazy(() => import('./pages/Mail'));
const DocumentsPage = lazy(() => import('./pages/Documents'));
const DocumentView = lazy(() => import('./pages/DocumentView'));
const BillingPage = lazy(() => import('./pages/Billing'));
const Paywall = lazy(() => import('./pages/Billing').then((m) => ({ default: m.Paywall })));
const AdminPage = lazy(() => import('./pages/Admin'));
const Signup = lazy(() => import('./pages/Signup'));
const Forgot = lazy(() => import('./pages/PasswordReset').then((m) => ({ default: m.Forgot })));
const Reset = lazy(() => import('./pages/PasswordReset').then((m) => ({ default: m.Reset })));
const LegalPage = lazy(() => import('./pages/Legal'));
const VerifyPage = lazy(() => import('./pages/Verify').then((m) => ({ default: m.VerifyPage })));
const VerifyWall = lazy(() => import('./pages/Verify').then((m) => ({ default: m.VerifyWall })));
const VatReturnPage = lazy(() => import('./pages/VatReturn'));
const Landing = lazy(() => import('./pages/Landing'));
const BankPage = lazy(() => import('./pages/Bank'));
const DunningPage = lazy(() => import('./pages/Dunning'));
const RecurringPage = lazy(() => import('./pages/Recurring'));
const RecurringEditor = lazy(() => import('./pages/Recurring').then((m) => ({ default: m.RecurringEditor })));
const CashbookPage = lazy(() => import('./pages/Cashbook'));
const EmployeesPage = lazy(() => import('./pages/Employees'));
const EmployeeDetail = lazy(() => import('./pages/Employees').then((m) => ({ default: m.EmployeeDetail })));
const TimePage = lazy(() => import('./pages/Time'));
const TripsPage = lazy(() => import('./pages/Trips'));
const WorkerApp = lazy(() => import('./pages/Worker'));
const WorkerBlocked = lazy(() => import('./pages/Worker').then((m) => ({ default: m.WorkerBlocked })));
const Join = lazy(() => import('./pages/Join'));

const PUBLIC = ['/login', '/signup', '/forgot', '/reset'];

/** A new photo while the form is open: start a fresh form with it (otherwise the photo would be lost). */
function NewEntry() {
  const loc = useLocation();
  // the cash register (daily closing, register files) has a screen of its own
  if (new URLSearchParams(loc.search).get('folder') === 'register') return <RegisterEntry key={loc.key} />;
  return <EntryPage key={loc.key} />;
}

function EditEntry() {
  const { id } = useParams();
  const q = useQuery<Entry>({ queryKey: ['entry', id], queryFn: () => api(`/entries/${id}`) });
  if (q.data?.folder === 'register') return <RegisterEntry key={q.data.id} entry={q.data} />;
  return <EntryPage />;
}

export default function App() {
  const nav = useNavigate();
  const loc = useLocation();
  const auth = useQuery<AuthState>({ queryKey: ['auth'], queryFn: () => api('/auth/state'), staleTime: 60_000 });
  const refetchAuth = auth.refetch;
  const done = useCallback(() => { refetchAuth(); }, [refetchAuth]);

  useEffect(() => {
    const h = () => auth.refetch();
    window.addEventListener('gt:unauthorized', h);
    return () => window.removeEventListener('gt:unauthorized', h);
  }, [auth]);

  const user = auth.data?.user;
  const worker = isWorker(user);
  useEffect(() => {
    if (!auth.data) return;
    // The code at a work site, scanned with the phone's own camera: keep its key, then open the app as usual
    // (signed out: the login comes first, the key waits).
    const siteLink = /^\/t\/s\/([A-Za-z0-9_-]{8,40})$/.exec(loc.pathname);
    if (siteLink) {
      try { sessionStorage.setItem(SITE_LINK_KEY, siteLink[1]); } catch { /* storage blocked */ }
      nav(user ? '/' : '/login', { replace: true });
      return;
    }
    const isPublic = PUBLIC.includes(loc.pathname);
    // (the invitation page also opens on a phone that is still signed in with another account)
    const isLegal = loc.pathname.startsWith('/legal/') || loc.pathname === '/verify' || loc.pathname === '/join';
    // "/" is the marketing page for visitors in a browser (the phone apps open the login)
    const isLanding = loc.pathname === '/' && !isNative();
    if (!user && !isPublic && !isLegal && !isLanding) nav('/login', { replace: true });
    if (user && isPublic) nav('/', { replace: true });
  }, [auth.data, user, loc.pathname, nav]);

  // public pages (marketing page, login, sign-up, legal texts): every link lands at the top of its page
  useEffect(() => { if (!user) window.scrollTo(0, 0); }, [user, loc.pathname]);
  // the front page arrives with its own (long, German) title for search engines: inside the app it is just the name
  useEffect(() => { if (user) document.title = 'NIVO SMART'; }, [user]);

  // Inside the iPhone / Android app: keep the phone's alarms in step with the reminders
  useEffect(() => { if (user && !worker) startNative((url) => nav(url)); }, [user, worker, nav]);
  // In the browser: tell the server this browser again (it may have forgotten it) and ring inside the open app
  const pushKey = auth.data?.flags?.pushKey;
  useEffect(() => {
    if (!user || worker) return; // (a worker's login has no reminders and no office notifications)
    syncPush(pushKey || '');
    startWebAlarms();
  }, [user, worker, pushKey]);

  // The start screen (index.html) goes once we know who is here (after its opening has played)
  useEffect(() => { if (!auth.isLoading) splashDone(); }, [auth.isLoading]);

  if (auth.isLoading) return <Loading />;
  if (auth.isError) return <div className="p-6 text-center text-red-600">{tr('ما قدرت اتصل بالخادم. جرّب تحدّث الصفحة.')}</div>;

  // First opening on this device: the language comes before the login (the marketing page has its own button)
  const legalPage = loc.pathname.startsWith('/legal/');
  if (!user && !langChosen() && !legalPage && (isNative() || loc.pathname !== '/')) return <LanguageGate />;

  const tenant = auth.data?.tenant;
  const locked = user && tenant?.access === 'locked';
  // a section needs the owner's yes for this person, and has to be part of the company's package
  const need = (area: Permission, el: React.ReactElement, feature?: Feature) => {
    if (!can(user, area)) return <Navigate to="/month" replace />;
    return feature && !has(tenant, feature) ? <PlanWall /> : el;
  };
  // a new account works once its e-mail address is confirmed
  const unverified = !!user?.needsVerify;

  return (
    <Suspense fallback={<Loading />}>
      <Routes>
        <Route path="/login" element={<Login state={auth.data} onDone={done} />} />
        <Route path="/signup" element={<Signup onDone={done} />} />
        <Route path="/forgot" element={<Forgot />} />
        <Route path="/reset" element={<Reset onDone={done} />} />
        <Route path="/legal/:page" element={<LegalPage />} />
        <Route path="/verify" element={<VerifyPage loggedIn={!!user} onDone={done} />} />
        <Route path="/join" element={<Join onDone={() => { done(); nav('/', { replace: true }); }} />} />
        {/* A worker's login opens the clock and nothing else */}
        {user && worker && <Route path="*" element={locked || !has(tenant, 'time') ? <WorkerBlocked /> : <WorkerApp user={user} />} />}
        {!user && !isNative() && <Route path="/" element={<Landing state={auth.data} />} />}
        {user && !worker && unverified && <Route path="*" element={<VerifyWall user={user} onDone={done} />} />}
        {user && !worker && !unverified && locked && (
          <>
            <Route path="/billing" element={<div className="mx-auto max-w-2xl px-4 py-6"><BillingPage /></div>} />
            <Route path="*" element={<Paywall state={auth.data!} />} />
          </>
        )}
        {user && !worker && !unverified && !locked && (
          <Route element={<Layout />}>
            <Route index element={<Navigate to="/month" replace />} />
            <Route path="/month" element={<Navigate to={`/month/${currentYm()}`} replace />} />
            <Route path="/month/:ym" element={<MonthPage />} />
            <Route path="/month/:ym/:folder" element={<FolderPage />} />
            <Route path="/entry/new" element={<NewEntry />} />
            <Route path="/entry/:id" element={<EditEntry />} />
            <Route path="/reminders" element={need('reminders', <RemindersPage />)} />
            <Route path="/documents" element={need('documents', <DocumentsPage />, 'documents')} />
            <Route path="/documents/:id" element={need('documents', <DocumentView />, 'documents')} />
            <Route path="/invoices" element={need('invoices', <InvoicesPage />)} />
            <Route path="/invoices/new" element={need('invoices', <InvoiceEditor />)} />
            <Route path="/invoices/:id" element={need('invoices', <InvoiceView />)} />
            <Route path="/invoices/:id/edit" element={need('invoices', <InvoiceEditor />)} />
            <Route path="/reports" element={need('finance', <ReportsPage />)} />
            <Route path="/reports/vat" element={need('finance', <VatReturnPage />, 'vat')} />
            <Route path="/bank" element={need('finance', <BankPage />, 'bank')} />
            <Route path="/dunning" element={need('invoices', <DunningPage />, 'dunning')} />
            <Route path="/recurring" element={need('invoices', <RecurringPage />, 'recurring')} />
            <Route path="/recurring/new" element={need('invoices', <RecurringEditor />, 'recurring')} />
            <Route path="/recurring/:id" element={need('invoices', <RecurringEditor />, 'recurring')} />
            <Route path="/cashbook" element={need('cashbook', <CashbookPage />, 'cashbook')} />
            <Route path="/employees" element={need('employees', <EmployeesPage />, 'employees')} />
            <Route path="/employees/:id" element={need('employees', <EmployeeDetail />, 'employees')} />
            <Route path="/time" element={need('time', <TimePage />, 'time')} />
            <Route path="/trips" element={need('trips', <TripsPage />, 'trips')} />
            <Route path="/mail" element={need('mail', <MailPage />, 'mail')} />
            <Route path="/clients" element={need('clients', <ClientsPage />)} />
            <Route path="/clients/:id" element={need('clients', <ClientDetail />)} />
            <Route path="/billing" element={<BillingPage />} />
            <Route path="/admin" element={user.isAdmin ? <AdminPage /> : <Navigate to="/month" replace />} />
            <Route path="/settings" element={<SettingsPage user={user} />} />
            <Route path="/settings/:section" element={<SettingsSection />} />
            <Route path="*" element={<Navigate to="/month" replace />} />
          </Route>
        )}
        <Route path="*" element={<Loading />} />
      </Routes>
    </Suspense>
  );
}
