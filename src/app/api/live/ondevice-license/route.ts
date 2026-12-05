import { OnDeviceLicenseQuerySchema, OnDeviceLicenseResponseSchema, type OnDeviceLicenseResponse } from "@/lib/live/contracts";
import { getOnDeviceCertificate, getOnDeviceReader } from "@/lib/env";
import { adminStatus } from "@/lib/server/admin";
import { json, requireUser } from "@/lib/server/auth";
import { liveLogger, withRequestId } from "@/lib/server/live-route";
import { checkRateLimitDistributed, rateLimitedResponse } from "@/lib/server/rate-limit";
import { errorResponse } from "@/lib/server/request";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" } as const;

/**
 * GET /api/live/ondevice-license: the iPad's on-device reader licence (docs/ONDEVICE-READER.md).
 *
 * MyScript's certificate is never compiled into the app: the production one comes with the contract,
 * and the reader is switched on with no app update. A signed-in user gets it while
 * `LIVE_ONDEVICE_READER` is not off; an admin always (their Account override tries the reader while the
 * switch is off). Anyone else: 404, as if the route were not there. 503 without
 * `MYSCRIPT_CERTIFICATE_B64`. `?have=<version>`: the version the iPad keeps; `unchanged`, no bytes.
 */
export async function GET(req: Request) {
  const requestId = crypto.randomUUID();
  const auth = await requireUser(req);
  if ("response" in auth) return withRequestId(auth.response, requestId);
  const { user, token } = auth;
  const log = liveLogger.child({ requestId, route: "ondevice-license", userId: user.id });

  try {
    const rl = await checkRateLimitDistributed({ token, userId: user.id, bucket: "liveOnDeviceLicense" });
    if (!rl.ok) return withRequestId(rateLimitedResponse(rl.retryAfterMs, rl.backend), requestId);

    const query = OnDeviceLicenseQuerySchema.safeParse(Object.fromEntries(new URL(req.url).searchParams));
    if (!query.success) return withRequestId(json(400, "invalid_request", "have must be a licence version.", { requestId }, NO_STORE), requestId);

    const { mode } = getOnDeviceReader();
    if (mode === "off" && (await adminStatus(user.id)) !== true) {
      return withRequestId(json(404, "not_found", "Not found.", { requestId }, NO_STORE), requestId);
    }
    const cert = getOnDeviceCertificate();
    if (!cert) {
      log.warn({ mode }, "on-device licence asked for, but MYSCRIPT_CERTIFICATE_B64 is not set");
      return withRequestId(json(503, "feature_unavailable", "The on-device reader is not set up on this deployment.", { requestId }, NO_STORE), requestId);
    }
    const unchanged = query.data.have === cert.version;
    const body: OnDeviceLicenseResponse = OnDeviceLicenseResponseSchema.parse({
      reader: "myscript",
      mode,
      version: cert.version,
      ...(unchanged ? { unchanged: true } : { certificate: cert.bytes.toString("base64") }),
    });
    log.info({ mode, version: cert.version, unchanged }, "on-device licence");
    return withRequestId(Response.json(body, { headers: NO_STORE }), requestId);
  } catch (err) {
    return withRequestId(errorResponse(err, log), requestId);
  }
}
