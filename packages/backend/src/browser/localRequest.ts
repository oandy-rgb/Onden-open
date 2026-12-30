// The browser app's own requests to its routes, made by the local session (worker.ts `session.fetchAsLocalUser`): what a
// first open or a start-up step writes is then an ordinary request, with its events and history.
//
//   await requestLocal(fetchLocal, origin, "PATCH", `/api/nodes/${id}`, { hidden: true });  // throws unless 2xx

export type Fetch = (request: Request) => Promise<Response>;

export async function requestLocal<T>(fetchLocal: Fetch, origin: string, method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetchLocal(new Request(new URL(path, origin).href, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }));
  if (!response.ok) throw new Error(`${method} ${path} → ${response.status}`);
  return (await response.json().catch(() => ({}))) as T;
}
