import { AnnotationSchema, CheckRequestSchema, LIVE_TIMING } from "@/lib/live/contracts";
import { getLiveModels } from "@/lib/env";
import { enforceInk } from "@/lib/server/billing";
import { streamWithFallback } from "@/lib/server/openrouter";
import { jsonlToEvents, sseResponse, type SseEmit } from "@/lib/server/sse";
import { buildCheckMessages } from "@/lib/server/prompts/check";
import { logOnDeviceReads } from "@/lib/server/ondevice";
import { livePreamble, runChargedStream, sseErrorPayload, withRequestId } from "@/lib/server/live-route";
import { filterAnnotation } from "@/lib/server/live-rules";
import { satPromptBlock, withSatContext } from "@/lib/server/sat/context";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const MAX_ANNOTATIONS = 3;
/** The fallback model's own first-content watchdog (the primary's is `LIVE_TIMING.checkWatchdogMs`). */
const CHECK_FALLBACK_WATCHDOG_MS = 8_000;
/**
 * Every check ends by this long after the request came in, with a `timeout` error frame when the
 * models had not finished: under maxDuration (30 s), so the platform never kills the function
 * mid-stream (no `error` frame, no refund, no event: the iPad saw a check that said nothing).
 */
const CHECK_BUDGET_MS = 25_000;

/** Adapts the fallback stream into text deltas, announcing the active model via `meta`. */
async function* textDeltas(
  events: AsyncIterable<{ type: "model"; model: string } | { type: "text"; text: string }>,
  emit: SseEmit,
  requestId: string,
  onModel: (model: string) => void,
): AsyncGenerator<string> {
  let announced: string | null = null;
  for await (const ev of events) {
    if (ev.type === "model") {
      onModel(ev.model);
      if (announced !== null) emit("meta", { requestId, model: ev.model }); // fallback engaged
      announced = ev.model;
    } else {
      yield ev.text;
    }
  }
}

export async function POST(req: Request) {
  const ctx = await livePreamble(req, "check", "liveCheck", CheckRequestSchema);
  if ("response" in ctx) return ctx.response;
  const { requestId, token, user, log, data, startedAt } = ctx;
  // the iPad's on-device reads since its last check: the server's only sight of them (never prompted)
  if (data.reads?.length) logOnDeviceReads(log, data.reads);

  const models = getLiveModels();

  // Charge ink before opening the stream (a 402/503 JSON body, not SSE). The charge is
  // refunded if the stream fails before the first annotation (runChargedStream), never after.
  const billing = await enforceInk({ token, route: "live/check", requestId, model: models.check, satQuestionId: ctx.satQuestionId, training: ctx.training }, log);
  if ("response" in billing) return withRequestId(billing.response, requestId);

  // the request as parsed, `learner` (the student's recurring mistakes) included
  // an SAT page: the bank's question is the problem (its steps keep Help me on the bank's path)
  const messages = withSatContext(buildCheckMessages(data), await satPromptBlock(ctx));

  const res = sseResponse(
    req,
    async (emit, signal) => {
      let sent = 0;
      await runChargedStream({ userId: user.id, requestId, training: ctx.training }, log, () => sent > 0, async () => {
        let model = models.check;
        emit("meta", { requestId, model });

        const events = streamWithFallback(
          models.check,
          models.checkFallback,
          {
            messages,
            signal,
            temperature: 0,
            reasoningEffort: "minimal",
            maxTokens: 600,
            requestId,
            title: "Agathon Live - check",
          },
          LIVE_TIMING.checkWatchdogMs,
          { fallbackWatchdogMs: CHECK_FALLBACK_WATCHDOG_MS, deadline: startedAt + CHECK_BUDGET_MS },
        );

        let dropped = 0;
        let firstAt: number | null = null;
        const { count, invalid } = await jsonlToEvents(
          textDeltas(events, emit, requestId, (m) => {
            model = m;
          }),
          AnnotationSchema,
          (annotation) => {
            const kept = filterAnnotation(annotation, data);
            if (!kept) {
              dropped++;
              return true;
            }
            if (firstAt === null) firstAt = Date.now();
            emit("annotation", kept);
            sent++;
            return sent < MAX_ANNOTATIONS;
          },
          (line, reason) => log.debug({ reason, line: line.slice(0, 200) }, "dropped invalid annotation line"),
        );

        const ms = Date.now() - startedAt;
        log.info(
          { model, ms, ttfaMs: firstAt === null ? null : firstAt - startedAt, sent, dropped, parsed: count, invalid, lines: data.lines.length, mode: data.mode, crop: Boolean(data.crop), learnerMistakes: data.learner?.recurringMistakes.length ?? 0 },
          "check completed",
        );
        emit("done", { count: sent, ms });
      });
    },
    {
      headers: { "X-Request-Id": requestId },
      onError: (err) => {
        log.error({ error: err instanceof Error ? err.message : String(err), ms: Date.now() - startedAt }, "check failed");
        return { event: "error", data: sseErrorPayload(err) };
      },
    },
  );
  return withRequestId(res, requestId);
}
