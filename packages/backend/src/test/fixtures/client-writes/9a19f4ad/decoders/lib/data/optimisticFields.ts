// @ts-nocheck
// Snapshot of src/lib/data/optimisticFields.ts as released (npm run capture:client-writes); not type-checked here.
/** Pending edits retain their last accepted predecessor. If A and B both fail,
 * B restores the original value, not the rejected value from A. The journal is
 * shared across writer instances and tracks fields independently. */
type Entry = { before: unknown; value: unknown };
const resources = new Map<string, Map<PropertyKey, Entry[]>>();
const answered = new Map<string, Array<() => void>>();

export function optimisticFields<T extends object>(resource: string, before: T, changes: Partial<T>) {
  const fields = resources.get(resource) ?? new Map<PropertyKey, Entry[]>();
  resources.set(resource, fields);
  const edits = new Map<keyof T, Entry>();
  for (const key of Object.keys(changes) as (keyof T)[]) {
    const entry = { before: before[key], value: changes[key] };
    const queue = fields.get(key) ?? [];
    queue.push(entry);
    fields.set(key, queue);
    edits.set(key, entry);
  }
  let settled = false;
  return function settle(accepted: boolean, server: Partial<T> = {}) {
    const expected: Partial<T> = {};
    const replacement: Partial<T> = {};
    if (settled) return { expected, replacement };
    settled = true;
    for (const [key, entry] of edits) {
      const queue = fields.get(key)!;
      const index = queue.indexOf(entry);
      const value = accepted ? (Object.hasOwn(server, key) ? server[key] : entry.value) : entry.before;
      if (index === queue.length - 1) {
        expected[key] = entry.value as T[keyof T];
        replacement[key] = value as T[keyof T];
      } else {
        queue[index + 1]!.before = value;
      }
      queue.splice(index, 1);
      if (!queue.length) fields.delete(key);
    }
    if (!fields.size) {
      resources.delete(resource);
      const waiting = answered.get(resource) ?? [];
      answered.delete(resource);
      for (const resolve of waiting) resolve();
    }
    return { expected, replacement };
  };
}

const NONE: ReadonlySet<PropertyKey> = new Set();

/** The fields of `resource` with an edit still waiting for its answer (asked once per row of every server copy:
 *  no allocation when there is none). */
export function pendingFields(resource: string): ReadonlySet<PropertyKey> {
  const fields = resources.get(resource);
  return fields ? new Set(fields.keys()) : NONE;
}

/** Resolves once no edit of `resource` waits for its answer any more (now, if none does). Each settle runs inside
 *  the writer's answer handling, so whatever waits here sees the row as that answer left it. */
export function whenAnswered(resource: string): Promise<void> {
  if (!resources.has(resource)) return Promise.resolve();
  return new Promise((resolve) => { answered.set(resource, [...(answered.get(resource) ?? []), resolve]); });
}
