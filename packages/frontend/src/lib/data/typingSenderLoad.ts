// Recorded typing's sender (typingSender.ts) is not part of the boot JS: its code comes when the queue first runs. Not asked on a page
// with no typing records (typingDue.ts).
import { registerModuleState } from "../moduleState";

let loading: Promise<typeof import("./typingSender")> | null = null;
/** One that failed to load is asked for again the next time. */
export const loadTypingSender = () => (loading ??= import("./typingSender").catch((error: unknown) => { loading = null; throw error; })).then((m) => m.typingSender);
registerModuleState({ name: "typingSenderLoad", scope: "page", clear: () => { loading = null; } });
