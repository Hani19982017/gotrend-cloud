import React from 'react';
import { Link } from 'react-router-dom';
import { Building2, Palette, Percent, Repeat, UserCog, DatabaseBackup, Trash2, History, ChevronLeft, LogOut, Languages, Mail, Bell, CreditCard, Shield, Scale, Calculator } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import type { User } from '../lib/types';
import { Button, Card, PageHeader, cx, LanguageSwitch, useAsync } from '../components/ui';
import { tr } from '../lib/i18n';
import { canPurchase } from '../lib/native';
import { logout as signOut } from '../lib/session';

export const SECTIONS = [
  { key: 'company', label: tr('بيانات الشركة والبنك'), sub: tr('الاسم، العنوان، الرقم الضريبي، الآيبان'), icon: Building2, color: 'bg-brand-50 text-brand-600' },
  { key: 'design', label: tr('تصميم الفاتورة'), sub: tr('اللوغو، الألوان، القالب، النصوص'), icon: Palette, color: 'bg-pink-50 text-pink-600' },
  { key: 'tax', label: tr('الضريبة والترقيم'), sub: tr('الرقم الضريبي، ضريبة المبيعات، أرقام الفواتير'), icon: Percent, color: 'bg-emerald-50 text-emerald-600' },
  { key: 'register', label: tr('الكاسة'), sub: tr('إقفال اليوم، ملفات الكاسة للمحاسب'), icon: Calculator, color: 'bg-fuchsia-50 text-fuchsia-600' },
  { key: 'email', label: tr('الإيميل'), sub: tr('ربط إيميل الشركة، نص إيميل الفاتورة'), icon: Mail, color: 'bg-indigo-50 text-indigo-600' },
  { key: 'notifications', label: tr('التنبيهات'), sub: tr('رنة التلفون، إشعارات، إيميل الصبح'), icon: Bell, color: 'bg-rose-50 text-rose-600' },
  { key: 'subscriptions', label: tr('الاشتراكات الثابتة'), sub: tr('تذكير شهري بالإيصالات'), icon: Repeat, color: 'bg-violet-50 text-violet-600' },
  { key: 'account', label: tr('الحساب'), sub: tr('كلمة السر، حذف الحساب'), icon: UserCog, color: 'bg-sky-50 text-sky-600' },
  { key: 'backup', label: tr('النسخ الاحتياطي'), sub: tr('تحميل نسخة كاملة واسترجاعها'), icon: DatabaseBackup, color: 'bg-amber-50 text-amber-600' },
  { key: 'trash', label: tr('سلة المحذوفات'), sub: tr('رجّع إيصال انحذف بالغلط'), icon: Trash2, color: 'bg-red-50 text-red-600' },
  { key: 'audit', label: tr('سجل التغييرات'), sub: tr('مين عمل شو وإيمتى'), icon: History, color: 'bg-gray-100 text-gray-600' },
];

export default function SettingsPage({ user }: { user: User }) {
  const qc = useQueryClient();
  const logout = () => signOut(qc);
  return (
    <div className="animate-fade-up">
      <PageHeader title={tr('الإعدادات')} subtitle={<>{tr('مسجّل باسم')} <b>{user.name}</b></>} />
      <Card className="mb-4 flex flex-wrap items-center gap-3.5 p-4">
        <span className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-teal-50 text-teal-600"><Languages className="size-5.5" /></span>
        <span className="min-w-0 flex-1">
          <span className="block font-bold text-gray-900">{tr('لغة البرنامج')}</span>
          <span className="block text-sm text-gray-500" dir="ltr">اللغة · Sprache</span>
        </span>
        <LanguageSwitch className="w-full sm:w-auto" />
      </Card>
      {(canPurchase() || user.isAdmin) && (
        <Card className="mb-4 divide-y divide-gray-100">
          {canPurchase() && (
            <Link to="/billing" className="group flex items-center gap-3.5 p-4 transition hover:bg-gray-50">
              <span className="icon-pop flex size-11 shrink-0 items-center justify-center rounded-2xl bg-brand-600 text-white"><CreditCard className="size-5.5" /></span>
              <span className="min-w-0 flex-1"><span className="block font-bold text-gray-900">{tr('الاشتراك')}</span><span className="block truncate text-sm text-gray-500">{tr('التجربة، الدفع، الفواتير')}</span></span>
              <ChevronLeft className="flip-ltr size-5 text-gray-300" />
            </Link>
          )}
          {user.isAdmin && (
            <Link to="/admin" className="group flex items-center gap-3.5 p-4 transition hover:bg-gray-50">
              <span className="icon-pop flex size-11 shrink-0 items-center justify-center rounded-2xl bg-gray-900 text-white"><Shield className="size-5.5" /></span>
              <span className="min-w-0 flex-1"><span className="block font-bold text-gray-900">{tr('لوحة الإدارة')}</span><span className="block truncate text-sm text-gray-500">{tr('كل الشركات المشتركة')}</span></span>
              <ChevronLeft className="flip-ltr size-5 text-gray-300" />
            </Link>
          )}
        </Card>
      )}
      {user.adminPending && <AdminConfirmCard email={user.email} />}
      <Card className="divide-y divide-gray-100">
        {SECTIONS.map((s) => (
          <Link key={s.key} to={`/settings/${s.key}`} className="group flex items-center gap-3.5 p-4 transition hover:bg-gray-50">
            <span className={cx('icon-pop flex size-11 shrink-0 items-center justify-center rounded-2xl', s.color)}><s.icon className="size-5.5" /></span>
            <span className="min-w-0 flex-1">
              <span className="block font-bold text-gray-900">{s.label}</span>
              <span className="block truncate text-sm text-gray-500">{s.sub}</span>
            </span>
            <ChevronLeft className="flip-ltr size-5 text-gray-300" />
          </Link>
        ))}
      </Card>
      <div className="mt-6 flex justify-center gap-4 text-sm text-gray-400">
        <Scale className="size-4" />
        <Link to="/legal/privacy" className="hover:text-gray-600">{tr('الخصوصية')}</Link>
        <Link to="/legal/terms" className="hover:text-gray-600">{tr('الشروط')}</Link>
        <Link to="/legal/imprint" className="hover:text-gray-600">Impressum</Link>
      </div>
      <button onClick={logout} className="group mx-auto mt-6 flex items-center gap-2 rounded-xl px-4 py-2.5 font-semibold text-gray-500 hover:bg-gray-100 lg:hidden">
        <LogOut className="icon-pop size-4.5" /> {tr('تسجيل خروج')}
      </button>
    </div>
  );
}

/** For the operator: admin rights come only after the address is confirmed through a link sent to it. */
function AdminConfirmCard({ email }: { email: string }) {
  const { run, busy } = useAsync();
  const send = () => run(() => api('/auth/forgot', { body: { email } }), tr('بعتنالك رابط على الإيميل. افتحه واعمل كلمة سر جديدة، وبعدها بتظهر لوحة الإدارة'));
  return (
    <Card className="mb-4 flex flex-wrap items-center gap-3.5 p-4">
      <span className="flex size-11 shrink-0 items-center justify-center rounded-2xl bg-gray-900 text-white"><Shield className="size-5.5" /></span>
      <span className="min-w-0 flex-1">
        <span className="block font-bold text-gray-900">{tr('أكّد إيميلك لتفتح لوحة الإدارة')}</span>
        <span className="block text-sm text-gray-500">{tr('منبعتلك رابط على')} <span dir="ltr">{email}</span></span>
      </span>
      <Button size="sm" variant="secondary" loading={busy} onClick={send}>{tr('ابعت الرابط')}</Button>
    </Card>
  );
}
