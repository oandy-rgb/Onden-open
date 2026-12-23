// The AI service stand-in the browser app's AI screens use (phoneAiPanel.mjs, layout-audit/screens.mjs): the page's /api/ai/panel-chat* calls
// are answered here (the browser app has no AI role). Used as `context.addInitScript(AI_STAND_IN)`, before the app starts.
// Installed before the app: whatever the app puts on window.fetch (its bridge to the worker) is wrapped, so the
// stand-in AI answers its own paths and everything else goes through untouched.
export const AI_STAND_IN = () => {
  const state = { turns: [], n: 0 };
  window.__ai = state;
  window.__answer = (reply) => { const last = state.turns[state.turns.length - 1]; last.status = "completed"; last.reply = reply; };
  const roles = { roles: [{ actor_id: "r1", handle: "ai", name: "小助手", default_runtime: "mcp", reason: null, model_name: null,
    runtimes: [{ kind: "mcp", available: true, unavailable_reason: null }] },
    { actor_id: 'r2', handle: 'math', name: '數學助教', default_runtime: 'api', reason: null, model_name: 'vision-test',
      runtimes: [{ kind: 'api', available: true, unavailable_reason: null }] }] };
  const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  let real = window.fetch;
  Object.defineProperty(window, "fetch", {
    configurable: true,
    set(next) { real = next; },
    get() {
      return (input, init) => {
        const url = new URL(new Request(input, init).url, location.href);
        const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
        if (url.pathname.startsWith("/api/ai/panel-chat")) {
          if (url.pathname.endsWith("/roles")) return Promise.resolve(json(roles));
          if (method === "POST") {
            const body = JSON.parse(init.body);
            state.lastImage = body.image_jpeg;
            state.lastRole = body.agent_actor_id;
            state.turns.push({ session_id: `s${++state.n}`, text: body.text, status: "queued", fail_code: null, reply: null, runtime: "mcp", agent_name: "小助手",
              created_at: new Date().toISOString(), answerer_seen_at: new Date().toISOString(), scope: { notes: [], tags: [] }, sources: [], suggestions: { pending: 0, accepted: 0, rejected: 0 }, pending: [] });
            return Promise.resolve(json({ session_id: `s${state.n}`, created: true }));
          }
          return Promise.resolve(json({ turns: state.turns }));
        }
        if (url.pathname.endsWith("/cancel") && url.pathname.startsWith("/api/agent-sessions/")) {
          const turn = state.turns.find((t) => url.pathname.includes(t.session_id));
          if (turn) turn.status = "cancelled";
          return Promise.resolve(json({ session: { status: "cancelled" }, changed: true }));
        }
        return real(input, init);
      };
    },
  });
};
