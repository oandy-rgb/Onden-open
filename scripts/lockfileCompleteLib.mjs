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
