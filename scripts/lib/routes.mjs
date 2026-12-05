/**
 * Static registry of every Next.js route handler under src/app/api.
 *
 * Shared by scripts/live-smoke.mjs (which probes each route over HTTP) and
 * src/__tests__/routeProtection.test.ts (which asserts this list matches the
 * filesystem and that every file honours the auth / rate-limit / zod invariants).
 *
 * Adding a route: create src/app/api/<path>/route.ts AND add an entry here, or the
 * unit test fails. Prefer marking a shipped path deprecated over renaming it; a route that is
 * removed on purpose (the image pipeline: generate-solution, generate-worksheet, ocr,
 * check-help-needed) leaves the filesystem and this list in the same change.
 *
 * Fields
 *   path        URL path
 *   file        repo-relative route file
 *   methods     exported HTTP handlers
 *   auth        "user"   -> requireUser (401 unauthorized without a bearer token)
 *               "public" -> no auth; response must carry no secrets (booleans only)
 *   limit       rate-limit bucket (LIMITS key) or an ip:* pseudo-bucket for public routes
 *   body        "zod"  -> JSON body validated with a zod schema
 *               "none" -> the handler never reads a body (GET, or POST with an empty body)
 *   status      "active" | "deprecated: <reason>" (deprecated routes keep working)
 */
export const PUBLIC_ROUTES = Object.freeze([
  // Boolean-only provider status for the setup screen; never returns key material.
  "src/app/api/config/status/route.ts",
  // Billing provider webhook: no user JWT exists; the Stripe-Signature HMAC is the auth.
  "src/app/api/billing/webhook/route.ts",
  // App Store Server Notifications V2: Apple has no user JWT; the payload's JWS, chained to Apple's
  // root (Apple's library: OCSP, bundle id, environment, app Apple ID), is the auth.
  "src/app/api/billing/apple/notifications/route.ts",
  // Storage GC cron: no user JWT exists; the shared CRON_SECRET bearer token is the auth.
  "src/app/api/admin/gc/route.ts",
  // Health checks: pg_cron has no user JWT, so the CRON_SECRET bearer (from Supabase Vault) is the
  // auth; anything else must be an admin's token (requireAdmin: 401 signed out, 404 not an admin).
  "src/app/api/admin/health/route.ts",
  // Browser crash reports: errors happen signed out too, and a beacon cannot carry a token. Per-IP
  // limit, 16 KB body cap, zod; a token, when sent, only names the user in the log line.
  "src/app/api/client-errors/route.ts",
  // Uptime monitor probe: answers { ok, db, release } only.
  "src/app/api/health/route.ts",
  // Trial-reminder cron: no user JWT exists; the shared CRON_SECRET bearer token is the auth.
  "src/app/api/cron/trial-reminders/route.ts",
  // The bug agent (hourly cloud agent): no user JWT; the BUG_AGENT_TOKEN bearer (agentGate) is the auth.
  "src/app/api/agent/bugs/route.ts",
  "src/app/api/agent/bugs/[id]/route.ts",
  "src/app/api/agent/bugs/[id]/reply/route.ts",
  "src/app/api/agent/bugs/[id]/screenshot/route.ts",
  // The weekly report email's unsubscribe: opened from a mail app, signed out; the link's HMAC
  // (under REPORT_LINK_SECRET, else CRON_SECRET) is the auth. GET only asks; POST (the page's
  // button, or RFC 8058 one-click) turns that account's email off, and that is all it can do.
  "src/app/api/report/unsubscribe/route.ts",
  // "Try it free" (/try): a signed-out visitor's line read and checked, and "Show me a step". No
  // account exists; our own page only (Sec-Fetch-Site / Origin), body capped, zod, problems looked up
  // by id, per-visitor limits, and the check's reads capped per day for everyone (TRY_DAILY_READS).
  "src/app/api/try/check/route.ts",
  "src/app/api/try/help/route.ts",
  // SAT mode's account-free session: no user JWT exists yet; the iPad's App Attest assertion over the
  // body is the auth (no web path), limited per IP and per attested key.
  "src/app/api/sat/anon/route.ts",
  // The new onboarding's anonymous step counts (/start, before the account): the visitor has no
  // account yet. Same-origin only, per-visitor and per-day limits, 2 KB body cap, zod; writes one
  // counted row through the service role and answers 204 with no body.
  "src/app/api/start/step/route.ts",
  // The handwriting /start shows (STATIC_ROUTES): written once at build time and served from the
  // CDN; it reads nothing from a request and holds nothing but public example problems.
  "src/app/api/start/ink/route.ts",
  // App Attest for the iPad app before its account (src/lib/server/appAttest): a one-time challenge,
  // then the attestation that registers a key. The app has no account yet; Apple's certificate
  // chain (pinned root) is the proof, per-IP limits hold a script back, and nothing about a person
  // is stored. The key then signs the app's calls to try/check, try/help and start/step.
  "src/app/api/app/attest/challenge/route.ts",
  "src/app/api/app/attest/register/route.ts",
]);

/**
 * Routes built once at build time and served as files from the CDN (`dynamic = "force-static"`,
 * GET only, the handler takes no request): no per-request work to rate limit and no request to
 * log. routeProtection.test.ts holds each one to exactly that shape, in place of the limiter.
 */
export const STATIC_ROUTES = Object.freeze(["src/app/api/start/ink/route.ts"]);

/** Why each public route may skip requireUser (enforced by routeProtection.test.ts). */
export const PUBLIC_ROUTE_REASONS = Object.freeze({
  "src/app/api/config/status/route.ts": "booleans-only setup status",
  "src/app/api/billing/webhook/route.ts": "signature-verified provider webhook",
  "src/app/api/billing/apple/notifications/route.ts": "signature-verified provider webhook (App Store Server Notifications V2: a JWS chained to Apple's root)",
  "src/app/api/admin/gc/route.ts": "Vercel cron; requires Authorization: Bearer CRON_SECRET",
  "src/app/api/admin/health/route.ts": "pg_cron health checks; requires Authorization: Bearer CRON_SECRET or an admin's token (requireAdmin)",
  "src/app/api/client-errors/route.ts": "browser error reports, sent signed out too; per-IP limit, 16 KB body cap, zod; logs only",
  "src/app/api/health/route.ts": "uptime monitor probe; answers { ok, db, release } only",
  "src/app/api/cron/trial-reminders/route.ts": "Vercel cron; requires Authorization: Bearer CRON_SECRET",
  "src/app/api/agent/bugs/route.ts": "bug agent; requires Authorization: Bearer BUG_AGENT_TOKEN",
  "src/app/api/agent/bugs/[id]/route.ts": "bug agent; requires Authorization: Bearer BUG_AGENT_TOKEN",
  "src/app/api/agent/bugs/[id]/reply/route.ts": "bug agent; requires Authorization: Bearer BUG_AGENT_TOKEN",
  "src/app/api/agent/bugs/[id]/screenshot/route.ts": "bug agent; requires Authorization: Bearer BUG_AGENT_TOKEN",
  "src/app/api/report/unsubscribe/route.ts": "email unsubscribe link; requires an HMAC of the user id under REPORT_LINK_SECRET (else CRON_SECRET); GET only asks, POST only turns the weekly email off",
  "src/app/api/try/check/route.ts": "the try board, for visitors with no account; same-origin only, 1 MB body cap, zod, per-IP and per-day read limits; one Mathpix read, stores nothing",
  "src/app/api/sat/anon/route.ts": "SAT mode's anonymous session for the iPad app only: App Attest required (no web path), 1 KB body cap, zod, per-IP and per-key limits; makes a Supabase anonymous user that can use SAT mode and nothing else",
  "src/app/api/try/help/route.ts": "the try board's next step, for visitors with no account; same-origin only, 16 KB body cap, zod, per-IP limit; the local engine only, no read, no model",
  "src/app/api/start/step/route.ts": "anonymous onboarding step counts before the account; same-origin only, per-visitor and daily limits, 2 KB body cap, zod; answers 204 with no body",
  "src/app/api/start/ink/route.ts": "static JSON built at build time (force-static, GET only, no request read): the public example problems /start shows in the tutor's hand",
  "src/app/api/app/attest/challenge/route.ts": "App Attest's one-time challenge for the iPad app before its account; no body, per-IP limit, 5-minute expiry, service role only",
  "src/app/api/app/attest/register/route.ts": "App Attest registration for the iPad app before its account; the attestation verified to Apple's pinned root, per-IP limit, 64 KB body cap, zod",
});

/** Routes whose handlers legitimately have no zod body schema. */
export const NO_BODY_ROUTES = Object.freeze([
  "src/app/api/admin/runs/route.ts", // GET only (the iPad admin console's picture tutor runs)
  "src/app/api/credits/route.ts", // GET only
  "src/app/api/config/status/route.ts", // GET only
  "src/app/api/admin/gc/route.ts", // GET (Vercel cron) or POST with an empty body; options are query params
  "src/app/api/admin/health/route.ts", // GET only (pg_cron, or an admin's "check now")
  "src/app/api/start/ink/route.ts", // GET only, static
  "src/app/api/app/attest/challenge/route.ts", // POST with an empty body: mints a one-time challenge
  "src/app/api/live/lecture/token/route.ts", // POST with an empty body: mints a speech-to-text token for the caller
  "src/app/api/live/reader-token/route.ts", // POST with an empty body: mints a Mathpix strokes-session token for the caller
  "src/app/api/health/route.ts", // GET only
  "src/app/api/cron/trial-reminders/route.ts", // GET only (Vercel cron); ?dryRun=1 is a query param
  "src/app/api/agent/bugs/route.ts", // GET only (the bug agent's queue)
  "src/app/api/agent/bugs/[id]/screenshot/route.ts", // GET only
  "src/app/api/email/welcome/route.ts", // POST with an empty body: the server decides who and whether
  "src/app/api/family/route.ts", // GET (?tz= is a query param) and DELETE (every kid of the caller's family), no body
  "src/app/api/admin/overview/route.ts", // GET only
  // The admin console's reads (GET only; ids in the path, filters in the query string, zod-checked).
  "src/app/api/admin/users/route.ts",
  "src/app/api/admin/users/[id]/route.ts",
  "src/app/api/admin/boards/route.ts",
  "src/app/api/admin/boards/[id]/route.ts",
  "src/app/api/admin/boards/[id]/ask/route.ts",
  "src/app/api/admin/bugs/route.ts",
  "src/app/api/admin/bugs/[id]/screenshot/route.ts",
  "src/app/api/admin/funnel/route.ts",
  // The weekly report (GET only; the week and zone, and the board id, are in the URL, zod-checked).
  "src/app/api/report/route.ts",
  "src/app/api/report/boards/[id]/route.ts",
  // GET, and POST whose body (RFC 8058's `List-Unsubscribe=One-Click`, or the page's empty form) is never read
  "src/app/api/report/unsubscribe/route.ts",
  "src/app/api/admin/referrals/route.ts",
  "src/app/api/training/status/route.ts", // GET only
]);

export const API_ROUTES = Object.freeze([
  {
    path: "/api/agent/bugs",
    file: "src/app/api/agent/bugs/route.ts",
    methods: ["GET"],
    auth: "public",
    limit: "ip:agentBugs",
    body: "none",
    // 401 without `Authorization: Bearer <BUG_AGENT_TOKEN>`; 503 when BUG_AGENT_TOKEN / the database are unset.
    withoutTokenStatus: [401, 503],
    purpose: "Bug agent: the queue of bug reports (?status=new&limit=20), no reporter identity",
    status: "active",
  },
  {
    path: "/api/agent/bugs/[id]",
    file: "src/app/api/agent/bugs/[id]/route.ts",
    methods: ["PATCH"],
    auth: "public",
    limit: "ip:agentBugsItem",
    body: "zod",
    // 401 without `Authorization: Bearer <BUG_AGENT_TOKEN>`; 503 when BUG_AGENT_TOKEN / the database are unset.
    withoutTokenStatus: [401, 503],
    purpose: "Bug agent: set a report's status and append a stamped note to its admin note",
    status: "active",
  },
  {
    path: "/api/agent/bugs/[id]/reply",
    file: "src/app/api/agent/bugs/[id]/reply/route.ts",
    methods: ["POST"],
    auth: "public",
    limit: "ip:agentBugsReply",
    body: "zod",
    // 401 without `Authorization: Bearer <BUG_AGENT_TOKEN>`; 503 when BUG_AGENT_TOKEN / the database are unset.
    withoutTokenStatus: [401, 503],
    purpose: "Bug agent: a reply the reporter sees in the app's Bug reports (needs BUG_AGENT_ADMIN_ID)",
    status: "active",
  },
  {
    path: "/api/agent/bugs/[id]/screenshot",
    file: "src/app/api/agent/bugs/[id]/screenshot/route.ts",
    methods: ["GET"],
    auth: "public",
    limit: "ip:agentBugsShot",
    body: "none",
    // 401 without `Authorization: Bearer <BUG_AGENT_TOKEN>`; 503 when BUG_AGENT_TOKEN / the database are unset.
    withoutTokenStatus: [401, 503],
    purpose: "Bug agent: the report's screenshot of the board",
    status: "active",
  },
  {
    path: "/api/app/attest/challenge",
    file: "src/app/api/app/attest/challenge/route.ts",
    methods: ["POST"],
    auth: "public",
    limit: "ip:appAttestChallenge",
    body: "none",
    // 503 without the service role (the challenge cannot be kept).
    withoutTokenStatus: [200, 503],
    purpose: "App Attest for the iPad app before its account: a one-time challenge (5 minutes) for DCAppAttestService.attestKey",
    status: "active",
  },
  {
    path: "/api/app/attest/register",
    file: "src/app/api/app/attest/register/route.ts",
    methods: ["POST"],
    auth: "public",
    limit: "ip:appAttestRegister",
    body: "zod",
    // The smoke probe's empty body is not the schema.
    withoutTokenStatus: [400],
    purpose: "App Attest for the iPad app before its account: the attestation verified to Apple's root, the key kept (app_attest_keys) to sign try/check, try/help and start/step",
    status: "active",
  },
  {
    path: "/api/admin/gc",
    file: "src/app/api/admin/gc/route.ts",
    methods: ["GET", "POST"],
    auth: "public",
    limit: "ip:adminGc",
    body: "none",
    // 401 without `Authorization: Bearer <CRON_SECRET>`; 503 when CRON_SECRET / the service role key are unset.
    withoutTokenStatus: [401, 503],
    purpose: "Storage garbage collection (Vercel cron): orphaned board-assets / training-data objects; ?dryRun=1 default",
    status: "active",
  },
  {
    path: "/api/admin/health",
    file: "src/app/api/admin/health/route.ts",
    methods: ["GET"],
    auth: "public",
    limit: "ip:adminHealth",
    body: "none",
    // Without the cron secret it is requireAdmin's answer: 401 with no token, 404 for a non-admin.
    withoutTokenStatus: [401, 404],
    purpose: "Health checks (pg_cron every 5 min, or an admin's check now): app, database, OpenRouter, Mathpix, Resend, Stripe; rows, events, alert emails",
    status: "active",
  },
  {
    path: "/api/admin/overview",
    file: "src/app/api/admin/overview/route.ts",
    methods: ["GET"],
    // requireAdmin = requireUser (401 without a token) + is_admin() (404 for a non-admin).
    auth: "user",
    limit: "credits",
    body: "none",
    purpose: "The /admin page's overview (admins only): service health, errors students saw, AI failures, users, bug reports",
    status: "active",
  },
  // The admin console (admins only; src/lib/admin/contracts.ts, ADMIN_API). requireAdmin =
  // requireUser (401 without a token) + the admins table (404 for a non-admin), then the
  // `adminConsole` bucket (screenshots: `adminScreenshot`). Looks at student content are written to
  // admin_audit before they are answered.
  {
    path: "/api/admin/boards",
    file: "src/app/api/admin/boards/route.ts",
    methods: ["GET"],
    auth: "user",
    limit: "adminConsole",
    body: "none",
    purpose: "Admin console: a page of boards, newest first (?userId= one user's, ?live=1 saved in the last minutes, ?before= next page); logged as boards.list",
    status: "active",
  },
  {
    path: "/api/admin/boards/[id]",
    file: "src/app/api/admin/boards/[id]/route.ts",
    methods: ["GET"],
    auth: "user",
    limit: "adminConsole",
    body: "none",
    purpose: "Admin console: one board for the viewer and replay (snapshot streamed as stored, events, attempts, history); ?since=<version> answers { unchanged } when it is; logged as board.view",
    status: "active",
  },
  {
    path: "/api/admin/boards/[id]/ask",
    file: "src/app/api/admin/boards/[id]/ask/route.ts",
    methods: ["GET"],
    auth: "user",
    limit: "adminConsole",
    body: "none",
    purpose: "Admin console: one board's Ask chat for the viewer's Ask tab; logged as board.ask",
    status: "active",
  },
  {
    path: "/api/admin/bugs",
    file: "src/app/api/admin/bugs/route.ts",
    methods: ["GET"],
    auth: "user",
    limit: "adminConsole",
    body: "none",
    purpose: "Admin console: the bug inbox, newest first (status, note, logs without noise; no screenshots)",
    status: "active",
  },
  {
    path: "/api/admin/bugs/[id]",
    file: "src/app/api/admin/bugs/[id]/route.ts",
    methods: ["PATCH"],
    auth: "user",
    limit: "adminConsole",
    body: "zod",
    purpose: "Admin console: triage a bug report (status new/seen/fixed/wontfix, note); logged as bug.update",
    status: "active",
  },
  {
    path: "/api/admin/bugs/[id]/messages",
    file: "src/app/api/admin/bugs/[id]/messages/route.ts",
    methods: ["POST"],
    auth: "user",
    limit: "adminConsole",
    body: "zod",
    purpose: "Admin console: reply to a bug report's reporter (new moves to seen; logged as bug.reply with the length only), then email them, or a kid profile's grown-up",
    status: "active",
  },
  {
    path: "/api/admin/bugs/[id]/screenshot",
    file: "src/app/api/admin/bugs/[id]/screenshot/route.ts",
    methods: ["GET"],
    auth: "user",
    limit: "adminScreenshot",
    body: "none",
    purpose: "Admin console: a bug report's screenshot as image bytes (private, 5 min cache); logged as bug.screenshot",
    status: "active",
  },
  {
    path: "/api/admin/issues",
    file: "src/app/api/admin/issues/route.ts",
    methods: ["GET", "PATCH"],
    auth: "user",
    limit: "adminConsole",
    body: "zod",
    purpose: "Admin console: app_events grouped into issues (?days=1|7|30), and their state (open, muted, fixed, note); PATCH logged as issue.update",
    status: "active",
  },
  {
    path: "/api/admin/runs",
    file: "src/app/api/admin/runs/route.ts",
    methods: ["GET"],
    auth: "user",
    limit: "adminConsole",
    body: "none",
    purpose: "Admin console (iPad): the picture tutor's runs (board_draw and board_draw_outcome app_events), newest first (?boardId=, ?limit=)",
    status: "active",
  },
  {
    path: "/api/admin/funnel",
    file: "src/app/api/admin/funnel/route.ts",
    methods: ["GET"],
    auth: "user",
    limit: "adminConsole",
    body: "none",
    purpose: "Admin console: the growth funnel (?tz=): sign-ups by week and by source, each stage to paying, MRR; counts only",
    status: "active",
  },
  {
    path: "/api/admin/referrals",
    file: "src/app/api/admin/referrals/route.ts",
    methods: ["GET"],
    auth: "user",
    limit: "adminConsole",
    body: "none",
    purpose: "Admin console: every referral (give a month, get a month), both accounts' emails, the referrer's Stripe customer, status and dates",
    status: "active",
  },
  {
    path: "/api/admin/referrals/[id]",
    file: "src/app/api/admin/referrals/[id]/route.ts",
    methods: ["PATCH"],
    auth: "user",
    limit: "adminConsole",
    body: "zod",
    purpose: "Admin console: mark a referral rewarded (after the Stripe credit) or void; logged as referral.reward / referral.void",
    status: "active",
  },
  {
    path: "/api/admin/users",
    file: "src/app/api/admin/users/route.ts",
    methods: ["GET"],
    auth: "user",
    limit: "adminConsole",
    body: "none",
    purpose: "Admin console: every account, most recently active first (plan, boards, learning, AI calls, errors, bug reports)",
    status: "active",
  },
  {
    path: "/api/admin/users/[id]",
    file: "src/app/api/admin/users/[id]/route.ts",
    methods: ["GET"],
    auth: "user",
    limit: "adminConsole",
    body: "none",
    purpose: "Admin console: one account (subscription, boards, learning record, activity, events, bug reports, emails); logged as user.view",
    status: "active",
  },
  {
    path: "/api/board/draw",
    file: "src/app/api/board/draw/route.ts",
    methods: ["POST"],
    auth: "user",
    limit: "boardDraw",
    body: "zod",
    purpose: "The picture tutor (admins only for now): a board picture → a tutor call (needs help? what to draw) → the image model paints it → an overlay of what it added and its pen strokes, streamed as NDJSON; also boardDrawDay (200 a day)",
    status: "active",
  },
  {
    path: "/api/board/draw/outcome",
    file: "src/app/api/board/draw/outcome/route.ts",
    methods: ["POST"],
    auth: "user",
    limit: "boardDrawOutcome",
    body: "zod",
    purpose: "The picture tutor (admins only for now): what the kid did with a drawing (accepted, rejected, cancelled, shown), logged as board_draw_outcome; 204",
    status: "active",
  },
  {
    path: "/api/billing/webhook",
    file: "src/app/api/billing/webhook/route.ts",
    methods: ["POST"],
    auth: "public",
    limit: "ip:billingWebhook",
    body: "zod",
    // Reads the raw text (the signature covers the bytes), then zod-validates the parsed event.
    // Without a valid Stripe-Signature it answers 400; without the secrets, 503.
    withoutTokenStatus: [400, 503],
    purpose: "Stripe-compatible billing webhook: ink pack purchases and refunds via the service role (other apps' events on the shared account are ignored)",
    status: "active",
  },
  {
    path: "/api/billing/apple/transaction",
    file: "src/app/api/billing/apple/transaction/route.ts",
    methods: ["POST"],
    auth: "user",
    limit: "appleTransaction",
    body: "zod",
    purpose: "The iPad app hands over a StoreKit 2 transaction: verified with Apple's library, recorded as the caller's family's Agathon Unlimited (apply_apple_subscription, service role)",
    status: "active",
  },
  {
    path: "/api/billing/apple/notifications",
    file: "src/app/api/billing/apple/notifications/route.ts",
    methods: ["POST"],
    auth: "public",
    limit: "ip:appleNotifications",
    body: "zod",
    // Without Apple's setup it answers 503 before reading the body; with it, the probe's empty body is 400.
    withoutTokenStatus: [400, 503],
    purpose: "App Store Server Notifications V2: Agathon Unlimited bought in the iPad app (renewals, failed charges, expiry, refunds), verified with Apple's library",
    status: "active",
  },
  {
    path: "/api/bug-reports/[id]/messages",
    file: "src/app/api/bug-reports/[id]/messages/route.ts",
    methods: ["POST"],
    auth: "user",
    limit: "bugReply",
    body: "zod",
    purpose: "A reporter writes back on their own bug report (bug_report_reply() as the user); the operator is emailed after the answer",
    status: "active",
  },
  {
    path: "/api/client-errors",
    file: "src/app/api/client-errors/route.ts",
    methods: ["POST"],
    auth: "public",
    limit: "ip:clientErrors",
    body: "zod",
    // A valid report answers 204; the smoke probe's empty body is malformed JSON.
    withoutTokenStatus: [400],
    purpose: "Client error reports (window errors, unhandled rejections, error boundaries) -> one structured log line",
    status: "active",
  },
  {
    path: "/api/start/step",
    file: "src/app/api/start/step/route.ts",
    methods: ["POST"],
    auth: "public",
    limit: "ip:startStep",
    body: "zod",
    // The smoke probe is not a browser on our page (no Sec-Fetch-Site, no Origin): refused first.
    withoutTokenStatus: [403],
    purpose: "The new onboarding (/start): one anonymous step before the account, counted by journey (record_start_step, service role)",
    status: "active",
  },
  {
    path: "/api/config/status",
    file: "src/app/api/config/status/route.ts",
    methods: ["GET"],
    auth: "public",
    limit: "ip:configStatus",
    body: "none",
    withoutTokenStatus: [200],
    purpose: "Which provider keys are configured (booleans only)",
    status: "active",
  },
  {
    path: "/api/cron/trial-reminders",
    file: "src/app/api/cron/trial-reminders/route.ts",
    methods: ["GET"],
    auth: "public",
    limit: "ip:trialReminders",
    body: "none",
    // 401 without `Authorization: Bearer <CRON_SECRET>`; 503 when CRON_SECRET / the service role key / RESEND_API_KEY are unset.
    withoutTokenStatus: [401, 503],
    purpose: "Agathon Unlimited trial reminders (Vercel cron, daily): one email per subscription whose free trial ends 24-72 h from now; ?dryRun=1 lists them",
    status: "active",
  },
  {
    path: "/api/credits",
    file: "src/app/api/credits/route.ts",
    methods: ["GET"],
    auth: "user",
    limit: "credits",
    body: "none",
    purpose: "The operator's OpenRouter balance (operators, smoke tests)",
    status: "active",
  },
  {
    path: "/api/email/welcome",
    file: "src/app/api/email/welcome/route.ts",
    methods: ["POST"],
    auth: "user",
    limit: "emailWelcome",
    body: "none",
    purpose: "The caller's welcome email, once per account, after onboarding (address from the verified account, never the client)",
    status: "active",
  },
  // Families (src/lib/family): a grown-up's kid profiles. Service role behind requireUser; every id
  // is checked against the caller's own family (src/lib/family/members.ts).
  {
    path: "/api/family",
    file: "src/app/api/family/route.ts",
    methods: ["DELETE", "GET"],
    auth: "user",
    limit: "family",
    body: "none",
    purpose: "The caller's family (members, the grown-up's view of each kid's numbers); DELETE removes the kids' saved images before the grown-up's account (and the kids' with it) is deleted",
    status: "active",
  },
  {
    path: "/api/family/kids",
    file: "src/app/api/family/kids/route.ts",
    methods: ["POST"],
    auth: "user",
    limit: "family",
    body: "zod",
    purpose: "A grown-up with Agathon Unlimited adds a kid profile (a server-made account with no email, password or ink of its own; 6 adds a day per family)",
    status: "active",
  },
  {
    path: "/api/family/kids/[id]",
    file: "src/app/api/family/kids/[id]/route.ts",
    methods: ["DELETE", "PATCH"],
    auth: "user",
    limit: "family",
    body: "zod",
    purpose: "A grown-up edits (PATCH) or removes (DELETE: the account and its data) one of their own kids",
    status: "active",
  },
  {
    path: "/api/family/pin",
    file: "src/app/api/family/pin/route.ts",
    methods: ["POST"],
    auth: "user",
    limit: "family",
    body: "zod",
    purpose: "The grown-up sets or changes their 4-digit PIN (stored as a scrypt hash)",
    status: "active",
  },
  {
    path: "/api/family/switch",
    file: "src/app/api/family/switch/route.ts",
    methods: ["POST"],
    auth: "user",
    limit: "familySwitch",
    body: "zod",
    purpose: "Switch to another profile of the caller's family: a server-minted session; to the grown-up only with their PIN (5 tries per 15 min, and 10 wrong a day per family, then locked until the grown-up signs in)",
    status: "active",
  },
  // The weekly parent report (src/lib/report). Service role behind requireUser; every id is checked
  // against the caller's own family (src/lib/report/access.ts).
  {
    path: "/api/report",
    file: "src/app/api/report/route.ts",
    methods: ["GET"],
    auth: "user",
    limit: "report",
    body: "none",
    purpose: "The caller's weekly report (?week=, ?tz=): each of a grown-up's kids' weeks, or a kid's or solo student's own, and the email setting",
    status: "active",
  },
  {
    path: "/api/report/boards/[id]",
    file: "src/app/api/report/boards/[id]/route.ts",
    methods: ["GET"],
    auth: "user",
    limit: "report",
    body: "none",
    purpose: "One board to replay from the weekly report: the caller's own, or one of their own kids' (404 for any other)",
    status: "active",
  },
  {
    path: "/api/report/unsubscribe",
    file: "src/app/api/report/unsubscribe/route.ts",
    methods: ["GET", "POST"],
    auth: "public",
    limit: "ip:reportUnsubscribe",
    body: "none",
    // 400 without a signed link; 503 when REPORT_LINK_SECRET and CRON_SECRET / the service role key are unset.
    withoutTokenStatus: [400, 503],
    purpose: "The weekly report email's unsubscribe (signed link): GET answers a confirm page, POST (its button, or RFC 8058 one-click) turns that account's email off; small HTML pages",
    status: "active",
  },
  {
    path: "/api/start/ink",
    file: "src/app/api/start/ink/route.ts",
    methods: ["GET"],
    auth: "public",
    limit: "static",
    body: "none",
    withoutTokenStatus: [200],
    purpose: "The handwriting /start shows: each skill's example and every try problem in the tutor's hand, static JSON built at build time (src/lib/start/inkSet.ts)",
    status: "active",
  },
  {
    path: "/api/health",
    file: "src/app/api/health/route.ts",
    methods: ["GET"],
    auth: "public",
    limit: "ip:health",
    body: "none",
    // 503 when the database does not answer (the free Supabase project paused).
    withoutTokenStatus: [200, 503],
    purpose: "Uptime probe: { ok, db, release }; db up when Postgres answers a trivial query within 3 s",
    status: "active",
  },
  {
    path: "/api/try/check",
    file: "src/app/api/try/check/route.ts",
    methods: ["POST"],
    auth: "public",
    limit: "ip:tryCheck",
    body: "zod",
    // 403 for a request that is not from our page (the probe sends neither Sec-Fetch-Site nor Origin); 503 with TRY_ENABLED=0.
    withoutTokenStatus: [403, 503],
    purpose: "Try it free: a signed-out visitor's line (strokes) under a try problem -> one Mathpix read, judged by the engine -> { latex, verdict, note }",
    status: "active",
  },
  {
    path: "/api/try/help",
    file: "src/app/api/try/help/route.ts",
    methods: ["POST"],
    auth: "public",
    limit: "ip:tryHelp",
    body: "zod",
    // 403 for a request that is not from our page; 503 with TRY_ENABLED=0.
    withoutTokenStatus: [403, 503],
    purpose: "Try it free's Show me a step: the engine's next step after the visitor's work, in the tutor's hand -> { latex, ink, solves }",
    status: "active",
  },
  {
    path: "/api/training/status",
    file: "src/app/api/training/status/route.ts",
    methods: ["GET"],
    // requireAdmin = requireUser (401 without a token) + the admins table (404 for a non-admin).
    auth: "user",
    limit: "adminConsole",
    body: "none",
    purpose: "The iPad's Training Center (admins only): whether this server takes training calls (no ink) on the five Live routes, and their limits; a 404 means it would charge",
    status: "active",
  },
  {
    path: "/api/sat/anon",
    file: "src/app/api/sat/anon/route.ts",
    methods: ["POST"],
    auth: "public",
    limit: "ip:satAnon",
    body: "zod",
    // App only: 403 attest_required without the App Attest headers.
    withoutTokenStatus: [403],
    purpose: "SAT mode without an account (iPad, App Attest guarded): a Supabase anonymous session -> { access_token, refresh_token, expires_at, user_id }",
    status: "active",
  },
  {
    path: "/api/sat/next",
    file: "src/app/api/sat/next/route.ts",
    methods: ["GET"],
    auth: "user",
    limit: "satRead",
    body: "zod",
    purpose: "SAT mode (iPad): the next questions from our own bank, picked adaptively (unseen first, weak skills up, no repeat within 30 days), answers and solutions included; never charged",
    status: "active",
  },
  {
    path: "/api/sat/attempts",
    file: "src/app/api/sat/attempts/route.ts",
    methods: ["POST"],
    auth: "user",
    limit: "satAttempt",
    body: "zod",
    purpose: "SAT mode (iPad): one checked answer, saved with the student's token; the server decides `correct` from the bank's answer",
    status: "active",
  },
  {
    path: "/api/sat/tutor",
    file: "src/app/api/sat/tutor/route.ts",
    methods: ["POST"],
    auth: "user",
    limit: "satTutor",
    body: "zod",
    purpose: "SAT mode (iPad): take today's free tutor pass for a question (SAT_FREE_TUTOR_PER_DAY, default 5; idempotent per question per day; Unlimited lifts the cap)",
    status: "active",
  },
  {
    path: "/api/sat/progress",
    file: "src/app/api/sat/progress/route.ts",
    methods: ["GET"],
    auth: "user",
    limit: "satRead",
    body: "zod",
    purpose: "SAT mode (iPad): answered/correct by domain and skill, streak, today's free tutor use, and a rough 200-800 estimate band (null below 15 answers)",
    status: "active",
  },
  {
    path: "/api/live/check",
    file: "src/app/api/live/check/route.ts",
    methods: ["POST"],
    auth: "user",
    limit: "liveCheck",
    body: "zod",
    purpose: "Live Math: SSE annotations for recognized lines",
    status: "active",
  },
  {
    path: "/api/live/chat",
    file: "src/app/api/live/chat/route.ts",
    methods: ["POST"],
    auth: "user",
    limit: "liveChat",
    body: "zod",
    purpose: "Live Math: the board chat — a typed request -> a short reply and board actions (problems the engine checks, lines, a graph, a figure spec, a new screen, clear)",
    status: "active",
  },
  {
    path: "/api/live/ask",
    file: "src/app/api/live/ask/route.ts",
    methods: ["POST"],
    auth: "user",
    limit: "liveChat",
    body: "zod",
    purpose: "Ask: the board chat as a tutor, streamed (SSE: the reply's words as written, then the engine-checked board actions); charged as live/chat",
    status: "active",
  },
  {
    path: "/api/live/ask/history",
    file: "src/app/api/live/ask/history/route.ts",
    methods: ["GET"],
    auth: "user",
    limit: "liveAskHistory",
    body: "zod",
    purpose: "Ask: a screen's saved chat (newest 60 turns; ?screenId=, with &first=1 the turns saved without a screen too) and, for a screen with none, the hello and its chips (no model call)",
    status: "active",
  },
  {
    path: "/api/live/ask/history/move",
    file: "src/app/api/live/ask/history/move/route.ts",
    methods: ["POST"],
    auth: "user",
    limit: "liveAskMove",
    body: "zod",
    purpose: "Ask: the caller's own saved turns (at most 4, on a board of theirs) move to another screen's chat, when the tutor's own actions started that screen (ask_move_turns)",
    status: "active",
  },
  {
    path: "/api/live/ask/memory",
    file: "src/app/api/live/ask/memory/route.ts",
    methods: ["GET", "DELETE"],
    auth: "user",
    limit: "liveAskMemory",
    body: "zod",
    purpose: "Ask: what the tutor remembers about the student (the caller, or ?kidId= one of the caller's kids); DELETE clears it",
    status: "active",
  },
  {
    path: "/api/live/lecture",
    file: "src/app/api/live/lecture/route.ts",
    methods: ["POST"],
    auth: "user",
    limit: "liveLecture",
    body: "zod",
    purpose: "Lecture mode: the director — recent lecture transcript + what is drawn -> what to sketch (charts, diagrams, headings, graphs, figures), usually nothing",
    status: "active",
  },
  {
    path: "/api/live/lecture/sketch",
    file: "src/app/api/live/lecture/sketch/route.ts",
    methods: ["POST"],
    auth: "user",
    limit: "liveSketch",
    body: "zod",
    purpose: "Lecture mode: free drawing — one panel described in words -> the illustrator's SVG, parsed and sampled into ink strokes",
    status: "active",
  },
  {
    path: "/api/live/lecture/token",
    file: "src/app/api/live/lecture/token/route.ts",
    methods: ["POST"],
    auth: "user",
    limit: "liveListen",
    body: "none",
    purpose: "Lecture mode: a single-use ElevenLabs realtime speech-to-text token for the browser's microphone session",
    status: "active",
  },
  {
    path: "/api/live/proof",
    file: "src/app/api/live/proof/route.ts",
    methods: ["POST"],
    auth: "user",
    limit: "liveProof",
    body: "zod",
    purpose: "Live Math: two-column proofs — a proof's figure read (crop -> points and lines), or one next row the engine's planner could not find (checked on the client)",
    status: "active",
  },
  {
    path: "/api/live/reader-token",
    file: "src/app/api/live/reader-token/route.ts",
    methods: ["POST"],
    auth: "user",
    limit: "liveReaderToken",
    body: "none",
    purpose: "Live Math: a 5-minute Mathpix app token with a strokes session, for the iPad's direct reads (LIVE_DIRECT_READER, off by default)",
    status: "active",
  },
  {
    path: "/api/live/recognize",
    file: "src/app/api/live/recognize/route.ts",
    methods: ["GET", "POST"],
    auth: "user",
    limit: "liveRecognize",
    body: "zod",
    purpose: "Live Math: GET capabilities; POST strokes -> LaTeX",
    status: "active",
  },
  {
    path: "/api/live/ondevice-license",
    file: "src/app/api/live/ondevice-license/route.ts",
    methods: ["GET"],
    auth: "user",
    limit: "liveOnDeviceLicense",
    body: "zod",
    purpose: "Live Math: the iPad's on-device reader licence (MYSCRIPT_CERTIFICATE_B64), when LIVE_ONDEVICE_READER is not off or the caller is an admin; ?have= the version kept: unchanged",
    status: "active",
  },
  {
    path: "/api/live/title",
    file: "src/app/api/live/title/route.ts",
    methods: ["POST"],
    auth: "user",
    limit: "liveTitle",
    body: "zod",
    purpose: "Live Math: a board's smart name from the maths on it (uncharged)",
    status: "active",
  },
  {
    path: "/api/live/speak",
    file: "src/app/api/live/speak/route.ts",
    methods: ["POST"],
    auth: "user",
    limit: "liveSpeak",
    body: "zod",
    purpose: "Read aloud: the tutor's words -> ElevenLabs speech (audio/mpeg, streamed; uncharged, a day's cap too); 503 feature_unavailable without ELEVENLABS_API_KEY",
    status: "active",
  },
  {
    path: "/api/live/transcribe",
    file: "src/app/api/live/transcribe/route.ts",
    methods: ["POST"],
    auth: "user",
    limit: "liveTranscribe",
    body: "zod",
    purpose: "Ask's mic: multipart `audio` (wav at most 4 MB, webm/mp4/ogg/mp3 at most 1.2 MB; 60 s) -> the words said (ElevenLabs Scribe; uncharged, never stored); 20 min a day per user and a day's seconds for everyone, trued up with Scribe's measured length; 503 speech_unavailable without a key, a plan or budget (the browser's recognizer)",
    status: "active",
  },
  {
    path: "/api/live/reread",
    file: "src/app/api/live/reread/route.ts",
    methods: ["POST"],
    auth: "user",
    limit: "liveReread",
    body: "zod",
    purpose: "Live Math: the second reader re-reads one suspicious line from its ink crop",
    status: "active",
  },
  {
    path: "/api/live/setup",
    file: "src/app/api/live/setup/route.ts",
    methods: ["POST"],
    auth: "user",
    limit: "liveSetup",
    body: "zod",
    purpose: "Live Math: word problem, or a hand-drawn figure (crop), -> equations (LaTeX only); the client's engine solves them",
    status: "active",
  },
  {
    path: "/api/live/solve",
    file: "src/app/api/live/solve/route.ts",
    methods: ["POST"],
    auth: "user",
    limit: "liveSolve",
    body: "zod",
    purpose: "Live Math: SSE worked solution steps",
    status: "active",
  },
]);

/** Routes that must answer 401 unauthorized without a bearer token. */
export function protectedRoutes(routes = API_ROUTES) {
  return routes.filter((r) => r.auth === "user");
}

/** One (method, path) probe per exported handler. */
export function routeProbes(routes = API_ROUTES) {
  return routes.flatMap((r) => r.methods.map((method) => ({ method, path: r.path, route: r })));
}

/** Convert a repo-relative route file into its URL path. */
export function routeFileToPath(file) {
  const normalized = file.replace(/\\/g, "/");
  const match = /^src\/app(\/api(?:\/[^/]+)*)\/route\.ts$/.exec(normalized);
  if (!match) throw new Error(`not an API route file: ${file}`);
  return match[1];
}
