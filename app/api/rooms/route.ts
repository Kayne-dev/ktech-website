import { NextResponse } from "next/server";
import { listRooms } from "@/lib/rooms";
import { errorResponse } from "@/lib/apiHelpers";

export const dynamic = "force-dynamic";

/** GET /api/rooms — list all room resources in the tenant. */
export async function GET() {
  try {
    const rooms = await listRooms();
    return NextResponse.json({ rooms });
  } catch (err) {
    return errorResponse(err);
  }
}
