import { NextResponse } from "next/server";
import { GraphNotConfiguredError, GraphApiError } from "@/lib/graph";

/** Map a thrown error to a consistent JSON error response. */
export function errorResponse(err: unknown) {
  if (err instanceof GraphNotConfiguredError) {
    return NextResponse.json(
      { error: err.message, code: "not_configured", missing: err.missing },
      { status: 503 },
    );
  }
  if (err instanceof GraphApiError) {
    return NextResponse.json(
      { error: err.message, code: err.code ?? "graph_error" },
      { status: err.status >= 400 && err.status < 600 ? err.status : 502 },
    );
  }
  const message = err instanceof Error ? err.message : "Unexpected error";
  return NextResponse.json({ error: message, code: "error" }, { status: 500 });
}

/** Return the names of any fields that are missing/empty on `obj`. */
export function requireFields<T extends Record<string, unknown>>(
  obj: T,
  fields: string[],
): string[] {
  return fields.filter((f) => {
    const v = obj[f];
    return v === undefined || v === null || v === "";
  });
}
