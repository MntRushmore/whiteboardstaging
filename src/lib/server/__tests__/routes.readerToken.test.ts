/**
 * POST /api/live/reader-token (the iPad's direct Mathpix reads; docs/IPAD-SPEED.md), driven through
 * its real handler with fakes for supabase-js (auth + RPCs) and `fetch` (Mathpix). The contract: 401
 * before anything, the account-only rule, 429 before the charge (the minute's budget and the day's),
 * 503 `direct_reader_off` while the flag is off (the default) with nothing charged, 5 ink up front,
 * the SAME request id refunded on any non-2xx, and the server's key never in the answer. Also the
 * capabilities GET's `directReader`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type RpcReply = { data?: unknown; error?: { message: string; code?: string } | null } | Error;

const fake = vi.hoisted(() => ({
  GOOD_TOKEN: "aaaa.bbbb.cccc",
  ANON_TOKEN: "anon.bbbb.cccc",
  USER_ID: "11111111-2222-4333-8444-555555555555",
  calls: [] as Array<{ fn: string; args?: Record<string, unknown>; key?: string }>,
  replies: {} as Record<string, (args?: Record<string, unknown>) => RpcReply>,
  admin: false as boolean | null,
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: (_url: string, key: string) => ({
    auth: {
      getUser: async (token: string) =>
        token === fake.GOOD_TOKEN
          ? { data: { user: { id: fake.USER_ID, email: "qa@example.com" } }, error: null }
          : token === fake.ANON_TOKEN
            ? { data: { user: { id: fake.USER_ID, email: null, is_anonymous: true } }, error: null }
            : { data: { user: null }, error: { message: "invalid token" } },
    },
    rpc: async (fn: string, args?: Record<string, unknown>) => {
      fake.calls.push({ fn, args, key });
      const reply = fake.replies[fn]?.(args) ?? { error: { message: `no fake reply for ${fn}` } };
      if (reply instanceof Error) throw reply;
      return { data: reply.data ?? null, error: reply.error ?? null };
    },
  }),
}));

vi.mock("@/lib/server/events", () => ({ recordEvent: vi.fn() }));
vi.mock("@/lib/server/admin", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/server/admin")>()),
  adminStatus: vi.fn(async () => fake.admin),
}));

import { resetServerEnvCache } from "@/lib/env";
import { CapabilitiesResponseSchema, DIRECT_READER_OFF, ReaderTokenResponseSchema } from "@/lib/live/contracts";
import { resetBillingWarnings, ROUTE_COSTS } from "@/lib/server/billing";
import { MATHPIX_APP_TOKENS_URL, MATHPIX_STROKES_URL } from "@/lib/server/mathpix";
import { resetRateLimitFallbackWarning, resetRateLimits } from "@/lib/server/rate-limit";
import { POST as mint } from "@/app/api/live/reader-token/route";
import { GET as capabilities } from "@/app/api/live/recognize/route";

const ENV_VARS = [
  "BILLING_ENFORCE",
  "SUPABASE_SERVICE_ROLE_KEY",
  "RATE_LIMIT_BACKEND",
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "OPENROUTER_API_KEY",
  "MATHPIX_APP_ID",
  "MATHPIX_APP_KEY",
  "LIVE_DIRECT_READER",
];
const savedEnv: Record<string, string | undefined> = {};
const KEY = "mathpix-test-key-0123456789";

function request(authToken: string | null = fake.GOOD_TOKEN, method = "POST", path = "/api/live/reader-token"): Request {
  return new Request(`http://localhost${path}`, { method, headers: authToken ? { Authorization: `Bearer ${authToken}` } : {} });
}
const callsTo = (fn: string) => fake.calls.filter((c) => c.fn === fn);

const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();
const upstream = (status: number, body: unknown) =>
  fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));

function expectChargedAndRefunded(): void {
  const charged = callsTo("consume_credits");
  const refunded = callsTo("refund_ink_for");
  expect(charged.length).toBe(1);
  expect(refunded.length).toBe(1);
  expect(refunded[0].args?.p_request_id).toBe(charged[0].args?.p_request_id);
}

beforeEach(() => {
  for (const name of ENV_VARS) {
    savedEnv[name] = process.env[name];
    delete process.env[name];
  }
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:54321";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
  process.env.OPENROUTER_API_KEY = "sk-or-test";
  process.env.MATHPIX_APP_ID = "agathon-test";
  process.env.MATHPIX_APP_KEY = KEY;
  process.env.LIVE_DIRECT_READER = "mathpix-session";
  resetServerEnvCache();
  resetBillingWarnings();
  resetRateLimits();
  resetRateLimitFallbackWarning();
  fake.calls.length = 0;
  fake.admin = false;
  for (const k of Object.keys(fake.replies)) delete fake.replies[k];
  fake.replies.rate_limit_hit = () => ({ data: { allowed: true, remaining: 5, retry_after_ms: 0, backend: "db" } });
  fake.replies.consume_credits = () => ({ data: { ok: true, remaining: 100, reason: null } });
  fake.replies.refund_ink_for = () => ({ data: { refunded: 5, remaining: 105 } });
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  for (const name of ENV_VARS) {
    if (savedEnv[name] === undefined) delete process.env[name];
    else process.env[name] = savedEnv[name];
  }
  resetServerEnvCache();
  vi.unstubAllGlobals();
});

describe("POST /api/live/reader-token", () => {
  it("costs 5 ink: one strokes session", () => {
    expect(ROUTE_COSTS["live/reader"]).toBe(5);
  });

  it("401 without a signed-in user: nothing charged, Mathpix never called", async () => {
    const res = await mint(request(null));
    expect(res.status).toBe(401);
    expect(res.headers.get("X-Request-Id")).toMatch(/[0-9a-f-]{36}/);
    expect(callsTo("consume_credits")).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("an anonymous (SAT-only) session is refused: it reads through the recognize route", async () => {
    const res = await mint(request(fake.ANON_TOKEN));
    expect(res.status).toBe(403);
    expect(callsTo("consume_credits")).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("429 over the minute's budget or the day's, before the charge", async () => {
    fake.replies.rate_limit_hit = (args) =>
      args?.p_bucket === "liveReaderTokenDay"
        ? { data: { allowed: false, remaining: 0, retry_after_ms: 3_600_000, backend: "db" } }
        : { data: { allowed: true, remaining: 5, retry_after_ms: 0, backend: "db" } };
    const res = await mint(request());
    expect(res.status).toBe(429);
    expect(callsTo("rate_limit_hit").map((c) => c.args?.p_bucket)).toEqual(["liveReaderToken", "liveReaderTokenDay"]);
    expect(callsTo("rate_limit_hit")[1].args).toMatchObject({ p_window_ms: 86_400_000 });
    expect(callsTo("consume_credits")).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("503 direct_reader_off while the flag is off (the default), and nothing charged", async () => {
    for (const value of [undefined, "", "on", "mathpix"]) {
      if (value === undefined) delete process.env.LIVE_DIRECT_READER;
      else process.env.LIVE_DIRECT_READER = value;
      resetServerEnvCache();
      const res = await mint(request());
      expect(res.status).toBe(503);
      expect(((await res.json()) as { error: string }).error).toBe(DIRECT_READER_OFF);
    }
    expect(callsTo("consume_credits")).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("503 direct_reader_off without Mathpix credentials, even with the flag on", async () => {
    delete process.env.MATHPIX_APP_KEY;
    resetServerEnvCache();
    expect((await mint(request())).status).toBe(503);
    expect(callsTo("consume_credits")).toEqual([]);
  });

  it("402 when the ink is gone: Mathpix never called", async () => {
    fake.replies.consume_credits = () => ({ data: { ok: false, remaining: 0, reason: "insufficient_credits" } });
    const res = await mint(request());
    expect(res.status).toBe(402);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("200: the token, its session, the read options and an expiry before Mathpix's; charged 5 and kept; the key stays on the server", async () => {
    const expires = Date.now() + 300_000;
    upstream(200, { app_token: "token_abc", strokes_session_id: "session_xyz", app_token_expires_at: expires });
    const res = await mint(request());
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const text = await res.text();
    expect(text).not.toContain(KEY);
    const body = ReaderTokenResponseSchema.parse(JSON.parse(text));
    expect(body).toMatchObject({ provider: "mathpix", appToken: "token_abc", strokesSessionId: "session_xyz", url: MATHPIX_STROKES_URL });
    expect(body.expiresAt).toBe(expires - 20_000);
    // the same privacy and rotation settings as the server's own reads
    expect(body.options).toMatchObject({ metadata: { improve_mathpix: false }, auto_rotate_confidence_threshold: 1, formats: ["latex_styled", "text"] });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(MATHPIX_APP_TOKENS_URL);
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("app_key")).toBe(KEY);
    expect(new Headers(init?.headers).get("app_id")).toBeNull();
    expect(JSON.parse(String(init?.body))).toEqual({ include_strokes_session_id: true, expires: 300 });

    expect(callsTo("consume_credits")[0].args).toMatchObject({ p_route: "live/reader", p_units: 5, p_model: "mathpix" });
    expect(callsTo("refund_ink_for")).toEqual([]);
  });

  it("a Mathpix error is a 502, and the same request id is refunded", async () => {
    upstream(500, { error: "boom" });
    expect((await mint(request())).status).toBe(502);
    expectChargedAndRefunded();
  });

  it("an answer without a session is a 502, refunded", async () => {
    upstream(200, { app_token: "token_abc" });
    expect((await mint(request())).status).toBe(502);
    expectChargedAndRefunded();
  });

  it("credentials Mathpix refuses answer like the flag off (the app reads through the route), refunded", async () => {
    upstream(401, { error: "Invalid credentials" });
    const res = await mint(request());
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: string }).error).toBe(DIRECT_READER_OFF);
    expectChargedAndRefunded();
  });

  it("a network failure is refunded", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    const res = await mint(request());
    expect(res.status).toBeGreaterThanOrEqual(500);
    expectChargedAndRefunded();
  });
});

describe("GET /api/live/recognize: directReader", () => {
  it("says mathpix-session only with the flag on", async () => {
    const on = CapabilitiesResponseSchema.parse(await (await capabilities(request(fake.GOOD_TOKEN, "GET", "/api/live/recognize"))).json());
    expect(on.directReader).toBe("mathpix-session");
    delete process.env.LIVE_DIRECT_READER;
    resetServerEnvCache();
    const off = CapabilitiesResponseSchema.parse(await (await capabilities(request(fake.GOOD_TOKEN, "GET", "/api/live/recognize"))).json());
    expect(off.directReader).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("LIVE_DIRECT_READER=admins: only accounts in public.admins", () => {
  beforeEach(() => {
    process.env.LIVE_DIRECT_READER = "admins";
    resetServerEnvCache();
  });

  it("a kid or parent account gets 503 direct_reader_off, nothing charged, no directReader in capabilities", async () => {
    for (const admin of [false, null]) {
      fake.admin = admin;
      const res = await mint(request());
      expect(res.status).toBe(503);
      expect(((await res.json()) as { error: string }).error).toBe(DIRECT_READER_OFF);
      const caps = CapabilitiesResponseSchema.parse(await (await capabilities(request(fake.GOOD_TOKEN, "GET", "/api/live/recognize"))).json());
      expect(caps.directReader).toBeUndefined();
    }
    expect(callsTo("consume_credits")).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("an admin gets the token (charged 5) and directReader in capabilities", async () => {
    fake.admin = true;
    upstream(200, { app_token: "token_abc", strokes_session_id: "session_xyz", app_token_expires_at: Date.now() + 300_000 });
    const res = await mint(request());
    expect(res.status).toBe(200);
    expect(callsTo("consume_credits").length).toBe(1);
    const caps = CapabilitiesResponseSchema.parse(await (await capabilities(request(fake.GOOD_TOKEN, "GET", "/api/live/recognize"))).json());
    expect(caps.directReader).toBe("mathpix-session");
  });
});
