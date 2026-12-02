/**
 * Offline test for the RCRAInfo sign-in guard (no network, no credentials).
 * Fakes EPA's responses by replacing global fetch, then checks that:
 *   1. a locked API ID is attempted once, then replayed from memory without calling EPA again;
 *   2. the shown message names the lock, the environment and EPA's errorId;
 *   3. a good token is cached across separate client objects (one sign-in, many calls);
 *   4. concurrent requests share one sign-in;
 *   5. a bad key blocks only that key, and a new key signs in normally;
 *   6. a fresh token that gets a 401 is NOT re-authed (no extra attempt), but a stale cached one is, once;
 *   7. transient 5xx and network errors do not block;
 *   8. RCRAINFO_ENV fails closed.
 * Run: npx tsx scripts/test-rcrainfo-lock-guard.ts
 */
import assert from "node:assert/strict";
import { RcrainfoClient, resetRcrainfoAuthState } from "../src/lib/rcrainfo/client";
import { getRcrainfoEnvironment, getRcrainfoSignInUrl } from "../src/lib/rcrainfo/environment";
import { formatRcrainfoError } from "../src/lib/rcrainfo/formatError";
import { RcrainfoApiError, RcrainfoConfigError } from "../src/lib/rcrainfo/types";

type Handler = (url: string) => Response | Promise<Response>;
let handler: Handler = () => new Response("{}", { status: 500 });
const calls: string[] = [];
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = String(input);
  calls.push(url);
  return handler(url);
}) as typeof fetch;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const authCalls = () => calls.filter((u) => u.includes("/auth/")).length;
const mk = (apiId = "ID1", apiKey = "KEY1", environment: "preprod" | "prod" = "preprod") =>
  new RcrainfoClient({ environment, credentials: { apiId, apiKey } });
const goodToken = (minutes = 20) => ({ token: "tok", expiration: new Date(Date.now() + minutes * 60_000).toISOString() });
const LOCKED = {
  code: "E_SecurityApiIdLocked",
  message: "API Id has been locked.",
  errorId: "09495203-7430-4256-9ab6-d35d4b4e605e",
  errorDate: "2026-12-02T20:31:03.084+00:00",
};

async function fresh(name: string, fn: () => Promise<void>) {
  resetRcrainfoAuthState();
  calls.length = 0;
  await fn();
  console.log("ok  -", name);
}

async function main() {
  await fresh("locked ID: one call to EPA, then replayed from memory", async () => {
    handler = () => json(500, LOCKED);
    for (let i = 0; i < 6; i++) {
      await assert.rejects(() => mk().getSiteDetails("VA123"), RcrainfoApiError); // new client each time, like a server action
    }
    assert.equal(calls.length, 1, `EPA was called ${calls.length} times, expected 1`);
  });

  await fresh("locked message names the lock, environment and errorId", async () => {
    handler = () => json(500, LOCKED);
    const first = await mk().getSiteDetails("VA123").catch((e) => e);
    const again = await mk().getSiteDetails("VA123").catch((e) => e);
    for (const e of [first, again]) {
      const msg = formatRcrainfoError(e);
      assert.match(msg, /locked this API ID/);
      assert.match(msg, /preprod/);
      assert.match(msg, /09495203-7430-4256-9ab6-d35d4b4e605e/);
      assert.match(msg, /regenerate/);
    }
    assert.match(formatRcrainfoError(again), /stopped calling EPA/);
    handler = () => json(500, LOCKED);
    const prodMsg = formatRcrainfoError(await mk("P1", "K", "prod").getSiteDetails("X").catch((e) => e));
    assert.match(prodMsg, /production/);
  });

  await fresh("good token is cached across client objects", async () => {
    handler = (u) => (u.includes("/auth/") ? json(200, goodToken()) : json(200, { siteId: "VA123" }));
    for (let i = 0; i < 5; i++) await mk().getSiteDetails("VA123");
    assert.equal(authCalls(), 1);
  });

  await fresh("concurrent requests share one sign-in", async () => {
    handler = async (u) => {
      await new Promise((r) => setTimeout(r, 20));
      return u.includes("/auth/") ? json(200, goodToken()) : json(200, {});
    };
    await Promise.all([mk().getSiteDetails("A"), mk().getSiteDetails("B"), mk().getSiteDetails("C")]);
    assert.equal(authCalls(), 1);
  });

  await fresh("bad key blocks that key only; a new key signs in", async () => {
    handler = (u) =>
      u.includes("/KEYBAD") ? json(401, { code: "E_SecurityInvalidApiKey", message: "bad", errorId: "e1" }) : u.includes("/auth/") ? json(200, goodToken()) : json(200, {});
    await assert.rejects(() => mk("ID1", "KEYBAD").getSiteDetails("A"));
    await assert.rejects(() => mk("ID1", "KEYBAD").getSiteDetails("A"));
    assert.equal(authCalls(), 1, "second try with the same bad key must not call EPA");
    const msg = formatRcrainfoError(await mk("ID1", "KEYBAD").getSiteDetails("A").catch((e) => e));
    assert.match(msg, /rejected the saved API ID and key/);
    await mk("ID1", "KEYGOOD").getSiteDetails("A"); // saved a new key
    assert.equal(authCalls(), 2);
  });

  await fresh("fresh token + 401 is not re-authed; stale cached token is, once", async () => {
    let sites = 0;
    handler = (u) => {
      if (u.includes("/auth/")) return json(200, goodToken());
      sites++;
      return json(401, { message: "nope" });
    };
    await assert.rejects(() => mk().getSiteDetails("A"));
    assert.equal(authCalls(), 1, "a 401 right after sign-in must not trigger another sign-in");
    assert.equal(sites, 1);

    resetRcrainfoAuthState();
    calls.length = 0;
    sites = 0;
    handler = (u) => (u.includes("/auth/") ? json(200, goodToken()) : json(200, {}));
    await mk().getSiteDetails("A"); // caches a token
    handler = (u) => {
      if (u.includes("/auth/")) return json(200, goodToken());
      sites++;
      return sites === 1 ? json(401, { message: "expired" }) : json(200, {});
    };
    await mk().getSiteDetails("A"); // cached token rejected once -> one re-auth -> success
    assert.equal(authCalls(), 2);
  });

  await fresh("transient 5xx and network errors do not block", async () => {
    handler = () => json(503, { message: "maintenance" });
    await assert.rejects(() => mk().getSiteDetails("A"));
    await assert.rejects(() => mk().getSiteDetails("A"));
    assert.equal(authCalls(), 2, "a 503 must be retried on the next click");
    handler = () => {
      throw new TypeError("fetch failed");
    };
    await assert.rejects(() => mk().getSiteDetails("A"));
    handler = (u) => (u.includes("/auth/") ? json(200, goodToken()) : json(200, {}));
    await mk().getSiteDetails("A");
  });

  await fresh("RCRAINFO_ENV fails closed", async () => {
    assert.equal(getRcrainfoEnvironment("prod"), "prod");
    assert.equal(getRcrainfoEnvironment(" Preprod "), "preprod");
    for (const bad of [undefined, "", "production", "dev"]) {
      assert.throws(() => getRcrainfoEnvironment(bad), RcrainfoConfigError);
    }
  });

  await fresh("Regenerate key link follows RCRAINFO_ENV and is hidden when unset", async () => {
    assert.equal(getRcrainfoSignInUrl("preprod"), "https://rcrainfopreprod.epa.gov/rcrainfo/");
    assert.equal(getRcrainfoSignInUrl("prod"), "https://rcrainfo.epa.gov/rcrainfo/");
    assert.equal(getRcrainfoSignInUrl(" PROD "), "https://rcrainfo.epa.gov/rcrainfo/");
    assert.equal(getRcrainfoSignInUrl(undefined), null);
    assert.equal(getRcrainfoSignInUrl("staging"), null);
  });

  console.log("\nAll RCRAInfo lock-guard checks passed.");
}

main().catch((e) => {
  console.error("FAILED:", e);
  process.exit(1);
});
