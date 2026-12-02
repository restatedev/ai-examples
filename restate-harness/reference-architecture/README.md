# Agent reference architecture

This project is a complete agent application built on
[Restate](https://restate.dev) and
[Restate Harness](https://docs.restate.dev/harness), Restate's TypeScript agent
harness. You chat with an agent in a web UI while it calls tools, runs
commands in a sandbox, asks you for approval and hands tasks to child agents.
Restate records each step in a journal, so when the service crashes or you
deploy a new version, a turn continues from its last completed step instead
of starting over.

The app also queues, steers and interrupts turns, checks tool calls against
guardrails, keeps memories and schedules, and connects MCP servers and skills.

Use it in one of three ways:

- **Run it** and try to break it: stop the service in the middle of a turn,
  approve a tool call after a restart, or miss a schedule.
- **Extend it** into your own agent product: add tools, connect your services,
  and change the UI.
- **Take it apart** and build your own harness on Restate, with or without
  Restate Harness.

## Why build an agent on Restate

Agents in production run for minutes, sometimes for days. They wait on
models, tools and people, and they receive new messages while they work. When
a process stops halfway through, the agent shouldn't lose its work or repeat a
tool call that already had side effects. You'd typically build this from a
queue, a database for the conversation, a workflow engine for retries, a
scheduler, a pub/sub system for live updates, and locks against concurrent
writes. Restate provides these building blocks in one runtime, so the agent
becomes a set of ordinary TypeScript handlers.

- **Fast, fine-grained durability.** Restate records each step of every handler in a
  journal. After a failure, the handler replays its journal and continues with
  the next step, so completed model calls and tool calls don't run again. The
  same goes for everything around the agent loop: the queue, approvals,
  schedules and messages between agents.
- **Steerable while it runs.** Each turn is an invocation with an ID that
  stays valid across restarts. The controller uses that ID to add a message to
  the running turn, stop it, or deliver an approval decision.
- **Consistent without locks.** Each agent is a pair of Virtual Objects keyed
  by the agent's ID. Restate runs one turn per agent at a time, while different
  agents run in parallel across service instances.
- **Suspended while waiting.** A turn that waits for an approval, a timer, a
  child agent or an external callback suspends. Restate keeps its journal and
  state, but no process holds the turn, so on a serverless platform no
  function runs until the wait ends.
- **Observable.** The Restate UI shows each turn's journal: every model call,
  tool call, signal and message between agents, with timings and errors.
- **Extensible.** Add tools as code, connect MCP servers, or offer handlers of
  your own Restate services as tools. You can also send events from other
  systems to an agent, or swap the models, the sandbox and the UI. See
  [Customize it](#customize-it).

## What's included

| Feature | What you can do |
| --- | --- |
| [Queueing, steering and interruption](docs/architecture.md#steering-and-interruption) | Queue a message while a turn runs, add a message to the running turn, or stop the turn and queue a replacement. |
| [Human approval](docs/architecture.md#approvals-and-guardrails) | Hold a tool call until a person approves it, minutes or weeks later. |
| [Guardrails](docs/architecture.md#approvals-and-guardrails) | Write rules in natural language. A guardrail model checks each tool call against them and allows it, denies it, or asks a person. A guardrail in code shows the same flow without a model: a weather lookup for Paris asks a person. |
| Parallel and background tools | Run independent tool calls at the same time. Long operations, such as sleeps, callbacks and tasks for child agents, run in the background while the model continues. |
| [Sub-agents](docs/architecture.md#sub-agents) | Fork the agent for a side task, run a research specialist, or create persistent child agents with their own history and sandbox, which you can follow in the UI. |
| Memory | Let the agent save, search and read memories that outlast the conversation. |
| [Schedules](docs/schedules.md) | Schedule one-off or recurring messages, with a policy to queue, steer or interrupt when the agent is busy. |
| [Sandboxes](docs/sandboxes.md) | Read and write files and run commands in a local workspace or a [Modal](https://modal.com) sandbox, which keeps its files between turns. |
| Callbacks | Give an external system a URL to call when its work is done. The agent continues when the call arrives. |
| [MCP servers](docs/configuration.md#mcp-servers) and Restate services as tools | Connect MCP servers or offer handlers of your own Restate services as tools, granted per agent. |
| Skills | Load skills from a GitHub repository when a task needs them. |
| Code mode and tool search | Let the model write JavaScript that combines tool calls, and find tools in a large catalog without loading every schema. |
| [Long conversations](docs/architecture.md#long-conversations) | Summarize older messages when the context grows, while the UI keeps showing the full history. |
| [Live UI](docs/architecture.md#the-ui) and [typed client](packages/libs/client/README.md) | Follow a running turn, reconnect after a disconnect, and manage the agent's profile, tools, memories, schedules and approvals. |
| [Any model](docs/configuration.md#models) | Use OpenAI, Anthropic, Google, xAI or DeepSeek models, or open models through any OpenAI-compatible server. |


## Architecture

Each agent is a pair of Restate Virtual Objects: stateful entities that
Restate addresses by key. Both objects use the agent's ID as their key.

- **[`Agent`](packages/libs/core/src/agent/service.ts)**, the controller,
  receives every message for the agent. It keeps track of the running turn,
  the queue, the profile, memories, approvals and schedules.
- **[`AgentSession`](packages/libs/core/src/session/service.ts)** holds the
  conversation and runs the turns. Each turn is one invocation of its
  `doTurn` handler, which runs the agent loop with Restate Harness.

![A client sends messages through Restate to the Agent object. Agent starts and signals turns in the AgentSession object with the same agent ID, and AgentSession reports when a turn ends. AgentSession calls models and tools.](docs/images/architecture.svg)

Clients send their requests to Restate's ingress, which persists each request
before a handler runs. When a client retries a request with the same
idempotency key, Restate attaches the retry to the original call instead of
starting a second turn. The two objects call each other through Restate as
well.

### Steer and interrupt a running turn with durable signals

When the controller starts a turn, it stores the invocation ID of the `doTurn`
call. This ID stays valid across restarts. The controller uses it to send two
kinds of signals to the running turn:

- **Steering** adds a message to the context of the next model call. Tools
  that are already running finish first.
- **Interruption** cancels the turn's unfinished work, including the tasks it
  gave to child agents. The model then summarizes what the turn completed. An
  interrupt can carry a replacement request, which the controller starts as
  the next turn.

Restate stores each signal until the turn reads it, so a signal survives a
restart of the turn's process. Restate Harness reads both kinds inside the run,
through its `steeringSignal` and `interruptSignal` options.

![The controller starts a turn. A steering message arrives while webSearch runs; webSearch finishes, and the message is added to the next model call. An interrupt cancels the second webSearch, and the model summarizes what the turn completed.](docs/images/steer-interrupt.svg)

See [steering and interruption](docs/architecture.md#steering-and-interruption).

### Recover a crashed turn from its journal

Restate records every step of a turn in the turn's journal: model calls,
guardrail checks, tool calls, state updates and approvals. After a crash,
Restate invokes the turn again with its journal. Completed model calls and
tool calls return their recorded results instead of running again, so the turn
continues with the steps that hadn't finished. A turn that resumes after a
long wait replays its journal the same way.

![A turn completes a model call, getWeather and webSearch, and each result is recorded in the journal. The process crashes during executeCommand. After the restart, the turn takes the recorded results from the journal, runs executeCommand again, and continues.](docs/images/durable-turn.svg)

See [a turn](docs/architecture.md#a-turn).

### Retry each parallel tool call on its own

When a model response contains several tool calls, Restate Harness runs them
concurrently in the same process, where they can share resources such as the
sandbox connection. Each call records its own steps in the journal. If one
step fails, Restate retries only that step while the other calls keep their
results.

Background tools (sleeps, callbacks and tasks for child agents) return a
pending result at once. The model keeps working until their real results
arrive.

![A model call returns three tool calls that run at the same time. getWeather and webSearch complete and keep their results. readFile fails twice and Restate retries it until it succeeds. All three results go to the next model call.](docs/images/parallel-tool-calls.svg)

### Replay code-mode programs from the journal

In code mode, the model writes one JavaScript program that calls several
tools, and only the program's return value enters the model's context.
Restate Harness adds a `run_program` tool for this by default. The program runs in a
QuickJS sandbox inside the turn's invocation, without access to the network,
the filesystem, the clock or random numbers. Each tool call the program makes
is a regular tool call: it goes through the same guardrails and approvals, and
its steps are recorded in the journal.

That makes the program replayable. After a crash, Restate Harness runs the program
again in a fresh sandbox and gives it the recorded tool results from the
journal, in the order they first completed. Because the program can't read
anything else, it reaches the same point as before and continues with the
calls that hadn't finished.

![The model calls run_program with a JavaScript program that calls getWeather twice and then executeCommand. Each tool call is recorded in the journal. The process crashes during executeCommand. After the restart, the program runs again: both getWeather results come from the journal, executeCommand runs again, and the program's result goes to the model.](docs/images/code-mode.svg)

### Delegate to child agents and wait on an awakeable

A child agent is a complete agent, with its own `Agent` and `AgentSession`
pair, conversation, memories and sandbox. The parent creates it once and can
send it more tasks later.

To hand the child a task, the parent's model calls `messageSubAgent`. This
background tool sends the task to the child's controller together with an
awakeable, then returns a pending result right away. The parent keeps working
while the child runs the task as a turn.

Restate Harness doesn't let a turn finish while background work is pending. Once the
parent runs out of other work, Restate suspends its turn until the answer
arrives. When the child's turn ends, the child's controller resolves the
awakeable, which resumes the parent's turn with the answer. Interrupting the
parent's turn interrupts the child's turn as well.

Parents, children and all other agents run in parallel across service
instances, while each agent runs one turn at a time. Restate persists both the
task and the awakeable's result, so both survive a crash of the parent or the
child.

![The parent's turn calls messageSubAgent, which delegates a task to the child agent and returns at once, so the parent's model keeps working. The child runs the task as a turn of its own and executes two commands. The parent's turn suspends once it has nothing else to do, while the child keeps working. The child's answer resumes the parent's turn.](docs/images/sub-agents.svg)

See [sub-agents](docs/architecture.md#sub-agents).

### Keep each agent's state in a Virtual Object

A Virtual Object is a set of handlers with key-value state, addressed by a
key. Restate sends every call for the key `agent-123` to that agent's objects
and keeps their state in its embedded key-value store, so the app uses no
database. `AgentSession` keeps the conversation; `Agent` keeps the queue, the
profile, memories, schedules and approvals. Restate records each state change
in the handler's journal. After a failure, the state is therefore consistent
with the steps the handler completed.

An object has two kinds of handlers. Restate runs its exclusive handlers one
at a time: because `doTurn` is exclusive, only one turn at a time writes an
agent's conversation, without any locks in the app. Shared handlers, such as
`history`, only read state and run alongside the exclusive ones. That's how
the UI shows the messages a turn has saved while the turn is still running.

Both objects load their state lazily, so a handler loads only the keys it
reads. Restate Harness stores the conversation in keys of 8 messages each, plus one
key for the summary. When the context grows past a limit, a compactor model
summarizes the older messages before the next model call. From then on, a
turn loads the summary and the messages after it without the summarized keys,
while the UI still pages through every message with `history`.

![Inside Restate, the AgentSession Virtual Object with key agent-123 keeps the conversation in its state: keys of 8 messages and a summary in a key of its own. The exclusive doTurn handler runs one turn at a time: it reads the summary and the newer keys, does not load the summarized ones, and writes a new key. The shared history handler runs alongside it and reads a page of older keys.](docs/images/state.svg)

See [long conversations](docs/architecture.md#long-conversations).

### Suspend a turn while it waits for approval

When a tool call needs a person's approval, the turn waits on a Restate
signal. To try it, ask the agent for the weather in Paris: a guardrail in
[`session/guardrails.ts`](packages/libs/core/src/session/guardrails.ts) asks
for approval before any weather lookup for Paris. If nothing else in the turn
is running, Restate suspends the invocation: until the decision arrives, no
process runs the turn and Restate keeps only its journal and state. The
approval can take weeks. You can deploy new versions of the service in the
meantime, because Restate resumes the turn on the deployment that started it.
Timers, external callbacks and the answers of child agents use the same kind
of wait.

![On Monday the turn waits for a person to approve a deploy. The turn suspends and no process runs it, while version v2 of the service is deployed. When the approval arrives on Tuesday, the turn resumes on v1, the deployment that started it, and runs the deploy.](docs/images/durable-wait.svg)

See [approvals and guardrails](docs/architecture.md#approvals-and-guardrails).

### Fire schedules as delayed Restate calls

`createSchedule` sends a delayed call to the controller's `fire` handler, and
Restate holds that call until it comes due. The schedule stores the call's
invocation ID. When the call fires, the controller first sends the next
delayed call if the schedule recurs. Then it routes the message like any
other: when the agent is idle, the message starts a turn; when a turn is
running, the schedule's `whenBusy` policy queues the message, steers the
running turn with it, or interrupts the turn.

If the service is down when a call comes due, Restate retries the call and
delivers it once the service is back. Cancelling a schedule cancels its
delayed call, and a call that still fires for a replaced schedule finds that
its invocation ID no longer matches, so it does nothing. No cron job or
scheduler process runs next to the agent.

![createSchedule sends a delayed call to the Agent's fire handler. On Monday the call fires: the controller sends the next delayed call and starts a turn. On Tuesday the next call comes due while the service is down; Restate retries it and delivers it once the service is back, and that firing starts a turn too.](docs/images/schedules.svg)

See [schedules](docs/schedules.md).

### Follow a turn with a watch that waits in Restate

A client follows a turn without holding a connection to it. It reads the
history from a message index, then calls `watch`: a shared handler on `Agent`
that waits in Restate until the agent's notification revision changes or a
timeout passes. Whenever `AgentSession` saves messages, it publishes a new
revision, which wakes every waiting `watch` call. The client then reads the
history from its last message index, so it reads each new message once, in
order.

The [typed client](packages/libs/client/README.md)'s `follow` method runs
this loop, and it calls `watch` with an idempotency key. When the connection
drops, `follow` retries with the same key. The retry attaches to the `watch`
call that is still waiting in Restate instead of starting another one.

The web UI's server uses the same notifications. After each change, it reads
only what changed: the history from the running turn onward, the activity,
the approvals, the profile or the schedules.

![The client reads the history, then calls watch, which waits in Restate for a new notification revision. The connection drops, and the client retries watch with the same idempotency key, which attaches to the call still waiting in Restate. When the turn saves new messages, AgentSession publishes a new revision, the waiting watch returns, and the client reads the history from its last message index.](docs/images/reconnect.svg)

See [the UI](docs/architecture.md#the-ui).

## What Restate, Restate Harness and the app each provide

The application has three layers, each built on the one below it.

| Layer | What it provides |
| --- | --- |
| **Restate**, the runtime | Durable execution with retries, Virtual Objects with their own state, durable calls and delayed calls, signals and awakeables, suspension while waiting, an HTTP ingress with idempotency, and a UI and SQL API to inspect every invocation. |
| **Restate Harness**, the turn | The agent loop inside one handler: model calls, parallel and background tool calls, the conversation and its compaction, steering and interruption, approvals, guardrail hooks, MCP, Restate services as tools, forks and sub-agents, code mode and tool search. |
| **This app**, the product | Everything around the turn: the controller and its queue, the profile with its tool grants, memories, schedules, persistent child agents, the sandbox's lifecycle, live notifications, a typed client and the web UI. |

The agent service is about 4,000 lines of TypeScript. The turn takes under
700 of them, in [`session/`](packages/libs/core/src/session), because Restate Harness
runs the agent loop.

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
Any agent ID works: the first message creates the agent.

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
  continues from where it stopped. The Restate UI at `http://localhost:9070` shows
  every model call and tool result in the turn's journal.
- **Approve after a restart.** Ask the agent for the weather in Paris. The
  app has a guardrail in code that asks for your approval before a weather
  lookup for Paris, while other cities run without one. While the approval
  waits in the UI, restart the service, then approve. The turn continues from
  the approval.
- **Miss a schedule.** Ask the agent to remind you in two minutes to stretch,
  and stop the service for three minutes. While the service is down, Restate
  retries the call that fires the reminder, at intervals of up to a minute.
  The reminder starts a turn within a minute of the service coming back.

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

**Add a tool.** Tools are Restate Harness tools. Restate Harness runs an `asyncTool` as one
journaled step, which Restate retries when it fails. On replay, the step
returns its recorded result without calling the API again:

```ts
// packages/libs/core/src/tools/orders.ts
import {asyncTool} from "@restatedev/harness";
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
every built-in tool. You turn tools on or off per agent in the UI's tool
settings.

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

At the start of each turn, the agent reads these handlers from Restate's
admin API and offers the model the ones granted in its tool settings. Each
tool call becomes a durable call to the handler, with the handler's own
journal and retries.

**Send events from other systems.** Any system that can call the Restate
ingress can send the agent a message with `deliver`: a service that receives
webhooks, for example, or a Kafka subscription. `whenBusy` decides what
happens when a turn is already running. With `queue`, the message waits for
the next turn; with `steer`, it joins the running turn; with `interrupt`, it
stops the running turn and starts a new one.

```sh
curl localhost:8080/Agent/ci-bot/deliver --json '{
  "source": "github",
  "message": "The build of main failed in the integration tests",
  "whenBusy": "queue"
}'
```

### Customize it with a coding agent

This directory configures the
[Restate plugin](https://github.com/restatedev/skills) for Claude Code and
Codex. When you open the directory in Claude Code, it offers to install the
plugin. The plugin connects the Restate documentation MCP server and adds
three skills:

- `restate-harness`: the Restate Harness tools, conversations, approvals, guardrails,
  live controls and multi-agent patterns.
- `restate-gen-sdk`: the generator SDK this app is written in, from handlers
  and state to signals and concurrent tasks.
- `building-restate-services`: Restate services in general, with design,
  debugging and the Restate CLI.

For other coding agents, `npx skills add restatedev/skills` installs the same
skills without the MCP server.

Describe the change in terms of the app and let the coding agent find the
files, for example:

- "Add a `refundOrder` tool that calls our payments API, and require a
  person's approval for refunds over 100 euros."
- "Deliver failed CI runs from a GitHub webhook to the agent `ci-bot`, and
  queue them while a turn runs."
- "Add users: authenticate requests in the web app's proxy, and key each
  agent by the user's ID and a conversation ID."

### Build your own harness on Restate

Restate Harness is one way to run a turn. The rest of the app doesn't depend on it:
the controller, the queue, the schedules, the approvals list, the
notifications, the client and the UI reach the turn only through a small
contract.

- The controller starts a turn by sending `AgentSession.doTurn`.
- The turn reports to the controller with `turnProgress`, `requestApproval`
  and `turnEnded`.
- The controller steers and interrupts the turn with the Restate signals
  `steering` and `interrupt`.

Only [`session/`](packages/libs/core/src/session),
[`tools/`](packages/libs/core/src/tools),
[`integrations/`](packages/libs/core/src/integrations) and
[`model/`](packages/libs/core/src/model) import Restate Harness. To run turns on your
own loop or another agent framework, replace the Restate Harness run in
[`session/turn.ts`](packages/libs/core/src/session/turn.ts), along with the
conversation, progress and guardrail modules next to it. Keep the contract as
it is. The UI renders the Restate Harness message format, so your loop either saves
messages in that format, or you adapt
[`runtime-notes.ts`](packages/libs/types/src/runtime-notes.ts) and
[`transcript-entries.ts`](packages/apps/web/src/transcript-entries.ts).

A coding agent with the Restate plugin can do this from a prompt such as:

> Replace Restate Harness in `packages/libs/core` with a hand-written durable agent
> loop on `@restatedev/restate-sdk-gen` and the Vercel AI SDK. Keep the
> `Agent` controller and the turn contract: `doTurn`, `turnProgress`,
> `requestApproval`, `turnEnded`, and the `steering` and `interrupt` signals.
> Keep the conversation format the web UI reads, and run the end-to-end tests.

The end-to-end tests drive agents through the Restate ingress against a
scripted OpenAI-compatible model. Because they only use the ingress, they test
a rebuilt turn against the same behavior.

## Before you run it in production

This project focuses on running and managing agents. It doesn't include:

- **User accounts and authentication.** Any client that knows an agent's ID
  can talk to that agent. Authenticate requests in front of the Restate ingress and in the web app's
  proxy, and derive agent IDs from the user.
- **Evaluations** of the agent's answers and tool use.

The agent service is a Node.js process that serves its Restate endpoint on
port 9080 (`npm run start:service`). Run it on any container platform and
register it with [Restate Cloud](https://restate.dev/cloud) or your own
Restate cluster. Then review the Restate Harness
[production checklist](https://docs.restate.dev/harness/production-checklist)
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
model, then drive agents through the ingress to cover tool calls, steering,
queueing and interruption, approvals, memories, a failed turn, a child agent
and schedules. Without `restate-server` on the `PATH`, they're skipped.

`npm run build` type-checks all packages and builds the UI. `npm run lint`
checks the code with oxlint and oxfmt.

## Learn more

- [Architecture](docs/architecture.md): the controller and the session, a
  turn's flow, steering, approvals, sub-agents and the UI.
- [Configuration](docs/configuration.md): models, limits, MCP servers and the
  environment.
- [Sandboxes](docs/sandboxes.md) and [schedules](docs/schedules.md).
- [Restate Harness documentation](https://docs.restate.dev/harness) and its
  [numbered tutorial](https://github.com/restatedev/harness/tree/main/packages/examples).
