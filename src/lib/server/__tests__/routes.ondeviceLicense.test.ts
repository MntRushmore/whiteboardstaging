/**
 * GET /api/live/ondevice-license (docs/ONDEVICE-READER.md): the iPad's on-device reader licence,
 * delivered at run time so the reader is switched on with no app update. With fakes for supabase-js,
 * the admin lookup and the app events:
 *
 *  - signed out: 401; switch off and not an admin: 404 (the route is not there for them);
 *  - switch off and an admin: the licence (their Account override); switch on: everyone signed in;
 *  - `?have=` the version kept: `unchanged`, no bytes; a malformed one: 400;
 *  - no MYSCRIPT_CERTIFICATE_B64 (or not base64): 503; rate limited like the others.
 *
 * And the reads the iPad reports on its next check (`CheckRequest.reads`): validated, logged, an event.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  USER_TOKEN: "aaaa.bbbb.cccc",
  ADMIN_TOKEN: "dddd.eeee.ffff",
  USER_ID: "11111111-2222-4333-8444-555555555555",
  ADMIN_ID: "66666666-7777-4888-8999-000000000000",
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: {
      getUser: async (token: string) =>
        token === fake.USER_TOKEN
          ? { data: { user: { id: fake.USER_ID, email: "kid@example.com" } }, error: null }
          : token === fake.ADMIN_TOKEN
            ? { data: { user: { id: fake.ADMIN_ID, email: "admin@example.com" } }, error: null }
            : { data: { user: null }, error: { message: "invalid token" } },
    },
    rpc: async () => ({ data: null, error: { message: "no database in this test" } }),
  }),
}));
vi.mock("@/lib/server/events", () => ({ recordEvent: vi.fn(), recordEventNow: vi.fn(async () => undefined) }));
vi.mock("@/lib/server/admin", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/server/admin")>();
  return { ...actual, adminStatus: vi.fn(async (id: string) => id === fake.ADMIN_ID) };
});

import { createHash } from "node:crypto";
import { resetServerEnvCache } from "@/lib/env";
import { logger } from "@/lib/logger";
import { recordEvent } from "@/lib/server/events";
import { resetRateLimits } from "@/lib/server/rate-limit";
import { logOnDeviceReads } from "@/lib/server/ondevice";
import { GET } from "@/app/api/live/ondevice-license/route";
import { CheckRequestSchema, OnDeviceLicenseResponseSchema } from "@/lib/live/contracts";

const ENV_VARS = ["LIVE_ONDEVICE_READER", "MYSCRIPT_CERTIFICATE_B64", "RATE_LIMIT_BACKEND", "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "OPENROUTER_API_KEY", "SUPABASE_SERVICE_ROLE_KEY"] as const;
const saved: Record<string, string | undefined> = {};

// a made-up certificate: any bytes do
const CERT = Buffer.from(Array.from({ length: 300 }, (_, i) => (i * 37 + 11) % 256));
const VERSION = createHash("sha256").update(CERT).digest("hex").slice(0, 16);

function get(token: string | null, query = ""): Promise<Response> {
  return GET(new Request(`http://localhost/api/live/ondevice-license${query}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} }));
}

function setEnv(mode: string | undefined, cert: string | null = CERT.toString("base64")) {
  if (mode === undefined) delete process.env.LIVE_ONDEVICE_READER;
  else process.env.LIVE_ONDEVICE_READER = mode;
  if (cert === null) delete process.env.MYSCRIPT_CERTIFICATE_B64;
  else process.env.MYSCRIPT_CERTIFICATE_B64 = cert;
  resetServerEnvCache();
}

beforeEach(() => {
  for (const name of ENV_VARS) saved[name] = process.env[name];
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:54321";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
  process.env.OPENROUTER_API_KEY = "sk-or-test"; // the server env needs one; nothing here calls a model
  process.env.RATE_LIMIT_BACKEND = "memory";
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  setEnv(undefined);
  resetRateLimits();
  vi.mocked(recordEvent).mockReset();
  logger.level = "silent";
});

afterEach(() => {
  for (const name of ENV_VARS) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  resetServerEnvCache();
  logger.level = process.env.LOG_LEVEL || "info";
});

describe("live/ondevice-license", () => {
  it("signed out: 401", async () => {
    setEnv("first");
    expect((await get(null)).status).toBe(401);
  });

  it("switch off (unset or off): 404 for a user, the licence for an admin", async () => {
    for (const mode of [undefined, "off", "sometimes"]) {
      setEnv(mode);
      const res = await get(fake.USER_TOKEN);
      expect(res.status).toBe(404);
      expect(await res.json()).not.toHaveProperty("certificate");
      const admin = await get(fake.ADMIN_TOKEN);
      expect(admin.status).toBe(200);
      const body = OnDeviceLicenseResponseSchema.parse(await admin.json());
      expect(body).toMatchObject({ reader: "myscript", mode: "off", version: VERSION });
      expect(Buffer.from(body.certificate ?? "", "base64").equals(CERT)).toBe(true);
    }
  });

  it.each(["shadow", "first", "myscript:first"])("switch %s: every signed-in user gets the licence, never cached", async (mode) => {
    setEnv(mode);
    const res = await get(fake.USER_TOKEN);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("X-Request-Id")).toBeTruthy();
    const body = OnDeviceLicenseResponseSchema.parse(await res.json());
    expect(body.mode).toBe(mode.replace("myscript:", ""));
    expect(Buffer.from(body.certificate ?? "", "base64").equals(CERT)).toBe(true);
  });

  it("?have= the version kept: unchanged, no bytes; another version: the new licence; malformed: 400", async () => {
    setEnv("first");
    const same = await (await get(fake.USER_TOKEN, `?have=${VERSION}`)).json();
    expect(same).toEqual({ reader: "myscript", mode: "first", version: VERSION, unchanged: true });
    const other = await (await get(fake.USER_TOKEN, "?have=0123456789abcdef")).json();
    expect(other.certificate).toBe(CERT.toString("base64"));
    expect((await get(fake.USER_TOKEN, "?have=nope")).status).toBe(400);
  });

  it("no certificate on the server, or not base64: 503", async () => {
    setEnv("first", null);
    expect((await get(fake.USER_TOKEN)).status).toBe(503);
    setEnv("first", "not base64 at all!");
    expect((await get(fake.USER_TOKEN)).status).toBe(503);
  });

  it("is rate limited", async () => {
    setEnv("first");
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) codes.push((await get(fake.USER_TOKEN)).status);
    expect(codes.slice(0, 10).every((c) => c === 200)).toBe(true);
    expect(codes.at(-1)).toBe(429);
  });
});

describe("live/check: the iPad's on-device reads ride on its next check", () => {
  const CHECK = { boardId: "b", mode: "feedback", region: { x: 0, y: 0, w: 1, h: 1 }, lines: [{ id: "l1", latex: "x=4", bbox: [0, 0, 1, 1], local: { kind: "equation", verdict: "unknown" } }] };

  it("validated: optional, closed to other readers, at most 60", () => {
    expect(CheckRequestSchema.safeParse(CHECK).success).toBe(true);
    const read = { lineId: "l1", reader: "myscript", ms: 42, sure: true };
    expect(CheckRequestSchema.safeParse({ ...CHECK, reads: [read, { ...read, sure: false, agreed: false }] }).success).toBe(true);
    expect(CheckRequestSchema.safeParse({ ...CHECK, reads: [{ ...read, reader: "other" }] }).success).toBe(false);
    expect(CheckRequestSchema.safeParse({ ...CHECK, reads: Array.from({ length: 61 }, () => read) }).success).toBe(false);
  });

  it("logged with their counts, and one info event", () => {
    const info = vi.fn();
    logOnDeviceReads({ info }, [
      { lineId: "l1", reader: "myscript", ms: 40, sure: true },
      { lineId: "l2", reader: "myscript", ms: 90, sure: false, agreed: true },
      { lineId: "l3", reader: "myscript", ms: 60, sure: false, agreed: false },
    ]);
    expect(info).toHaveBeenCalledWith(expect.objectContaining({ count: 3, sure: 1, agreed: 1, disagreed: 1, medianMs: 60 }), "on-device reads");
    expect(vi.mocked(recordEvent).mock.calls.map(([e]) => e)).toEqual([
      expect.objectContaining({ level: "info", code: "ondevice_reads", meta: expect.objectContaining({ count: 3, sure: 1, agreed: 1, disagreed: 1, medianMs: 60 }) }),
    ]);
  });
});
