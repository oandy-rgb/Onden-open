// happy-dom (20.10) keeps a MutationObserver's callback only through a WeakRef that nothing else holds, so the first
// garbage collection silently ends every observation, which no browser does. This holds the callback for as long as the
// node or the observer still has the listener. jsdom, and a happy-dom without that listener, are left alone.

type Listener = { callback: WeakRef<object> };

const held = new WeakMap<Listener, object | undefined>();

for (let proto = Node.prototype as object; proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto) as object) {
  const observe = Object.getOwnPropertySymbols(proto).find((s) => s.description === "observeMutations");
  if (!observe) continue;
  const methods = proto as Record<symbol, (this: Node, listener: Listener) => void>;
  const original = methods[observe]!;
  methods[observe] = function (listener) {
    if (!held.has(listener)) held.set(listener, listener.callback.deref());
    original.call(this, listener);
  };
}

export {};
