// Every dependency a package in package-lock.json asks for must be in the lockfile, where Node would look for it.
// `npm ci` installs exactly what the lockfile lists and does not notice a missing entry; the package that needs it
// then fails only when that code path runs (2026-12-01: @capacitor/cli without `tar`, so `cap sync` died in the APK build).

/** Lockfile paths Node would try for `name`, required from the package at `from` ("" = the root). */
function lookups(from, name) {
  const tried = [];
  let dir = from;
  for (;;) {
    tried.push(`${dir ? `${dir}/` : ""}node_modules/${name}`);
    if (!dir) return tried;
    const nested = dir.lastIndexOf("/node_modules/");
    if (nested >= 0) dir = dir.slice(0, nested);
    else if (dir.startsWith("node_modules/")) dir = "";
    else dir = dir.includes("/") ? dir.slice(0, dir.lastIndexOf("/")) : "";
  }
}

/** "<package path> -> <dependency>" for every required dependency the lockfile cannot supply. Optional and bundled
 *  dependencies are allowed to be absent (platform-specific builds, files shipped inside the package itself). */
export function unresolvedDependencies(lock) {
  const packages = lock.packages ?? {};
  const out = [];
  for (const [path, entry] of Object.entries(packages)) {
    if (entry.link || entry.extraneous) continue;
    const ownPackage = !path.includes("node_modules/");
    const wanted = { ...entry.dependencies, ...(ownPackage ? entry.devDependencies : {}) };
    for (const name of Object.keys(entry.peerDependencies ?? {})) if (!entry.peerDependenciesMeta?.[name]?.optional) wanted[name] = "peer";
    const allowedAbsent = new Set([...Object.keys(entry.optionalDependencies ?? {}), ...(entry.bundleDependencies ?? [])]);
    for (const name of Object.keys(wanted)) {
      if (allowedAbsent.has(name)) continue;
      if (!lookups(path, name).some((candidate) => packages[candidate])) out.push(`${path || "(root)"} -> ${name}`);
    }
  }
  return out;
}

/** The names of the packages `npm ci --workspace=<workspace>` installs: what the root and that workspace need, and what those need. Optional
 *  and peer dependencies count, so a name in the set may still be absent on one platform; a name not in it is never installed. */
export function installedNames(lock, workspace) {
  const packages = lock.packages ?? {};
  const seen = new Set();
  const waiting = ["", workspace];
  while (waiting.length) {
    const path = waiting.pop();
    if (seen.has(path)) continue;
    seen.add(path);
    const entry = packages[path];
    const own = path === "" || path === workspace;
    const wanted = { ...entry.dependencies, ...entry.optionalDependencies, ...entry.peerDependencies, ...(own ? entry.devDependencies : {}) };
    for (const name of Object.keys(wanted)) {
      const found = lookups(path, name).find((candidate) => packages[candidate]);
      if (found) waiting.push(packages[found].link ? packages[found].resolved : found);
    }
  }
  return new Set([...seen].filter((path) => path.includes("node_modules/")).map((path) => path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length)));
}

const REGISTRY = "https://registry.npmjs.org/";

/** "<package path> <why>" for every locked download that is not from the registry with a checksum: a git or plain-URL
 *  dependency, another registry, or no integrity for `npm ci` to check. Workspaces, their links, and files shipped
 *  inside another package (bundled, with no address of their own) have no download. It does not judge which package
 *  was asked for. Throws on a lockfile without `packages` (lockfileVersion 1), which it cannot read. */
export function untrustedSources(lock) {
  if (!lock.packages) throw new Error("this lockfile has no packages list, so its sources cannot be checked");
  return Object.entries(lock.packages).flatMap(([path, entry]) => {
    if (!path.includes("node_modules/") || entry.link || (entry.inBundle && !entry.resolved)) return [];
    if (!entry.resolved?.startsWith(REGISTRY)) return [`${path} comes from ${entry.resolved ?? "nowhere"}`];
    return entry.integrity ? [] : [`${path} has no checksum`];
  });
}
