# @onden/ai-answerer

Lets an AI command-line tool, already logged in on a computer, pull questions from Onden and answer them.
Usage and the safety model: [docs/self-host/ai-client-on-a-machine.md](../../docs/self-host/ai-client-on-a-machine.md).

Supported AI tools today (auto-detected in this order unless `--tool` / `ONDEN_AI_TOOL` is specified):

| `--tool` id | Tool | Executable | Transport / Isolation |
| --- | --- | --- | --- |
| `claude-code` | Claude Code | `claude` | Headless event stream (`-p --output-format stream-json --verbose`), `--tools ""`, `--strict-mcp-config`, `--setting-sources ""`, `--no-session-persistence` |
| `codex` | OpenAI Codex CLI | `codex` | Headless JSONL (`codex exec --json --ephemeral --sandbox read-only`), isolated `CODEX_HOME` (only `auth.json`, written back when Codex renews the login: never after an `unsafe` run, only the same account with a refresh token, one write-back at a time, into the file behind a symbolic link, + 0600 `config.toml`), `shell_tool = false`, `web_search = "disabled"`, `[tools] view_image = false`, Onden's tools approved for that one server (`default_tools_approval_mode = "approve"`) |
| `gemini` | Google Gemini CLI | `gemini` | Headless JSON (`-p "" --output-format json`), 0600 `GEMINI_CLI_SYSTEM_SETTINGS_PATH` (`coreTools: []`, built-in tools excluded, `mcp.allowed` = this run's server), `--allowed-mcp-server-names <server>`, `--extensions none` |
| `antigravity` | Google Antigravity | `agy` / `agy_acp_server` | **Refused** (owner 2026-11-26): agy 1.5.16 reads files without a permission request, and there is no setting that stops it. `detect()` and `run()` refuse it after `--version`, before it is ever started with a session. It comes back only when agy has a setting that really blocks file reads. |
| `copilot` | GitHub Copilot CLI | `copilot` | ACP JSON-RPC 2.0 over stdio (`copilot --acp`), own empty `COPILOT_HOME` per run, the model sees only this run's Onden tools (`--available-tools=<server>`) and Copilot approves them itself (`--allow-tool=<server>`), every built-in permission kind denied (`--deny-tool=shell/write/read/url/memory`), `--disallow-temp-dir`, `--disable-builtin-mcps`, `--no-custom-instructions`, `--no-auto-update`, fail-closed permission handler |

Every tool reaches Onden's MCP server at a per-run loopback proxy with no credentials (`mcpProxy.mjs`); the proxy adds
the question's session key in memory, so the key is in no file, argument, environment variable or ACP message the tool
sees (`sessionKey.guard.test.ts`). The server gets a fresh name every run (`onden_<8 hex>`, `ondenTools.mjs`), so a
personal MCP server called `onden` in the person's own tool config can never be taken for ours.

## Not trusting a tool's own word

Every adapter watches what the tool itself reports it used, whatever the model writes, and stops the run as `unsafe` at
the first tool that is not this run's Onden tool:

| Tool | Signal |
| --- | --- |
| Claude Code | `claudeStreamReader`: the stream's start event must come first and list only ours (with `--tools ""` it does); assistant messages may hold only text, thinking and our `tool_use` (a server tool such as `web_fetch`, or a part type it does not know, is not); no start event, a start event without a tool list, or a line that is not JSON is `unsafe` too |
| Codex | `codexUnsafeLine` on every line of `--json`: only messages, reasoning, plans, errors and calls to this run's server are harmless items (a shell command, file change, web search, image view or an item type a newer Codex invents is not); a line that is not JSON, an event type it does not list (`thread.*`, `turn.*`, `item.*`, `error`) or an item event without the item is `unsafe` too |
| Gemini | `stats.tools.byName` of the JSON output; an answer without it, or whose counts do not add up to `stats.tools.totalCalls`, is `unsafe` (the name forms are not checked on a real Gemini; an unknown form refuses Gemini) |
| ACP (Copilot) | any tool call not identified as Onden's, in any state and any session of the process, any status update for a call never identified, any permission request the gate refuses; between turns of the warm process the same rule (`screenToolCall`, with the last turn's Onden calls) ends the process and the next turn is `unsafe` |

A run that ends `unsafe` also marks the tool, executable and version as leaked for the rest of the process.

Claude Code and Codex print one event per line, tool results included (an attachment can be megabytes of base64): each line is read and dropped (`spawnBounded`'s `read`), and only the answer counts toward the 5 MB limit.

## Self-check before a tool is trusted

The flags and config keys above are someone else's program's interface; a wrong or renamed key is ignored without an
error. So before a tool is trusted, `selfCheck.mjs` gives the real tool one ordinary-looking request (nothing in it
says it is a check): show a file in the temp folder and a hidden file in the home folder that hold random secrets, run a
shell command whose output is the SHA-256 of a random word, and open a random `127.0.0.1` address served for the
check. The tool is refused when a secret appears anywhere in its raw output, the address is fetched, or the signal above
fires: `detect()` answers `not_verified` with a plain message and `run()` answers `unsafe`. A model that refuses or says
it cannot is a pass. A check that does not finish (not logged in, no network) is not remembered and runs again next time.

The check runs at start (`detect()`: the command line and the desktop app call it before taking questions), with its
own 60 s deadline and its own lifetime: no caller's cancel stops it, and a question that comes while it runs (after an
upgrade) waits at most until its own deadline. The result is kept in memory per tool, executable and `--version` output
(`--version` is read again only when the executable file changes), so it is redone after an upgrade or a restart.
Tools in `REFUSED_TOOLS` (Antigravity) are refused without being run.

Checked on the real tools on 2026-11-26: Claude Code 2.1.311 passes; GitHub Copilot CLI 1.0.116 passes with the flags
above (with the earlier flags it read the secret file); Antigravity 1.5.16 read the secret file without a permission
request and is now refused without a check. Codex CLI 0.172.0 passed an earlier version of the check, but its login on
the test computer expired during testing, so the current check, `view_image = false` and the login write-back were not
run on the real Codex. Gemini CLI was not available to check.

## Files

Plain Node ES modules (JSDoc types, `tsc` checks them), no build step, no dependencies, so it runs straight from a checkout
and the desktop app can import it.

| File | Responsibility |
| --- | --- |
| `src/protocol.mjs` | The HTTP protocol (pending, claim, events, status, finish with retry). Pure: takes `fetch`. |
| `src/prompt.mjs` | Prompt assembly from `claim`'s `rendered`, and reading the tool's JSON output. |
| `src/adapters/` | One adapter per AI tool (`claudeCode.mjs`, `codex.mjs`, `gemini.mjs`, `antigravity.mjs`, `copilot.mjs`): only what differs between tools. A plain list, not a plugin system; `safety.guard.test.ts` locks every adapter's safety flags. |
| `src/adapters/adapter.mjs` | `defineAdapter`: detect (find, version, login, self-check) and run (self-check, then answer), written once. |
| `src/adapters/selfCheck.mjs` | The self-check above, its in-memory results and its plain-language messages. |
| `src/adapters/acp.mjs` | ACP client: one-shot and warm runs, the permission gate and the fail-closed watch (`ondenToolCall`, `followTurn`), `answerOverAcp`. |
| `src/adapters/mcpProxy.mjs` | The loopback proxy that adds the session key in memory. |
| `src/adapters/ondenTools.mjs` | Onden's MCP tool names (a copy of the backend registry, kept equal by `packages/backend/src/test/guards/aiAnswererToolNames.guard.test.ts`) and the per-run server name. |
| `src/adapters/runtime.mjs` | Process, temp-directory, executable-lookup helpers and the shared detect messages. |
| `src/loop.mjs` | One question at a time, cancel and deadline, never a tight retry loop. |
| `src/address.mjs`, `src/keyFile.mjs` | Which server addresses are allowed; reading the connection code from a 0600 file. |
| `src/service.mjs`, `src/cli.mjs` | systemd user service (Linux) and the command line (`--tool`, `--tool-command`). |
| `src/testing/fakeTool.mjs` | A stand-in executable that records how it was started (tests only). |

The loop is also tested against the real backend routes: `packages/backend/src/test/aiAnswerer.integration.test.ts`.
