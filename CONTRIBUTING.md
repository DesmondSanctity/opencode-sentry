# Contributing

## Setup

You need Node.js 22 or later. To try changes end to end you also need opencode 2.5.1 or later and a Sentry project.

```bash
cd plugin
npm install
npm run check     # typecheck, lint, format check, tests
```

`npm run check` must pass before a change is ready. CI runs it on every push to `main` and on every pull request.

## Trying a change end to end

Put your DSN in `.env` (copy `.env.example`), then run:

```bash
scripts/trace.sh [provider/model]
```

It runs stock opencode with the local plugin on a small sandbox task and sends the traces to your Sentry project.

To see what stock opencode sends without the plugin, run `scripts/stock-tracing.sh`. It points opencode's built-in OpenTelemetry export at the same Sentry project, so you can compare the two in Sentry.

Don't edit `plugin/src` while opencode is running with it. opencode hot-reloads the plugin, which splits the turn in progress in two.

## Guidelines

- **The plugin must never break or slow down opencode.** Every hook and event handler is guarded, nothing waits on the network, and failures are logged once and swallowed.
- **Content is never sent unless `captureContent` is on.** That covers prompts, code and tool I/O.
- **Follow the standards exactly:** the OpenTelemetry GenAI semantic conventions and Sentry's attribute names.
- **Data from opencode is `unknown` until validated.** Payloads are parsed into typed signals in one place, `src/opencode.ts`.
- **Strict TypeScript.** No `any`, no non-null `!`, and no `as` casts except at a documented boundary.
- **Small modules, pure logic.** Side effects (the Sentry SDK, opencode hooks) stay at the edges.
- **Comments explain why, not what.** A comment is for a constraint or quirk the code can't show.
- **Tests use real payloads** recorded from opencode sessions, in `plugin/test/fixtures`. Test behaviour through public functions. A bug fix comes with a test that fails without it.

## Test fixtures

`plugin/test/fixtures/subagent-run.jsonl` is a real opencode session on the `sandbox/calc` task, with a subagent. It was recorded with a throwaway plugin that wrote every hook call and bus event opencode passed it to a JSONL file, one line per record with the milliseconds since recording started. The log was then trimmed to session hooks, tool hooks and `session.*` events, and local paths were replaced with `/work` and `/home/user`.

To cover a case the fixture doesn't have, such as compaction or a retry, record a session the same way and check the file for anything private before committing it, since a recording holds the session's prompts, code and tool output.

## Releasing

Releases are published to npm by GitHub Actions, through npm trusted publishing: no npm token is stored, and the package gets provenance.

1. Bump `version` in `plugin/package.json` and `plugin/package-lock.json`, add the release to `CHANGELOG.md`, and commit.
2. Push a tag that matches the version:

```bash
git tag v0.1.1 && git push origin v0.1.1
```

The `Publish` workflow checks that the tag matches the package version and that `CHANGELOG.md` has an entry for it, runs `npm run check`, publishes to npm, then creates the GitHub release with that changelog entry as its notes.
