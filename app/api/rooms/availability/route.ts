import { NextRequest, NextResponse } from "next/server";
import { checkAvailability, TimeSlot } from "@/lib/rooms";
import { errorResponse, requireFields } from "@/lib/apiHelpers";

export const dynamic = "force-dynamic";

/**
 * POST /api/rooms/availability
 * Body: { roomEmail, start, end, timeZone }
 * Returns whether the room is free and any overlapping events.
 */
export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as Partial<TimeSlot> & {
      roomEmail?: string;
    };

    const missing = requireFields(body, ["roomEmail", "start", "end", "timeZone"]);
    if (missing.length > 0) {
      return NextResponse.json(
        { error: `Missing required field(s): ${missing.join(", ")}` },
        { status: 400 },
      );
    }

    const result = await checkAvailability(body.roomEmail as string, {
      start: body.start as string,
      end: body.end as string,
      timeZone: body.timeZone as string,
    });

    return NextResponse.json(result);
  } catch (err) {
    return errorResponse(err);
  }
}
