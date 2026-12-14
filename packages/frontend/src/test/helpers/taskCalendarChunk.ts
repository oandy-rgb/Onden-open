// The Tasks page's calendar (modules/daily TaskCalendar) is a lazy chunk: until it loads, the page body is the
// empty Suspense fallback. Its first import is a cold module load that on a busy machine (CI) takes longer than
// a findBy waits, so a test that left that load to its first findBy failed now and then, whichever test ran first.
// A test file that renders the calendar does both:
//   vi.mock("../modules/daily/day/DayPane", async (original) => (await import("./helpers/taskCalendarChunk")).slowTaskCalendarChunk(original));
//     — the load always outlasts a findBy, so a file that forgets the preload fails every run, not now and then;
//   beforeAll(loadTaskCalendarChunk) — the chunk is loaded before any test, so a findBy waits for the page only.
import { getConfig } from "@testing-library/dom";

export async function slowTaskCalendarChunk<T>(original: () => Promise<T>): Promise<T> {
  await new Promise((resolve) => setTimeout(resolve, getConfig().asyncUtilTimeout + 200));
  return original();
}

export async function loadTaskCalendarChunk(): Promise<void> {
  await import("../../modules/daily/day/DayPane");
}
