"use client";

import { useState, useEffect, useCallback } from "react";

// The organisation operates in Nigeria; default all bookings to Lagos time.
const DEFAULT_TZ = "Africa/Lagos";

interface Room {
  id: string;
  displayName: string;
  emailAddress: string;
  capacity?: number;
  building?: string;
  floorLabel?: string;
}

interface RoomEvent {
  id: string;
  subject: string;
  organizer?: string;
  start: string;
  end: string;
}

interface ConflictPair {
  a: RoomEvent;
  b: RoomEvent;
}

interface RoomConflictReport {
  room: Room;
  conflicts: ConflictPair[];
  error?: string;
}

type Tab = "book" | "diagnostics";

function fmtTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString("en-GB", {
      timeZone: DEFAULT_TZ,
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

/** Build a Graph-friendly local datetime string "YYYY-MM-DDTHH:mm:ss". */
function localDateTime(date: string, time: string): string {
  return `${date}T${time}:00`;
}

function NotConfigured({ missing }: { missing?: string[] }) {
  return (
    <div className="max-w-2xl mx-auto mt-8 rounded-2xl border border-amber-200 bg-amber-50 p-6">
      <h3 className="font-semibold text-amber-900 flex items-center gap-2">
        <span>⚙️</span> Microsoft 365 integration not configured
      </h3>
      <p className="text-sm text-amber-800 mt-2">
        Connect this tool to your Microsoft 365 tenant to start managing
        bookings. Add the following to <code className="bg-amber-100 px-1 rounded">.env.local</code>:
      </p>
      <pre className="mt-3 bg-white/70 border border-amber-200 rounded-lg p-3 text-xs overflow-x-auto text-amber-900">
{`MS_TENANT_ID=your-tenant-id
MS_CLIENT_ID=your-app-client-id
MS_CLIENT_SECRET=your-app-client-secret`}
      </pre>
      {missing && missing.length > 0 && (
        <p className="text-xs text-amber-700 mt-2">
          Currently missing: {missing.join(", ")}
        </p>
      )}
      <p className="text-sm text-amber-800 mt-3">
        Full setup steps (Entra ID app registration, permissions, and the
        permanent room-mailbox fix) are in{" "}
        <code className="bg-amber-100 px-1 rounded">docs/M365_ROOM_BOOKING.md</code>.
      </p>
    </div>
  );
}

export default function RoomBooking({
  defaultOrganizer,
}: {
  defaultOrganizer?: string;
}) {
  const [tab, setTab] = useState<Tab>("book");
  const [rooms, setRooms] = useState<Room[]>([]);
  const [loadingRooms, setLoadingRooms] = useState(true);
  const [notConfigured, setNotConfigured] = useState<{ missing?: string[] } | null>(
    null,
  );
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadRooms = useCallback(async () => {
    setLoadingRooms(true);
    setLoadError(null);
    setNotConfigured(null);
    try {
      const res = await fetch("/api/rooms");
      const data = await res.json();
      if (res.status === 503 && data.code === "not_configured") {
        setNotConfigured({ missing: data.missing });
        return;
      }
      if (!res.ok) {
        setLoadError(data.error || "Failed to load rooms.");
        return;
      }
      setRooms(data.rooms || []);
    } catch {
      setLoadError("Could not reach the server.");
    } finally {
      setLoadingRooms(false);
    }
  }, []);

  useEffect(() => {
    loadRooms();
  }, [loadRooms]);

  return (
    <div className="min-h-screen bg-slate-50">
      {/* Header */}
      <header className="bg-white border-b border-slate-200">
        <div className="max-w-5xl mx-auto px-4 py-4 flex items-center gap-3">
          <div className="w-9 h-9 rounded-lg bg-blue-600 flex items-center justify-center flex-shrink-0">
            <span className="text-white font-bold text-sm">KT</span>
          </div>
          <div className="flex-1 min-w-0">
            <h1 className="font-semibold text-slate-900 text-sm leading-tight">
              Meeting Room Booking
            </h1>
            <p className="text-xs text-slate-500 leading-tight">
              Conflict-safe bookings on Microsoft 365
            </p>
          </div>
          <a
            href="/"
            className="text-xs text-slate-400 hover:text-slate-600 px-2 py-1 rounded hover:bg-slate-100 transition-colors"
          >
            ← Back
          </a>
        </div>
      </header>

      {/* Tabs */}
      <div className="max-w-5xl mx-auto px-4 pt-5">
        <div className="inline-flex rounded-xl bg-slate-100 p-1">
          <button
            onClick={() => setTab("book")}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
              tab === "book"
                ? "bg-white text-blue-700 shadow-sm"
                : "text-slate-500 hover:text-slate-700"
            }`}
          >
            📅 Book a Room
          </button>
          <button
            onClick={() => setTab("diagnostics")}
            className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
              tab === "diagnostics"
                ? "bg-white text-blue-700 shadow-sm"
                : "text-slate-500 hover:text-slate-700"
            }`}
          >
            🔍 Conflict Scanner
          </button>
        </div>
      </div>

      <main className="max-w-5xl mx-auto px-4 py-6">
        {notConfigured ? (
          <NotConfigured missing={notConfigured.missing} />
        ) : loadError ? (
          <div className="max-w-2xl mx-auto mt-8 rounded-2xl border border-red-200 bg-red-50 p-6 text-sm text-red-800">
            {loadError}{" "}
            <button onClick={loadRooms} className="underline font-medium">
              Retry
            </button>
          </div>
        ) : tab === "book" ? (
          <BookTab
            rooms={rooms}
            loadingRooms={loadingRooms}
            defaultOrganizer={defaultOrganizer}
          />
        ) : (
          <DiagnosticsTab />
        )}
      </main>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Book tab
// ---------------------------------------------------------------------------

function BookTab({
  rooms,
  loadingRooms,
  defaultOrganizer,
}: {
  rooms: Room[];
  loadingRooms: boolean;
  defaultOrganizer?: string;
}) {
  const today = new Date().toISOString().slice(0, 10);
  const [roomEmail, setRoomEmail] = useState("");
  const [date, setDate] = useState(today);
  const [startTime, setStartTime] = useState("09:00");
  const [endTime, setEndTime] = useState("10:00");
  const [subject, setSubject] = useState("");
  const [organizer, setOrganizer] = useState(defaultOrganizer ?? "");
  const [attendees, setAttendees] = useState("");

  const [checking, setChecking] = useState(false);
  const [booking, setBooking] = useState(false);
  const [availability, setAvailability] = useState<{
    available: boolean;
    conflicts: RoomEvent[];
  } | null>(null);
  const [message, setMessage] = useState<
    { kind: "success" | "error" | "conflict"; text: string; conflicts?: RoomEvent[] } | null
  >(null);

  useEffect(() => {
    if (!roomEmail && rooms.length > 0) setRoomEmail(rooms[0].emailAddress);
  }, [rooms, roomEmail]);

  // Reset stale availability when the slot changes.
  useEffect(() => {
    setAvailability(null);
    setMessage(null);
  }, [roomEmail, date, startTime, endTime]);

  const slot = () => ({
    roomEmail,
    start: localDateTime(date, startTime),
    end: localDateTime(date, endTime),
    timeZone: DEFAULT_TZ,
  });

  const validTimes = endTime > startTime;

  const check = async () => {
    if (!validTimes) return;
    setChecking(true);
    setMessage(null);
    try {
      const res = await fetch("/api/rooms/availability", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(slot()),
      });
      const data = await res.json();
      if (!res.ok) {
        setMessage({ kind: "error", text: data.error || "Availability check failed." });
        return;
      }
      setAvailability(data);
    } catch {
      setMessage({ kind: "error", text: "Could not reach the server." });
    } finally {
      setChecking(false);
    }
  };

  const book = async () => {
    if (!subject.trim() || !organizer.trim() || !validTimes) return;
    setBooking(true);
    setMessage(null);
    try {
      const res = await fetch("/api/rooms/book", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...slot(),
          subject: subject.trim(),
          organizerEmail: organizer.trim(),
          attendees: attendees
            .split(",")
            .map((a) => a.trim())
            .filter(Boolean),
        }),
      });
      const data = await res.json();
      if (res.status === 409 && data.status === "conflict") {
        setAvailability({ available: false, conflicts: data.conflicts });
        setMessage({
          kind: "conflict",
          text: "Booking rejected — the room is already booked for this time.",
          conflicts: data.conflicts,
        });
        return;
      }
      if (!res.ok) {
        setMessage({ kind: "error", text: data.error || "Booking failed." });
        return;
      }
      setMessage({
        kind: "success",
        text: `Room booked: "${data.event.subject}" (${fmtTime(
          data.event.start,
        )} – ${fmtTime(data.event.end)}).`,
      });
      setAvailability({ available: false, conflicts: [] });
    } catch {
      setMessage({ kind: "error", text: "Could not reach the server." });
    } finally {
      setBooking(false);
    }
  };

  const selectedRoom = rooms.find((r) => r.emailAddress === roomEmail);

  if (loadingRooms) {
    return <p className="text-sm text-slate-400 mt-8 text-center">Loading rooms…</p>;
  }

  if (rooms.length === 0) {
    return (
      <p className="text-sm text-slate-500 mt-8 text-center">
        No room resources were found in your tenant.
      </p>
    );
  }

  return (
    <div className="grid md:grid-cols-2 gap-6">
      {/* Form */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 space-y-4">
        <Field label="Room">
          <select
            value={roomEmail}
            onChange={(e) => setRoomEmail(e.target.value)}
            className="input"
          >
            {rooms.map((r) => (
              <option key={r.id} value={r.emailAddress}>
                {r.displayName}
                {r.capacity ? ` (seats ${r.capacity})` : ""}
              </option>
            ))}
          </select>
        </Field>

        <Field label="Date">
          <input
            type="date"
            value={date}
            min={today}
            onChange={(e) => setDate(e.target.value)}
            className="input"
          />
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label="Start">
            <input
              type="time"
              value={startTime}
              onChange={(e) => setStartTime(e.target.value)}
              className="input"
            />
          </Field>
          <Field label="End">
            <input
              type="time"
              value={endTime}
              onChange={(e) => setEndTime(e.target.value)}
              className="input"
            />
          </Field>
        </div>
        {!validTimes && (
          <p className="text-xs text-red-500 -mt-2">
            End time must be after the start time.
          </p>
        )}

        <Field label="Meeting subject">
          <input
            type="text"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder="e.g. Weekly strategy review"
            className="input"
          />
        </Field>

        <Field label="Organiser email">
          <input
            type="email"
            value={organizer}
            onChange={(e) => setOrganizer(e.target.value)}
            placeholder="you@thenextier.com"
            className="input"
          />
        </Field>

        <Field label="Additional attendees (optional, comma-separated)">
          <input
            type="text"
            value={attendees}
            onChange={(e) => setAttendees(e.target.value)}
            placeholder="colleague@thenextier.com, guest@example.com"
            className="input"
          />
        </Field>

        <div className="flex gap-2 pt-1">
          <button
            onClick={check}
            disabled={checking || !validTimes}
            className="flex-1 px-4 py-2.5 rounded-xl border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 transition-colors"
          >
            {checking ? "Checking…" : "Check availability"}
          </button>
          <button
            onClick={book}
            disabled={booking || !subject.trim() || !organizer.trim() || !validTimes}
            className="flex-1 px-4 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 disabled:bg-slate-200 disabled:text-slate-400 transition-colors"
          >
            {booking ? "Booking…" : "Book room"}
          </button>
        </div>
      </div>

      {/* Result panel */}
      <div className="space-y-4">
        {selectedRoom && (
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5">
            <p className="text-xs font-medium text-slate-400 uppercase tracking-wider mb-1">
              Selected room
            </p>
            <p className="font-semibold text-slate-900">{selectedRoom.displayName}</p>
            <p className="text-xs text-slate-500">{selectedRoom.emailAddress}</p>
            <div className="flex gap-4 mt-2 text-xs text-slate-500">
              {selectedRoom.capacity != null && <span>Seats {selectedRoom.capacity}</span>}
              {selectedRoom.building && <span>{selectedRoom.building}</span>}
              {selectedRoom.floorLabel && <span>Floor {selectedRoom.floorLabel}</span>}
            </div>
          </div>
        )}

        {message && (
          <div
            className={`rounded-2xl border p-4 text-sm ${
              message.kind === "success"
                ? "border-green-200 bg-green-50 text-green-800"
                : message.kind === "conflict"
                  ? "border-amber-200 bg-amber-50 text-amber-900"
                  : "border-red-200 bg-red-50 text-red-800"
            }`}
          >
            <p className="font-medium">
              {message.kind === "success"
                ? "✅ "
                : message.kind === "conflict"
                  ? "⛔ "
                  : "⚠️ "}
              {message.text}
            </p>
          </div>
        )}

        {availability && (
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5">
            {availability.available ? (
              <p className="text-sm text-green-700 font-medium">
                ✅ Room is free for the selected time. Safe to book.
              </p>
            ) : (
              <>
                <p className="text-sm text-amber-800 font-medium mb-3">
                  ⛔ This room is already booked ({availability.conflicts.length}{" "}
                  overlapping {availability.conflicts.length === 1 ? "event" : "events"}):
                </p>
                <ul className="space-y-2">
                  {availability.conflicts.map((c) => (
                    <li
                      key={c.id}
                      className="text-xs bg-slate-50 rounded-lg p-3 border border-slate-100"
                    >
                      <p className="font-medium text-slate-800">{c.subject}</p>
                      <p className="text-slate-500">
                        {fmtTime(c.start)} – {fmtTime(c.end)}
                        {c.organizer ? ` · ${c.organizer}` : ""}
                      </p>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Diagnostics tab
// ---------------------------------------------------------------------------

function DiagnosticsTab() {
  const [days, setDays] = useState(30);
  const [scanning, setScanning] = useState(false);
  const [result, setResult] = useState<{
    roomsScanned: number;
    totalConflicts: number;
    reports: RoomConflictReport[];
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const scan = async () => {
    setScanning(true);
    setError(null);
    setResult(null);
    try {
      const res = await fetch(`/api/rooms/diagnostics?days=${days}`);
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Scan failed.");
        return;
      }
      setResult(data);
    } catch {
      setError("Could not reach the server.");
    } finally {
      setScanning(false);
    }
  };

  const roomsWithConflicts =
    result?.reports.filter((r) => r.conflicts.length > 0) ?? [];

  return (
    <div className="space-y-5">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5">
        <p className="text-sm text-slate-600">
          Scan every room calendar for meetings that overlap each other — the
          double-bookings a misconfigured room mailbox already let through.
        </p>
        <div className="flex items-end gap-3 mt-4">
          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1">
              Look ahead (days)
            </label>
            <input
              type="number"
              min={1}
              max={180}
              value={days}
              onChange={(e) => setDays(Math.max(1, Math.min(180, +e.target.value || 1)))}
              className="input w-28"
            />
          </div>
          <button
            onClick={scan}
            disabled={scanning}
            className="px-4 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 disabled:bg-slate-200 disabled:text-slate-400 transition-colors"
          >
            {scanning ? "Scanning…" : "Run scan"}
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
          {error}
        </div>
      )}

      {result && (
        <div
          className={`rounded-2xl border p-4 text-sm ${
            result.totalConflicts === 0
              ? "border-green-200 bg-green-50 text-green-800"
              : "border-amber-200 bg-amber-50 text-amber-900"
          }`}
        >
          {result.totalConflicts === 0 ? (
            <p className="font-medium">
              ✅ No double-bookings found across {result.roomsScanned}{" "}
              {result.roomsScanned === 1 ? "room" : "rooms"} in the next {days} days.
            </p>
          ) : (
            <p className="font-medium">
              ⛔ Found {result.totalConflicts}{" "}
              {result.totalConflicts === 1 ? "conflict" : "conflicts"} across{" "}
              {roomsWithConflicts.length} of {result.roomsScanned} rooms.
            </p>
          )}
        </div>
      )}

      {roomsWithConflicts.map((report) => (
        <div
          key={report.room.id}
          className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5"
        >
          <p className="font-semibold text-slate-900">{report.room.displayName}</p>
          <p className="text-xs text-slate-500 mb-3">{report.room.emailAddress}</p>
          <ul className="space-y-3">
            {report.conflicts.map((pair, i) => (
              <li
                key={i}
                className="rounded-lg border border-amber-100 bg-amber-50/60 p-3 text-xs"
              >
                <p className="font-medium text-amber-900 mb-1">Overlapping meetings:</p>
                <div className="space-y-1">
                  <ConflictLine event={pair.a} />
                  <ConflictLine event={pair.b} />
                </div>
              </li>
            ))}
          </ul>
        </div>
      ))}

      {result?.reports.some((r) => r.error) && (
        <div className="rounded-2xl border border-slate-200 bg-white p-4 text-xs text-slate-500">
          <p className="font-medium text-slate-600 mb-1">Some rooms could not be scanned:</p>
          <ul className="list-disc pl-4 space-y-0.5">
            {result.reports
              .filter((r) => r.error)
              .map((r) => (
                <li key={r.room.id}>
                  {r.room.displayName}: {r.error}
                </li>
              ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function ConflictLine({ event }: { event: RoomEvent }) {
  return (
    <p className="text-slate-700">
      <span className="font-medium">{event.subject}</span> · {fmtTime(event.start)} –{" "}
      {fmtTime(event.end)}
      {event.organizer ? ` · ${event.organizer}` : ""}
    </p>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="block text-xs font-medium text-slate-500 mb-1">{label}</span>
      {children}
    </label>
  );
}
