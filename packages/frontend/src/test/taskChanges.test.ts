import { expect, it, vi } from "vitest";
import * as state from "../lib/moduleState";

const { stop, listen } = vi.hoisted(() => {
  const stop = vi.fn();
  return { stop, listen: vi.fn(() => stop) };
});
vi.mock("../lib/liveInvalidation", () => ({ register: listen }));
vi.mock("../lib/data/syncEngine", () => ({ syncForChange: vi.fn() }));

it("opens one task stream on demand, releases it and can subscribe after page cleanup", async () => {
  const registrations = vi.spyOn(state, "registerModuleState");
  const { subscribeTasksChanged } = await import("../lib/data/taskChanges");
  const taskCleanup = expect.objectContaining({ name: "taskChanges", scope: "page" });
  expect(registrations).not.toHaveBeenCalledWith(taskCleanup);
  expect(listen).not.toHaveBeenCalled();

  const first = subscribeTasksChanged(() => true);
  const second = subscribeTasksChanged(() => false);
  expect(registrations).toHaveBeenCalledWith(taskCleanup);
  expect(listen).toHaveBeenCalledOnce();
  first();
  expect(stop).not.toHaveBeenCalled();
  second();
  expect(stop).toHaveBeenCalledOnce();

  subscribeTasksChanged(() => true);
  await state.clearModuleState("workspace");
  expect(stop).toHaveBeenCalledOnce();
  await state.clearModuleState("all");
  expect(stop).toHaveBeenCalledTimes(2);
  const last = subscribeTasksChanged(() => false);
  expect(listen).toHaveBeenCalledTimes(3);
  last();
  expect(stop).toHaveBeenCalledTimes(3);
});
