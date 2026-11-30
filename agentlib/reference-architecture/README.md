# Agent reference architecture

A complete, durable agent application on [Restate](https://restate.dev) and
[agentlib](https://github.com/restatedev/agentlib), Restate's TypeScript agent
harness. It has a chat UI, a controller that queues, steers and interrupts
turns, human approvals and guardrails, memories, schedules, persistent
sub-agents, sandboxes, MCP servers and skills.

Restate makes every step durable, from the moment a message arrives to the
moment the agent's answer is saved: model calls, tool calls, the queue,
approvals, timers and the messages between agents. When the service crashes,
is redeployed, or waits a week for an approval, the work resumes at the step
where it stopped.

Use this project in one of three ways:

- **Run it** to see how far an agent on Restate goes beyond a single agent
  loop.
- **Extend it** into your own agent product: add tools, connect your services,
  and change the UI.
- **Take it apart** and build your own harness on Restate, with or without
  agentlib.

## Why build an agent on Restate

An agent in production is a long-running, stateful process. It waits on
models, tools and people, receives new messages while it works, and must not
lose or repeat work when a process stops. A typical stack assembles this from
a queue, a database for the conversation, a workflow engine for retries, a
scheduler, a pub/sub system for live updates, and locks against concurrent
writes. Restate provides these building blocks as one runtime, so the agent is
a set of ordinary TypeScript handlers.

- **Durable end to end.** Restate journals each step of each handler. After a
  failure, a handler replays its journal and continues with the next step, so
  a completed model call or tool call does not run again. This covers the
  whole flow, not only the agent loop.
- **Steerable while it runs.** Each turn is an invocation with an ID that
  stays valid across restarts. The controller uses it to add a user's message
  to the running turn, to stop the turn, or to deliver an approval decision.
- **Consistent without locks.** Each agent is a pair of Virtual Objects keyed
  by the agent's ID. Restate runs one turn per agent at a time, and runs many
  agents in parallel across service instances.
- **Free while waiting.** A turn that waits for an approval, a timer, a child
  agent or an external callback suspends. No process holds it, and on a
  serverless platform nothing runs until the wait ends.
- **Observable.** The Restate UI shows each turn's journal: every model call,
  tool call, signal and message between agents, with timings and errors.
- **Extensible.** Add tools as code, connect MCP servers, or offer handlers of
  your own Restate services as tools. Send in events from other systems, and
  swap the models, the sandbox and the UI. See [Customize it](#customize-it).

## Durable from the first message to the last

```mermaid
flowchart TB
  client["Web UI, typed client, curl"]
  external["Webhooks and other services"]
  subgraph restate["Restate"]
    agent["Agent (controller)<br/>queue, profile, memories,<br/>schedules, approvals"]
    session["AgentSession<br/>conversation, agentlib run"]
    child["Child agent<br/>its own Agent and AgentSession"]
  end
  model[("Model providers")]
  tools["Sandbox, MCP servers,<br/>your Restate services"]
  client -- "ask, steer, interrupt, approve" --> agent
  client -. "read the conversation" .-> session
  external -- "deliver" --> agent
  agent -- "doTurn" --> session
  session -- "progress, approval<br/>requests, turn end" --> agent
  session -- "delegate a task" --> child
  session <--> model
  session <--> tools
```

The objects inside the Restate box keep their state in Restate, and every
arrow into or between them is a call through Restate. A message takes this
path:

1. **A message arrives.** A client calls `Agent/{agentId}/ask` through
   Restate's ingress, or another system calls `deliver`. Restate persists the
   request before the controller runs, and deduplicates requests that carry
   the same idempotency key, so a client that retries a request does not start
   a second turn.
2. **The controller decides.** `Agent` is a Virtual Object, so its handlers
   run one at a time per agent. When no turn is running, it starts one.
   Otherwise it queues the message, steers the running turn with it, or
   interrupts that turn. The queue, the profile, the memories, the schedules
   and the pending approvals are its state.
3. **The turn runs.** `AgentSession.doTurn` runs one agentlib run. agentlib
   journals each model call and each tool result, and saves the conversation
   after each step, so the UI shows the turn while it runs.
4. **Tools do durable work.** Tool calls run in parallel, each with its own
   journaled steps. A tool can call another Restate service, start a timer,
   wait for an approval, or wait for an external system to call back. Restate
   keeps each wait through restarts.
5. **Agents delegate.** A persistent child agent is another pair of objects.
   The parent sends it a task and waits on an awakeable, which the child's
   controller resolves when the child's turn ends.
6. **The turn ends.** The session reports the end to the controller, which
   starts the next queued message. A schedule is a delayed Restate call to the
   controller, so a firing that comes due while the service is down runs as
   soon as the service is back.

| If the service stops during | When it restarts |
| --- | --- |
| A model call | The call runs again. The turn's earlier model calls and tool results come from the journal. |
| A batch of parallel tool calls | Completed calls keep their results. Only the unfinished calls run again. |
| A wait for an approval, a timer or a child agent | The turn was suspended, and it resumes when the decision, the timer or the child's answer arrives. |
| A message waiting in the queue | The queue is the controller's state, so the message starts the next turn. |
| A schedule's due time | The delayed call fires once the service is back. |

## What's included

| Feature | What you can do |
| --- | --- |
| [Queueing, steering and interruption](docs/architecture.md#steering-and-interruption) | Queue a message while a turn runs, add a message to the running turn, or stop the turn and queue a replacement. |
| [Human approval](docs/architecture.md#approvals-and-guardrails) | Hold a tool call until a person approves it, minutes or weeks later. |
| [Guardrails](docs/architecture.md#approvals-and-guardrails) | Write rules in natural language. A guardrail model checks each tool call against them and allows it, denies it, or asks a person. |
| Parallel and background tools | Run independent tool calls at the same time. Long operations, such as sleeps, callbacks and tasks for child agents, run in the background while the model continues. |
| [Sub-agents](docs/architecture.md#sub-agents) | Fork the agent for a side task, run a research specialist, or create persistent child agents with their own history and sandbox, which you can follow in the UI. |
| Memory | Let the agent save, search and read memories that outlast the conversation. |
| [Schedules](docs/schedules.md) | Schedule one-off or recurring messages, with a policy to queue, steer or interrupt when the agent is busy. |
| [Sandboxes](docs/sandboxes.md) | Read and write files and run commands in a local workspace or a [Modal](https://modal.com) sandbox, which keeps its files between turns. |
| Callbacks | Give an external system a URL to call when its work is done. The agent continues when the call arrives. |
| [MCP servers](docs/configuration.md#mcp-servers) and Restate services as tools | Connect MCP servers, and offer handlers of your own Restate services as tools, granted per agent. |
| Skills | Load skills from a GitHub repository when a task needs them. |
| Code mode and tool search | Let the model write JavaScript that combines tool calls, and find tools in a large catalog without loading every schema. |
| [Long conversations](docs/architecture.md#long-conversations) | Summarize older messages when the context grows, while the UI keeps showing the full history. |
| [Live UI](docs/architecture.md#the-ui) and [typed client](packages/libs/client/README.md) | Follow a running turn, reconnect after a disconnect, and manage the agent's profile, tools, memories, schedules and approvals. |
| [Any model](docs/configuration.md#models) | Use OpenAI, Anthropic, Google, xAI or DeepSeek models, or open models through any OpenAI-compatible server. |

## What Restate, agentlib and the app each provide

The application has three layers. Each builds on the one below it.

| Layer | What it provides |
| --- | --- |
| **Restate**, the runtime | Durable execution with retries, Virtual Objects with their own state, durable calls and delayed calls, signals and awakeables, suspension while waiting, an HTTP ingress with idempotency, and a UI and SQL API to inspect every invocation. |
| **agentlib**, the turn | The agent loop inside one handler: model calls, parallel and background tool calls, the conversation and its compaction, steering and interruption, approvals, guardrail hooks, MCP, Restate services as tools, forks and sub-agents, code mode and tool search. |
| **This app**, the product | Everything around the turn: the controller and its queue, the profile with its tool grants, memories, schedules, persistent child agents, the sandbox's lifecycle, live notifications, a typed client and the web UI. |

The agent service is about 4,000 lines of TypeScript. The turn itself, in
[`session/`](packages/libs/core/src/session), is under 700 lines, because
agentlib runs it.

## Run it

You need Node.js 22 or later, the Restate server and CLI, and an OpenAI API
key. To use another provider, see [models](docs/configuration.md#models).

The project is an npm workspace. Run the following commands from this
directory:

```sh
npm install

# Terminal 1: Restate
npx @restatedev/restate-server

# Terminal 2: the agent service on port 9080, registered with Restate
export OPENAI_API_KEY=your-api-key
npm run dev:service
npx @restatedev/restate deployments register http://localhost:9080
```

Use restate-server 1.8 or later. On restate-server 1.7, set
`RESTATE_EXPERIMENTAL_ENABLE_PROTOCOL_V7=true` when you start the server.

Chat with an agent in the UI: run `npm run dev:ui` in a third terminal and
open [http://127.0.0.1:3000/?agent=demo](http://127.0.0.1:3000/?agent=demo).
Any agent ID works, and the first message creates the agent.

You can also call the agent through the Restate ingress on port 8080:

```sh
# Start a turn, or queue the message while one is running
curl localhost:8080/Agent/demo/ask --json '{"message":"What is the weather in Berlin?"}'

# Add a message to the running turn without stopping its tools
curl localhost:8080/Agent/demo/steer --json '{"message":"Use Fahrenheit"}'

# Stop the running turn
curl localhost:8080/Agent/demo/interrupt --json '{"reason":"Changed my mind"}'

# What the running turn is doing, and what is queued
curl -X POST localhost:8080/Agent/demo/activity

# The conversation, with a record per turn
curl localhost:8080/AgentSession/demo/history --json '{"from":0,"limit":100}'
```

### See durable execution at work

- **Stop the service in the middle of a turn.** Ask the agent to sleep for
  four minutes, then stop `npm run dev:service` and start it again. The turn
  continues where it was. The Restate UI at `http://localhost:9070` shows
  every model call and tool result in the turn's journal.
- **Approve after a restart.** Ask the agent to get your approval before it
  looks up the weather in Paris. While the approval waits in the UI, restart
  the service, then approve. The turn continues from the approval.
- **Miss a schedule.** Ask the agent to remind you in two minutes to stretch,
  and stop the service for three minutes. The reminder starts a turn as soon
  as the service is back.

## Customize it

### Where to change what

| To | Change |
| --- | --- |
| Change the models, the base instructions or the limits | [`agent-config.ts`](packages/libs/core/src/agent-config.ts), or environment variables such as `AGENT_MODEL`; see [configuration](docs/configuration.md) |
| Change an agent's instructions, guardrails or tools | The agent's profile, in the UI's settings or with `updateProfile` |
| Add a tool | A module in [`tools/`](packages/libs/core/src/tools), added to `builtinTools` in [`tools/index.ts`](packages/libs/core/src/tools/index.ts) |
| Offer your own Restate services as tools | Mark their handlers as tools, and grant them in the agent's tool settings |
| Connect MCP servers | `MCP_SERVERS_JSON`; see [MCP servers](docs/configuration.md#mcp-servers) |
| Give agents skills | `SKILLS_REPOSITORY`, a GitHub repository of `SKILL.md` files |
| Run tools in a remote sandbox | `SANDBOX_PROVIDER=modal`, or your own `SandboxProvider`; see [sandboxes](docs/sandboxes.md) |
| Send events from other systems | Call `Agent/{agentId}/deliver` |
| Change what happens around a turn | The controller's modules in [`agent/`](packages/libs/core/src/agent), and their contract in [`types/src/services.ts`](packages/libs/types/src/services.ts) |
| Change the UI, or build your own | [`packages/apps/web`](packages/apps/web), or your own frontend on the [typed client](packages/libs/client/README.md) |

**Add a tool.** A tool is an agentlib tool. agentlib runs an `asyncTool` as
one journaled step, retries it on failure, and reads its result from the
journal on replay:

```ts
// packages/libs/core/src/tools/orders.ts
import {asyncTool} from "@restatedev/agentlib";
import {z} from "zod";

export const lookupOrder = asyncTool({
  description: "Look up an order by its ID.",
  input: z.object({orderId: z.string()}),
  async execute({orderId}, {signal}) {
    const response = await fetch(`https://orders.example.com/orders/${orderId}`, {signal});
    return await response.text();
  },
});
```

Add `lookupOrder` to `builtinTools` in
[`tools/index.ts`](packages/libs/core/src/tools/index.ts). A new agent gets
every built-in tool, and the tool settings in the UI turn each one on or off
per agent.

**Offer a Restate service as a tool.** Any handler registered with Restate can
be a tool, including handlers in other deployments. In the service's options,
give the handler a description and the `restate.dev/agent` metadata key, which
names the tool:

```ts
options: {
  handlers: {
    issueRefund: {
      description: "Refund an order to the customer's original payment method.",
      metadata: {"restate.dev/agent": "issueRefund"},
    },
  },
},
```

The agent reads these handlers from Restate's admin API at the start of each
turn, and uses the ones granted in its tool settings. A call to the tool is a
durable call to the handler, so the handler's own journal and retries apply.

**Send events from other systems.** Any system that can call the Restate
ingress delivers a message with `deliver`, for example a service that receives
webhooks, or a Kafka subscription. `whenBusy` sets what happens when a turn is
running: `queue`, `steer` or `interrupt`.

```sh
curl localhost:8080/Agent/ci-bot/deliver --json '{
  "source": "github",
  "message": "The build of main failed in the integration tests",
  "whenBusy": "queue"
}'
```

### Customize it with a coding agent

The project configures the [Restate plugin](https://github.com/restatedev/skills)
for Claude Code and Codex. Claude Code offers to install it when you open this
directory. For other agents, `npx skills add restatedev/skills` installs the
skills without the documentation MCP server. The plugin connects the Restate
documentation MCP server and adds these skills:

- `restate-agentlib`: agentlib's tools, conversations, approvals, guardrails,
  live controls and multi-agent patterns.
- `restate-gen-sdk`: the generator SDK this app is written in, from handlers
  and state to signals and concurrent tasks.
- `building-restate-services`: Restate services in general, with design,
  debugging and the Restate CLI.

Describe the change in terms of the app, and let the coding agent find the
files. For example:

- "Add a `refundOrder` tool that calls our payments API, and require a
  person's approval for refunds over 100 euros."
- "Deliver failed CI runs from a GitHub webhook to the agent `ci-bot`, and
  queue them while a turn runs."
- "Add users: authenticate requests in the web app's proxy, and key each
  agent by the user's ID and a conversation ID."

### Build your own harness on Restate

agentlib is one way to run a turn. The rest of the app does not depend on it:
the controller, the queue, the schedules, the approvals list, the
notifications, the client and the UI talk to the turn through a small
contract.

- The controller starts a turn by sending `AgentSession.doTurn`.
- The turn reports to the controller with `turnProgress`, `requestApproval`
  and `turnEnded`.
- The controller steers and interrupts the turn with the Restate signals
  `steering` and `interrupt`.

agentlib is used only in [`session/`](packages/libs/core/src/session),
[`tools/`](packages/libs/core/src/tools),
[`integrations/`](packages/libs/core/src/integrations) and
[`model/`](packages/libs/core/src/model). To run turns on your own loop or
another agent framework, replace the agentlib run in
[`session/turn.ts`](packages/libs/core/src/session/turn.ts) and the
conversation, progress and guardrail modules next to it, and keep the
contract. The UI renders agentlib's message format, so a different loop
either saves the same format or adapts
[`runtime-notes.ts`](packages/libs/types/src/runtime-notes.ts) and
[`transcript-entries.ts`](packages/apps/web/src/transcript-entries.ts).

A coding agent with the Restate plugin can do this from a prompt such as:

> Replace agentlib in `packages/libs/core` with a hand-written durable agent
> loop on `@restatedev/restate-sdk-gen` and the Vercel AI SDK. Keep the
> `Agent` controller and the turn contract: `doTurn`, `turnProgress`,
> `requestApproval`, `turnEnded`, and the `steering` and `interrupt` signals.
> Keep the conversation format the web UI reads, and run the end-to-end tests.

The end-to-end tests drive agents through the Restate ingress against a
scripted OpenAI-compatible model, so they check a rebuilt turn against the
same behavior. For a complete example of a hand-written loop, see the
original [agent reference architecture](https://github.com/restatedev/agent),
which has the same controller and session without agentlib.

## Before you run it in production

This project focuses on running and managing agents. It doesn't include:

- **User accounts and authentication.** An agent ID is all a client needs.
  Authenticate requests in front of the Restate ingress and in the web app's
  proxy, and derive agent IDs from the user.
- **Evaluations** of the agent's answers and tool use.

The agent service is a Node.js process that serves its Restate endpoint on
port 9080 (`npm run start:service`). Run it on any container platform and
register it with [Restate Cloud](https://restate.dev/cloud) or your own
Restate cluster. Then review agentlib's
[production checklist](https://docs.restate.dev/agentlib/production-checklist)
for timeouts, retries and limits.

## Project layout

| Path | What it holds |
| --- | --- |
| [`packages/libs/core/src/agent`](packages/libs/core/src/agent) | The `Agent` controller: routing and the queue, approvals, profile, memories, schedules, children, notifications |
| [`packages/libs/core/src/session`](packages/libs/core/src/session) | `AgentSession`: the conversation and the turn |
| [`packages/libs/core/src/tools`](packages/libs/core/src/tools) | The built-in tools, and the registry a turn's tools come from |
| [`packages/libs/core/src/integrations`](packages/libs/core/src/integrations) | MCP servers, Restate services as tools, and skills |
| [`packages/libs/core/src/sandbox`](packages/libs/core/src/sandbox) | The sandbox's lifecycle, and the local and Modal providers |
| [`packages/libs/core/src/agent-config.ts`](packages/libs/core/src/agent-config.ts) | Models, base instructions and limits |
| [`packages/libs/types`](packages/libs/types) | The wire contract: schemas and service definitions |
| [`packages/libs/client`](packages/libs/client) | A typed client for the ingress |
| [`packages/apps/web`](packages/apps/web) | The Next.js UI and its proxy |

[PROJECT.md](PROJECT.md) gives a reading order for the source.

## Tests

```sh
npm test
```

`npm test` builds the `types` and `client` packages, then runs each package's
tests. The core tests start a Restate server, the agent service and a scripted
model, and drive agents through the ingress: tool calls, steering, queueing
and interruption, approvals, memories, a failed turn, a child agent and
schedules. They need `restate-server` on the `PATH`, and are skipped without
it. Run `npm run build` to type-check all packages and build the UI, and
`npm run lint` to check the code with oxlint and oxfmt.

## Learn more

- [Architecture](docs/architecture.md): the controller and the session, a
  turn's flow, steering, approvals, sub-agents and the UI.
- [Configuration](docs/configuration.md): models, limits, MCP servers and the
  environment.
- [Sandboxes](docs/sandboxes.md) and [schedules](docs/schedules.md).
- [Compared with the original reference](docs/compared-with-reference.md):
  what changed when the architecture moved to agentlib.
- [agentlib documentation](https://docs.restate.dev/agentlib) and its
  [numbered tutorial](https://github.com/restatedev/agentlib/tree/main/packages/examples).
