import { agentGate, listBugs, restClient } from "@/lib/server/bugAgent";
import { json } from "@/lib/server/auth";
import { checkRateLimit, clientIp, rateLimitedResponse } from "@/lib/server/rate-limit";
import { logger } from "@/lib/logger";

const log = logger.child({ module: "agentBugs" });

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The agent polls hourly; a per-IP ceiling only has to stop a guessed-token flood. */
const AGENT_LIMIT = { limit: 60, windowMs: 60_000 };

/** GET /api/agent/bugs?status=new — the bug agent's queue (src/lib/server/bugAgent.ts). */
export async function GET(req: Request): Promise<Response> {
  const requestId = crypto.randomUUID();
  const rl = checkRateLimit(`ip:${clientIp(req)}:agentBugs`, AGENT_LIMIT);
  if (!rl.ok) return rateLimitedResponse(rl.retryAfterMs);
  const gate = agentGate(req);
  if ("response" in gate) return gate.response;
  const url = new URL(req.url);
  const status = url.searchParams.get("status") ?? "new";
  const limit = Number(url.searchParams.get("limit") ?? "20");
  try {
    const bugs = await listBugs(restClient(gate.deps), status, Number.isFinite(limit) ? limit : 20);
    return Response.json({ bugs });
  } catch (err) {
    log.error({ requestId, err }, "agent bugs list failed");
    return json(502, "upstream_error", err instanceof Error ? err.message : "The reports couldn't be read.");
  }
}
