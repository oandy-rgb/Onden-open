export function unresolvedDependencies(lock: { packages?: Record<string, Record<string, unknown>> }): string[];
export function untrustedSources(lock: { packages?: Record<string, Record<string, unknown>> }): string[];
export function installedNames(lock: { packages?: Record<string, Record<string, unknown>> }, workspace: string): Set<string>;
