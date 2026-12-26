// What a queued write acts on (D45): one reading of every endpoint shape the
// offline queue carries, recorded targets preferred over decoding, and the
// stored form round-tripping (rows from before targets were recorded decode).
import { describe, it, expect } from "vitest";
import { writeTargets, targetIds, targetsEntity, parseStoredTargets, queuedTaskIds, type WriteTarget } from "../lib/pendingWriteTargets";

const N = "00000000-0000-4000-8000-000000000001";
const M = "00000000-0000-4000-8000-000000000002";
const body = (value: unknown) => JSON.stringify(value);

describe("writeTargets: each endpoint shape", () => {
  it.each<[string, string, string, string | null, WriteTarget[]]>([
    ["note create", "POST", "/api/nodes", body({ id: N, title: "t", markdown: `[[${M}]]` }), [{ kind: "node", id: N }]],
    ["note change", "PATCH", `/api/nodes/${N}`, body({ markdown: `onden://node/${M}` }), [{ kind: "node", id: N }]],
    ["note trash", "DELETE", `/api/nodes/${N}`, null, [{ kind: "node", id: N }]],
    ["note promote", "POST", `/api/nodes/${N}/promote`, null, [{ kind: "node", id: N, part: "promote" }]],
    ["note undelete", "POST", `/api/nodes/${N}/undelete`, null, [{ kind: "node", id: N, part: "undelete" }]],
    ["note duplicate", "POST", `/api/nodes/${N}/duplicate`, body({ id: M }),
      [{ kind: "node", id: N, part: "duplicate" }, { kind: "node", id: M }]],
    ["attribute", "PUT", `/api/nodes/${N}/attributes/${encodeURIComponent("due date")}`, body({ value: "x" }),
      [{ kind: "node", id: N, part: "attributes/due date" }]],
    ["ink", "PUT", `/api/nodes/${N}/attributes/ink_data`, body({ value: "{}" }), [{ kind: "node", id: N, part: "attributes/ink_data" }]],
    ["tag apply", "PUT", `/api/nodes/${N}/tags/${M}`, "{}", [{ kind: "node", id: N, part: `tags/${M}` }]],
    ["graph position", "PUT", `/api/nodes/${N}/position`, body({ x: 1 }), [{ kind: "node", id: N, part: "position" }]],
    ["task create", "POST", `/api/nodes/${N}/tasks`, body({ id: "t1", title: "x" }),
      [{ kind: "node", id: N, part: "tasks" }, { kind: "task", id: "t1" }]],
    ["standalone task", "POST", "/api/tasks", body({ id: "t1", title: "x" }), [{ kind: "task", id: "t1" }]],
    ["task written into a note", "POST", "/api/tasks", body({ id: "t1", title: "x", into: { note_id: N } }),
      [{ kind: "node", id: N, part: "tasks" }, { kind: "task", id: "t1" }]],
    ["task change", "PATCH", "/api/tasks/t1", body({ status: "done" }), [{ kind: "task", id: "t1" }]],
    ["edge create", "POST", "/api/edges", body({ id: "e1", source_node_id: N, target_node_id: M }), [{ kind: "edge", id: "e1" }]],
    ["edge delete", "DELETE", "/api/edges/e1", null, [{ kind: "edge", id: "e1" }]],
    ["canvas create", "POST", "/api/canvases", body({ id: "c1", title: "b" }), [{ kind: "canvas", id: "c1" }]],
    ["canvas change", "PATCH", "/api/canvases/c1", body({ title: "b" }), [{ kind: "canvas", id: "c1" }]],
    ["tag board", "PATCH", `/api/boards/${N}`, body({ cards: [] }), [{ kind: "board", id: N }]],
    ["tag create", "POST", "/api/tags", body({ id: N, name: "x" }), [{ kind: "tag", id: N }]],
    ["tag schema", "PATCH", `/api/tags/${N}/schema`, body({}), [{ kind: "tag", id: N, part: "schema" }]],
    ["pointer delete", "DELETE", "/api/pointers/p1", null, [{ kind: "pointer", id: "p1" }]],
    ["feed item save", "POST", "/api/rss/items/a1/save", body({ node_id: N }), [{ kind: "node", id: N }]],
    ["feed subscribe", "POST", "/api/rss/subscribe", body({ url: "https://x" }), []],
    ["query and hash", "PATCH", `/api/nodes/${N}?x=1#y`, body({}), [{ kind: "node", id: N }]],
    ["create, bad body", "POST", "/api/nodes", "{not json", []],
    ["create, no id", "POST", "/api/nodes", body({ title: "t" }), []],
    ["bad escape", "PATCH", "/api/nodes/%E0%A4%A", body({}), []],
    ["not the api", "PATCH", `/nodes/${N}`, body({}), []],
    ["prototype key", "PATCH", "/api/constructor/x", null, []],
  ])("%s", (_name, method, path, requestBody, expected) => {
    expect(writeTargets({ method, path, body: requestBody })).toEqual(expected);
  });
});

describe("reading targets", () => {
  it("prefers the targets recorded at enqueue over the request", () => {
    const recorded: WriteTarget[] = [{ kind: "node", id: M }];
    expect(writeTargets({ method: "PATCH", path: `/api/nodes/${N}`, body: null, targets: recorded })).toBe(recorded);
  });

  it("an id mentioned in a body is not a target", () => {
    const edge = { method: "POST", path: "/api/edges", body: body({ id: "e1", source_node_id: N, target_node_id: M }) };
    const link = { method: "PATCH", path: `/api/nodes/${N}`, body: body({ markdown: `see onden://node/${M}` }) };
    expect(targetIds(edge, "node")).toEqual([]);
    expect(targetIds(link, "node")).toEqual([N]);
  });

  it("tells the entity itself from one of its parts", () => {
    const attribute = { method: "DELETE", path: `/api/nodes/${N}/attributes/k`, body: null };
    expect(targetIds(attribute, "node")).toEqual([N]);
    expect(targetsEntity(attribute, "node", N)).toBe(false);
    expect(targetsEntity({ method: "DELETE", path: `/api/nodes/${N}`, body: null }, "node", N)).toBe(true);
  });

  it("stored targets round-trip; anything unreadable decodes from the request", () => {
    const targets: WriteTarget[] = [{ kind: "node", id: N, part: "tasks" }, { kind: "task", id: "t1" }];
    expect(parseStoredTargets(JSON.stringify(targets))).toEqual(targets);
    expect(parseStoredTargets(JSON.stringify([]))).toEqual([]);
    for (const raw of [null, undefined, "", "{", "{}", JSON.stringify([{ kind: "file", id: "x" }]), JSON.stringify([{ kind: "node" }])]) {
      expect(parseStoredTargets(raw)).toBeUndefined();
    }
  });
});

describe("what a queued write does not act on", () => {
  it.each<[string, string, string, string | null, WriteTarget[]]>([
    ["a path under another root", "PATCH", `/other/nodes/${N}`, body({}), []],
    ["a relative path", "PATCH", `x/api/nodes/${N}`, body({}), []],
    ["a bad escape in a part", "PUT", `/api/nodes/${N}/attributes/%E0%A4%A`, body({}), []],
    ["a feed save that names no note", "POST", "/api/rss/items/a1/save", body({}), []],
    ["another feed item call naming a note", "POST", "/api/rss/items/a1/read", body({ node_id: N }), []],
    ["another feed path ending in save", "POST", "/api/rss/feeds/a1/save", body({ node_id: N }), []],
    ["a change on the whole collection", "PATCH", "/api/nodes", body({ id: N }), []],
    ["a note create whose body mentions `into`", "POST", "/api/nodes", body({ id: N, into: { note_id: M } }), [{ kind: "node", id: N }]],
    ["a task put into an unnamed note", "POST", "/api/tasks", body({ id: "t1", into: { note_id: "" } }), [{ kind: "task", id: "t1" }]],
    ["a task put into a non-id note", "POST", "/api/tasks", body({ id: "t1", into: { note_id: 5 } }), [{ kind: "task", id: "t1" }]],
    ["an empty id", "POST", "/api/nodes", body({ id: "" }), []],
    ["a number id", "POST", "/api/nodes", body({ id: 5 }), []],
    ["a task change naming a new id", "PATCH", `/api/nodes/${N}/tasks`, body({ id: "t1" }), [{ kind: "node", id: N, part: "tasks" }]],
    ["a task create with no id", "POST", `/api/nodes/${N}/tasks`, body({}), [{ kind: "node", id: N, part: "tasks" }]],
    ["a tasks path that is not a note's", "POST", "/api/edges/e1/tasks", body({ id: "t1" }), [{ kind: "edge", id: "e1", part: "tasks" }]],
  ])("%s", (_name, method, path, requestBody, expected) => {
    expect(writeTargets({ method, path, body: requestBody })).toEqual(expected);
  });

  it("only edits of existing tasks count as queued task edits", () => {
    expect(queuedTaskIds([
      { method: "PATCH", path: "/api/tasks/t1", body: body({ status: "done" }) },
      { method: "DELETE", path: "/api/tasks/t2", body: null },
      { method: "POST", path: "/api/tasks", body: body({ id: "t3" }) },
      { method: "PATCH", path: `/api/nodes/${N}`, body: body({ title: "x" }) },
    ])).toEqual(["t1"]);
  });

  it("a duplicate acts on the copy itself and on a part of the original", () => {
    const duplicate = { method: "POST", path: `/api/nodes/${N}/duplicate`, body: body({ id: M }) };
    expect(targetsEntity(duplicate, "node", M)).toBe(true);
    expect(targetsEntity(duplicate, "node", N)).toBe(false);
  });

  it("the same id under another kind is another thing", () => {
    expect(targetsEntity({ method: "DELETE", path: `/api/boards/${N}`, body: null }, "node", N)).toBe(false);
  });

  it("stored targets that are not all targets are decoded again from the request", () => {
    for (const raw of ["[null]", "[5]", JSON.stringify([{ kind: "node", id: "x", part: 5 }]),
      JSON.stringify([{ kind: "node", id: "x" }, { kind: "node" }])]) {
      expect(parseStoredTargets(raw)).toBeUndefined();
    }
  });
});
