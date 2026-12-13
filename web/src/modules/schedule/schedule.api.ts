import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ScheduleWeek, TripRow } from '@contracts/api-types';
import { api } from '../../lib/api';

// Schedule (server: Booking, GET /booking/schedule?week=). Real data: the departures of the manager's branch.
export function useScheduleWeek(weekStart: string) {
  return useQuery({
    queryKey: ['schedule', weekStart],
    queryFn: () => api.get<ScheduleWeek>('/booking/schedule', { week: weekStart }),
    placeholderData: keepPreviousData,
  });
}

export interface NewTrip {
  routeId: string;
  busId: string;
  driverId?: string;
  departureAt: string;
  price?: number;
}

// POST /booking/trips: the server refuses a bus that is not active, a driver whose licence ends before
// arrival, and a bus or driver already on another trip at that time
export function useScheduleTrip() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (trip: NewTrip) => api.post<TripRow>('/booking/trips', trip),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['schedule'] }),
  });
}
