import { z } from "zod";
import { agentGate, replyAsAgent } from "@/lib/server/bugAgent";
import { json } from "@/lib/server/auth";
import { checkRateLimit, clientIp, rateLimitedResponse } from "@/lib/server/rate-limit";
import { parseJsonBody } from "@/lib/server/request";
import { logger } from "@/lib/logger";

const log = logger.child({ module: "agentBugs" });

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The agent polls hourly; a per-IP ceiling only has to stop a guessed-token flood. */
const AGENT_LIMIT = { limit: 60, windowMs: 60_000 };

/** A missing or non-string body becomes "", which replyAsAgent refuses with the same 400 as before. */
const ReplyBody = z.object({ body: z.string().optional().catch(undefined) });

/** POST /api/agent/bugs/<id>/reply {body} — a reply the reporter sees in the app's Bug reports. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = crypto.randomUUID();
  const rl = checkRateLimit(`ip:${clientIp(req)}:agentBugsReply`, AGENT_LIMIT);
  if (!rl.ok) return rateLimitedResponse(rl.retryAfterMs);
  const gate = agentGate(req);
  if ("response" in gate) return gate.response;
  if (!gate.adminId) return json(503, "feature_unavailable", "Replies need BUG_AGENT_ADMIN_ID.");
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return json(400, "invalid_request", "That isn't a report id.");
  const parsed = await parseJsonBody(req, ReplyBody);
  if ("response" in parsed) return parsed.response;
  try {
    const ok = await replyAsAgent(gate.deps, gate.adminId, id, parsed.data.body ?? "");
    return ok ? Response.json({ ok: true }) : json(404, "not_found", "No such report.");
  } catch (err) {
    if (err instanceof TypeError) return json(400, "invalid_request", err.message);
    log.error({ requestId, err }, "agent bug reply failed");
    return json(502, "upstream_error", err instanceof Error ? err.message : "The reply couldn't be sent.");
  }
}
