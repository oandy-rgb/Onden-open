// A Cache Storage for tests, keeping what lib/pdfCopies relies on from the real one: keys() answers in the order of the last
// put (a put of an existing key moves it to the end), and a cache handle opened before caches.delete() writes nowhere afterwards.

type Stored = { headers: Headers; blob: Blob };
const urlOf = (request: Request | string) => (typeof request === "string" ? request : request.url);

export function fakeCaches() {
  const stores = new Map<string, Map<string, Stored>>();
  const state = { /** how many entries fit on the "device": a put past it fails as a full disk does */ room: Infinity };
  const handle = (entries: Map<string, Stored>) => ({
    put: async (request: Request | string, response: Response) => {
      const stored = { headers: new Headers(response.headers), blob: await response.blob() };
      if (!entries.has(urlOf(request)) && entries.size >= state.room) throw new DOMException("full", "QuotaExceededError");
      entries.delete(urlOf(request));
      entries.set(urlOf(request), stored);
    },
    match: async (request: Request | string) => {
      const found = entries.get(urlOf(request));
      return found && { headers: found.headers, blob: async () => found.blob };
    },
    keys: async () => [...entries.keys()].map((url) => ({ url })),
    delete: async (request: Request | string) => entries.delete(urlOf(request)),
  });
  const api = {
    open: async (name: string) => {
      if (!stores.has(name)) stores.set(name, new Map());
      return handle(stores.get(name)!);
    },
    has: async (name: string) => stores.has(name),
    delete: async (name: string) => stores.delete(name),
  };
  return {
    api,
    state,
    /** The file names kept, the longest unviewed first (not the marks of refusals). */
    kept: (name = "onden-pdf-v1") => [...(stores.get(name)?.keys() ?? [])].map((url) => url.split("/").at(-1)!).filter((name) => !name.includes("?")),
  };
}
