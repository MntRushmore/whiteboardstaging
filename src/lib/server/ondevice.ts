import type { OnDeviceReadReport } from "@/lib/live/contracts";
import { recordRouteEvent } from "@/lib/server/request";

/**
 * The iPad's on-device reads (docs/ONDEVICE-READER.md), reported on its next check (`CheckRequest.reads`):
 * the lines that never came to /api/live/recognize. One log line with each read, and one app event
 * (`ondevice_reads`, info) with the counts, so the admin console sees the reader at work.
 */
export function logOnDeviceReads(log: { info: (obj: object, msg: string) => void }, reads: OnDeviceReadReport[]): void {
  const sure = reads.filter((r) => r.sure).length;
  const agreed = reads.filter((r) => r.agreed === true).length;
  const disagreed = reads.filter((r) => r.agreed === false).length;
  const ms = reads.map((r) => r.ms).sort((a, b) => a - b);
  const medianMs = Math.round(ms[Math.floor(ms.length / 2)] ?? 0);
  log.info({ reads, count: reads.length, sure, agreed, disagreed, medianMs }, "on-device reads");
  recordRouteEvent(log, {
    level: "info",
    code: "ondevice_reads",
    message: `${reads.length} on-device read(s): ${sure} sure, ${agreed} agreed, ${disagreed} disagreed`,
    meta: { reader: "myscript", count: reads.length, sure, agreed, disagreed, medianMs },
  });
}
