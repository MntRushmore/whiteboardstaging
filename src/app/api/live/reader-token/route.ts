import { DIRECT_READER_OFF, ReaderTokenResponseSchema, type ReaderTokenResponse } from "@/lib/live/contracts";
import { accountRequiredResponse, requireUser } from "@/lib/server/auth";
import { enforceInk, runCharged } from "@/lib/server/billing";
import { liveLogger, withRequestId } from "@/lib/server/live-route";
import { MATHPIX_STROKES_URL, mintStrokesSession, STROKES_SESSION_SAFETY_MS, strokesReadOptions } from "@/lib/server/mathpix";
import { UpstreamError } from "@/lib/server/openrouter";
import { directReaderFor } from "@/lib/server/directReader";
import { checkRateLimitDistributed, rateLimitedResponse } from "@/lib/server/rate-limit";
import { errorResponse } from "@/lib/server/request";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 15;

/** 503 `direct_reader_off`: the app reads through /api/live/recognize, as it always could. */
function off(): Response {
  return Response.json(
    { error: DIRECT_READER_OFF, message: "Direct reads are off on this deployment." },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );
}

/**
 * POST /api/live/reader-token — a short-lived Mathpix app token with a strokes session, so the iPad
 * reads its lines straight from Mathpix (docs/IPAD-SPEED.md): no Cloudflare, no Vercel, no sign-in
 * check, rate limit and ink charge on every line, which together were about half of a read's time.
 * Our Mathpix key never leaves the server; the token can only call Mathpix's recognizers and dies
 * within 5 minutes.
 *
 * No body (NO_BODY_ROUTES in scripts/lib/routes.mjs). requireUser (a real account: an SAT page's
 * anonymous session reads through the recognize route) → the `liveReaderToken` budget and its day's
 * cap → `LIVE_DIRECT_READER` off (the default): a 503 `direct_reader_off` with nothing charged →
 * `live/reader` (5 ink: one session, however many lines it reads) up front → the token, refunded by
 * `runCharged` on any non-2xx. Mathpix bills the session at the first strokes sent; the app asks
 * for a token only when the kid is writing, so a token it never uses is rare.
 */
export async function POST(req: Request) {
  const startedAt = Date.now();
  const requestId = crypto.randomUUID();

  const auth = await requireUser(req);
  if ("response" in auth) return withRequestId(auth.response, requestId);
  const { user, token } = auth;
  const log = liveLogger.child({ requestId, route: "reader-token", userId: user.id });
  if (user.anonymous) return withRequestId(accountRequiredResponse(), requestId);

  for (const bucket of ["liveReaderToken", "liveReaderTokenDay"] as const) {
    const rl = await checkRateLimitDistributed({ token, userId: user.id, bucket });
    if (!rl.ok) {
      log.warn({ bucket, retryAfterMs: rl.retryAfterMs, backend: rl.backend }, "rate limited");
      return withRequestId(rateLimitedResponse(rl.retryAfterMs, rl.backend), requestId);
    }
  }

  if (!(await directReaderFor(user.id))) return withRequestId(off(), requestId);

  const billing = await enforceInk({ token, route: "live/reader", requestId, model: "mathpix" }, log);
  if ("response" in billing) return withRequestId(billing.response, requestId);

  return runCharged(
    { userId: user.id, requestId },
    log,
    async () => {
      const session = await mintStrokesSession(req.signal, { requestId, log });
      if (!session.ok) {
        // credentials Mathpix refuses: the recognize route fails the same way and says so to the app
        if (session.reason === "auth") return withRequestId(off(), requestId);
        throw new UpstreamError(session.reason === "timeout" ? 504 : 502, `Mathpix app token failed (${session.reason})`);
      }
      const body: ReaderTokenResponse = ReaderTokenResponseSchema.parse({
        provider: "mathpix",
        appToken: session.appToken,
        strokesSessionId: session.strokesSessionId,
        url: MATHPIX_STROKES_URL,
        expiresAt: session.expiresAt - STROKES_SESSION_SAFETY_MS,
        options: strokesReadOptions(),
      });
      log.info({ ms: Date.now() - startedAt }, "reader token minted");
      return withRequestId(Response.json(body, { headers: { "Cache-Control": "no-store" } }), requestId);
    },
    (err) => withRequestId(errorResponse(err, log, { ms: Date.now() - startedAt }), requestId),
  );
}
