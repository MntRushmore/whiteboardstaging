import { getDirectReaderAudience } from "@/lib/env";
import { adminStatus } from "@/lib/server/admin";

/**
 * Whether this user's iPad may read straight from Mathpix (docs/IPAD-SPEED.md): everyone with
 * `LIVE_DIRECT_READER=mathpix-session`, only admins with `admins` (one cached lookup), else no one.
 */
export async function directReaderFor(userId: string): Promise<boolean> {
  const audience = getDirectReaderAudience();
  if (audience === "everyone") return true;
  if (audience === "admins") return (await adminStatus(userId)) === true;
  return false;
}
