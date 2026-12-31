// collabTabs.egWalker.test.ts again, with recorded typing sent (lib/data/typingDue.ts RECORDS_TYPING).
import { vi } from "vitest";
vi.hoisted(() => { (globalThis as { ondenSendsTyping?: boolean }).ondenSendsTyping = true; });
import "./collabTabs.egWalker.test";
