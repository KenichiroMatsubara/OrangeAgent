import { and, asc, count, eq, inArray, sql } from 'drizzle-orm';
import type { EventDetail, EventOverview } from '@mail/domain';

import { now } from '../clock';
import { invalid, notFound } from '../refusal';
import { resource } from '../response';
import { eventOverrides, events, guestRegistrations, sourceMessages } from '../storage/account-schema';
import type { AccountDatabase } from '../storage/database';
import { accountRoute, created } from './account';

export const eventRoutes = resource();

type EventRow = typeof events.$inferSelect;

/** D1 binds at most 100 parameters to one query, so a list of ids is read this many at a time. */
const IDS_PER_QUERY = 90;

const inChunks = (ids: readonly string[]): string[][] =>
  Array.from({ length: Math.ceil(ids.length / IDS_PER_QUERY) }, (_, index) => ids.slice(index * IDS_PER_QUERY, (index + 1) * IDS_PER_QUERY));

/** How many Guest Registrations say they attend, for each of several events. */
const guestCounts = async (db: AccountDatabase, eventIds: readonly string[]): Promise<(eventId: string) => number> => {
  if (!eventIds.length) return () => 0;
  const guests = (await Promise.all(inChunks(eventIds).map((ids) => db.select({ eventId: guestRegistrations.eventId, value: count() }).from(guestRegistrations)
    .where(and(inArray(guestRegistrations.eventId, ids), eq(guestRegistrations.attending, true))).groupBy(guestRegistrations.eventId).all()))).flat();
  return (eventId: string): number => guests.find((row) => row.eventId === eventId)?.value ?? 0;
};

const overview = (row: EventRow, sourceSubject: string | null, guests: (eventId: string) => number): EventOverview => ({
  id: row.id,
  title: row.title,
  startsAt: row.startsAt,
  endsAt: row.endsAt,
  location: row.location ?? '',
  status: row.status === 'cancelled' ? 'cancelled' : 'scheduled',
  responseDeadline: row.attendanceDeadline ?? null,
  guestsAttending: guests(row.id),
  sourceSubject,
});

/**
 * The Scheduled Events still ahead, soonest first, or those already ended,
 * latest first. Drafts and exceptions are not events anybody was
 * invited to, so only scheduled and cancelled ones are listed. Times are
 * compared by julianday because rows carry different offsets.
 */
eventRoutes.get('/organizations/:accountId/events', accountRoute(async (request): Promise<EventOverview[]> => {
  const past = request.query('view') === 'past';
  const at = now();
  const ending = sql`julianday(${events.endsAt})`;
  const rows = await request.db.select({ event: events, sourceSubject: sourceMessages.subject }).from(events)
    .leftJoin(sourceMessages, eq(sourceMessages.id, events.sourceMessageId))
    .where(and(inArray(events.status, ['scheduled', 'cancelled']), past ? sql`${ending} < julianday(${at})` : sql`${ending} >= julianday(${at})`))
    .orderBy(past ? sql`julianday(${events.startsAt}) desc` : sql`julianday(${events.startsAt})`).all();
  const guests = await guestCounts(request.db, rows.map((row) => row.event.id));
  return rows.map((row) => overview(row.event, row.sourceSubject ?? null, guests));
}));

/** One Scheduled Event in full: its guests and where it came from. */
eventRoutes.get('/organizations/:accountId/events/:eventId', accountRoute(async ({ db, params }): Promise<EventDetail> => {
  const eventId = params.eventId ?? '';
  const row = await db.select({ event: events, source: sourceMessages }).from(events)
    .leftJoin(sourceMessages, eq(sourceMessages.id, events.sourceMessageId))
    .where(eq(events.id, eventId)).get();
  if (!row) throw notFound('Event was not found.');
  const [counted, guests] = await Promise.all([
    guestCounts(db, [eventId]),
    db.select({ name: guestRegistrations.name, affiliation: guestRegistrations.affiliation, attending: guestRegistrations.attending })
      .from(guestRegistrations).where(eq(guestRegistrations.eventId, eventId))
      .orderBy(asc(guestRegistrations.affiliation), asc(guestRegistrations.name)).all(),
  ]);
  return {
    ...overview(row.event, row.source?.subject ?? null, counted),
    description: row.event.description ?? '',
    guests,
    source: row.source ? { subject: row.source.subject, sender: row.source.sender, receivedAt: row.source.receivedAt } : null,
  };
}));

type EventStatus = 'draft' | 'scheduled' | 'cancelled' | 'exception';
const EVENT_STATUSES: readonly EventStatus[] = ['draft', 'scheduled', 'cancelled', 'exception'];

interface EventInput {
  title?: string;
  startsAt?: string;
  endsAt?: string;
  location?: string;
  description?: string;
  status?: string;
  reason?: string;
}

eventRoutes.patch('/organizations/:accountId/events/:eventId', accountRoute<EventInput>(async ({ db, session, body, params }) => {
  const changeSet = {
    ...(body.title === undefined ? {} : { title: body.title.trim() }),
    ...(body.startsAt === undefined ? {} : { startsAt: body.startsAt.trim() }),
    ...(body.endsAt === undefined ? {} : { endsAt: body.endsAt.trim() }),
    ...(body.location === undefined ? {} : { location: body.location.trim() }),
    ...(body.description === undefined ? {} : { description: body.description.trim() }),
    ...(body.status === undefined ? {} : { status: body.status.trim() }),
  };
  if (!Object.keys(changeSet).length || Object.values(changeSet).some((value) => value === '')) throw invalid('At least one non-empty Event field is required.');
  const status = changeSet.status;
  if (status && !EVENT_STATUSES.includes(status as EventStatus)) throw invalid('Unsupported Event status.');
  const updates: Partial<typeof events.$inferInsert> = {};
  if (changeSet.title !== undefined) updates.title = changeSet.title;
  if (changeSet.startsAt !== undefined) updates.startsAt = changeSet.startsAt;
  if (changeSet.endsAt !== undefined) updates.endsAt = changeSet.endsAt;
  if (changeSet.location !== undefined) updates.location = changeSet.location;
  if (changeSet.description !== undefined) updates.description = changeSet.description;
  if (status !== undefined) updates.status = status as EventStatus;
  const eventId = params.eventId ?? '';
  const timestamp = now();
  const updated = await db.update(events).set({ ...updates, updatedAt: timestamp }).where(eq(events.id, eventId)).returning({ id: events.id }).get();
  if (!updated) throw notFound('Event was not found.');
  await db.insert(eventOverrides).values({
    id: crypto.randomUUID(),
    eventId,
    actorIdentityId: session.identity_id,
    changesJson: JSON.stringify(changeSet),
    reason: body.reason?.trim() ?? '',
    createdAt: timestamp,
  }).run();
  return { id: eventId, updatedFields: Object.keys(changeSet) };
}));
