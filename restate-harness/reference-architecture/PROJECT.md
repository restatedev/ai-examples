# Source map

Start with [README.md](README.md) to run a conversation and
[docs/architecture.md](docs/architecture.md) for how the pieces fit.

## Packages

| Path | Purpose |
| --- | --- |
| `packages/libs/types/src/index.ts` | Zod wire schemas and their types |
| `packages/libs/types/src/services.ts` | The `Agent` and `AgentSession` service contracts |
| `packages/libs/types/src/runtime-notes.ts` | Parser for the runtime notes Restate Harness saves |
| `packages/libs/client/src/index.ts` | Typed client for one agent |
| `packages/libs/core/src` | The Restate services, built on Restate Harness |
| `packages/apps/web` | The Next.js UI and its proxy |

## Core reading order

Paths are relative to `packages/libs/core/src`.

1. `app.ts` serves the two services; `index.ts` exports them.
2. `agent/service.ts` assembles the `Agent` controller from one module per
   concern. `agent/turns.ts` routes messages, keeps the queue and accounts for
   steering; `agent/approvals.ts` lists approval requests and resolves them.
3. `session/service.ts` implements `AgentSession`: `doTurn` and `history`.
   `session/turn.ts` builds and runs the turn's Restate Harness agent;
   `session/conversation.ts`, `session/live.ts` and `session/guardrails.ts`
   supply its conversation, its progress reports, and its guardrail hook.
4. `tools/index.ts` lists the built-in tools and applies the profile's grants;
   each tool is a module in `tools/`.
5. `integrations/` connects MCP servers and Restate handlers as tools.
6. `model/provider.ts` resolves `provider:model` IDs to Restate Harness models;
   `agent-config.ts` holds the models, instructions and limits.
7. `sandbox/` provisions the agent's workspace, locally or on Modal.

## Tests

- `packages/libs/core/test/e2e.test.mjs` runs agents end to end against a
  Restate server and the scripted model in `mock-model.mjs`.
- `packages/libs/core/test/config.test.mjs` covers tool grants, MCP
  configuration, model IDs and runtime notes.
- `packages/apps/web/test` covers the history merge and the transcript rows.
