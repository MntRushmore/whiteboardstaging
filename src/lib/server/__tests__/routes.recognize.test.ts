/**
 * POST /api/live/recognize when the recognizer reads nothing — the path behind the board's "The
 * tutor service had a hiccup" that left no server row (production, 2026-10-01..07: 12 of them, 4
 * kids, mostly iPads). With fakes for supabase-js, Mathpix, the vision model and the app events:
 *
 *  - Mathpix answering that it could not read the ink is `unreadable` on the answer and an `info`
 *    event, never a `recognizer_failed` warn; a Mathpix timeout is `transient` and a warn;
 *  - that answer is a 503, never a 502 or 504: Cloudflare, in front of the site, replaces those with
 *    its own page, and the hints and the request id never reached the board (production, 2026-10-12);
 *  - the crop retry (`cropOnly`) goes straight to vision: Mathpix is not asked about the same
 *    strokes twice;
 *  - a vision read slower than the client's 6 s is the server's 504 (an event), not a client that
 *    silently went away;
 *  - the second opinion (RECOGNIZE_SECOND_OPINION, off by default): v3/text on the crop beside the
 *    strokes read, `second` + `agree` on the answer, and never the line's reading.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  GOOD_TOKEN: "aaaa.bbbb.cccc",
  USER_ID: "11111111-2222-4333-8444-555555555555",
  mathpix: null as unknown,
  mathpixText: null as unknown,
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: {
      getUser: async (token: string) =>
        token === fake.GOOD_TOKEN ? { data: { user: { id: fake.USER_ID, email: "qa@example.com" } }, error: null } : { data: { user: null }, error: { message: "invalid token" } },
    },
    rpc: async () => ({ data: null, error: { message: "no database in this test" } }),
  }),
}));
vi.mock("@/lib/server/events", () => ({ recordEvent: vi.fn(), recordEventNow: vi.fn(async () => undefined) }));
vi.mock("@/lib/server/openrouter", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/server/openrouter")>();
  return { ...actual, chatJson: vi.fn() };
});
vi.mock("@/lib/server/mathpix", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/server/mathpix")>();
  return { ...actual, isMathpixConfigured: () => true, recognizeStrokes: vi.fn(async () => fake.mathpix), recognizeImage: vi.fn(async () => fake.mathpixText) };
});

import { resetServerEnvCache } from "@/lib/env";
import { logger } from "@/lib/logger";
import { recordEvent } from "@/lib/server/events";
import { recognizeImage, recognizeStrokes } from "@/lib/server/mathpix";
import { chatJson } from "@/lib/server/openrouter";
import { resetRateLimits } from "@/lib/server/rate-limit";
import { GET as capabilities, POST as recognize } from "@/app/api/live/recognize/route";
import { CapabilitiesResponseSchema } from "@/lib/live/contracts";

const ENV_VARS = ["RECOGNIZE_CROP_READER", "RECOGNIZE_SECOND_OPINION", "LIVE_ONDEVICE_READER", "BILLING_ENFORCE", "RATE_LIMIT_BACKEND", "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "OPENROUTER_API_KEY", "SUPABASE_SERVICE_ROLE_KEY"] as const;
const saved: Record<string, string | undefined> = {};

const IMAGE = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==";
const BODY = { boardId: "board-1", lineId: "ln_1", strokes: { x: [[1, 2, 3]], y: [[1, 2, 3]] }, bounds: { w: 100, h: 40 } };

function request(body: unknown, signal?: AbortSignal): Request {
  return new Request("http://localhost/api/live/recognize", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${fake.GOOD_TOKEN}` },
    body: JSON.stringify(body),
    signal,
  });
}

const events = () => vi.mocked(recordEvent).mock.calls.map(([e]) => e);

beforeEach(() => {
  for (const name of ENV_VARS) saved[name] = process.env[name];
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:54321";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
  process.env.OPENROUTER_API_KEY = "sk-or-test";
  process.env.BILLING_ENFORCE = "0";
  process.env.RATE_LIMIT_BACKEND = "memory";
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  resetServerEnvCache();
  resetRateLimits();
  vi.mocked(recordEvent).mockReset();
  vi.mocked(recognizeStrokes).mockClear();
  vi.mocked(recognizeImage).mockClear();
  delete process.env.RECOGNIZE_CROP_READER;
  delete process.env.RECOGNIZE_SECOND_OPINION;
  delete process.env.LIVE_ONDEVICE_READER;
  vi.mocked(chatJson).mockReset();
  logger.level = "silent";
});

afterEach(() => {
  vi.useRealTimers();
  for (const name of ENV_VARS) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  resetServerEnvCache();
  logger.level = process.env.LOG_LEVEL || "info";
});

describe("live/recognize: a read that read nothing is an event, and says why", () => {
  it("Mathpix could not read the ink: 503 with `unreadable` (+ needsCrop), an info event `unreadable`", async () => {
    fake.mathpix = { ok: false, reason: "api_error", status: 200, detail: "image_no_content" };
    const res = await recognize(request(BODY));
    // not 502: Cloudflare would put its own page in place of this body
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body).toMatchObject({ error: "recognizer_failed", needsCrop: true, unreadable: true });
    expect(body).not.toHaveProperty("transient");
    const requestId = res.headers.get("X-Request-Id");
    expect(events()).toEqual([
      expect.objectContaining({
        source: "server",
        level: "info",
        kind: "route.live.recognize",
        code: "unreadable",
        route: "/api/live/recognize",
        userId: fake.USER_ID,
        requestId,
        meta: expect.objectContaining({ status: 503, reason: "api_error", detail: "image_no_content", hadCrop: false, needsCrop: true, unreadable: true }),
      }),
    ]);
  });

  it("Mathpix timed out: 503 with `transient`, a warn event `recognizer_failed` (the Mathpix event is its own)", async () => {
    fake.mathpix = { ok: false, reason: "timeout" };
    const res = await recognize(request(BODY));
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: "recognizer_failed", needsCrop: true, transient: true });
    expect(events()).toEqual([expect.objectContaining({ level: "warn", kind: "route.live.recognize", code: "recognizer_failed", meta: expect.objectContaining({ reason: "timeout" }) })]);
  });

  it("a read that worked records nothing", async () => {
    fake.mathpix = { ok: true, latex: "x=4", text: "x=4", confidence: 0.97, raw: {} };
    const res = await recognize(request(BODY));
    expect(res.status).toBe(200);
    expect(events()).toEqual([]);
  });
});

describe("live/recognize: a read the client gave up on", () => {
  it("abandoned near the client's 6 s timeout: an info event `client_timeout` (the client's report has no request id to join)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const client = new AbortController();
    vi.mocked(recognizeStrokes).mockImplementationOnce(async () => {
      // Mathpix was slow: 5 s in, the client's timer fires and it aborts
      vi.setSystemTime(Date.now() + 5_000);
      client.abort();
      return { ok: false, reason: "aborted" };
    });
    await recognize(request(BODY, client.signal));
    expect(events()).toEqual([expect.objectContaining({ level: "info", kind: "route.live.recognize", code: "client_timeout", meta: expect.objectContaining({ stage: "mathpix", ms: expect.any(Number) }) })]);
  });

  it("abandoned at once (newer ink on the line superseded it): nothing", async () => {
    const client = new AbortController();
    vi.mocked(recognizeStrokes).mockImplementationOnce(async () => {
      client.abort();
      return { ok: false, reason: "aborted" };
    });
    await recognize(request(BODY, client.signal));
    expect(events()).toEqual([]);
  });
});

describe("live/recognize: the crop retry", () => {
  it("`cropOnly` with a crop goes straight to vision: Mathpix is not asked about the same strokes again", async () => {
    fake.mathpix = { ok: false, reason: "api_error" };
    vi.mocked(chatJson).mockResolvedValue({ latex: "x=4", text: "x=4", confidence: 0.4, isMath: true } as never);
    const res = await recognize(request({ ...BODY, crop: IMAGE, cropOnly: true }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ latex: "x=4", provider: "vision", confidence: 0.4 });
    expect(recognizeStrokes).not.toHaveBeenCalled();
    expect(chatJson).toHaveBeenCalledTimes(1);
  });

  it("a crop without `cropOnly` (the vision recognizer's first read) still tries Mathpix first", async () => {
    fake.mathpix = { ok: true, latex: "x=4", text: "x=4", confidence: 0.97, raw: {} };
    const res = await recognize(request({ ...BODY, crop: IMAGE }));
    expect(res.status).toBe(200);
    expect(recognizeStrokes).toHaveBeenCalledTimes(1);
    expect(chatJson).not.toHaveBeenCalled();
  });

  it("a vision read slower than the client waits is the server's own 504, recorded as a timeout", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    // AbortSignal.timeout is not faked: stand in a controllable one
    const timeouts: Array<{ ms: number; ctrl: AbortController }> = [];
    const spy = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
      const ctrl = new AbortController();
      timeouts.push({ ms, ctrl });
      return ctrl.signal;
    });
    vi.mocked(chatJson).mockImplementation(
      ({ signal }) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(Object.assign(new Error("This operation was aborted"), { name: "AbortError" })));
        }),
    );
    const pending = recognize(request({ ...BODY, crop: IMAGE, cropOnly: true }));
    await vi.waitFor(() => expect(timeouts).toHaveLength(1));
    // 5 s from the start of the request: a second before the client's 6 s
    expect(timeouts[0].ms).toBeGreaterThan(4_000);
    expect(timeouts[0].ms).toBeLessThanOrEqual(5_000);
    timeouts[0].ctrl.abort(new DOMException("timed out", "TimeoutError"));
    const res = await pending;
    spy.mockRestore();
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ error: "upstream_error" });
    // the crop retry's own row says it was one: the board's report of it may have no request id to join
    expect(events()).toEqual([
      expect.objectContaining({ level: "error", kind: "route.live.recognize", code: "timeout", meta: expect.objectContaining({ upstreamStatus: 504, hadCrop: true, cropOnly: true }) }),
    ]);
  });
});

describe("live/recognize: RECOGNIZE_CROP_READER=mathpix-text (the v3/text prototype, off by default)", () => {
  const TEXT_READ = { ok: true, latex: "3 \\longdiv { 1 2 6 }", text: "3 \\longdiv { 1 2 6 }", confidence: 0.999, confidences: {}, raw: { version: "SuperNet-201p1" } };

  it("unset: the crop goes to the vision model, as before, and v3/text is never asked", async () => {
    fake.mathpix = { ok: false, reason: "api_error" };
    fake.mathpixText = TEXT_READ;
    vi.mocked(chatJson).mockResolvedValue({ latex: "x=4", text: "x=4", confidence: 0.9, isMath: true } as never);
    const res = await recognize(request({ ...BODY, crop: IMAGE, cropOnly: true }));
    expect(await res.json()).toMatchObject({ latex: "x=4", provider: "vision" });
    expect(recognizeImage).not.toHaveBeenCalled();
  });

  it("on: v3/text reads the crop first; its read is a Mathpix read and vision is not asked", async () => {
    process.env.RECOGNIZE_CROP_READER = "mathpix-text";
    fake.mathpixText = TEXT_READ;
    const res = await recognize(request({ ...BODY, crop: IMAGE, cropOnly: true }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ latex: TEXT_READ.latex, provider: "mathpix", confidence: 0.999 });
    expect(recognizeStrokes).not.toHaveBeenCalled();
    expect(recognizeImage).toHaveBeenCalledTimes(1);
    expect(vi.mocked(recognizeImage).mock.calls[0][0]).toBe(IMAGE);
    // inside the client's 6 s with the vision model's turn kept: at most 2 s
    expect(vi.mocked(recognizeImage).mock.calls[0][2]?.timeoutMs).toBeLessThanOrEqual(2_000);
    expect(chatJson).not.toHaveBeenCalled();
  });

  it("on, after strokes Mathpix could not read: v3/text is still asked (Mathpix is up, the ink was the trouble)", async () => {
    process.env.RECOGNIZE_CROP_READER = "mathpix-text";
    fake.mathpix = { ok: false, reason: "api_error", status: 200 };
    fake.mathpixText = TEXT_READ;
    const res = await recognize(request({ ...BODY, crop: IMAGE }));
    expect(await res.json()).toMatchObject({ provider: "mathpix", latex: TEXT_READ.latex });
    expect(recognizeStrokes).toHaveBeenCalledTimes(1);
    expect(recognizeImage).toHaveBeenCalledTimes(1);
  });

  it("on: a v3/text miss (nothing read, or an empty read) goes on to vision — the vision read stays the floor", async () => {
    process.env.RECOGNIZE_CROP_READER = "mathpix-text";
    vi.mocked(chatJson).mockResolvedValue({ latex: "5", text: "5", confidence: 0.9, isMath: true } as never);
    fake.mathpixText = { ok: false, reason: "api_error", status: 200, detail: "image_no_content" };
    let res = await recognize(request({ ...BODY, crop: IMAGE, cropOnly: true }));
    expect(await res.json()).toMatchObject({ latex: "5", provider: "vision" });
    fake.mathpixText = { ...TEXT_READ, latex: "", text: "" };
    res = await recognize(request({ ...BODY, crop: IMAGE, cropOnly: true }));
    expect(await res.json()).toMatchObject({ latex: "5", provider: "vision" });
    expect(recognizeImage).toHaveBeenCalledTimes(2);
    expect(chatJson).toHaveBeenCalledTimes(2);
  });

  it("on, but Mathpix itself is in trouble (credentials, 5xx, timeout, network): straight to vision, the other vendor", async () => {
    process.env.RECOGNIZE_CROP_READER = "mathpix-text";
    fake.mathpixText = TEXT_READ;
    vi.mocked(chatJson).mockResolvedValue({ latex: "x=4", text: "x=4", confidence: 0.9, isMath: true } as never);
    for (const failure of [{ reason: "auth", status: 401 }, { reason: "http", status: 500 }, { reason: "timeout" }, { reason: "network" }]) {
      fake.mathpix = { ok: false, ...failure };
      const res = await recognize(request({ ...BODY, crop: IMAGE }));
      expect(await res.json(), failure.reason).toMatchObject({ provider: "vision" });
    }
    expect(recognizeImage).not.toHaveBeenCalled();
  });

  it("any other value is today's vision reader", async () => {
    process.env.RECOGNIZE_CROP_READER = "mathpix";
    fake.mathpixText = TEXT_READ;
    vi.mocked(chatJson).mockResolvedValue({ latex: "x=4", text: "x=4", confidence: 0.9, isMath: true } as never);
    const res = await recognize(request({ ...BODY, crop: IMAGE, cropOnly: true }));
    expect(await res.json()).toMatchObject({ provider: "vision" });
    expect(recognizeImage).not.toHaveBeenCalled();
  });
});

describe("live/recognize: the second opinion", () => {
  const text = (latex: string, confidence = 0.98) => ({ ok: true, latex, text: latex, confidence, confidences: {}, raw: {} });
  const strokes = (latex: string, confidence = 0.995) => ({ ok: true, latex, text: latex, confidence, raw: {} });
  const ASK = { ...BODY, crop: IMAGE, secondOpinion: true };

  it("off by default: the board's ask changes nothing, and v3/text is not called", async () => {
    fake.mathpix = strokes("3 x=15");
    fake.mathpixText = text("3x = 15");
    const res = await recognize(request(ASK));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ latex: "3 x=15", provider: "mathpix" });
    expect(body).not.toHaveProperty("second");
    expect(body).not.toHaveProperty("agree");
    expect(recognizeImage).not.toHaveBeenCalled();
  });

  it("on, and the two readers spell the same maths: `agree`, and the line keeps the strokes read", async () => {
    process.env.RECOGNIZE_SECOND_OPINION = "mathpix-text";
    resetServerEnvCache();
    fake.mathpix = strokes("3 x=15");
    fake.mathpixText = text("3x = 15", 0.97);
    const body = await (await recognize(request(ASK))).json();
    expect(body).toMatchObject({ latex: "3 x=15", confidence: 0.995, second: { latex: "3x = 15", confidence: 0.97 }, agree: true });
    expect(recognizeStrokes).toHaveBeenCalledTimes(1);
    expect(recognizeImage).toHaveBeenCalledTimes(1);
    expect(vi.mocked(recognizeImage).mock.calls[0][0]).toBe(IMAGE);
  });

  it("on, and they disagree (the eval's 0 for a): `agree: false`, and the strokes read is never swapped", async () => {
    process.env.RECOGNIZE_SECOND_OPINION = "mathpix-text";
    resetServerEnvCache();
    fake.mathpix = strokes("0=5");
    fake.mathpixText = text("a=5");
    const body = await (await recognize(request(ASK))).json();
    expect(body).toMatchObject({ latex: "0=5", text: "0=5", second: { latex: "a=5" }, agree: false });
  });

  it("on, but not asked, no crop, or the crop retry: no second read", async () => {
    process.env.RECOGNIZE_SECOND_OPINION = "mathpix-text";
    resetServerEnvCache();
    fake.mathpix = strokes("x=4");
    fake.mathpixText = text("x=4");
    for (const body of [{ ...BODY, crop: IMAGE }, { ...BODY, secondOpinion: true }]) {
      const answer = await (await recognize(request(body))).json();
      expect(answer).not.toHaveProperty("second");
    }
    vi.mocked(chatJson).mockResolvedValue({ latex: "x=4", text: "x=4", confidence: 0.6, isMath: true } as never);
    await recognize(request({ ...ASK, cropOnly: true }));
    expect(recognizeImage).not.toHaveBeenCalled();
  });

  it("a second read that failed or read nothing: the strokes read alone, as before", async () => {
    process.env.RECOGNIZE_SECOND_OPINION = "mathpix-text";
    resetServerEnvCache();
    fake.mathpix = strokes("x=4");
    for (const outcome of [{ ok: false, reason: "timeout" }, text("")]) {
      fake.mathpixText = outcome;
      const res = await recognize(request(ASK));
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toMatchObject({ latex: "x=4" });
      expect(body).not.toHaveProperty("second");
      expect(body).not.toHaveProperty("agree");
    }
  });

  it("with the v3/text crop reader too and the strokes read empty: one v3/text call serves both", async () => {
    process.env.RECOGNIZE_SECOND_OPINION = "mathpix-text";
    process.env.RECOGNIZE_CROP_READER = "mathpix-text";
    resetServerEnvCache();
    fake.mathpix = { ok: false, reason: "api_error", status: 200, detail: "image_no_content" };
    fake.mathpixText = text("x=4", 0.9);
    const body = await (await recognize(request(ASK))).json();
    expect(body).toMatchObject({ latex: "x=4", provider: "mathpix", confidence: 0.9 });
    // the crop reader's read is the line's reading here: nothing to compare it with
    expect(body).not.toHaveProperty("agree");
    expect(recognizeImage).toHaveBeenCalledTimes(1);
    expect(chatJson).not.toHaveBeenCalled();
  });
});

describe("live/recognize GET: the on-device reader's switch (LIVE_ONDEVICE_READER)", () => {
  const get = () =>
    capabilities(new Request("http://localhost/api/live/recognize", { headers: { Authorization: `Bearer ${fake.GOOD_TOKEN}` } }));

  it("unset: off, and the answer still parses as an older app reads it", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.onDevice).toEqual({ reader: "myscript", mode: "off" });
    expect(CapabilitiesResponseSchema.parse(body).onDevice?.mode).toBe("off");
    // an app before the field: the same keys it always read, untouched
    expect(body).toMatchObject({ recognizer: "mathpix", liveEnabled: true });
  });

  it.each([
    ["shadow", "shadow"],
    ["first", "first"],
    ["myscript:first", "first"],
    [" FIRST ", "first"],
    ["MyScript:Shadow", "shadow"],
    ["off", "off"],
    ["on", "off"],
    ["myscript", "off"],
    ["", "off"],
  ])("%j → %s", async (value, mode) => {
    process.env.LIVE_ONDEVICE_READER = value;
    resetServerEnvCache();
    const body = await (await get()).json();
    expect(body.onDevice).toEqual({ reader: "myscript", mode });
  });

  it("is free and needs a sign-in, as before (no Mathpix, no model)", async () => {
    process.env.LIVE_ONDEVICE_READER = "first";
    resetServerEnvCache();
    const res = await capabilities(new Request("http://localhost/api/live/recognize"));
    expect(res.status).toBe(401);
    await get();
    expect(recognizeStrokes).not.toHaveBeenCalled();
    expect(chatJson).not.toHaveBeenCalled();
  });

  it("the schema keeps the field optional and closed", () => {
    expect(CapabilitiesResponseSchema.safeParse({ recognizer: "mathpix", liveEnabled: true, models: { check: "a", solve: "b", vision: "c" } }).success).toBe(true);
    expect(
      CapabilitiesResponseSchema.safeParse({ recognizer: "mathpix", liveEnabled: true, models: { check: "a", solve: "b", vision: "c" }, onDevice: { reader: "other", mode: "first" } }).success,
    ).toBe(false);
    expect(
      CapabilitiesResponseSchema.safeParse({ recognizer: "mathpix", liveEnabled: true, models: { check: "a", solve: "b", vision: "c" }, onDevice: { reader: "myscript", mode: "always" } }).success,
    ).toBe(false);
  });
});
