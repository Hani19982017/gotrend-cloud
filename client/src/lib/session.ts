// Signing out of this device. Its notifications stop first (browser push and phone alarms), so a shared phone or
// computer does not keep showing the company's invoices and deadlines to the next person.
import type { QueryClient } from '@tanstack/react-query';
import { api } from './api';
import { disablePush } from './push';
import { clearNativeAlarms } from './native';
import { stopWebAlarms } from './alarm';

export async function stopDeviceNotifications() {
  stopWebAlarms();
  await Promise.allSettled([disablePush(), clearNativeAlarms()]);
}

export async function logout(qc?: QueryClient) {
  await stopDeviceNotifications();
  await api('/auth/logout', { method: 'POST' }).catch(() => null);
  qc?.clear();
  window.location.href = '/login';
}
