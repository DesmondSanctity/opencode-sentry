# Changelog

All notable changes to `opencode-sentry` are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [0.1.1] - 2026-12-12

### Fixed

- README links on the npm package page. They resolved against the `plugin/` folder and pointed to paths that don't exist.

### Changed

- Releases are published from GitHub Actions through npm trusted publishing, with provenance.

## [0.1.0] - 2026-12-12

First release.

### Added

- One `invoke_agent` span per user turn, with `chat` spans for model calls and `execute_tool` spans for tool calls.
- Subagents nested under the turn that started them. Every turn of a session, subagents included, shares one `gen_ai.conversation.id` for Sentry's Conversations view.
- Token usage with cached tokens counted inside input tokens, as Sentry expects. Also cache reads and writes, reasoning tokens, finish reasons, time to first chunk, and opencode's own cost as `opencode.cost_usd`.
- Tool failures as errored spans with `error.type`.
- Opt-in content capture (`captureContent`): prompts, responses, request messages, system instructions, tool definitions and tool I/O. Common secret shapes are redacted, and each attribute is size-capped.
- Configuration through plugin options or environment variables: `dsn`, `captureContent`, `maxAttributeBytes`, `sampleRate`, `environment`, `release`, `tags`, `debug`.
- `opencode.turn.outcome = plugin_unloaded` for turns still open when opencode exits or hot-reloads the plugin.

[0.1.1]: https://github.com/DesmondSanctity/opencode-sentry/compare/0050fb4...v0.1.1
[0.1.0]: https://github.com/DesmondSanctity/opencode-sentry/tree/0050fb4295f5790cfcfc398e5d9bf69bfd9bdff8
