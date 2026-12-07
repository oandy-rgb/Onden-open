/** Remove items (halves first, then one by one) while `stillFails` holds; returns the smallest list found within `budget` tries. */
export async function shrinkList<T>(items: T[], stillFails: (candidate: T[]) => boolean | Promise<boolean>, budget = 40): Promise<T[]> {
  let best = items;
  let tries = 0;
  for (let size = Math.floor(best.length / 2); size >= 1 && tries < budget; size = Math.floor(size / 2)) {
    for (let start = 0; start < best.length && tries < budget; start += size) {
      const candidate = [...best.slice(0, start), ...best.slice(start + size)];
      if (candidate.length && (tries++, await stillFails(candidate))) { best = candidate; start -= size; }
    }
  }
  return best;
}
