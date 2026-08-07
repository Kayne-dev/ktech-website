import { NextRequest, NextResponse } from "next/server";
import { scanAllRoomsForConflicts } from "@/lib/rooms";
import { errorResponse } from "@/lib/apiHelpers";

export const dynamic = "force-dynamic";

/**
 * GET /api/rooms/diagnostics?days=30
 * Scans every room calendar over the next N days (default 30, max 180) and
 * reports existing double-bookings — the overlapping meetings that a
 * misconfigured room mailbox let through.
 */
export async function GET(req: NextRequest) {
  try {
    const daysParam = req.nextUrl.searchParams.get("days");
    let days = daysParam ? parseInt(daysParam, 10) : 30;
    if (!Number.isFinite(days) || days <= 0) days = 30;
    days = Math.min(days, 180);

    const windowStart = new Date();
    const windowEnd = new Date(windowStart.getTime() + days * 24 * 60 * 60 * 1000);

    const reports = await scanAllRoomsForConflicts(windowStart, windowEnd);

    const totalConflicts = reports.reduce(
      (sum, r) => sum + r.conflicts.length,
      0,
    );

    return NextResponse.json({
      windowStart: windowStart.toISOString(),
      windowEnd: windowEnd.toISOString(),
      days,
      roomsScanned: reports.length,
      totalConflicts,
      reports,
    });
  } catch (err) {
    return errorResponse(err);
  }
}
