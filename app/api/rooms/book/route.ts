import { NextRequest, NextResponse } from "next/server";
import { bookRoom, BookingRequest } from "@/lib/rooms";
import { errorResponse, requireFields } from "@/lib/apiHelpers";

export const dynamic = "force-dynamic";

/**
 * POST /api/rooms/book
 * Body: { roomEmail, subject, organizerEmail, start, end, timeZone,
 *         body?, attendees? }
 *
 * Conflict-guarded: returns HTTP 409 with the overlapping events if the room
 * is (or becomes) double-booked, otherwise 200 with the created event.
 */
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as Partial<BookingRequest>;

    const missing = requireFields(body as Record<string, unknown>, [
      "roomEmail",
      "subject",
      "organizerEmail",
      "start",
      "end",
      "timeZone",
    ]);
    if (missing.length > 0) {
      return NextResponse.json(
        { error: `Missing required field(s): ${missing.join(", ")}` },
        { status: 400 },
      );
    }

    const result = await bookRoom({
      roomEmail: body.roomEmail as string,
      subject: body.subject as string,
      organizerEmail: body.organizerEmail as string,
      start: body.start as string,
      end: body.end as string,
      timeZone: body.timeZone as string,
      body: body.body,
      attendees: Array.isArray(body.attendees) ? body.attendees : undefined,
    });

    if (result.status === "conflict") {
      return NextResponse.json(result, { status: 409 });
    }
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}
