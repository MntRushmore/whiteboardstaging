/**
 * Static enforcement of the route-handler invariants documented in
 * docs/ARCHITECTURE.md ("Routes" table). No network, no Next runtime: the test
 * reads every src/app/api/**\/route.ts from disk and greps for the shared helpers.
 *
 * Invariants
 *   1. Every handler verifies the JWT (requireUser, or livePreamble which wraps it)
 *      unless the file is in PUBLIC_ROUTES.
 *   2. Every handler is rate limited (checkRateLimit / livePreamble); public routes too.
 *   3. Every POST handler validates its JSON body with zod (parseJsonBody / safeParse /
 *      livePreamble) unless the file is in NO_BODY_ROUTES.
 *   4. Every non-public handler mints a request id (crypto.randomUUID or livePreamble)
 *      for log correlation; /api/live/* additionally returns it as X-Request-Id.
 *   5. No route reads process.env directly: keys come from getServerEnv()/aiConfig.
 *   6. The static registry in scripts/lib/routes.mjs matches the filesystem exactly.
 *   7. A route file exports only HTTP handlers and route segment config (next dev type-checks
 *      a compiled route's exports under .next/dev/types, so anything else breaks `tsc`).
 *   8. A route in STATIC_ROUTES (built once, served from the CDN) skips 2 and 4 only because it
 *      really is static: `dynamic = "force-static"`, GET only, and a handler that takes no request.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GcEnv } from "@/lib/server/storageGc";

// The GC route reads its env and runner from src/lib/server/storageGc; the 401 check swaps them.
const gc = vi.hoisted(() => ({ env: null as GcEnv | null, run: null as null | (() => Promise<never>) }));
vi.mock("@/lib/server/storageGc", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/server/storageGc")>();
  return {
    ...real,
    getGcEnv: () => gc.env ?? real.getGcEnv(),
    runStorageGc: (opts: Parameters<typeof real.runStorageGc>[0]) => (gc.run ? gc.run() : real.runStorageGc(opts)),
  };
});

import { GET as gcGet } from "@/app/api/admin/gc/route";
import { GET as configStatusGet } from "@/app/api/config/status/route";
import { resetRateLimits } from "@/lib/server/rate-limit";
import {
  API_ROUTES,
  NO_BODY_ROUTES,
  PUBLIC_ROUTES,
  PUBLIC_ROUTE_REASONS,
  STATIC_ROUTES,
  protectedRoutes,
  routeFileToPath,
  routeProbes,
} from "../../scripts/lib/routes.mjs";

const REPO_ROOT = join(__dirname, "..", "..");
const API_DIR = join(REPO_ROOT, "src", "app", "api");

const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;

/** Recursively collect repo-relative paths of every route.ts under src/app/api. */
export function discoverRouteFiles(dir = API_DIR): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...discoverRouteFiles(full));
    else if (entry === "route.ts") out.push(relative(REPO_ROOT, full).split(sep).join("/"));
  }
  return out.sort();
}

/** Exported HTTP handlers in a route source (`export async function GET` / `export const GET =`). */
export function exportedHandlers(source: string): string[] {
  const found = new Set<string>();
  for (const method of HTTP_METHODS) {
    const fn = new RegExp(`export\\s+(?:async\\s+)?function\\s+${method}\\b`);
    const constant = new RegExp(`export\\s+const\\s+${method}\\s*[=:]`);
    if (fn.test(source) || constant.test(source)) found.add(method);
  }
  return [...found].sort();
}

function read(file: string): string {
  return readFileSync(join(REPO_ROOT, file), "utf8");
}

const routeFiles = discoverRouteFiles();
const sources = new Map(routeFiles.map((f) => [f, read(f)]));

const usesLivePreamble = (src: string) => /\blivePreamble\s*\(/.test(src);
const usesRequireUser = (src: string) => /\brequireUser\s*\(/.test(src);
const usesRateLimit = (src: string) => /\bcheckRateLimit\s*\(/.test(src) || /\brateLimitedResponse\s*\(/.test(src);
const usesBodyValidation = (src: string) => /\bparseJsonBody\s*\(/.test(src) || /\.safeParse\s*\(/.test(src);
const mintsRequestId = (src: string) => /crypto\.randomUUID\s*\(\)/.test(src);
const setsRequestIdHeader = (src: string) => /\bwithRequestId\s*\(/.test(src) || /["']X-Request-Id["']/i.test(src);

describe("route discovery", () => {
  it("finds the API routes", () => {
    expect(routeFiles.length).toBeGreaterThan(0);
    expect(routeFiles).toContain("src/app/api/credits/route.ts");
  });

  it("every route file exports at least one HTTP handler", () => {
    for (const [file, src] of sources) {
      expect(exportedHandlers(src), file).not.toEqual([]);
    }
  });

  it("route files export only handlers and segment config (helpers live in src/lib)", () => {
    // `next dev` writes a type check of every compiled route's exports under .next/dev/types;
    // any other export (a helper, a constant, a test seam) then fails `tsc`.
    const allowed = new Set<string>([...HTTP_METHODS, "runtime", "dynamic", "dynamicParams", "revalidate", "fetchCache", "preferredRegion", "maxDuration", "generateStaticParams"]);
    for (const [file, src] of sources) {
      const values = [...src.matchAll(/^export\s+(?:async\s+)?(?:function\*?|const|let|var|class)\s+(\w+)/gm)].map((m) => m[1]);
      const lists = [...src.matchAll(/^export\s*\{([^}]*)\}/gm)].flatMap((m) => m[1].split(",").map((s) => s.trim().split(/\s+as\s+/).pop()!).filter(Boolean));
      const extra = [...values, ...lists].filter((name) => !allowed.has(name));
      expect(extra, file).toEqual([]);
    }
  });

  it("exportedHandlers recognises both export styles", () => {
    expect(exportedHandlers("export async function GET(req: Request) {}")).toEqual(["GET"]);
    expect(exportedHandlers("export const POST = handler;\nexport function DELETE() {}")).toEqual(["DELETE", "POST"]);
    expect(exportedHandlers("function GET() {}")).toEqual([]);
  });
});

describe("allow-lists", () => {
  it("PUBLIC_ROUTES is exactly config/status, the billing webhooks (Stripe's, Apple's), the crons, the bug agent's four routes, client errors, health, the unsubscribe link, the try board, the start step and its static ink", () => {
    // config/status: reports which provider keys exist as booleans (never values,
    // prefixes or lengths) so the setup screen can render before sign-in.
    // billing/webhook: the provider has no user JWT; the Stripe-Signature HMAC is the auth.
    // billing/apple/notifications: Apple has no user JWT; the payload's JWS, chained to Apple's root
    // and checked by Apple's library, is the auth (behaviour: src/lib/server/apple/__tests__).
    // admin/gc, cron/trial-reminders: Vercel cron has no user JWT; the shared CRON_SECRET bearer
    // token is the auth.
    // agent/bugs/*: the hourly bug-triage agent has no user JWT; the BUG_AGENT_TOKEN bearer (agentGate)
    // is the auth, after a per-IP rate limit.
    // admin/health: pg_cron has no user JWT either (CRON_SECRET); otherwise requireAdmin
    // (behaviour: src/lib/server/__tests__/routes.adminHealth.test.ts).
    // client-errors: browser crash reports, signed out too; it only writes a log line.
    // health: an uptime monitor has no user; it answers { ok, db, release } only.
    // try/check, try/help: "Try it free" is for visitors with no account; our own page only, capped
    // and limited per visitor (and the check's reads per day), nothing stored.
    // start/step: /start's steps come before the account; it only records an anonymous count.
    // start/ink: static JSON built at build time (STATIC_ROUTES); public example problems only.
    // app/attest/*: App Attest for the iPad app before its account; Apple's chain is the proof.
    // sat/anon: SAT mode's account-free session; the app's App Attest assertion is the auth (no web path).
    expect([...PUBLIC_ROUTES].sort()).toEqual([
      "src/app/api/admin/gc/route.ts",
      "src/app/api/admin/health/route.ts",
      "src/app/api/agent/bugs/[id]/reply/route.ts",
      "src/app/api/agent/bugs/[id]/route.ts",
      "src/app/api/agent/bugs/[id]/screenshot/route.ts",
      "src/app/api/agent/bugs/route.ts",
      "src/app/api/app/attest/challenge/route.ts",
      "src/app/api/app/attest/register/route.ts",
      "src/app/api/billing/apple/notifications/route.ts",
      "src/app/api/billing/webhook/route.ts",
      "src/app/api/client-errors/route.ts",
      "src/app/api/config/status/route.ts",
      "src/app/api/cron/trial-reminders/route.ts",
      "src/app/api/health/route.ts",
      "src/app/api/report/unsubscribe/route.ts",
      "src/app/api/sat/anon/route.ts",
      "src/app/api/start/ink/route.ts",
      "src/app/api/start/step/route.ts",
      "src/app/api/try/check/route.ts",
      "src/app/api/try/help/route.ts",
    ]);
  });

  it("the try routes refuse what is not from our page, cap the body and look the problem up by id", () => {
    // The real invariants behind their PUBLIC_ROUTES entries (behaviour: src/app/api/try/__tests__).
    for (const file of ["src/app/api/try/check/route.ts", "src/app/api/try/help/route.ts"]) {
      const src = sources.get(file) ?? "";
      expect(/\btryEnabled\s*\(/.test(src), file).toBe(true);
      expect(/\bisSameOrigin\s*\(/.test(src), file).toBe(true);
      expect(/\breadCapped\s*\(/.test(src), file).toBe(true);
      expect(/req\.json\s*\(/.test(src), `${file}: read through the size cap, never req.json()`).toBe(false);
      expect(/\btryProblem\s*\(/.test(src), file).toBe(true);
      expect(src.indexOf("isSameOrigin("), file).toBeLessThan(src.indexOf("readCapped("));
    }
    // the check makes the only read, and only after both limits
    const check = sources.get("src/app/api/try/check/route.ts") ?? "";
    expect(check.indexOf("spendTryRead(")).toBeGreaterThan(check.indexOf("checkRateLimit("));
    expect(check.indexOf("recognizeStrokes(")).toBeGreaterThan(check.indexOf("spendTryRead("));
    expect(/recognizeStrokes|chatJson|openrouter/i.test(sources.get("src/app/api/try/help/route.ts") ?? ""), "help makes no read and calls no model").toBe(false);
  });

  it("the start step only counts: same-origin first, body capped, zod-validated, no session read", () => {
    // The real invariants behind its PUBLIC_ROUTES entry (behaviour: src/lib/server/start/__tests__/step.test.ts).
    const src = sources.get("src/app/api/start/step/route.ts") ?? "";
    expect(/\bisSameOrigin\s*\(/.test(src)).toBe(true);
    expect(src.indexOf("isSameOrigin(")).toBeLessThan(src.indexOf("readCapped("));
    expect(/\bSTART_STEP_MAX_BYTES\b/.test(src)).toBe(true);
    expect(/\.safeParse\s*\(/.test(src)).toBe(true);
    expect(/req\.json\s*\(/.test(src), "read through the size cap, never req.json()").toBe(false);
    expect(/identifyUser|getUser|Authorization/i.test(src), "no session: the journey is anonymous").toBe(false);
  });

  it("the iPad app's path: the headers read before the body, the assertion checked on the capped body, before the schema", () => {
    // The real invariants behind the app path (behaviour: src/lib/server/appAttest/__tests__/routes.app.test.ts).
    // sat/anon is the app path ONLY: no same-origin web path at all
    const anon = sources.get("src/app/api/sat/anon/route.ts") ?? "";
    expect(anon.indexOf("appClaimOf(")).toBeGreaterThan(-1);
    expect(/isSameOrigin/.test(anon), "sat/anon has no web path").toBe(false);
    expect(anon.indexOf("verifyAppClaim(")).toBeGreaterThan(anon.indexOf("readCapped("));
    expect(anon.indexOf("verifyAppClaim(")).toBeLessThan(anon.indexOf(".safeParse("));
    expect(anon.indexOf("signIn(")).toBeGreaterThan(anon.lastIndexOf("checkRateLimit("));
    for (const file of ["src/app/api/try/check/route.ts", "src/app/api/try/help/route.ts", "src/app/api/start/step/route.ts"]) {
      const src = sources.get(file) ?? "";
      expect(src.indexOf("appClaimOf("), file).toBeGreaterThan(-1);
      expect(src.indexOf("appClaimOf("), file).toBeLessThan(src.indexOf("isSameOrigin("));
      expect(src.indexOf("verifyAppClaim("), file).toBeGreaterThan(src.indexOf("readCapped("));
      expect(src.indexOf("verifyAppClaim("), file).toBeLessThan(src.indexOf(".safeParse("));
    }
    // the attest routes: the challenge reads no body; registration is capped, zod-checked, verified
    const challenge = sources.get("src/app/api/app/attest/challenge/route.ts") ?? "";
    expect(/req\.(json|text|formData|arrayBuffer)\s*\(|readCapped\s*\(/.test(challenge)).toBe(false);
    const register = sources.get("src/app/api/app/attest/register/route.ts") ?? "";
    expect(register.indexOf("checkRateLimit(")).toBeLessThan(register.indexOf("readCapped("));
    expect(register.indexOf("readCapped(")).toBeLessThan(register.indexOf(".safeParse("));
    expect(register.indexOf(".safeParse(")).toBeLessThan(register.indexOf("registerKey("));
    expect(/req\.json\s*\(/.test(register)).toBe(false);
  });

  it("client errors only log: body capped, zod-validated, a token only names the user", () => {
    // The real invariants behind its PUBLIC_ROUTES entry (behaviour: routes.clientErrors.test.ts).
    const src = sources.get("src/app/api/client-errors/route.ts") ?? "";
    expect(/\bMAX_REPORT_BYTES\b/.test(src)).toBe(true);
    expect(/\.safeParse\s*\(/.test(src)).toBe(true);
    expect(/\bidentifyUser\s*\(/.test(src)).toBe(true);
    expect(/req\.json\s*\(/.test(src), "read through the size cap, never req.json()").toBe(false);
    expect(/supabase|\.from\s*\(|\.rpc\s*\(/i.test(src), "no database access").toBe(false);
  });

  it("health answers { ok, db, release } and nothing else", () => {
    const src = sources.get("src/app/api/health/route.ts") ?? "";
    const bodies = [...src.matchAll(/Response\.json\(\s*(\{[^}]*\})/g)].map((m) => m[1]);
    expect(bodies.length).toBe(2);
    for (const body of bodies) {
      expect(body.match(/\b(\w+):/g)?.map((k) => k.slice(0, -1)).sort()).toEqual(["db", "ok", "release"]);
    }
  });

  it("every public route documents why it may skip requireUser", () => {
    for (const file of PUBLIC_ROUTES) {
      expect(PUBLIC_ROUTE_REASONS[file], file).toMatch(/\S/);
    }
    expect(PUBLIC_ROUTE_REASONS["src/app/api/billing/webhook/route.ts"]).toBe("signature-verified provider webhook");
    expect(PUBLIC_ROUTE_REASONS["src/app/api/admin/gc/route.ts"]).toBe("Vercel cron; requires Authorization: Bearer CRON_SECRET");
    expect(PUBLIC_ROUTE_REASONS["src/app/api/cron/trial-reminders/route.ts"]).toBe("Vercel cron; requires Authorization: Bearer CRON_SECRET");
  });

  it("the bug agent routes authenticate with agentGate (BUG_AGENT_TOKEN) before touching anything", () => {
    const agentRoutes = routeFiles.filter((f) => f.startsWith("src/app/api/agent/bugs/"));
    expect(agentRoutes.length).toBe(4);
    for (const file of agentRoutes) {
      expect(PUBLIC_ROUTE_REASONS[file], file).toBe("bug agent; requires Authorization: Bearer BUG_AGENT_TOKEN");
      const src = sources.get(file) ?? "";
      const gateAt = src.indexOf("agentGate(req)");
      expect(gateAt, `${file} calls agentGate`).toBeGreaterThan(-1);
      // Nothing that reads the body or the database comes first.
      for (const later of ["parseJsonBody(", "req.json(", "restClient(", "listBugs(", "updateBug(", "replyAsAgent(", "bugScreenshot("]) {
        const at = src.indexOf(later);
        if (at !== -1) expect(at, `${file}: ${later} before agentGate`).toBeGreaterThan(gateAt);
      }
    }
  });

  it("the trial-reminder cron authenticates with CRON_SECRET and answers 401 without it", async () => {
    // Same invariant as the GC cron: the file names the secret, compares it with bearerMatches, and
    // refuses an unauthenticated request before any subscription is read or email sent
    // (behaviour in detail: src/lib/server/__tests__/routes.email.test.ts).
    const src = sources.get("src/app/api/cron/trial-reminders/route.ts") ?? "";
    expect(src).toMatch(/CRON_SECRET/);
    expect(/\bbearerMatches\s*\(/.test(src)).toBe(true);
    expect(/\brunTrialReminders\b/.test(src)).toBe(true);
    const bearerAt = src.indexOf("bearerMatches(");
    expect(bearerAt).toBeGreaterThan(-1);
    expect(src.indexOf("runTrialReminders(")).toBeGreaterThan(bearerAt);
  });

  it("the GC cron route authenticates with CRON_SECRET and answers 401 without it", async () => {
    // The real invariant behind its PUBLIC_ROUTES entry: the file must name the secret it
    // checks (via the env helper; process.env itself is forbidden in route files) and an
    // unauthenticated request must be refused before any storage work happens.
    const src = sources.get("src/app/api/admin/gc/route.ts") ?? "";
    expect(src).toMatch(/CRON_SECRET/);
    expect(/\bbearerMatches\s*\(/.test(src)).toBe(true);
    expect(/\brunStorageGc\b/.test(src)).toBe(true);
    gc.env = { url: "https://proj.supabase.co", serviceKey: "svc", cronSecret: "unit-secret" };
    gc.run = async () => {
      throw new Error("must not run without the secret");
    };
    try {
      const res = await gcGet(new Request("http://localhost/api/admin/gc", { headers: { "x-forwarded-for": "192.0.2.1" } }));
      expect(res.status).toBe(401);
      expect(((await res.json()) as { error: string }).error).toBe("unauthorized");
      const wrong = await gcGet(new Request("http://localhost/api/admin/gc", { headers: { Authorization: "Bearer nope", "x-forwarded-for": "192.0.2.1" } }));
      expect(wrong.status).toBe(401);
    } finally {
      gc.env = null;
      gc.run = null;
    }
  });

  it("the billing webhook verifies the provider signature over the raw body", () => {
    // The real invariant behind its PUBLIC_ROUTES entry: auth is the HMAC, computed over the
    // exact bytes, so the handler must read req.text() (never req.json()) and call
    // verifyStripeSignature before it trusts anything in the payload.
    const src = sources.get("src/app/api/billing/webhook/route.ts") ?? "";
    expect(/\bverifyStripeSignature\s*\(/.test(src)).toBe(true);
    expect(/req\.text\s*\(/.test(src)).toBe(true);
    expect(/req\.json\s*\(/.test(src)).toBe(false);
    expect(NO_BODY_ROUTES).not.toContain("src/app/api/billing/webhook/route.ts");
  });

  it("allow-listed files exist on disk", () => {
    for (const file of [...PUBLIC_ROUTES, ...NO_BODY_ROUTES]) {
      expect(routeFiles, `${file} is allow-listed but missing`).toContain(file);
    }
  });

  it("NO_BODY_ROUTES only contains routes that never call parseJsonBody", () => {
    for (const file of NO_BODY_ROUTES) {
      expect(usesBodyValidation(sources.get(file) ?? ""), `${file} validates a body; drop it from NO_BODY_ROUTES`).toBe(false);
    }
  });
});

describe("auth + rate limiting", () => {
  for (const file of routeFiles) {
    const src = sources.get(file)!;
    const isPublic = PUBLIC_ROUTES.includes(file);

    it(`${file} ${isPublic ? "is public by allow-list" : "calls requireUser (or livePreamble)"}`, () => {
      if (isPublic) {
        expect(usesRequireUser(src) || usesLivePreamble(src), "a public route must not verify a JWT; remove it from PUBLIC_ROUTES instead").toBe(false);
      } else {
        expect(usesRequireUser(src) || usesLivePreamble(src)).toBe(true);
      }
    });

    it(`${file} is rate limited${STATIC_ROUTES.includes(file) ? " (static: built once, nothing to limit)" : ""}`, () => {
      if (STATIC_ROUTES.includes(file)) {
        expect(/export const dynamic = "force-static";/.test(src), "a static route is force-static").toBe(true);
        expect(exportedHandlers(src), "a static route answers GET only").toEqual(["GET"]);
        expect(/export (async )?function GET\(\s*\)/.test(src), "a static route's handler takes no request").toBe(true);
        expect(PUBLIC_ROUTES, "a static route is public").toContain(file);
      } else {
        expect(usesRateLimit(src) || usesLivePreamble(src)).toBe(true);
      }
    });

    it(`${file} never reads process.env directly`, () => {
      // Keys must flow through getServerEnv()/aiConfig so placeholder values are rejected once.
      expect(/process\.env\b/.test(src)).toBe(false);
    });
  }
});

describe("body validation", () => {
  for (const file of routeFiles) {
    const src = sources.get(file)!;
    const handlers = exportedHandlers(src);
    const hasBodyMethod = handlers.some((m) => ["POST", "PUT", "PATCH"].includes(m));
    if (!hasBodyMethod) continue;

    it(`${file} validates its JSON body with zod (or is allow-listed as body-less)`, () => {
      if (NO_BODY_ROUTES.includes(file)) {
        expect(/req\.json\s*\(|req\.text\s*\(|req\.formData\s*\(/.test(src), "a NO_BODY route must not read the body").toBe(false);
      } else {
        expect(usesBodyValidation(src) || usesLivePreamble(src)).toBe(true);
      }
    });
  }
});

describe("request ids", () => {
  for (const file of routeFiles) {
    const src = sources.get(file)!;
    if (PUBLIC_ROUTES.includes(file)) continue;

    it(`${file} mints a requestId for log correlation`, () => {
      expect(mintsRequestId(src) || usesLivePreamble(src)).toBe(true);
    });

    if (file.startsWith("src/app/api/live/")) {
      it(`${file} returns X-Request-Id (live contract)`, () => {
        expect(setsRequestIdHeader(src)).toBe(true);
      });
    }
  }
});

describe("scripts/lib/routes.mjs registry matches the filesystem", () => {
  it("lists exactly the route files on disk", () => {
    expect(API_ROUTES.map((r) => r.file).sort()).toEqual(routeFiles);
  });

  it("paths derive from files", () => {
    for (const route of API_ROUTES) {
      expect(routeFileToPath(route.file), route.file).toBe(route.path);
    }
    expect(() => routeFileToPath("src/lib/env.ts")).toThrow(/not an API route file/);
  });

  it("methods match the exported handlers", () => {
    for (const route of API_ROUTES) {
      expect([...route.methods].sort(), route.file).toEqual(exportedHandlers(sources.get(route.file)!));
    }
  });

  it("auth / body flags agree with the allow-lists", () => {
    for (const route of API_ROUTES) {
      expect(route.auth === "public", route.file).toBe(PUBLIC_ROUTES.includes(route.file));
      expect(route.body === "none", route.file).toBe(NO_BODY_ROUTES.includes(route.file));
    }
  });

  it("every limit names a real LIMITS bucket (or an ip:* bucket for public routes)", () => {
    const rateLimitSrc = readFileSync(join(REPO_ROOT, "src/lib/server/rate-limit.ts"), "utf8");
    for (const route of API_ROUTES) {
      if (STATIC_ROUTES.includes(route.file)) {
        expect(route.limit, route.file).toBe("static");
      } else if (route.auth === "public") {
        expect(route.limit, route.file).toMatch(/^ip:/);
        expect(sources.get(route.file)!, `${route.file} should key its limiter on ${route.limit}`).toContain(route.limit.slice("ip:".length));
        expect(route.withoutTokenStatus, `${route.file} must say what an unauthenticated probe gets`).toEqual(expect.arrayContaining([expect.any(Number)]));
      } else {
        expect(rateLimitSrc, `${route.file}: LIMITS.${route.limit} missing`).toMatch(new RegExp(`^\\s+${route.limit}:`, "m"));
        expect(sources.get(route.file)!, `${route.file} should use bucket "${route.limit}"`).toContain(`"${route.limit}"`);
      }
    }
  });

  it("status is active or a documented deprecation", () => {
    for (const route of API_ROUTES) {
      expect(route.status, route.file).toMatch(/^(active|deprecated: .+)$/);
    }
    const deprecated = API_ROUTES.filter((r) => r.status.startsWith("deprecated")).map((r) => r.path).sort();
    expect(deprecated).toEqual([]);
  });

  it("deprecated routes are not referenced by client code", () => {
    const clientFiles = collectFiles(join(REPO_ROOT, "src"), (p) => /\.(ts|tsx)$/.test(p) && !p.includes(`${sep}app${sep}api${sep}`) && !p.includes("__tests__"));
    for (const route of API_ROUTES.filter((r) => r.status.startsWith("deprecated"))) {
      const users = clientFiles.filter((f) => readFileSync(f, "utf8").includes(`"${route.path}`));
      expect(users, `${route.path} is marked deprecated but still used`).toEqual([]);
    }
  });

  it("helpers expose probes for the smoke script", () => {
    expect(protectedRoutes().every((r) => r.auth === "user")).toBe(true);
    expect(protectedRoutes().length).toBe(API_ROUTES.length - PUBLIC_ROUTES.length);
    const probes = routeProbes();
    expect(probes.length).toBe(API_ROUTES.reduce((n, r) => n + r.methods.length, 0));
    expect(probes).toContainEqual(expect.objectContaining({ method: "GET", path: "/api/live/recognize" }));
  });
});

describe("GET /api/config/status (public, IP rate limited)", () => {
  beforeEach(() => resetRateLimits());

  const request = (ip?: string) =>
    new Request("http://localhost/api/config/status", { headers: ip ? { "x-forwarded-for": ip } : undefined });

  it("answers 200 with booleans only and no token", async () => {
    const res = await configStatusGet(request("203.0.113.5, 10.0.0.1"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as { configured: boolean; providers: Array<Record<string, unknown>> };
    expect(typeof body.configured).toBe("boolean");
    expect(body.providers.length).toBeGreaterThan(0);
    for (const p of body.providers) {
      expect(typeof p.present).toBe("boolean");
      expect(Object.keys(p)).not.toContain("value");
      expect(JSON.stringify(p)).not.toMatch(/sk-[A-Za-z0-9]/);
    }
  });

  it("returns 429 rate_limited with Retry-After after 60 requests from one IP", async () => {
    for (let i = 0; i < 60; i++) {
      expect((await configStatusGet(request("198.51.100.7"))).status).toBe(200);
    }
    const limited = await configStatusGet(request("198.51.100.7"));
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toMatch(/^\d+$/);
    expect(((await limited.json()) as { error: string }).error).toBe("rate_limited");
    // Another IP (and a request with no forwarding header) is unaffected.
    expect((await configStatusGet(request("198.51.100.8"))).status).toBe(200);
    expect((await configStatusGet(request())).status).toBe(200);
  });
});

function collectFiles(dir: string, keep: (p: string) => boolean): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...collectFiles(full, keep));
    else if (keep(full)) out.push(full);
  }
  return out;
}
