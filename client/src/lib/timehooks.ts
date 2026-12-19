// The lists every working-time screen of the office needs: the names for the pickers, and the work sites.
import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import type { Site, TimeOptions } from './types';

export const useTimeOptions = () => useQuery<TimeOptions>({ queryKey: ['time-options'], queryFn: () => api('/time/options'), staleTime: 60_000 });
export const useSites = () => useQuery<Site[]>({ queryKey: ['time-sites'], queryFn: () => api('/time/sites') });
