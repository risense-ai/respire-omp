# Respire for OMP

[简体中文](README.zh-CN.md) | English

A native memory plugin for **omp 18.20.3**, published as `@rsrsai/omp`. It recalls relevant memory titles before each answer, handles explicit storage prefixes, and runs a bounded background storage review after a completed agent run. It only invokes `rsrs --client-only`.

## Install

Requires omp 18.20.3, an installed `rsrs` CLI, and a running Respire host runtime.

```sh
rsrs --version
rsrs --client-only status --json
omp plugin install @rsrsai/omp
```

For local development, use `omp plugin install ./respire-omp`, or load it for one session with `omp --extension ./respire-omp/lib/index.js`. Restart omp after installing or changing the extension. Confirm with `omp plugin list` or `/extensions`.

No `rsrs inject`, AGENTS.md block, skill, MCP server, or custom system prompt is needed. Remove only an older injected Respire block to avoid duplicate instructions.

## Use

Talk normally. Matching memory titles are supplied as hidden request context; the model reads full records on demand.

To save a confirmed fact, start a message with `记：`, `存：`, `记录：`, `记住：`, or `remember:`:

```text
remember: This project's release checklist requires a Windows smoke test.
```

The plugin creates a pending request; the main agent reviews candidates and writes through the guarded `rsrs` CLI. A storage prefix requests saving the stated fact, not executing a task described inside it. Updates and merges are real writes too. Unknown outcomes must be checked read-only, never blindly retried.

Prefix a message with `/nomem` or `#nomem` to skip automatic memory processing for that message only. Inputs that look credential-bearing are not sent to the engine; never submit passwords, tokens, or private keys.

## Behavior

- Up to 5 recall titles and 1500 characters, injected only into model context.
- Stable memory rules through `before_agent_start` without replacing omp's prompt.
- Interactive and RPC input; extension-generated input is ignored.
- At most one detached background review per completed eligible run. Aborted, failed, or continued runs do not start it.
- New input, session switches/branches, and shutdown cancel outstanding work.
- Parent validation before recognized important writes and merges; unverifiable MCP memory writes are denied.
- Only fixed, sanitized failure/pending notices reach the UI; worker prose and transcript content do not.

The background worker uses the current model through `@oh-my-pi/pi-ai`, which is provided by the host package. It may extract one supported fact, perform up to 8 bounded memory calls, and attempt at most one deduplicated write within 30 seconds. It does not start a visible continuation or save whole conversations.

## Update, remove, troubleshoot

```sh
omp plugin install @rsrsai/omp@<version>
omp plugin uninstall @rsrsai/omp
omp plugin doctor
```

Uninstalling preserves the engine and memory library. If recall is unavailable, run `rsrs --version` and `rsrs --client-only status --json` in omp's environment. Resolve missing login, locked libraries, and runtime state through rsrs; the plugin does not manage these. Windows npm shims require PowerShell 7.3+; use `omp --respire-rsrs /path/to/rsrs.exe` to select a native executable.

## Development

```sh
npm ci
npm run check
npm run behavior
npm run verify:package
```

Tests use synthetic model providers and a stub memory engine. No build step or runtime package installation is required by the plugin itself.
