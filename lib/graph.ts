/**
 * Microsoft Graph app-only (client credentials) client.
 *
 * Dependency-free: uses the OAuth2 client-credentials grant against Entra ID
 * (Azure AD) and plain fetch against the Microsoft Graph REST API. No SDK.
 *
 * Required environment variables (see docs/M365_ROOM_BOOKING.md):
 *   MS_TENANT_ID       - Entra ID tenant (directory) ID or verified domain
 *   MS_CLIENT_ID       - App registration (application/client) ID
 *   MS_CLIENT_SECRET   - App registration client secret
 *
 * The app registration needs the following *Application* permissions with
 * admin consent granted:
 *   Place.Read.All          - list room resources
 *   Calendars.ReadWrite     - read room calendars and create bookings
 * We strongly recommend scoping the app to the room mailboxes only via an
 * Application Access Policy (documented in the setup guide).
 */

const GRAPH_BASE = "https://graph.microsoft.com/v1.0";

export interface GraphConfig {
  tenantId: string;
  clientId: string;
  clientSecret: string;
}

export class GraphNotConfiguredError extends Error {
  readonly missing: string[];
  constructor(missing: string[]) {
    super(
      `Microsoft 365 integration is not configured. Missing environment variable(s): ${missing.join(
        ", ",
      )}.`,
    );
    this.name = "GraphNotConfiguredError";
    this.missing = missing;
  }
}

export class GraphApiError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "GraphApiError";
    this.status = status;
    this.code = code;
  }
}

/** Read and validate the Graph configuration from the environment. */
export function getGraphConfig(): GraphConfig {
  const tenantId = process.env.MS_TENANT_ID;
  const clientId = process.env.MS_CLIENT_ID;
  const clientSecret = process.env.MS_CLIENT_SECRET;

  const missing: string[] = [];
  if (!tenantId) missing.push("MS_TENANT_ID");
  if (!clientId) missing.push("MS_CLIENT_ID");
  if (!clientSecret) missing.push("MS_CLIENT_SECRET");

  if (missing.length > 0) {
    throw new GraphNotConfiguredError(missing);
  }

  return {
    tenantId: tenantId as string,
    clientId: clientId as string,
    clientSecret: clientSecret as string,
  };
}

/** True when all required env vars are present (does not validate them). */
export function isGraphConfigured(): boolean {
  return Boolean(
    process.env.MS_TENANT_ID &&
      process.env.MS_CLIENT_ID &&
      process.env.MS_CLIENT_SECRET,
  );
}

interface CachedToken {
  accessToken: string;
  /** epoch ms at which the token should be considered expired */
  expiresAt: number;
}

// Module-level token cache. Access tokens from the client-credentials grant are
// valid for ~60-90 minutes; we refresh a bit early to avoid edge-of-expiry
// failures. Cached per client id so multiple configs don't collide.
const tokenCache = new Map<string, CachedToken>();

/** Acquire (and cache) an app-only access token for Microsoft Graph. */
export async function getGraphToken(config?: GraphConfig): Promise<string> {
  const cfg = config ?? getGraphConfig();
  const now = Date.now();

  const cached = tokenCache.get(cfg.clientId);
  if (cached && cached.expiresAt > now) {
    return cached.accessToken;
  }

  const tokenUrl = `https://login.microsoftonline.com/${encodeURIComponent(
    cfg.tenantId,
  )}/oauth2/v2.0/token`;

  const body = new URLSearchParams({
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    scope: "https://graph.microsoft.com/.default",
    grant_type: "client_credentials",
  });

  const res = await fetch(tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
    // Never cache auth requests at the fetch layer.
    cache: "no-store",
  });

  const data = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };

  if (!res.ok || !data.access_token) {
    const detail = data.error_description || data.error || res.statusText;
    throw new GraphApiError(
      res.status,
      `Failed to acquire Microsoft Graph token: ${detail}`,
      data.error,
    );
  }

  const expiresInSec = data.expires_in ?? 3600;
  // Refresh 5 minutes before actual expiry.
  const expiresAt = now + Math.max(expiresInSec - 300, 30) * 1000;
  tokenCache.set(cfg.clientId, {
    accessToken: data.access_token,
    expiresAt,
  });

  return data.access_token;
}

export interface GraphRequestOptions {
  method?: "GET" | "POST" | "PATCH" | "DELETE" | "PUT";
  /** JSON body; will be stringified. */
  body?: unknown;
  /** Extra headers merged over the defaults. */
  headers?: Record<string, string>;
  config?: GraphConfig;
}

/**
 * Perform an authenticated Microsoft Graph request.
 *
 * `path` may be an absolute Graph URL (used for @odata.nextLink paging) or a
 * path relative to the v1.0 endpoint (e.g. "/places/microsoft.graph.room").
 * Returns parsed JSON, or `null` for empty (204) responses.
 */
export async function graphRequest<T = unknown>(
  path: string,
  options: GraphRequestOptions = {},
): Promise<T> {
  const token = await getGraphToken(options.config);
  const url = path.startsWith("http") ? path : `${GRAPH_BASE}${path}`;

  const res = await fetch(url, {
    method: options.method ?? "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      ...(options.body !== undefined
        ? { "Content-Type": "application/json" }
        : {}),
      ...options.headers,
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    cache: "no-store",
  });

  if (res.status === 204) {
    return null as T;
  }

  const text = await res.text();
  const data = text ? JSON.parse(text) : null;

  if (!res.ok) {
    const err = (data as { error?: { code?: string; message?: string } })
      ?.error;
    throw new GraphApiError(
      res.status,
      err?.message || `Microsoft Graph request failed (${res.status})`,
      err?.code,
    );
  }

  return data as T;
}

/** Fetch every page of a Graph collection, following @odata.nextLink. */
export async function graphRequestAll<T = unknown>(
  path: string,
  options: GraphRequestOptions = {},
): Promise<T[]> {
  const items: T[] = [];
  let next: string | undefined = path;

  while (next) {
    const page: { value?: T[]; "@odata.nextLink"?: string } =
      await graphRequest(next, options);
    if (page?.value) items.push(...page.value);
    next = page?.["@odata.nextLink"];
    // Only the first request carries a body (e.g. for POST paging); paging is GET.
    if (options.body !== undefined) options = { ...options, body: undefined, method: "GET" };
  }

  return items;
}
