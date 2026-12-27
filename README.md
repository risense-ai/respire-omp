# Respire for OMP

[简体中文](README.zh-CN.md) | English

A native memory plugin for **omp 18.20.3**, published as `@rsrsai/omp`. It recalls relevant memory titles before each answer, handles explicit storage prefixes, and runs a bounded background storage review after a completed agent run. It connects directly to Respire Runtime `/v1/*` using a vendored, zero-dependency HTTP client.

## Install

Requires omp 18.20.3 and a running Respire Runtime with the `/v1/*` memory API. Guarded writes require health identity fields and write-scope enforcement (Respire #215).

```sh
omp plugin install @rsrsai/omp
```

For local development, use `omp plugin install ./respire-omp`, or load it for one session with `omp --extension ./respire-omp/lib/index.js`. Restart omp after installing or changing the extension. Confirm with `omp plugin list` or `/extensions`.

No CLI installation, AGENTS.md block, skill, MCP server, or custom system prompt is needed. Remove an older injected Respire block to avoid duplicate instructions.

The client discovers the main root from `RSRS_DATA_DIR` or `~/.rsrs`, reads `runtime/endpoint.json`, and verifies it against `/v1/health`. If the endpoint is unreachable, it checks `RSRS_RPC_PORT` or port 15169. Invalid metadata, identity mismatches and denied access fail explicitly. Authentication uses `RSRS_RPC_TOKEN` or the root's `runtime/token`; never put credentials in prompts. The old `--respire-rsrs` executable flag has been removed.

## Use

Talk normally. Matching memory titles are supplied as hidden request context; the model reads full records on demand.

To save a confirmed fact, start a message with `记：`, `存：`, `记录：`, `记住：`, or `remember:`:

```text
remember: This project's release checklist requires a Windows smoke test.
```

The plugin creates a pending request; the main agent reviews candidates and uses the plugin's direct tools: `respire_memory` for policy, recall, candidates, bodies, tree/taxonomy and receipts; `respire_memory_remember`, `respire_memory_update` and `respire_memory_merge` for writes. Attachment uses update's `parent_id`. A storage prefix requests saving the stated fact, not executing a task described inside it. Updates and merges are real writes too. Keep the `operation_id` and inspect its receipt and the stored body after an uncertain outcome; never blindly retry.

Prefix a message with `/nomem` or `#nomem` to skip automatic memory processing for that message only. Inputs that look credential-bearing are not sent to the engine; never submit passwords, tokens, or private keys.

## Behavior

- Up to 5 recall titles and 1500 characters, injected only into model context.
- Stable memory rules through `before_agent_start` without replacing omp's prompt.
- Interactive and RPC input; extension-generated input is ignored.
- At most one detached background review per completed eligible run. Aborted, failed, or continued runs do not start it.
- New input, session switches/branches, and shutdown cancel outstanding work.
- Parent validation before important writes and merges; the client rechecks Runtime health and submits the pinned `expected_scope` immediately before mutation. Readonly/off modes cannot write.
- External memory remember/update/attach/extract/forget/restore tools, including namespaced variants, are denied. Only the plugin's exact registered names are exempt. Restore/extract are not exposed because the Runtime contract has no matching endpoints.
- Shell commands mentioning `/v1/memories`, and HTTP mutations whose destination cannot be verified, are denied. Use the direct tools for memory reads too. This conservatively includes other HTTP writes; the guard is not a general shell sandbox and cannot inspect arbitrary scripts, aliases or encoded commands.
- Only fixed, sanitized failure/pending notices reach the UI; worker prose and transcript content do not.

The background worker uses the current model through `@oh-my-pi/pi-ai`, which is provided by the host package. It supports two tracks: a concise process diary stored as `trivial`, followed by one supported reusable fact stored as `important`. Existing topics evolve in place through `update`; new important facts use `remember` with a verified parent and candidate review. Each write is read back, with up to 18 bounded memory calls within 45 seconds. It does not start a visible continuation or save whole conversations.

## Update, remove, troubleshoot

```sh
omp plugin install @rsrsai/omp@<version>
omp plugin uninstall @rsrsai/omp
omp plugin doctor
```

Uninstalling preserves Runtime and the memory library. If recall is unavailable, check Runtime's `/v1/health`, the discovery root and local authentication in omp's environment. Use Respire's account/library UI to sign in or unlock the library; the plugin does not manage accounts or collect passwords. Missing routes, denied access and scope mismatches surface as explicit failures; writes are never automatically retried.

## Development

```sh
npm ci
npm run check
npm run behavior
npm run verify:package
```

Tests use synthetic model providers and an isolated loopback Runtime HTTP fixture, including the `agent_end` auth path, negative-temperature facts, prechecks and unknown writes. They do not establish acceptance against a live Runtime or provider. No build step or runtime package installation is required by the plugin itself.
