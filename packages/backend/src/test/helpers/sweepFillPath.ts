// The path of a route as the sweeps send it: `/api/nodes/:id` with the request's params filled in, each one URL-encoded.
// One copy for every sweep (crossWorkspaceWriteSweep, idempotentRetrySweep, writePathClasses).

/** `route` with each `:name` (or `:name{pattern}`) replaced by `params[name]`; a name with no value is a mistake of the request table. */
export function fillPath(route: string, params: Record<string, string> = {}): string {
  return route.replace(/:([A-Za-z_]+)(?:\{[^}]*\})?/g, (_m, name: string) => {
    const v = params[name];
    if (v === undefined) throw new Error(`no value for :${name} in ${route}`);
    return encodeURIComponent(v);
  });
}
