/**
 * Room booking domain logic on top of Microsoft Graph.
 *
 * This module is the conflict-safe booking path for The Nextier's meeting
 * rooms. The core problem it solves: Microsoft 365 room mailboxes can be
 * configured (or misconfigured) to accept overlapping bookings. Rather than
 * trusting the resource mailbox to reject conflicts, every booking made
 * through this tool is validated against the room's live calendar first, and
 * re-validated immediately after creation to catch simultaneous requests.
 *
 * The permanent, mailbox-level fix (Set-CalendarProcessing -AllowConflicts
 * $false) is documented in docs/M365_ROOM_BOOKING.md and can be verified with
 * the diagnostics scanner below.
 */

import { graphRequest, graphRequestAll } from "@/lib/graph";

export interface Room {
  id: string;
  displayName: string;
  /** SMTP address of the room mailbox (used as the Graph user key). */
  emailAddress: string;
  capacity?: number;
  building?: string;
  floorLabel?: string;
  isWheelChairAccessible?: boolean;
}

export interface TimeSlot {
  /** ISO 8601 datetime, interpreted in `timeZone`. */
  start: string;
  end: string;
  /** IANA time zone, e.g. "Africa/Lagos". */
  timeZone: string;
}

export interface RoomEvent {
  id: string;
  subject: string;
  organizer?: string;
  start: string;
  end: string;
  createdDateTime?: string;
}

export interface AvailabilityResult {
  available: boolean;
  /** Events on the room calendar that overlap the requested slot. */
  conflicts: RoomEvent[];
}

export interface BookingRequest extends TimeSlot {
  roomEmail: string;
  subject: string;
  /** SMTP address of the person the meeting is booked for / organizer. */
  organizerEmail: string;
  body?: string;
  attendees?: string[];
}

export type BookingResult =
  | { status: "booked"; event: RoomEvent }
  | { status: "conflict"; conflicts: RoomEvent[] };

// ---------------------------------------------------------------------------
// Time helpers
// ---------------------------------------------------------------------------

/** Two half-open intervals [aStart, aEnd) and [bStart, bEnd) overlap. */
export function overlaps(
  aStart: Date,
  aEnd: Date,
  bStart: Date,
  bEnd: Date,
): boolean {
  return aStart < bEnd && bStart < aEnd;
}

function toDate(value: string): Date {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) {
    throw new Error(`Invalid datetime: ${value}`);
  }
  return d;
}

/**
 * Graph returns event start/end as { dateTime, timeZone }. When the timeZone
 * is a named zone we return the dateTime as-is (already localized by the
 * Prefer header); "UTC" values get a trailing Z so Date parses them as UTC.
 */
function graphDateTimeToIso(dt: { dateTime: string; timeZone?: string }): string {
  if (dt.timeZone === "UTC" && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(dt.dateTime)) {
    return `${dt.dateTime}Z`;
  }
  return dt.dateTime;
}

// ---------------------------------------------------------------------------
// Rooms
// ---------------------------------------------------------------------------

interface GraphRoom {
  id: string;
  displayName: string;
  emailAddress: string;
  capacity?: number;
  building?: string;
  floorLabel?: string;
  isWheelChairAccessible?: boolean;
}

/** List every room resource in the tenant. */
export async function listRooms(): Promise<Room[]> {
  const rooms = await graphRequestAll<GraphRoom>(
    "/places/microsoft.graph.room?$top=100",
  );
  return rooms
    .filter((r) => r.emailAddress)
    .map((r) => ({
      id: r.id,
      displayName: r.displayName,
      emailAddress: r.emailAddress,
      capacity: r.capacity,
      building: r.building,
      floorLabel: r.floorLabel,
      isWheelChairAccessible: r.isWheelChairAccessible,
    }))
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
}

// ---------------------------------------------------------------------------
// Availability
// ---------------------------------------------------------------------------

interface GraphEvent {
  id: string;
  subject?: string;
  organizer?: { emailAddress?: { name?: string; address?: string } };
  start: { dateTime: string; timeZone?: string };
  end: { dateTime: string; timeZone?: string };
  createdDateTime?: string;
  isCancelled?: boolean;
}

function mapEvent(e: GraphEvent): RoomEvent {
  return {
    id: e.id,
    subject: e.subject || "(no subject)",
    organizer:
      e.organizer?.emailAddress?.name || e.organizer?.emailAddress?.address,
    start: graphDateTimeToIso(e.start),
    end: graphDateTimeToIso(e.end),
    createdDateTime: e.createdDateTime,
  };
}

/**
 * Return every non-cancelled event on the room's calendar that overlaps the
 * requested window. Uses calendarView (which expands recurring meetings into
 * individual instances) and filters overlaps precisely on the client, since
 * Graph's window is inclusive at the boundaries.
 */
export async function getConflictingEvents(
  roomEmail: string,
  slot: TimeSlot,
): Promise<RoomEvent[]> {
  const start = toDate(slot.start);
  const end = toDate(slot.end);

  const params = new URLSearchParams({
    startDateTime: start.toISOString(),
    endDateTime: end.toISOString(),
    $select: "id,subject,organizer,start,end,createdDateTime,isCancelled",
    $orderby: "start/dateTime",
    $top: "100",
  });

  const events = await graphRequestAll<GraphEvent>(
    `/users/${encodeURIComponent(
      roomEmail,
    )}/calendarView?${params.toString()}`,
    {
      // Return all datetimes in UTC so overlap math is unambiguous.
      headers: { Prefer: 'outlook.timezone="UTC"' },
    },
  );

  return events
    .filter((e) => !e.isCancelled)
    .filter((e) => {
      const eStart = toDate(graphDateTimeToIso(e.start));
      const eEnd = toDate(graphDateTimeToIso(e.end));
      return overlaps(start, end, eStart, eEnd);
    })
    .map(mapEvent);
}

/** Check whether a room is free for the requested slot. */
export async function checkAvailability(
  roomEmail: string,
  slot: TimeSlot,
): Promise<AvailabilityResult> {
  const conflicts = await getConflictingEvents(roomEmail, slot);
  return { available: conflicts.length === 0, conflicts };
}

// ---------------------------------------------------------------------------
// Booking (conflict-guarded)
// ---------------------------------------------------------------------------

/**
 * Book a room only if it is free, guarding against the double-booking bug.
 *
 * Steps:
 *   1. Pre-check the room calendar for overlaps; abort if any exist.
 *   2. Create the event directly on the room mailbox.
 *   3. Re-check for overlaps created concurrently (race window). If another
 *      booking overlaps and was created before ours, we lost the race:
 *      cancel our event and report the conflict.
 *
 * This makes the tool the authoritative, conflict-free booking path even when
 * the room mailbox itself is configured to allow conflicts.
 */
export async function bookRoom(req: BookingRequest): Promise<BookingResult> {
  const slot: TimeSlot = {
    start: req.start,
    end: req.end,
    timeZone: req.timeZone,
  };

  if (toDate(req.end) <= toDate(req.start)) {
    throw new Error("Booking end time must be after the start time.");
  }

  // 1. Pre-check.
  const pre = await getConflictingEvents(req.roomEmail, slot);
  if (pre.length > 0) {
    return { status: "conflict", conflicts: pre };
  }

  // 2. Create the event on the room mailbox.
  const attendees = [
    {
      emailAddress: { address: req.organizerEmail },
      type: "required",
    },
    ...(req.attendees ?? []).map((address) => ({
      emailAddress: { address },
      type: "required" as const,
    })),
  ];

  const created = await graphRequest<GraphEvent>(
    `/users/${encodeURIComponent(req.roomEmail)}/events`,
    {
      method: "POST",
      body: {
        subject: req.subject,
        body: req.body
          ? { contentType: "text", content: req.body }
          : undefined,
        start: { dateTime: req.start, timeZone: req.timeZone },
        end: { dateTime: req.end, timeZone: req.timeZone },
        attendees,
        // Mark as busy so free/busy reflects the booking immediately.
        showAs: "busy",
        isReminderOn: false,
        transactionId: `nextier-${req.roomEmail}-${req.start}`,
      },
    },
  );

  // 3. Post-create race re-check.
  const post = await getConflictingEvents(req.roomEmail, slot);
  const others = post.filter((e) => e.id !== created.id);

  if (others.length > 0) {
    // Determine who created first. If any other overlapping event was created
    // before ours (or has no timestamp we can compare), yield and roll back.
    const ourCreated = created.createdDateTime
      ? toDate(created.createdDateTime).getTime()
      : Date.now();
    const weLost = others.some((e) => {
      if (!e.createdDateTime) return true;
      return toDate(e.createdDateTime).getTime() <= ourCreated;
    });

    if (weLost) {
      await cancelEvent(req.roomEmail, created.id).catch(() => {
        /* best-effort rollback; surface the conflict regardless */
      });
      return { status: "conflict", conflicts: others };
    }
  }

  return { status: "booked", event: mapEvent(created) };
}

/** Delete an event from a room mailbox. */
export async function cancelEvent(
  roomEmail: string,
  eventId: string,
): Promise<void> {
  await graphRequest(
    `/users/${encodeURIComponent(roomEmail)}/events/${encodeURIComponent(
      eventId,
    )}`,
    { method: "DELETE" },
  );
}

// ---------------------------------------------------------------------------
// Diagnostics: scan for existing double-bookings
// ---------------------------------------------------------------------------

export interface ConflictPair {
  a: RoomEvent;
  b: RoomEvent;
}

export interface RoomConflictReport {
  room: Room;
  conflicts: ConflictPair[];
  error?: string;
}

/**
 * Scan one room's calendar over a window and return every pair of overlapping
 * events. This surfaces double-bookings that already slipped through a
 * misconfigured room mailbox.
 */
export async function scanRoomForConflicts(
  room: Room,
  windowStart: Date,
  windowEnd: Date,
): Promise<RoomConflictReport> {
  const params = new URLSearchParams({
    startDateTime: windowStart.toISOString(),
    endDateTime: windowEnd.toISOString(),
    $select: "id,subject,organizer,start,end,createdDateTime,isCancelled",
    $orderby: "start/dateTime",
    $top: "200",
  });

  try {
    const raw = await graphRequestAll<GraphEvent>(
      `/users/${encodeURIComponent(
        room.emailAddress,
      )}/calendarView?${params.toString()}`,
      { headers: { Prefer: 'outlook.timezone="UTC"' } },
    );

    const events = raw
      .filter((e) => !e.isCancelled)
      .map((e) => ({
        event: mapEvent(e),
        start: toDate(graphDateTimeToIso(e.start)),
        end: toDate(graphDateTimeToIso(e.end)),
      }))
      .sort((x, y) => x.start.getTime() - y.start.getTime());

    const conflicts: ConflictPair[] = [];
    for (let i = 0; i < events.length; i++) {
      for (let j = i + 1; j < events.length; j++) {
        // Sorted by start: once the next event starts at/after i's end, stop.
        if (events[j].start >= events[i].end) break;
        if (overlaps(events[i].start, events[i].end, events[j].start, events[j].end)) {
          conflicts.push({ a: events[i].event, b: events[j].event });
        }
      }
    }

    return { room, conflicts };
  } catch (err) {
    return {
      room,
      conflicts: [],
      error: err instanceof Error ? err.message : "Unknown error",
    };
  }
}

/** Scan all rooms for existing double-bookings over a window. */
export async function scanAllRoomsForConflicts(
  windowStart: Date,
  windowEnd: Date,
): Promise<RoomConflictReport[]> {
  const rooms = await listRooms();
  return Promise.all(
    rooms.map((room) => scanRoomForConflicts(room, windowStart, windowEnd)),
  );
}
