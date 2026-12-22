import { expect, it, vi } from "vitest";
import { rememberBranches } from "./siteBranches";

function branchTree() {
  const tree = document.createElement("nav");
  const add = (id: string, open = false) => {
    const branch = document.createElement("details");
    branch.dataset.branch = id;
    branch.open = open;
    tree.append(branch);
    return branch;
  };
  return { tree, current: add("current", true), other: add("other"), third: add("third") };
}

it("restores explicit choices without saving automatic ancestors, even when a different branch changes", async () => {
  const { tree, current, other, third } = branchTree();
  const write = vi.fn();
  rememberBranches(tree, '["other"]', write);
  expect(current.open).toBe(true);
  expect(other.open).toBe(true);
  expect(third.open).toBe(false);
  expect(write).not.toHaveBeenCalled();
  third.open = true;
  await vi.waitFor(() => expect(write).toHaveBeenLastCalledWith('["other","third"]'));
  other.open = false;
  third.open = false;
  await vi.waitFor(() => expect(write).toHaveBeenLastCalledWith(null));
});

it("keeps only IDs of public parents still on the page", () => {
  const { tree, other } = branchTree();
  const write = vi.fn();
  rememberBranches(tree, '["withdrawn","other",42,"other",{"id":"current"}]', write);
  expect(other.open).toBe(true);
  expect(write).toHaveBeenCalledWith('["other"]');
  rememberBranches(null, '["other"]', write);
  expect(write).toHaveBeenLastCalledWith(null);
});

it.each(["broken", "true", "{}"])("ignores unreadable state %s and keeps native controls", (raw) => {
  const { tree, current, other } = branchTree();
  const write = vi.fn();
  rememberBranches(tree, raw, write);
  expect(current.open).toBe(true);
  expect(other.open).toBe(false);
  expect(write).toHaveBeenCalledWith(null);
});
