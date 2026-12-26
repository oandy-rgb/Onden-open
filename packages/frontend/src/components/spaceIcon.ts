import { Lock, Users, type LucideIcon } from "lucide-react";
import { isSeenOnlyByMe, type Space } from "../lib/spaces";

/** The lock or the people beside a space: who can see it (isSeenOnlyByMe), not what kind it is. Its own file, so the
 *  icons load with the screens that draw them and not with lib/spaces at boot. */
export function spaceIcon(space: Pick<Space, "kind" | "only_me" | "capabilities"> | undefined): LucideIcon {
  return space && isSeenOnlyByMe(space) ? Lock : Users;
}
