// What the person at the screen may use. The owner sees everything; a team member the areas the owner opened.
// (The server checks every request itself — this only keeps menus and buttons honest.)
import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import { tr } from './i18n';
import type { AuthState, Folder, Permission, User } from './types';

export const isOwner = (u?: User | null) => !u || u.role !== 'member';
export const can = (u: User | null | undefined, area: Permission) => isOwner(u) || !!u?.permissions?.includes(area);

const FOLDER_AREA: Record<Folder, Permission> = { purchase: 'receipts', subscription: 'receipts', other: 'receipts', bank: 'receipts', income: 'income', register: 'income', loan: 'finance' };
export const canFolder = (u: User | null | undefined, f: Folder) => can(u, FOLDER_AREA[f]);

/** The signed-in person and what they may do (from the session the app already keeps). */
export function useMe() {
  const auth = useQuery<AuthState>({ queryKey: ['auth'], queryFn: () => api('/auth/state'), staleTime: 60_000 });
  const user = auth.data?.user ?? null;
  return { user, owner: isOwner(user), can: (a: Permission) => can(user, a), canFolder: (f: Folder) => canFolder(user, f), flags: auth.data?.flags, tenant: auth.data?.tenant ?? null };
}

/** The areas as the owner reads them when choosing what an employee may see. */
export const AREAS: { key: Permission; label: string; hint: string; sensitive?: boolean }[] = [
  { key: 'receipts', label: tr('الإيصالات والمصاريف'), hint: tr('تصوير الإيصالات، المشتريات، الاشتراكات، كشف البنك') },
  { key: 'invoices', label: tr('الفواتير وعروض الأسعار'), hint: tr('كتابة الفواتير وإصدارها وإرسالها') },
  { key: 'clients', label: tr('العملاء'), hint: tr('بيانات العملاء وملاحظاتهم') },
  { key: 'documents', label: tr('المستندات والعقود'), hint: tr('العقود والرسائل اللي بيقراها الذكاء الاصطناعي') },
  { key: 'reminders', label: tr('التذكيرات والمواعيد'), hint: tr('المواعيد وتذكيرات الدفع') },
  { key: 'mail', label: tr('إيميل الشركة'), hint: tr('قراءة وإرسال الإيميلات باسم الشركة'), sensitive: true },
  { key: 'income', label: tr('الدخل والكاسة'), hint: tr('الدخل اليدوي وإقفال الكاسة اليومي'), sensitive: true },
  { key: 'finance', label: tr('الأرقام والتقارير'), hint: tr('مجموع الدخل والربح والضريبة، التقارير، القروض'), sensitive: true },
  { key: 'export', label: tr('ملفات المحاسب'), hint: tr('تحميل ملف الشهر وملف الحجوزات للمحاسب'), sensitive: true },
  { key: 'settings', label: tr('إعدادات الشركة'), hint: tr('بيانات الشركة، تصميم الفاتورة، الضريبة، ربط الإيميل'), sensitive: true },
];
