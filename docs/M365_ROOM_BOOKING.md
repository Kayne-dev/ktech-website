# Meeting Room Booking Guard for Microsoft 365

An internal tool that stops meeting rooms from being double-booked on Microsoft
365, plus the permanent mailbox-level fix for the underlying cause.

- **Book a Room** — a conflict-safe booking form. Every request is validated
  against the room's live calendar before *and* after the event is created, so
  a busy room is never booked twice — even if the room mailbox itself is
  configured to allow it.
- **Conflict Scanner** — scans every room calendar and reports meetings that
  already overlap, so you can find and clean up existing double-bookings.

The tool lives at **`/rooms`** in this app.

---

## Why rooms get double-booked (the root cause)

On Microsoft 365, a meeting room is a **resource mailbox**. Whether it accepts
conflicting bookings is controlled by its **calendar processing** settings, not
by Outlook or the person booking. The usual culprits:

| Setting | Bad value | Correct value | Effect |
| --- | --- | --- | --- |
| `AutomateProcessing` | `None` / `AutoUpdate` | `AutoAccept` | Without `AutoAccept`, nothing auto-declines conflicting requests. |
| `AllowConflicts` | `$true` | `$false` | `$true` literally tells the room to accept overlapping meetings. **This is the #1 cause.** |
| `AllowRecurringMeetings` + `ConflictPercentageAllowed` / `MaximumConflictInstances` | permissive | `0` | Lets recurring series book over one-off meetings. |

There are two layers to fixing this, and you want **both**:

1. **Fix the room mailbox** so Exchange itself rejects conflicts (permanent,
   tenant-wide, protects every booking path including Outlook and Teams). See
   [Permanent fix](#permanent-fix-room-mailbox-configuration) below.
2. **Route bookings through this tool**, which adds an application-level guard
   and a race-condition re-check. This protects you even while the mailbox
   change is being rolled out, and gives staff a simple availability-first
   booking screen.

---

## Permanent fix: room mailbox configuration

Run this in **Exchange Online PowerShell** (as a Exchange admin). It is the
single most important step.

### One room

```powershell
Connect-ExchangeOnline -UserPrincipalName admin@thenextier.com

Set-CalendarProcessing -Identity "boardroom@thenextier.com" `
  -AutomateProcessing AutoAccept `
  -AllowConflicts $false `
  -AllowRecurringMeetings $true `
  -ConflictPercentageAllowed 0 `
  -MaximumConflictInstances 0 `
  -BookingWindowInDays 365 `
  -MaximumDurationInMinutes 1440
```

### Every room at once, plus a before/after report

Use the bundled script [`fix-room-conflicts.ps1`](./fix-room-conflicts.ps1):

```powershell
# Report current settings for all rooms (no changes)
./fix-room-conflicts.ps1 -Report

# Apply the conflict-free configuration to all rooms
./fix-room-conflicts.ps1 -Apply

# Target specific rooms only
./fix-room-conflicts.ps1 -Apply -Rooms "boardroom@thenextier.com","room2@thenextier.com"
```

Verify a room afterwards:

```powershell
Get-CalendarProcessing -Identity "boardroom@thenextier.com" |
  Format-List AutomateProcessing, AllowConflicts, ConflictPercentageAllowed
```

You want `AutomateProcessing : AutoAccept` and `AllowConflicts : False`.

---

## Connecting this tool to Microsoft 365

The tool talks to Microsoft Graph using an **app-only** (client credentials)
identity — no user sign-in, so it can run headless.

### 1. Register an app in Entra ID (Azure AD)

1. **Entra admin center → App registrations → New registration.**
   - Name: `Nextier Room Booking Guard`
   - Supported account types: *Accounts in this organizational directory only*
   - No redirect URI needed.
2. Note the **Application (client) ID** and **Directory (tenant) ID** from the
   Overview page.

### 2. Grant application permissions

**API permissions → Add a permission → Microsoft Graph → Application
permissions**, add:

- `Place.Read.All` — list room resources
- `Calendars.ReadWrite` — read room calendars and create bookings

Then click **Grant admin consent for The Nextier**. Both should show
"Granted".

### 3. Create a client secret

**Certificates & secrets → New client secret.** Copy the secret **value**
immediately (it is shown only once).

### 4. (Strongly recommended) Scope the app to room mailboxes only

By default an app with `Calendars.ReadWrite` can access *every* mailbox. Lock it
down to just the rooms with an **Application Access Policy**:

```powershell
Connect-ExchangeOnline

# A mail-enabled security group containing your room mailboxes
New-DistributionGroup -Name "Room Mailboxes" -Type Security `
  -Members "boardroom@thenextier.com","room2@thenextier.com"

New-ApplicationAccessPolicy `
  -AppId "<MS_CLIENT_ID>" `
  -PolicyScopeGroupId "roommailboxes@thenextier.com" `
  -AccessRight RestrictAccess `
  -Description "Restrict Room Booking Guard to room mailboxes only"

# Confirm the policy applies
Test-ApplicationAccessPolicy -Identity "boardroom@thenextier.com" -AppId "<MS_CLIENT_ID>"
```

### 5. Configure the app

Add the three values to `.env.local` (never commit real secrets):

```
MS_TENANT_ID=your_tenant_id_here
MS_CLIENT_ID=your_app_client_id_here
MS_CLIENT_SECRET=your_app_client_secret_here
```

Restart the dev server / redeploy, then open **`/rooms`**.

---

## How the booking guard works

`POST /api/rooms/book` runs three steps (`lib/rooms.ts → bookRoom`):

1. **Pre-check** — query the room's `calendarView` for the requested window and
   reject if anything overlaps (recurring meetings are expanded to instances).
2. **Create** — create the event directly on the room mailbox.
3. **Race re-check** — immediately re-query the window. If another overlapping
   event was created concurrently and won the race (earlier `createdDateTime`),
   our event is rolled back and the request is reported as a conflict.

A conflict returns **HTTP 409** with the offending events; a success returns
**HTTP 201** with the created event.

## API reference

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/rooms` | List room resources |
| `POST` | `/api/rooms/availability` | Check if a room is free (`{ roomEmail, start, end, timeZone }`) |
| `POST` | `/api/rooms/book` | Conflict-guarded booking |
| `GET` | `/api/rooms/diagnostics?days=30` | Scan all rooms for existing double-bookings |

Datetimes are local wall-clock strings (`YYYY-MM-DDTHH:mm:ss`) paired with an
IANA `timeZone` (the UI uses `Africa/Lagos`).

## Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| `/rooms` shows "not configured" | One of the `MS_*` env vars is missing. |
| `Failed to acquire Microsoft Graph token` | Wrong tenant/client ID or expired secret. |
| Empty room list | `Place.Read.All` consent missing, or no room mailboxes exist. |
| `403 / ErrorAccessDenied` on a room | Application Access Policy excludes that mailbox, or `Calendars.ReadWrite` consent missing. |
| Rooms still double-book from Outlook | Apply the [permanent mailbox fix](#permanent-fix-room-mailbox-configuration) — the tool only guards bookings made *through it*. |
