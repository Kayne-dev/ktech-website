<#
.SYNOPSIS
    Reports and fixes the Microsoft 365 room-mailbox settings that cause
    meeting rooms to accept conflicting (double) bookings.

.DESCRIPTION
    The root cause of "the room accepts a request even when it is already
    booked" is almost always the room mailbox's calendar processing:
      - AutomateProcessing not set to AutoAccept, and/or
      - AllowConflicts set to $true.

    This script connects to Exchange Online, discovers room mailboxes (or uses
    the ones you pass), and either reports their current settings (-Report) or
    applies a conflict-free configuration (-Apply).

.PARAMETER Report
    Show current calendar-processing settings for the target rooms. No changes.

.PARAMETER Apply
    Apply the conflict-free configuration to the target rooms.

.PARAMETER Rooms
    Optional list of room mailbox SMTP addresses. If omitted, all room
    mailboxes in the tenant are targeted.

.EXAMPLE
    ./fix-room-conflicts.ps1 -Report

.EXAMPLE
    ./fix-room-conflicts.ps1 -Apply

.EXAMPLE
    ./fix-room-conflicts.ps1 -Apply -Rooms "boardroom@thenextier.com","room2@thenextier.com"

.NOTES
    Requires the ExchangeOnlineManagement module and an Exchange admin account.
        Install-Module ExchangeOnlineManagement -Scope CurrentUser
#>

[CmdletBinding(DefaultParameterSetName = "Report")]
param(
    [Parameter(ParameterSetName = "Report")]
    [switch]$Report,

    [Parameter(ParameterSetName = "Apply")]
    [switch]$Apply,

    [string[]]$Rooms
)

$ErrorActionPreference = "Stop"

# --- Connect ---------------------------------------------------------------
if (-not (Get-Module -ListAvailable -Name ExchangeOnlineManagement)) {
    Write-Error "ExchangeOnlineManagement module not found. Run: Install-Module ExchangeOnlineManagement -Scope CurrentUser"
    return
}

Import-Module ExchangeOnlineManagement -ErrorAction Stop
if (-not (Get-ConnectionInformation)) {
    Write-Host "Connecting to Exchange Online..." -ForegroundColor Cyan
    Connect-ExchangeOnline -ShowBanner:$false
}

# --- Resolve target rooms --------------------------------------------------
if ($Rooms) {
    $targets = $Rooms
} else {
    Write-Host "Discovering room mailboxes..." -ForegroundColor Cyan
    $targets = Get-Mailbox -RecipientTypeDetails RoomMailbox -ResultSize Unlimited |
        Select-Object -ExpandProperty PrimarySmtpAddress
}

if (-not $targets -or $targets.Count -eq 0) {
    Write-Warning "No room mailboxes found."
    return
}

Write-Host ("Target rooms: {0}" -f ($targets -join ", ")) -ForegroundColor Cyan
Write-Host ""

# --- Report ----------------------------------------------------------------
function Show-RoomSettings {
    param([string]$Room)
    $cp = Get-CalendarProcessing -Identity $Room
    [PSCustomObject]@{
        Room                     = $Room
        AutomateProcessing       = $cp.AutomateProcessing
        AllowConflicts           = $cp.AllowConflicts
        ConflictPercentAllowed   = $cp.ConflictPercentageAllowed
        MaxConflictInstances     = $cp.MaximumConflictInstances
        BookingWindowInDays      = $cp.BookingWindowInDays
    }
}

if ($PSCmdlet.ParameterSetName -eq "Report" -or $Report) {
    $targets | ForEach-Object { Show-RoomSettings -Room $_ } | Format-Table -AutoSize
    Write-Host "Desired: AutomateProcessing=AutoAccept, AllowConflicts=False, ConflictPercentAllowed=0" -ForegroundColor Yellow
    return
}

# --- Apply -----------------------------------------------------------------
if ($Apply) {
    foreach ($room in $targets) {
        try {
            Write-Host "Configuring $room ..." -ForegroundColor Green
            Set-CalendarProcessing -Identity $room `
                -AutomateProcessing AutoAccept `
                -AllowConflicts $false `
                -AllowRecurringMeetings $true `
                -ConflictPercentageAllowed 0 `
                -MaximumConflictInstances 0 `
                -BookingWindowInDays 365 `
                -MaximumDurationInMinutes 1440
        }
        catch {
            Write-Warning ("Failed to configure {0}: {1}" -f $room, $_.Exception.Message)
        }
    }

    Write-Host ""
    Write-Host "Verification:" -ForegroundColor Cyan
    $targets | ForEach-Object { Show-RoomSettings -Room $_ } | Format-Table -AutoSize
    Write-Host "Done. Rooms will now auto-decline conflicting bookings." -ForegroundColor Green
}
