import { z } from "zod";
import { agentGate, restClient, updateBug } from "@/lib/server/bugAgent";
import { json } from "@/lib/server/auth";
import { checkRateLimit, clientIp, rateLimitedResponse } from "@/lib/server/rate-limit";
import { parseJsonBody } from "@/lib/server/request";
import { logger } from "@/lib/logger";

const log = logger.child({ module: "agentBugs" });

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The agent polls hourly; a per-IP ceiling only has to stop a guessed-token flood. */
const AGENT_LIMIT = { limit: 60, windowMs: 60_000 };

/** Wrong-typed fields are ignored, as before; updateBug checks the status value and the note. */
const PatchBody = z.object({
  status: z.string().optional().catch(undefined),
  note: z.string().optional().catch(undefined),
});

/** PATCH /api/agent/bugs/<id> {status?, note?} — the agent's findings on a report. */
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = crypto.randomUUID();
  const rl = checkRateLimit(`ip:${clientIp(req)}:agentBugsItem`, AGENT_LIMIT);
  if (!rl.ok) return rateLimitedResponse(rl.retryAfterMs);
  const gate = agentGate(req);
  if ("response" in gate) return gate.response;
  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return json(400, "invalid_request", "That isn't a report id.");
  const parsed = await parseJsonBody(req, PatchBody);
  if ("response" in parsed) return parsed.response;
  const body = parsed.data;
  try {
    const bug = await updateBug(restClient(gate.deps), id, { status: body.status, note: body.note }, new Date());
    return bug ? Response.json({ bug }) : json(404, "not_found", "No such report.");
  } catch (err) {
    if (err instanceof TypeError) return json(400, "invalid_request", err.message);
    log.error({ requestId, err }, "agent bug update failed");
    return json(502, "upstream_error", err instanceof Error ? err.message : "The report couldn't be changed.");
  }
}
