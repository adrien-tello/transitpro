import type { Prisma, Role, TripStatus } from '@prisma/client';
import type { AgencyBadge, DriverTrip, Paginated, RouteRow, ScheduleAlert, ScheduleTrip, ScheduleWeek, SeatMap, TripRow, TripSearchResult } from '@contracts/api-types';
import { prisma } from '../../lib/prisma';
import { badRequest, conflict, forbidden, notFound } from '../../lib/http-error';
import { cameroonDay, dayKey } from '../finance/finance.service';
import type { CreateRouteInput, CreateTripInput, SearchQuery, TripListQuery } from './booking.schemas';

// Booking & Ticketing. Server: Ngwese Fidel (after Joy). UML: Adrien Tello.
//
//   Agency isolation .... every query filters by the agency of the logged-in user, never one sent by the app.
//   Bus ................. only an ACTIVE bus is put on a trip or sold (Fleet sets IN_MAINTENANCE / OUT_OF_SERVICE).
//   Driver .............. a driver whose licence is missing or ends before the trip arrives cannot be scheduled.
//   One trip at a time .. a bus or a driver is never on two trips that overlap (checked under a lock).

const DAY_MS = 86_400_000;
const LIVE_TRIP: Prisma.TripWhereInput['status'] = { in: ['SCHEDULED', 'BOARDING', 'DEPARTED'] };
const SOLD_TICKET: Prisma.TicketWhereInput = { status: { in: ['PAID', 'BOARDED'] } };
const tz = 'Africa/Douala';

export interface BookingContext {
  agencyId: string;
  employeeId: string;
  role: Role;
}

async function loadStaff(ctx: BookingContext) {
  const staff = await prisma.employee.findFirst({
    where: { id: ctx.employeeId, agencyId: ctx.agencyId },
    select: { id: true, branchId: true, branch: { select: { name: true, city: true } } },
  });
  if (!staff) throw forbidden('This account is not an employee of the agency');
  return staff;
}

// "TR-0802": short and readable on a phone; the id stays the real key
export const tripCode = (id: string) => `TR-${id.slice(-4).toUpperCase()}`;
const sameCity = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const shortTime = (at: Date) => at.toLocaleString('en-GB', { timeZone: tz, weekday: 'short', hour: '2-digit', minute: '2-digit' });
const shortDate = (at: Date) => at.toLocaleDateString('en-GB', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short' });

// ─────────────── Routes ───────────────

const toRouteRow = (r: { id: string; originCity: string; destinationCity: string; durationMinutes: number; basePrice: number }): RouteRow => ({
  id: r.id,
  originCity: r.originCity,
  destinationCity: r.destinationCity,
  durationMinutes: r.durationMinutes,
  basePrice: r.basePrice,
});

export async function listRoutes(agencyId: string): Promise<RouteRow[]> {
  const routes = await prisma.route.findMany({ where: { agencyId }, orderBy: [{ originCity: 'asc' }, { destinationCity: 'asc' }] });
  return routes.map(toRouteRow);
}

export async function createRoute(input: CreateRouteInput, agencyId: string): Promise<RouteRow> {
  const existing = await prisma.route.findMany({ where: { agencyId }, select: { originCity: true, destinationCity: true } });
  if (existing.some((r) => sameCity(r.originCity, input.originCity) && sameCity(r.destinationCity, input.destinationCity)))
    throw conflict(`${input.originCity} → ${input.destinationCity} is already a route of your agency`);
  return toRouteRow(await prisma.route.create({ data: { agencyId, ...input } }));
}

// ─────────────── Trips ───────────────

const tripInclude = {
  originBranch: { select: { name: true, city: true } },
  destinationBranch: { select: { name: true, city: true } },
  bus: { select: { id: true, plateNumber: true, capacity: true, status: true } },
  driver: { select: { id: true, user: { select: { fullName: true } } } },
  _count: { select: { tickets: { where: SOLD_TICKET } } },
} satisfies Prisma.TripInclude;
type TripFull = Prisma.TripGetPayload<{ include: typeof tripInclude }>;

function toTripRow(t: TripFull): TripRow {
  return {
    id: t.id,
    code: tripCode(t.id),
    routeId: t.routeId,
    originCity: t.originBranch.city,
    originBranch: t.originBranch.name,
    destinationCity: t.destinationBranch.city,
    destinationBranch: t.destinationBranch.name,
    departureAt: t.departureAt.toISOString(),
    arrivalEta: t.arrivalEta.toISOString(),
    status: t.status,
    price: t.price,
    bus: t.bus,
    driver: t.driver ? { id: t.driver.id, name: t.driver.user.fullName } : null,
    seatsSold: t._count.tickets,
  };
}

type BranchLite = { id: string; name: string; city: string };

// The branch given, or the agency's branch in that city; it must be in the route's city
function pickBranch(branches: BranchLite[], wanted: string | null | undefined, city: string, field: string): BranchLite {
  if (wanted) {
    const b = branches.find((x) => x.id === wanted);
    if (!b) throw notFound('Branch');
    if (!sameCity(b.city, city)) throw badRequest(`The ${b.name} branch is in ${b.city}, not ${city}`, { [field]: [`Choose a branch in ${city}`] });
    return b;
  }
  const inCity = branches.find((x) => sameCity(x.city, city));
  if (!inCity) throw badRequest(`Your agency has no branch in ${city}: add one first`, { [field]: [`No branch in ${city}`] });
  return inCity;
}

const BUS_STATE: Record<string, string> = { IN_MAINTENANCE: 'in maintenance', OUT_OF_SERVICE: 'out of service' };

// POST /booking/trips: the checks of the module, in the order a manager understands them
export async function createTrip(input: CreateTripInput, ctx: BookingContext): Promise<TripRow> {
  const staff = await loadStaff(ctx);
  const route = await prisma.route.findFirst({ where: { id: input.routeId, agencyId: ctx.agencyId } });
  if (!route) throw notFound('Route');
  const departureAt = new Date(input.departureAt);
  if (departureAt <= new Date()) throw badRequest('The departure must be in the future', { departureAt: ['The departure must be in the future'] });
  const arrivalEta = new Date(departureAt.getTime() + route.durationMinutes * 60_000);

  const branches = await prisma.branch.findMany({ where: { agencyId: ctx.agencyId }, select: { id: true, name: true, city: true } });
  const origin = pickBranch(branches, input.originBranchId ?? staff.branchId, route.originCity, 'originBranchId');
  if (ctx.role === 'BRANCH_MANAGER' && staff.branchId && origin.id !== staff.branchId) throw forbidden('A branch manager schedules the departures of their own branch');
  const destination = pickBranch(branches, input.destinationBranchId, route.destinationCity, 'destinationBranchId');

  const bus = await prisma.bus.findFirst({ where: { id: input.busId, agencyId: ctx.agencyId } });
  if (!bus) throw notFound('Bus');
  if (bus.status !== 'ACTIVE') throw conflict(`${bus.plateNumber} is ${BUS_STATE[bus.status]}: it cannot be put on a trip`);

  const driver = input.driverId
    ? await prisma.employee.findFirst({ where: { id: input.driverId, agencyId: ctx.agencyId, active: true, user: { role: 'DRIVER' } }, include: { user: { select: { fullName: true } } } })
    : null;
  if (input.driverId && !driver) throw notFound('Driver');
  if (driver && !driver.licenceExpiresAt) throw badRequest(`No driving licence is recorded for ${driver.user.fullName}: HR adds it first`, { driverId: ['No driving licence recorded'] });
  if (driver?.licenceExpiresAt && driver.licenceExpiresAt < arrivalEta)
    throw badRequest(`${driver.user.fullName}'s driving licence ends on ${shortDate(driver.licenceExpiresAt)}, before this trip arrives`, { driverId: ['Driving licence expired'] });

  const trip = await prisma.$transaction(async (tx) => {
    // Two managers scheduling the same bus or driver at the same moment: the second one waits, then sees the first
    const busKey = 'bus:' + bus.id;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${busKey}))`;
    if (driver) {
      const driverKey = 'driver:' + driver.id;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${driverKey}))`;
    }
    const overlaps = { status: LIVE_TRIP, departureAt: { lt: arrivalEta }, arrivalEta: { gt: departureAt } } satisfies Prisma.TripWhereInput;
    const busBusy = await tx.trip.findFirst({ where: { busId: bus.id, ...overlaps }, select: { id: true } });
    if (busBusy) throw conflict(`${bus.plateNumber} is already on trip ${tripCode(busBusy.id)} at that time`);
    if (driver) {
      const driverBusy = await tx.trip.findFirst({ where: { driverId: driver.id, ...overlaps }, select: { id: true } });
      if (driverBusy) throw conflict(`${driver.user.fullName} already drives trip ${tripCode(driverBusy.id)} at that time`);
    }
    return tx.trip.create({
      data: {
        agencyId: ctx.agencyId,
        routeId: route.id,
        busId: bus.id,
        driverId: driver?.id ?? null,
        originBranchId: origin.id,
        destinationBranchId: destination.id,
        departureAt,
        arrivalEta,
        price: input.price ?? route.basePrice,
      },
      include: tripInclude,
    });
  });
  return toTripRow(trip);
}

// A branch manager sees the trips leaving or arriving at their branch; the owner and the fleet manager all of them
async function tripScope(ctx: BookingContext): Promise<Prisma.TripWhereInput> {
  if (ctx.role !== 'BRANCH_MANAGER' && ctx.role !== 'COUNTER_AGENT') return { agencyId: ctx.agencyId };
  const staff = await loadStaff(ctx);
  if (!staff.branchId) return { agencyId: ctx.agencyId };
  return { agencyId: ctx.agencyId, OR: [{ originBranchId: staff.branchId }, { destinationBranchId: staff.branchId }] };
}

// GET /booking/trips?date=&status=: one Cameroon day, by departure time
export async function listTrips(query: TripListQuery, ctx: BookingContext): Promise<Paginated<TripRow>> {
  const from = query.date ? new Date(Date.parse(`${query.date}T00:00:00+01:00`)) : cameroonDay();
  const where: Prisma.TripWhereInput = {
    ...(await tripScope(ctx)),
    departureAt: { gte: from, lt: new Date(from.getTime() + DAY_MS) },
    ...(query.status ? { status: query.status } : {}),
  };
  const [items, total] = await Promise.all([
    prisma.trip.findMany({ where, include: tripInclude, orderBy: { departureAt: 'asc' }, skip: (query.page - 1) * query.limit, take: query.limit }),
    prisma.trip.count({ where }),
  ]);
  return { items: items.map(toTripRow), page: query.page, limit: query.limit, total };
}

// ─────────────── Trip status (Driver Today "Start trip", "Arrived") ───────────────

const NEXT: Record<TripStatus, TripStatus[]> = {
  SCHEDULED: ['BOARDING', 'DEPARTED'],
  BOARDING: ['DEPARTED'],
  DEPARTED: ['ARRIVED'],
  ARRIVED: [],
  CANCELLED: [],
};
const STATUS_WORD: Record<TripStatus, string> = { SCHEDULED: 'scheduled', BOARDING: 'boarding', DEPARTED: 'on the road', ARRIVED: 'arrived', CANCELLED: 'cancelled' };

// PATCH /booking/trips/:id/status: the driver of the trip, or a manager of its departure branch
export async function setTripStatus(id: string, status: 'BOARDING' | 'DEPARTED' | 'ARRIVED', ctx: BookingContext): Promise<DriverTrip> {
  const trip = await prisma.trip.findFirst({ where: { id, agencyId: ctx.agencyId }, include: { bus: { select: { plateNumber: true, status: true } } } });
  if (!trip) throw notFound('Trip');
  if (ctx.role === 'DRIVER' && trip.driverId !== ctx.employeeId) throw forbidden('This is not your trip');
  if (ctx.role === 'BRANCH_MANAGER') {
    const staff = await loadStaff(ctx);
    if (staff.branchId && staff.branchId !== trip.originBranchId) throw forbidden('This trip leaves from another branch');
  }
  if (!NEXT[trip.status].includes(status)) throw conflict(`This trip is ${STATUS_WORD[trip.status]}: it cannot become ${STATUS_WORD[status]}`);
  // A bus that went into maintenance after the trip was planned does not leave
  if (status === 'DEPARTED' && trip.bus.status !== 'ACTIVE') throw conflict(`${trip.bus.plateNumber} is ${BUS_STATE[trip.bus.status]}: give the trip another bus before it leaves`);
  // Conditional: the driver's phone and the manager's dashboard cannot both move it
  const moved = await prisma.trip.updateMany({ where: { id: trip.id, status: trip.status }, data: { status } });
  if (moved.count === 0) throw conflict('This trip changed in the meantime: refresh and try again');
  return (await driverTrips({ ...ctx, employeeId: trip.driverId ?? '' }, [trip.id]))[0];
}

// ─────────────── The driver's trips (Staff · Driver Today, My trips) ───────────────

const PAST_DAYS = 7;
const NEXT_DAYS = 14;

// GET /booking/trips/driver: from a week ago to two weeks ahead, plus any trip still on the road
export async function driverTrips(ctx: BookingContext, onlyIds?: string[]): Promise<DriverTrip[]> {
  const now = Date.now();
  const where: Prisma.TripWhereInput = onlyIds
    ? { id: { in: onlyIds }, agencyId: ctx.agencyId }
    : {
        agencyId: ctx.agencyId,
        driverId: ctx.employeeId,
        OR: [{ departureAt: { gte: new Date(now - PAST_DAYS * DAY_MS), lt: new Date(now + NEXT_DAYS * DAY_MS) } }, { status: { in: ['BOARDING', 'DEPARTED'] } }],
      };
  const trips = await prisma.trip.findMany({
    where,
    include: {
      originBranch: { select: { name: true, city: true } },
      destinationBranch: { select: { name: true, city: true } },
      bus: { select: { plateNumber: true } },
      tickets: { where: SOLD_TICKET, select: { status: true } },
      _count: { select: { parcels: true } },
    },
    orderBy: { departureAt: 'asc' },
  });
  // Parcels still at the departure branch for the same destination: they could still be loaded
  const waiting = await Promise.all(
    trips.map((t) => prisma.parcel.count({ where: { agencyId: ctx.agencyId, status: 'REGISTERED', originBranchId: t.originBranchId, destinationBranchId: t.destinationBranchId } })),
  );
  return trips.map((t, i) => ({
    id: t.id,
    code: tripCode(t.id),
    status: t.status,
    originCity: t.originBranch.city,
    originBranch: t.originBranch.name,
    destinationCity: t.destinationBranch.city,
    destinationBranch: t.destinationBranch.name,
    departureAt: t.departureAt.toISOString(),
    arrivalEta: t.arrivalEta.toISOString(),
    busPlate: t.bus.plateNumber,
    passengers: { boarded: t.tickets.filter((x) => x.status === 'BOARDED').length, sold: t.tickets.length },
    parcels: { loaded: t._count.parcels, total: t._count.parcels + (t.status === 'SCHEDULED' || t.status === 'BOARDING' ? waiting[i] : 0) },
  }));
}

// ─────────────── The week (Web · Schedule) ───────────────

const LICENCE_WARNING_DAYS = 30;

// GET /booking/schedule?week=: the departures of the manager's branch (or of every branch) for one week
export async function schedule(week: string | undefined, ctx: BookingContext): Promise<ScheduleWeek> {
  const staff = ctx.role === 'BRANCH_MANAGER' ? await loadStaff(ctx) : null;
  const branch = staff?.branchId && staff.branch ? { id: staff.branchId, name: staff.branch.name, city: staff.branch.city } : null;
  const start = mondayOf(week ? new Date(Date.parse(`${week}T12:00:00+01:00`)) : new Date());
  const end = new Date(start.getTime() + 7 * DAY_MS);
  const [routes, trips] = await Promise.all([
    prisma.route.findMany({ where: { agencyId: ctx.agencyId }, orderBy: { destinationCity: 'asc' } }),
    prisma.trip.findMany({
      where: { agencyId: ctx.agencyId, departureAt: { gte: start, lt: end }, ...(branch ? { originBranchId: branch.id } : {}) },
      include: {
        destinationBranch: { select: { name: true, city: true } },
        bus: { select: { id: true, plateNumber: true, capacity: true, status: true, nextServiceDue: true } },
        driver: { select: { id: true, licenceExpiresAt: true, user: { select: { fullName: true } } } },
        _count: { select: { tickets: { where: SOLD_TICKET }, parcels: true } },
      },
      orderBy: { departureAt: 'asc' },
    }),
  ]);
  const shown = routes.filter((r) => trips.some((t) => t.routeId === r.id) || !branch || sameCity(r.originCity, branch.city));
  const toTrip = (t: (typeof trips)[number]): ScheduleTrip => ({
    id: t.id,
    departureAt: t.departureAt.toISOString(),
    arrivalEta: t.arrivalEta.toISOString(),
    arrivalBranch: t.destinationBranch.name,
    bus: { id: t.bus.id, plateNumber: t.bus.plateNumber, capacity: t.bus.capacity, status: t.bus.status },
    driver: t.driver ? { id: t.driver.id, name: t.driver.user.fullName } : null,
    price: t.price,
    seatsSold: t._count.tickets,
    parcelsLoaded: t._count.parcels,
    status: t.status,
  });
  return {
    weekStart: dayKey(start),
    branch,
    routes: shown.map((r) => ({ ...toRouteRow(r), trips: trips.filter((t) => t.routeId === r.id).map(toTrip) })),
    attention: alerts(trips.filter((t) => t.status === 'SCHEDULED' || t.status === 'BOARDING')),
  };
}

function mondayOf(at: Date): Date {
  const day = cameroonDay(at);
  const weekday = (new Date(day.getTime() + 3_600_000).getUTCDay() + 6) % 7;
  return new Date(day.getTime() - weekday * DAY_MS);
}

type WeekTrip = {
  id: string;
  departureAt: Date;
  arrivalEta: Date;
  destinationBranch: { city: string };
  bus: { id: string; plateNumber: string; status: string; nextServiceDue: Date | null };
  driver: { id: string; licenceExpiresAt: Date | null; user: { fullName: string } } | null;
};

const list = (parts: string[]) => (parts.length <= 2 ? parts.join(' and ') : `${parts.slice(0, 2).join(', ')} and ${parts.length - 2} more`);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

// "Needs attention": what the manager must fix before these trips can leave
function alerts(trips: WeekTrip[]): ScheduleAlert[] {
  const out: ScheduleAlert[] = [];
  const byBus = new Map<string, WeekTrip[]>();
  for (const t of trips.filter((x) => x.bus.status !== 'ACTIVE')) byBus.set(t.bus.id, [...(byBus.get(t.bus.id) ?? []), t]);
  for (const ts of byBus.values()) {
    const cities = [...new Set(ts.map((t) => t.destinationBranch.city))];
    // "3 Kribi trips", or "3 trips" when they go to several cities
    const what = cities.length === 1 ? plural(ts.length, `${cities[0]} trip`) : plural(ts.length, 'trip');
    out.push({ kind: 'BUS_IN_MAINTENANCE', message: `${ts[0].bus.plateNumber} has ${what} this week: give them another bus`, tripIds: ts.map((t) => t.id) });
  }
  const noDriver = trips.filter((t) => !t.driver);
  if (noDriver.length) out.push({ kind: 'NO_DRIVER', message: list(noDriver.map((t) => `${shortTime(t.departureAt)} to ${t.destinationBranch.city}`)), tripIds: noDriver.map((t) => t.id) });
  // A licence that ends within a month of the trip: HR has to renew it in time
  const endsSoon = (t: WeekTrip) => !!t.driver?.licenceExpiresAt && t.driver.licenceExpiresAt.getTime() < t.departureAt.getTime() + LICENCE_WARNING_DAYS * DAY_MS;
  const drivers = new Map<string, WeekTrip[]>();
  for (const t of trips.filter(endsSoon)) drivers.set(t.driver!.id, [...(drivers.get(t.driver!.id) ?? []), t]);
  for (const ts of drivers.values())
    out.push({ kind: 'LICENCE_EXPIRES', message: `${ts[0].driver!.user.fullName}: driving licence ends on ${shortDate(ts[0].driver!.licenceExpiresAt!)}`, tripIds: ts.map((t) => t.id) });
  const services = new Map<string, WeekTrip[]>();
  for (const t of trips.filter((x) => x.bus.status === 'ACTIVE' && x.bus.nextServiceDue && x.bus.nextServiceDue < x.arrivalEta)) services.set(t.bus.id, [...(services.get(t.bus.id) ?? []), t]);
  for (const ts of services.values())
    out.push({ kind: 'SERVICE_DUE', message: `${ts[0].bus.plateNumber} service on ${shortDate(ts[0].bus.nextServiceDue!)}, it drives ${shortTime(ts[0].departureAt)}`, tripIds: ts.map((t) => t.id) });
  return out;
}

// ─────────────── Search and seats (customer app, public) ───────────────
//
// A seat is taken while its payment is pending (RESERVED), once paid (PAID) and after boarding (BOARDED).
// Only trips of verified agencies, still to leave, on an ACTIVE bus are offered.

export const SEAT_HELD: Prisma.TicketWhereInput = { status: { in: ['RESERVED', 'PAID', 'BOARDED'] } };
export const SEATS_PER_ROW = 4; // 2 + aisle + 2
export const FRONT_ROWS = 2;
export const FRONT_ROW_EXTRA = 500; // FCFA, the first two rows

const BADGE_COLORS = ['#F5C46B', '#9DB4F2', '#A7E3C4', '#F2A7A7', '#C9B6F2', '#F7D08A'];

// The agency as customers see it: no phone, no email, no person
export function agencyBadge(a: { id: string; slug: string; name: string; badgeUntil: Date | null; ratingAvg: number }): AgencyBadge {
  const initials = a.name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('');
  const hash = [...a.slug].reduce((n, c) => (n * 31 + (c.codePointAt(0) ?? 0)) >>> 0, 7);
  return { id: a.id, slug: a.slug, name: a.name, initials, color: BADGE_COLORS[hash % BADGE_COLORS.length], verified: !!a.badgeUntil && a.badgeUntil > new Date(), rating: Math.round(a.ratingAvg * 10) / 10 };
}

const OPEN_TRIP: Prisma.TripWhereInput = { status: { in: ['SCHEDULED', 'BOARDING'] }, bus: { status: 'ACTIVE' }, agency: { status: 'APPROVED' } };
const agencyFields = { select: { id: true, slug: true, name: true, badgeUntil: true, ratingAvg: true } } as const;

// GET /booking/trips/search?from=&to=&date=&sort=
export async function search(q: SearchQuery, now = new Date()): Promise<TripSearchResult[]> {
  const dayStart = new Date(Date.parse(`${q.date}T00:00:00+01:00`));
  const from = dayStart > now ? dayStart : now; // today: only the departures still to come
  const city = (name: string) => ({ city: { equals: name, mode: 'insensitive' as const } });
  const trips = await prisma.trip.findMany({
    where: { ...OPEN_TRIP, departureAt: { gte: from, lt: new Date(dayStart.getTime() + DAY_MS) }, originBranch: city(q.from), destinationBranch: city(q.to) },
    include: {
      agency: agencyFields,
      originBranch: { select: { city: true } },
      destinationBranch: { select: { city: true } },
      bus: { select: { capacity: true, busClass: true } },
      _count: { select: { tickets: { where: SEAT_HELD } } },
    },
  });
  const results: TripSearchResult[] = trips.map((t) => ({
    tripId: t.id,
    agency: agencyBadge(t.agency),
    originCity: t.originBranch.city,
    destinationCity: t.destinationBranch.city,
    departureAt: t.departureAt.toISOString(),
    arrivalEta: t.arrivalEta.toISOString(),
    durationMinutes: Math.round((t.arrivalEta.getTime() - t.departureAt.getTime()) / 60_000),
    busClass: t.bus.busClass,
    price: t.price,
    seatsLeft: Math.max(0, t.bus.capacity - t._count.tickets),
    tag: null,
  }));
  // Earliest first before tagging: two trips that tie (same rating, price or duration) give the tag to the earlier one
  results.sort((x, y) => x.departureAt.localeCompare(y.departureAt));
  tag(results);
  const order: Record<SearchQuery['sort'], (x: TripSearchResult, y: TripSearchResult) => number> = {
    earliest: (x, y) => x.departureAt.localeCompare(y.departureAt),
    cheapest: (x, y) => x.price - y.price || x.departureAt.localeCompare(y.departureAt),
    rating: (x, y) => y.agency.rating - x.agency.rating || x.departureAt.localeCompare(y.departureAt),
  };
  return results.sort(order[q.sort]);
}

// One tag per trip, each tag on one trip: the cheapest, then the best rated, then the fastest (2+ results only)
function tag(results: TripSearchResult[]) {
  const open = results.filter((r) => r.seatsLeft > 0);
  if (open.length < 2) return;
  const pick = (better: (x: TripSearchResult, y: TripSearchResult) => number, name: NonNullable<TripSearchResult['tag']>) => {
    const best = open.filter((r) => !r.tag).sort(better)[0];
    if (best) best.tag = name;
  };
  pick((x, y) => x.price - y.price, 'CHEAPEST');
  pick((x, y) => y.agency.rating - x.agency.rating, 'BEST_RATED');
  pick((x, y) => x.durationMinutes - y.durationMinutes, 'FASTEST');
}

// GET /booking/trips/:id/seats: the seat map of a trip still on sale
export async function seatMap(tripId: string): Promise<SeatMap> {
  const trip = await prisma.trip.findFirst({
    where: { id: tripId, ...OPEN_TRIP },
    include: { bus: { select: { plateNumber: true, busClass: true, capacity: true } }, tickets: { where: SEAT_HELD, select: { seatNumber: true } } },
  });
  if (!trip) throw notFound('Trip', 'This trip is not on sale');
  const taken = new Set(trip.tickets.map((t) => t.seatNumber));
  const rows = Math.ceil(trip.bus.capacity / SEATS_PER_ROW);
  return {
    tripId: trip.id,
    busPlate: trip.bus.plateNumber,
    busClass: trip.bus.busClass,
    price: trip.price,
    frontRowExtra: FRONT_ROW_EXTRA,
    rows,
    seatsPerRow: SEATS_PER_ROW,
    seats: Array.from({ length: trip.bus.capacity }, (_, i) => {
      const number = i + 1;
      const row = Math.ceil(number / SEATS_PER_ROW);
      return { number, row, taken: taken.has(number), front: row <= FRONT_ROWS };
    }),
  };
}
