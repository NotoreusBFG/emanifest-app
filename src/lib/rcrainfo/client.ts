/**
 * RCRAInfo / e-Manifest API client.
 *
 * Handles:
 *  - Exchanging API ID + Key for a bearer token
 *  - Caching that token in memory and refreshing it before it expires
 *  - A generic authenticated request wrapper with one retry-on-401
 *
 * Usage:
 *   const client = new RcrainfoClient({
 *     environment: "preprod",
 *     credentials: { apiId: process.env.RCRAINFO_API_ID!, apiKey: process.env.RCRAINFO_API_KEY! },
 *   });
 *   const site = await client.getSiteDetails("VAD000532119");
 *
 * IMPORTANT — this client is server-side only. Never import it into a
 * client component or expose apiId/apiKey to the browser. Pair with the
 * @supabase/ssr auth fix from the code review before wiring this into a
 * Server Action, so we know *which user* is making the call.
 */

import type {
  AuthTokenResponse,
  CachedToken,
  FederalWasteCode,
  Manifest,
  ManifestOperationResult,
  ManifestSearchParams,
  NewManifestInput,
  QuickerSignParameters,
  QuickerSignResult,
  RcrainfoCredentials,
  RcrainfoEnvironment,
  SiteDetails,
  SiteSearchParams,
  SiteSearchResponse,
} from "./types";
import { RcrainfoApiError, RcrainfoConfigError } from "./types";
import { createHash } from "node:crypto";
import { extractBoundary, parseMultipartMixed, type MultipartOutputPart } from "./parse-multipart";

const BASE_URLS: Record<RcrainfoEnvironment, string> = {
  preprod: "https://rcrainfopreprod.epa.gov/rcrainfo/rest/api/v1",
  // Production path is /rcrainfoprod/ (not /rcrainfo/, which is the preprod app name). Per EPA's USEPA/e-manifest repo
  // (rcrainfo.epa.gov/rcrainfoprod/rest/api/v1/...). Not yet exercised against live prod; confirm on first prod auth call.
  prod: "https://rcrainfo.epa.gov/rcrainfoprod/rest/api/v1",
};

/** Refresh this many ms before actual expiration, to avoid edge-of-window failures. */
const TOKEN_REFRESH_SKEW_MS = 60_000;

/* -------------------------------------------------------------------------
 * Shared sign-in state (per server instance)
 *
 * Every server action builds a brand-new RcrainfoClient, so a token cached on
 * the client object was thrown away after each request and every click made a
 * fresh sign-in call to EPA. EPA locks an API ID after three failed sign-ins
 * (E_SecurityApiIdLocked), so a bad key was one page of clicks away from a
 * lock. State lives at module level instead, keyed by environment + API ID +
 * a hash of the key (so saving a new key starts clean, and the key itself is
 * never stored):
 *   - tokens: reused until about a minute before they expire;
 *   - inflight: concurrent requests share one sign-in call;
 *   - blocks: after EPA rejects the credentials we replay that answer from
 *     memory instead of calling EPA again (60 min for a lock, 10 min for any
 *     other credential rejection). Network errors and plain 5xx never block.
 * Serverless caveat: this is per warm instance, not global; each instance can
 * make at most one more failed call before it learns.
 * ---------------------------------------------------------------------- */
const LOCKED_BLOCK_MS = 60 * 60_000;
const AUTH_REJECTED_BLOCK_MS = 10 * 60_000;
const FALLBACK_TOKEN_TTL_MS = 10 * 60_000;

interface AuthBlock {
  until: number;
  status: number;
  body: unknown;
}

const sharedTokens = new Map<string, CachedToken>();
const inflightAuth = new Map<string, Promise<CachedToken>>();
const authBlocks = new Map<string, AuthBlock>();

/** Test hook: forget every cached token, in-flight sign-in and block. */
export function resetRcrainfoAuthState(): void {
  sharedTokens.clear();
  inflightAuth.clear();
  authBlocks.clear();
}

function errorCode(body: unknown): string {
  const code = (body as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code.toLowerCase() : "";
}

/** True when EPA says the API ID is locked (their docs spell it E_SecurityApiIDLocked). */
export function isApiIdLocked(body: unknown): boolean {
  return errorCode(body) === "e_securityapiidlocked";
}

/** True when EPA rejected the credentials themselves, as opposed to a transient failure. */
function isAuthRejection(status: number, body: unknown): boolean {
  return status === 401 || status === 403 || errorCode(body).startsWith("e_security");
}

export interface RcrainfoClientOptions {
  environment: RcrainfoEnvironment;
  credentials: RcrainfoCredentials;
}

export class RcrainfoClient {
  private readonly baseUrl: string;
  private readonly credentials: RcrainfoCredentials;
  private readonly environment: RcrainfoEnvironment;
  private readonly cacheKey: string;

  constructor(options: RcrainfoClientOptions) {
    const baseUrl = BASE_URLS[options.environment];
    if (!baseUrl) {
      throw new RcrainfoConfigError(`Unknown RCRAInfo environment "${String(options.environment)}".`);
    }
    this.baseUrl = baseUrl;
    this.environment = options.environment;
    this.credentials = options.credentials;
    const keyHash = createHash("sha256").update(options.credentials.apiKey ?? "").digest("hex").slice(0, 16);
    this.cacheKey = `${options.environment}|${options.credentials.apiId}|${keyHash}`;
  }

  /**
   * Returns a valid bearer token. Reuses the shared cached one, replays a
   * recent credential rejection instead of calling EPA again, and otherwise
   * signs in once (concurrent callers share the call).
   */
  private async getToken(): Promise<string> {
    return (await this.getTokenInfo()).token;
  }

  /** `fresh` is true when this call just signed in (so a 401 afterwards is not a stale-token problem). */
  private async getTokenInfo(): Promise<{ token: string; fresh: boolean }> {
    const now = Date.now();
    const cached = sharedTokens.get(this.cacheKey);
    if (cached && cached.expiresAt - TOKEN_REFRESH_SKEW_MS > now) {
      return { token: cached.token, fresh: false };
    }

    const block = authBlocks.get(this.cacheKey);
    if (block) {
      if (block.until > now) {
        throw new RcrainfoApiError(
          `RCRAInfo auth skipped: credentials were rejected recently (status ${block.status})`,
          block.status,
          block.body,
          { environment: this.environment, authStage: true, blocked: true, retryAfter: block.until }
        );
      }
      authBlocks.delete(this.cacheKey);
    }

    let pending = inflightAuth.get(this.cacheKey);
    if (!pending) {
      pending = this.authenticate().finally(() => inflightAuth.delete(this.cacheKey));
      inflightAuth.set(this.cacheKey, pending);
    }
    const token = await pending;
    return { token: token.token, fresh: true };
  }

  private async authenticate(): Promise<CachedToken> {
    const { apiId, apiKey } = this.credentials;
    const url = `${this.baseUrl}/auth/${encodeURIComponent(apiId)}/${encodeURIComponent(apiKey)}`;

    const res = await fetch(url, {
      method: "GET",
      headers: { Accept: "application/json" },
    });

    if (!res.ok) {
      const body = await safeJson(res);
      if (isAuthRejection(res.status, body)) {
        authBlocks.set(this.cacheKey, {
          until: Date.now() + (isApiIdLocked(body) ? LOCKED_BLOCK_MS : AUTH_REJECTED_BLOCK_MS),
          status: res.status,
          body,
        });
      }
      throw new RcrainfoApiError(`RCRAInfo auth failed with status ${res.status}`, res.status, body, {
        environment: this.environment,
        authStage: true,
      });
    }

    const data = (await res.json()) as AuthTokenResponse;
    const parsed = new Date(data.expiration).getTime();
    const token: CachedToken = {
      token: data.token,
      expiresAt: Number.isFinite(parsed) ? parsed : Date.now() + FALLBACK_TOKEN_TTL_MS,
    };
    sharedTokens.set(this.cacheKey, token);
    return token;
  }

  /**
   * Generic authenticated request. Retries once on 401 in case the cached
   * token was invalidated server-side before our local expiry check caught it.
   */
  private async request<T>(
    path: string,
    init: RequestInit = {},
    _isRetry = false
  ): Promise<T> {
    const { token, fresh } = await this.getTokenInfo();
    const res = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers: {
        Accept: "application/json",
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        Authorization: `Bearer ${token}`,
        ...init.headers,
      },
    });

    // Retry once only when a CACHED token went stale server-side. A 401 on a token we just
    // minted is a real rejection; signing in again would just add another attempt toward EPA's lock.
    if (res.status === 401 && !_isRetry && !fresh) {
      sharedTokens.delete(this.cacheKey);
      return this.request<T>(path, init, true);
    }

    if (!res.ok) {
      const body = await safeJson(res);
      throw new RcrainfoApiError(
        `RCRAInfo request failed: ${init.method ?? "GET"} ${path} -> ${res.status}`,
        res.status,
        body,
        { environment: this.environment }
      );
    }

    return (await res.json()) as T;
  }

  /**
   * Confirms the stored API ID/Key actually authenticate, without touching
   * any manifest or site data — just exchanges them for a bearer token
   * (the cheapest real call this API supports). Used by the EPA
   * registration wizard's final "validate" step. Throws RcrainfoApiError on
   * bad credentials; callers should catch and surface `.message`.
   */
  async verifyCredentials(): Promise<void> {
    // A cached token proves these exact credentials already worked, so no new EPA call is needed.
    // A recent rejection is replayed (see getTokenInfo) rather than retried.
    await this.getToken();
  }

  /** GET /site-details/{siteId} */
  async getSiteDetails(siteId: string): Promise<SiteDetails> {
    return this.request<SiteDetails>(`/site-details/${encodeURIComponent(siteId)}`);
  }

  /**
   * GET /lookup/federal-waste-codes — CONFIRMED LIVE 2026-07-25, 567 real
   * codes (D/F/K/L/P/U prefixes). A plain GET with no body, so none of the
   * Content-Type quirks that affect the POST lookup/search endpoints apply
   * here — uses the generic `request()` helper.
   */
  async getFederalWasteCodes(): Promise<FederalWasteCode[]> {
    return this.request<FederalWasteCode[]>(`/lookup/federal-waste-codes`);
  }

  /**
   * POST /site-search
   *
   * CONFIRMED LIVE 2026-07-24. Same undocumented quirk as `quicker-sign` —
   * this endpoint rejects `Content-Type: application/json` with a blanket
   * Tomcat 415 even though the body IS JSON; only
   * `text/plain;charset=UTF-8` works. Uses the generic `request()` helper
   * with a header override (its header merge already puts `init.headers`
   * last, so this overrides the default `application/json` without
   * needing a fully separate fetch call) — keeps the automatic 401-retry
   * and error-wrapping behavior every other endpoint gets, rather than
   * reimplementing both by hand. Used for generator/transporter/
   * designated-facility lookup in the manifest form, since
   * `getSiteDetails()` only works for an already-known exact site ID.
   */
  async searchSites(params: SiteSearchParams): Promise<SiteSearchResponse> {
    return this.request<SiteSearchResponse>(`/site-search`, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=UTF-8" },
      body: JSON.stringify(params),
    });
  }

  /**
   * POST /emanifest/search
   *
   * Documented in EPA's own reference repo
   * (github.com/USEPA/e-manifest, docs/Services/Manifest/search.md) but
   * never implemented in this client before — confirm the Content-Type
   * quirk live (see `searchSites` above; `site-search` and `quicker-sign`
   * both unexpectedly reject `application/json`, only `text/plain;
   * charset=UTF-8` works, despite a JSON body). Returns a flat array of
   * MTN strings, same as `getManifestTrackingNumbers` — no per-manifest
   * status/waste data, just filtered by site/status/date range server-side.
   * Either `stateCode` or `siteId` is required by EPA.
   */
  async searchManifests(params: ManifestSearchParams): Promise<string[]> {
    return this.request<string[]>(`/emanifest/search`, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=UTF-8" },
      body: JSON.stringify(params),
    });
  }

  /** GET /emanifest/manifest/{manifestTrackingNumber} — full manifest record. */
  async getManifest(manifestTrackingNumber: string): Promise<Manifest> {
    return this.request<Manifest>(
      `/emanifest/manifest/${encodeURIComponent(manifestTrackingNumber)}`
    );
  }

  /**
   * POST /links/emanifest — EPA's UI Link service: a URL to the manifest's page in the RCRAInfo web
   * application (USEPA/e-manifest docs/Services/Manifest/ui-link.md). Returns null unless the answer is
   * an https epa.gov address.
   */
  async getManifestViewLink(epaSiteId: string, manifestTrackingNumber: string): Promise<string | null> {
    const body = await this.request<unknown>(`/links/emanifest`, {
      method: "POST",
      body: JSON.stringify({ page: "View", epaSiteId, manifestTrackingNumber }),
    });
    return epaLinkFrom(body);
  }

  /**
   * GET /emanifest/manifest-tracking-numbers/{siteId}
   *
   * Confirmed live against Swagger (preprod) this session. Returns a flat
   * array of MTN strings tied to a site — NOT full manifest objects (no
   * status/dates/etc per entry). Confirmed against VAD000532119, which
   * returned several thousand MTNs — this is a shared public EPA sandbox
   * site used by many developers, so treat this as noisy shared data, not
   * clean test data specific to this app. Use manifest creation + a known
   * MTN for reliable dev/test data instead.
   */
  async getManifestTrackingNumbers(siteId: string): Promise<string[]> {
    return this.request<string[]>(
      `/emanifest/manifest-tracking-numbers/${encodeURIComponent(siteId)}`
    );
  }

  /**
   * POST /emanifest/manifest/save
   *
   * Multipart form-data with a `manifest` field (JSON-stringified) and an
   * optional `attachment` file. Returns a `ManifestOperationResult`
   * report — NOT the saved Manifest itself (confirmed live: the response
   * only has `manifestTrackingNumber`/`reportId`/`operationStatus`/
   * `warnings`/per-entity reports, no `generator`/`wastes`/etc). Call
   * `getManifest()` afterward for the actual saved data.
   */
  async saveManifest(manifest: NewManifestInput, attachment?: Blob): Promise<ManifestOperationResult> {
    const token = await this.getToken();
    const form = new FormData();
    form.append("manifest", JSON.stringify(manifest));
    if (attachment) {
      form.append("attachment", attachment);
    }

    const res = await fetch(`${this.baseUrl}/emanifest/manifest/save`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` }, // do NOT set Content-Type — fetch sets the multipart boundary automatically
      body: form,
    });

    if (!res.ok) {
      const body = await safeJson(res);
      throw new RcrainfoApiError(
        `RCRAInfo manifest save failed -> ${res.status}`,
        res.status,
        body,
        { environment: this.environment }
      );
    }

    return (await res.json()) as ManifestOperationResult;
  }

  /**
   * PUT /emanifest/manifest/update
   *
   * Updates an existing, not-yet-signed manifest — requires the FULL
   * manifest JSON (not a partial patch), including `manifestTrackingNumber`.
   * Only works while status is `"Pending"` or `"Scheduled"` and the
   * manifest isn't locked for signing; fails with `E_ManifestLockedAsyncSign`
   * once it's in the signing queue.
   *
   * CONFIRMED LIVE 2026-07-23, and EPA's own docs page
   * (`docs/Services/Manifest/update.md`) got BOTH of the following wrong:
   *   1. Method: docs' example shows `POST`; live API returns 405 for
   *      that and an `OPTIONS` probe confirmed `Allow: OPTIONS,PUT`.
   *   2. Body format: docs' example shows a plain `application/json`
   *      body; live API rejects that (and `text/plain`, unlike
   *      `quicker-sign`) with a blanket 415. It actually wants the SAME
   *      multipart form-data shape as `save` — a `manifest` field
   *      containing the JSON-stringified manifest.
   * Also found live: `quantity.containerNumber` and `quantity.containerType`
   * are OPTIONAL on save but REQUIRED on update — stricter validation on
   * this endpoint for fields that were fine to omit at creation time.
   * Response is a validation report, not the updated Manifest — call
   * `getManifest()` afterward to see the actual result.
   */
  async updateManifest(manifest: Manifest): Promise<ManifestOperationResult> {
    const token = await this.getToken();
    const form = new FormData();
    form.append("manifest", JSON.stringify(manifest));

    const res = await fetch(`${this.baseUrl}/emanifest/manifest/update`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}` }, // do NOT set Content-Type — fetch sets the multipart boundary automatically
      body: form,
    });

    if (!res.ok) {
      const body = await safeJson(res);
      throw new RcrainfoApiError(
        `RCRAInfo manifest update failed -> ${res.status}`,
        res.status,
        body,
        { environment: this.environment }
      );
    }

    return (await res.json()) as ManifestOperationResult;
  }

  /**
   * GET /emanifest/manifest/{manifestTrackingNumber}/attachments
   *
   * Confirmed via EPA's own emanifest-js reference client
   * (https://github.com/USEPA/e-manifest/blob/master/emanifest-js/src/client.ts)
   * — NOT documented with a request/response shape in Swagger itself. The
   * response is `multipart/mixed`: one JSON part (manifest data) plus one
   * `application/octet-stream` part containing a .zip file. The zip holds
   * whatever document(s) RCRAInfo has for this manifest — for a fully
   * electronic manifest this includes the auto-generated
   * `human-readable.html` referenced in `electronicSignaturesInfo`.
   */
  async getManifestAttachments(manifestTrackingNumber: string): Promise<MultipartOutputPart[]> {
    const token = await this.getToken();
    const res = await fetch(
      `${this.baseUrl}/emanifest/manifest/${encodeURIComponent(manifestTrackingNumber)}/attachments`,
      { headers: { Authorization: `Bearer ${token}` } }
    );

    if (!res.ok) {
      const body = await safeJson(res);
      throw new RcrainfoApiError(
        `RCRAInfo manifest attachments fetch failed -> ${res.status}`,
        res.status,
        body,
        { environment: this.environment }
      );
    }

    const contentType = res.headers.get("content-type") ?? "";
    const boundary = extractBoundary(contentType);
    if (!boundary) {
      throw new Error(`No multipart boundary found in Content-Type header: "${contentType}"`);
    }

    const buffer = Buffer.from(await res.arrayBuffer());
    return parseMultipartMixed(buffer, boundary);
  }

  /**
   * POST /emanifest/manifest/quicker-sign
   *
   * CONFIRMED LIVE 2026-07-23. Does NOT use the generic `request()` helper
   * because this endpoint is oddly picky about Content-Type: sending
   * `application/json` (what `request()` always sets when a body is
   * present) gets rejected with a generic Tomcat 415, even though the body
   * IS JSON. It only works with `Content-Type: text/plain;charset=UTF-8`.
   * Undocumented anywhere — found by trial and error after `request()`
   * failed. See `QuickerSignParameters` for other field-naming gotchas.
   */
  async signManifest(params: QuickerSignParameters): Promise<QuickerSignResult> {
    const token = await this.getToken();
    const res = await fetch(`${this.baseUrl}/emanifest/manifest/quicker-sign`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "text/plain;charset=UTF-8",
        Accept: "application/json",
      },
      body: JSON.stringify(params),
    });

    if (!res.ok) {
      const body = await safeJson(res);
      throw new RcrainfoApiError(
        `RCRAInfo quicker-sign failed -> ${res.status}`,
        res.status,
        body,
        { environment: this.environment }
      );
    }

    return (await res.json()) as QuickerSignResult;
  }
}

/** The documented example answers with a bare URL string; accept a one-field object too. */
export function epaLinkFrom(body: unknown): string | null {
  const values = typeof body === "string" ? [body] : body && typeof body === "object" ? Object.values(body) : [];
  for (const value of values) {
    if (typeof value !== "string") continue;
    try {
      const url = new URL(value);
      if (url.protocol === "https:" && url.hostname.endsWith(".epa.gov")) return url.href;
    } catch {
      // not a URL
    }
  }
  return null;
}

async function safeJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return undefined;
  }
}
