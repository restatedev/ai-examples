# Configuration

What the agent is, its models, base instructions and limits, is set in code
in `packages/libs/core/src/agent-config.ts`. Its built-in tools are Restate Harness
tools in `src/tools/`, registered in `src/tools/index.ts`; adding one is a new
`tool` or `asyncTool` and a line there. What the model needs to know about a
tool belongs in its `description`.

## Environment

The agent service reads these environment variables:

| Variable | Purpose |
| --- | --- |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, `XAI_API_KEY`, `DEEPSEEK_API_KEY` | The API key of each provider the configured models use; see [models](#models) |
| `OPENAI_COMPATIBLE_BASE_URL`, `OPENAI_COMPATIBLE_API_KEY` | The server for `openai-compatible` models, and its key if it needs one |
| `MCP_SERVERS_JSON` | MCP servers the agents may use; see below |
| `SANDBOX_PROVIDER` | `local` (default) or `modal`, which also needs `MODAL_TOKEN_ID` and `MODAL_TOKEN_SECRET` |
| `MODAL_APP_NAME`, `MODAL_SANDBOX_NAMESPACE`, `MODAL_SANDBOX_IMAGE`, `MODAL_SANDBOX_TIMEOUT_MS` | Optional Modal settings; see [sandboxes](sandboxes.md) |
| `AGENT_MODEL`, `GUARDRAIL_MODEL`, `COMPACTOR_MODEL` | Override the agent, guardrail and compactor models, as `provider:model`; see [models](#models) |
| `AGENT_MODEL_MAX_OUTPUT_TOKENS` | The most tokens one model reply may use. Unset, the default, the model's provider picks the limit. A reply cut off at the limit fails the turn |
| `AGENT_MAX_STEPS`, `AGENT_MAX_TOOL_CALLS` | Restate Harness limits for one turn (default 50 steps, 1,000 tool calls) |
| `AGENT_CONTEXT_WINDOW`, `AGENT_COMPACT_AT_TOKENS` | The agent model's context window, and the context size at which a turn summarizes its older messages. The conversation stores the summary, and later turns start from it (default 400,000 and 240,000 tokens) |
| `RESTATE_ADMIN_URL`, `RESTATE_ADMIN_TOKEN` | Admin API used to discover Restate handlers as tools |
| `CALLBACK_BASE_URL` | Restate ingress as callers of `createCallback` URLs reach it (default `http://localhost:8080`) |
| `SKILLS_REPOSITORY` | A public GitHub repository of skills, as `owner/repo` or `owner/repo#ref`, such as `restatedev/skills`. Every `SKILL.md` in it becomes a skill any agent can load. Unset means no skills |

## Models

`agentConfig.models` names three models, as `provider:model`: the agent
model, the guardrail model and the compactor. The three may use different
providers:

| Provider | Models from | Needs |
| --- | --- | --- |
| `openai` | OpenAI | `OPENAI_API_KEY` |
| `anthropic` | Anthropic | `ANTHROPIC_API_KEY` |
| `google` | Google Gemini | `GOOGLE_GENERATIVE_AI_API_KEY` |
| `xai` | xAI Grok | `XAI_API_KEY` |
| `deepseek` | DeepSeek | `DEEPSEEK_API_KEY` |
| `openai-compatible` | Any server with the OpenAI chat completions API | `OPENAI_COMPATIBLE_BASE_URL`, and `OPENAI_COMPATIBLE_API_KEY` if the server needs one |

```ts
models: {
  agent: "anthropic:claude-sonnet-5",
  guardrail: "openai:gpt-5.6-terra",
  compactor: "google:gemini-3.8-flash",
},
```

Each can also be set from the environment without editing the code:
`AGENT_MODEL`, `GUARDRAIL_MODEL` and `COMPACTOR_MODEL` override the agent,
guardrail and compactor models, and an unset or empty variable keeps the
default from `agent-config.ts`. The service reads them at startup.

```sh
export AGENT_MODEL=anthropic:claude-sonnet-5
export COMPACTOR_MODEL=google:gemini-3.8-flash
```

Only the providers in use need an API key. Each model is created on its first
call, so a missing key or base URL fails that call, not the service's startup.
When the agent model changes, set `AGENT_CONTEXT_WINDOW` to its context window.

`openai-compatible` runs open models: on your own hardware with Ollama, vLLM
or LM Studio, or hosted by a router such as OpenRouter or Together.
Everything after the first colon is the server's model name, so Ollama's
`qwen3:32b` is `openai-compatible:qwen3:32b`:

```sh
export OPENAI_COMPATIBLE_BASE_URL=http://localhost:11434/v1   # Ollama
```

The server must support tool calls and JSON-schema structured output, which
the guardrails use. Small open models follow the tool protocol less reliably
than frontier ones, so try the agent with the model before relying on it.

Restate Harness journals each model call, so a turn that is running when you change
the model keeps the responses it already has. The conversation keeps each
provider's reasoning data as Restate Harness saved it; providers ignore reasoning
from another provider.

To add another provider, add it to `PROVIDERS` in `src/model/provider.ts`.

## MCP servers

MCP servers are configured by the operator on the agent service, not by
agents or clients. Clients can only switch configured servers on or off per
agent.

```sh
export MCP_SERVERS_JSON='[{"id":"example","url":"https://mcp.example.com/mcp","protocol":"stateful","tokenEnv":"EXAMPLE_MCP_TOKEN"}]'
export EXAMPLE_MCP_TOKEN=your-server-token
```

- `protocol` is `stateless` for 2026-07-28 servers or `stateful` for
  2025-era Streamable HTTP servers.
- `tokenEnv` names the environment variable holding a bearer token and must
  end in `_MCP_TOKEN`. Omit it for public servers.
- The token is read from the environment when a call is made. It never enters
  handler inputs, state or the journal.
- Each turn connects to the servers the agent may use with the Restate Harness
  `mcpTools`, and lists each server's tools once. The tools are deferred: the
  model finds them with tool search. A server that fails to connect is left
  out of that turn, and the model is told.
- Tool results are recorded and shown to the model, so only configure
  servers you trust.

## Reference UI

`packages/apps/web`, see [`env.example`](../packages/apps/web/env.example):

| Variable | Purpose |
| --- | --- |
| `RESTATE_INGRESS_URL` | Restate ingress for the UI server (default `http://localhost:8080`) |
| `RESTATE_AUTH_TOKEN` | Bearer token for an authenticated ingress |
| `APP_PUBLIC_URL` | Browser origin when the UI sits behind a proxy; its host becomes the only accepted Host |
| `APP_ALLOWED_HOSTS` | Comma-separated extra Host values to accept, for proxies that rewrite Host |
| `APP_ALLOW_UNTRUSTED_HOSTS` | Set exactly `true` to bypass Host restrictions (default off). Disables DNS-rebinding protection; same-origin write checks still apply. Prefer `APP_PUBLIC_URL` / `APP_ALLOWED_HOSTS`. |
