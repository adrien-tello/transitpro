import { useState } from 'react';
import type { ScheduleRoute } from '@contracts/api-types';
import { FormError, SelectField, TextField } from '../../components/ui/Field';
import { FormDialog } from '../../components/ui/FormDialog';
import { useToast } from '../../components/ui/Toast';
import { ApiError, errorMessage, fieldError } from '../../lib/api';
import { useBuses } from '../fleet/fleet.api';
import { useEmployees } from '../hr/hr.api';
import { useScheduleTrip } from './schedule.api';
import { duration } from './schedule-ui';

// "Schedule a trip": route, day and time, an active bus, a driver. The server checks every rule again.
export function TripDialog({ routes, route, day, onClose }: Readonly<{ routes: ScheduleRoute[]; route?: string; day: string; onClose: () => void }>) {
  const toast = useToast();
  const save = useScheduleTrip();
  const buses = useBuses({ status: 'ACTIVE', page: 1, limit: 100 }).data?.items ?? [];
  const drivers = useEmployees({ role: 'DRIVER', page: 1 }).data?.items ?? [];
  const [form, setForm] = useState({ routeId: route ?? routes[0]?.id ?? '', day, time: '08:00', busId: '', driverId: '', price: '' });
  const chosen = routes.find((r) => r.id === form.routeId);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  const submit = () =>
    save.mutate(
      {
        routeId: form.routeId,
        busId: form.busId,
        driverId: form.driverId || undefined,
        departureAt: new Date(`${form.day}T${form.time}:00+01:00`).toISOString(), // Cameroon time
        price: form.price ? Number(form.price) : undefined,
      },
      {
        onSuccess: (t) => {
          toast(`${t.code} scheduled: ${t.originCity} → ${t.destinationCity}`);
          onClose();
        },
      },
    );
  const general = save.error && !(save.error instanceof ApiError && save.error.details) ? errorMessage(save.error) : null;

  return (
    <FormDialog title="Schedule a trip" submitLabel="Schedule the trip" pending={save.isPending} onSubmit={submit} onClose={onClose}>
      <SelectField label="Route" value={form.routeId} onChange={set('routeId')} required>
        {routes.map((r) => (
          <option key={r.id} value={r.id}>
            {r.originCity} → {r.destinationCity} · {duration(r.durationMinutes)}
          </option>
        ))}
      </SelectField>
      <div className="grid grid-cols-2 gap-3">
        <TextField label="Day" type="date" required value={form.day} onChange={set('day')} error={fieldError(save.error, 'departureAt')} />
        <TextField label="Departure" type="time" required value={form.time} onChange={set('time')} />
      </div>
      <SelectField label="Bus" value={form.busId} onChange={set('busId')} required hint="Only active buses: a bus in maintenance cannot be put on a trip.">
        <option value="">Choose a bus</option>
        {buses.map((b) => (
          <option key={b.id} value={b.id}>
            {b.plateNumber} · {b.capacity} seats · {b.busClass === 'VIP' ? 'VIP' : 'Classic'}
          </option>
        ))}
      </SelectField>
      <SelectField label="Driver" value={form.driverId} onChange={set('driverId')} error={fieldError(save.error, 'driverId')} hint="Optional now: a trip without a driver shows in Needs attention.">
        <option value="">No driver yet</option>
        {drivers.map((d) => (
          <option key={d.id} value={d.id} disabled={!d.active}>
            {d.fullName}
            {d.licenceExpiringSoon ? ' · licence ends soon' : ''}
          </option>
        ))}
      </SelectField>
      <TextField
        label="Price (FCFA)"
        type="number"
        min={1}
        step={1}
        value={form.price}
        onChange={set('price')}
        placeholder={chosen ? String(chosen.basePrice) : ''}
        hint="The route's price if empty."
        error={fieldError(save.error, 'price')}
      />
      <FormError message={general} />
    </FormDialog>
  );
}
