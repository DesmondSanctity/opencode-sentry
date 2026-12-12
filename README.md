# opencode-sentry

Sentry Agent Tracing for [opencode](https://github.com/anomalyco/opencode). Every opencode session shows up in Sentry's AI views: each user turn, model call and tool call, with tokens, cache hits, cost, errors and, if you opt in, the full conversation.

It's an opencode plugin, so it works with stock opencode and any provider opencode supports. No fork, no proxy, no per-provider code.

## Why

opencode can already export OpenTelemetry traces. Pointed at Sentry, one short session sends about 1,500 spans, nearly all internal plumbing (`KV.get`, `sql.transaction`, `Session.get`). The model calls are in there, but they carry no `sentry.op`, so Sentry's Agents dashboard stays empty.

This plugin sends a small set of correctly typed spans instead, following the OpenTelemetry GenAI conventions and Sentry's AI attribute names.

## What you get in Sentry

One trace per user turn:

```
invoke_agent build                 one user turn
├── chat glm-5.3-flash             one model call: tokens, cache, finish reason, time to first chunk
├── execute_tool read              one tool call: status, error type
├── chat glm-5.3-flash
├── invoke_agent explore           a subagent, nested in the turn that started it
│   ├── chat glm-5.3-flash
│   └── execute_tool grep
└── chat glm-5.3-flash
```

| Sentry view | What fills it |
|---|---|
| **Agents** | `invoke_agent` spans, split by opencode agent (`build`, `explore`, `general`, …) |
| **LLM calls** | `chat` spans: model, provider, input / cached / output / reasoning tokens, cost |
| **Tools** | `execute_tool` spans: duration, failures, error type |
| **Traces** | the waterfall of each turn, subagents included |
| **Conversations** | every turn of an opencode session, subagents included, grouped by `gen_ai.conversation.id` |

## Install

You need opencode 2.5.1 or later and a Sentry project. Its DSN is under **Project Settings → Client Keys (DSN)**.

Add the plugin to `opencode.json`, either in your project or in `~/.config/opencode/`. opencode installs it from npm on first start:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["opencode-sentry"]
}
```

Set the DSN, then run opencode as usual:

```bash
export SENTRY_DSN="https://<key>@o<org>.ingest.us.sentry.io/<project>"
```

Without a DSN the plugin stays inactive.

To use a local checkout instead, put the absolute path to its `plugin` directory in `plugins`.

## Configuration

Options can go in `opencode.json` or in environment variables. Options in `opencode.json` win.

```json
{
  "plugins": [
    {
      "package": "opencode-sentry",
      "options": { "captureContent": true, "environment": "dev", "tags": { "team": "platform" } }
    }
  ]
}
```

| Option | Environment variable | Default | |
|---|---|---|---|
| `dsn` | `SENTRY_DSN` | none | The plugin does nothing without it |
| `captureContent` | `OPENCODE_SENTRY_CAPTURE_CONTENT` | `false` | Send prompts, responses and tool I/O. See [Privacy](#privacy) |
| `maxAttributeBytes` | | `8192` | Size cap per content attribute; minimum 256 |
| `sampleRate` | `SENTRY_TRACES_SAMPLE_RATE` | `1` | Share of turns to send, 0 to 1 |
| `environment` | `SENTRY_ENVIRONMENT` | none | Sentry environment |
| `release` | `SENTRY_RELEASE` | none | Sentry release |
| `tags` | `OPENCODE_SENTRY_TAGS` | none | Added to every span. The variable takes `key=value,key=value` |
| `debug` | `OPENCODE_SENTRY_DEBUG` | `false` | Sentry SDK debug logging |

## Privacy

**By default, no content leaves your machine.** The plugin sends structure and numbers:
- span names, timings and status
- model and provider names
- agent and tool names
- token counts and cost
- opencode session IDs
- error messages from failed model and tool calls (these can include file paths)

**With `captureContent` on**, it also sends:
- the user prompt and the model's answer
- the full request messages, system instructions and tool definitions
- reasoning text
- tool arguments and results

Before sending, it redacts common secret shapes:
- OpenAI-style `sk-` keys
- GitHub tokens
- AWS access key IDs
- Slack tokens
- bearer tokens
- PEM private keys

Each attribute is capped at `maxAttributeBytes`. Redaction is a safety net, not a guarantee: only turn content capture on for code you're allowed to send to Sentry.

## How it works

The plugin runs inside the opencode server, through opencode's plugin API:
- **Session hooks** say when a turn starts and when a model request is built.
- **Tool hooks** wrap every tool call.
- **Session events** carry each model call's usage, finish reason and errors.

The plugin turns these into spans and sends them with the Sentry Node SDK. The SDK's default integrations are off, so it never patches anything in opencode.

| File | Responsibility |
|---|---|
| [`index.ts`](plugin/src/index.ts) | Wires opencode's hooks and events to the tracer; guards every handler |
| [`opencode.ts`](plugin/src/opencode.ts) | The only place that reads opencode's payloads: validates them into typed signals |
| [`tracer.ts`](plugin/src/tracer.ts) | Turns signals into spans: per-session state, nesting, outcomes |
| [`usage.ts`](plugin/src/usage.ts) | Maps opencode's token usage to GenAI attributes |
| [`content.ts`](plugin/src/content.ts) | Content capture: GenAI message format, redaction, size caps |
| [`sentry-sink.ts`](plugin/src/sentry-sink.ts) | The only place that talks to Sentry |
| [`config.ts`](plugin/src/config.ts) | Options and environment into one validated config |

Details that aren't obvious:
- **Input tokens include cached ones.** opencode reports cached tokens separately from input; Sentry expects input to be the total. Passed through as-is, the cache-hit rate would look about 30× worse than it is.
- **Model calls end when streaming ends,** not when their usage arrives. opencode reports usage only after the call's tools finish.
- **Model calls are matched by opencode's request ID,** not by arrival order. Hooks arrive before events, and a subagent's next call can start before the previous call's usage lands.
- **Subagents nest under the turn that started them,** not under the tool call. The `subagent` tool returns in milliseconds and the child session runs in the background.
- **Cost comes two ways:**
  - Sentry estimates it from the model's price.
  - opencode's own figure is in `opencode.cost_usd`. It's `0` for subscriptions and local models.
- **A turn still open when the plugin stops** (opencode exits mid-turn, or hot-reloads the plugin) ends with `opencode.turn.outcome = plugin_unloaded`.

**The plugin must never break or slow down opencode.** Every hook and event handler is guarded. Each distinct error is logged once, then swallowed. Nothing waits on the network.

## Benchmark

[`bench/`](bench) runs stock opencode with the plugin on five real tasks in [go-flush](https://github.com/DesmondSanctity/go-flush), a small Go CLI. Each task has a hidden Go test or shell check that decides pass or fail. Run attributes are tagged (`bench.label`, `bench.task`, `bench.run`, `bench.fix`), so runs can be compared in Sentry.

| Task | What it asks for |
|---|---|
| `fresh-clone-build` | Make a fresh clone build (`go.sum` was git-ignored) |
| `severity-no-update` | Don't report an update severity when versions are equal |
| `license-detection` | Make license detection correct and deterministic |
| `osv-errors` | Report OSV failures and every vulnerability, not just the first |
| `add-tests` | Write the project's first unit tests without changing `main.go` |

It needs `opencode`, `go`, `jq` and a `SENTRY_DSN` in `.env`:

```bash
bench/run.sh baseline                                  # every task, 3 runs each
BENCH_RUNS=8 bench/run.sh baseline license-detection   # one task, 8 runs
BENCH_FIX=agents-md bench/run.sh after                 # same, with bench/fixes/agents-md applied first
bench/detours.sh baseline after                        # count each run's detours
```

Results go to `runs/bench/<label>/results.jsonl`, one line per run.

**What the traces showed** (`opencode-go/glm-5.3-flash`, 25 runs per side):
- Every run passed, but the same task varied up to 5× in tokens between runs.
- The expensive runs were checking their work outside the project's tests:
  - running the real CLI
  - scratch projects in `/tmp`
  - downloading reference texts
- Adding an `AGENTS.md` that says how go-flush is tested stopped those detours. In the two heaviest tasks, tool calls into `/tmp` went from 50 to 0, and real CLI runs from 25 to 3.
- Total cost didn't fall (+5%): the agent spent the saved calls writing tests and running `make lint`. The work got better for the same money.

## Development

```bash
cd plugin
npm install
npm run check     # typecheck, lint, format check, tests
```

Tests run on payloads recorded from real opencode sessions, in [`plugin/test/fixtures`](plugin/test/fixtures).

To try a change end to end, run `scripts/trace.sh [provider/model]`. It runs opencode with the local plugin on a small sandbox task and sends the traces to the DSN in `.env`.

To release, bump `version` in `plugin/package.json`, commit, then push a matching tag. GitHub Actions checks the package and publishes it to npm with provenance, through npm trusted publishing:

```bash
git tag v0.1.1 && git push origin v0.1.1
```

Don't edit `plugin/src` while opencode is running with it. opencode hot-reloads the plugin, which splits the turn in progress in two.

## License

[MIT](LICENSE)
