# Architecture

The app is two Restate Virtual Objects, keyed by the agent's ID, around one
Restate Harness run per turn.

## The controller: `Agent`

`Agent` decides what happens with each message and holds everything about the
agent that is not the conversation. Its exclusive handlers serialize those
decisions; its shared handlers (`activity`, `profile`, `approvals`, `history`
on the session) answer reads without waiting for them.

| Module | State it owns | Handlers |
| --- | --- | --- |
| [`turns.ts`](../packages/libs/core/src/agent/turns.ts) | The running turn, the queue | `ask`, `steer`, `interrupt`, `deliver`, `delegate`, `activity`, `turnProgress`, `turnEnded` |
| [`approvals.ts`](../packages/libs/core/src/agent/approvals.ts) | Pending approval requests | `requestApproval`, `approvals`, `resolveApproval` |
| [`profile.ts`](../packages/libs/core/src/agent/profile.ts) | Instructions, guardrails, tool grants, web search | `profile`, `updateProfile`, `toolCatalog` |
| [`memories.ts`](../packages/libs/core/src/agent/memories.ts) | The memory index and contents | `searchMemories`, `readMemories`, `updateMemory`, `deleteMemory` |
| [`schedules.ts`](../packages/libs/core/src/agent/schedules.ts) | Schedules and their timers | `createSchedule`, `cancelSchedule`, `schedules`, `fire` |
| [`sub-agents.ts`](../packages/libs/core/src/agent/sub-agents.ts) | Child agents | `children`, `createSubAgent`, `deleteSubAgent` |
| [`lifecycle.ts`](../packages/libs/core/src/agent/lifecycle.ts) | Metadata, deletion | `initialize`, `retire`, `metadata` |
| [`notifications.ts`](../packages/libs/core/src/agent/notifications.ts) | One revision, a watermark per topic | `notifications`, `watch`, `publish` |

## The session: `AgentSession`

`AgentSession` holds the conversation, a Restate Harness `Conversation` in
the object's state, and runs the turn.

- `doTurn` (exclusive) runs one turn; see below. Only the controller calls it.
- `history` (shared) returns a page of the conversation with
  `Conversation.page()`, plus the records of the turns that start on
  that page.
- `retire` destroys the sandbox and clears the state.

## A turn

1. **The controller starts it.** `ask` finds no turn running, snapshots the
   profile and sends `AgentSession.doTurn`. The invocation ID of that call is
   the turn's ID; the controller stores it as the running turn.
2. **The session records it.** `doTurn` writes a turn record: the index its
   input will get, its source (user, schedule, delivery or parent agent) and
   status `running`.
3. **The session builds the run.** [`session/turn.ts`](../packages/libs/core/src/session/turn.ts)
   collects the tools the profile grants: built-ins, MCP servers and Restate
   handlers. It opens the agent's sandbox lazily, and defines one agent with
   the profile's instructions, the limits and the guardrail hook.
4. **Restate Harness runs it.** `agent.run(message, {conversation, steeringSignal,
   interruptSignal, onApproval, onProgress, tools, context})` runs the loop.
   It saves to the conversation after each model call that returns tool
   calls, after each steering message it accepts, and when the run ends, so
   the UI shows progress while the turn runs.
5. **The turn reports as it goes.** Each save publishes `history`, and a
   batch's calls are saved before they run, so the UI reads the running
   calls from the history. Their results are saved only with the next batch,
   so `onProgress` reports what the history cannot show yet to
   `Agent.turnProgress`: the step when one starts, which means the model is
   being called, and the calls that finished. It sends a call's end only
   while other calls of its batch still run; the next step's report covers
   the batch's last call. `onApproval` sends each approval request to
   `Agent.requestApproval`.
6. **The turn ends.** The session releases the sandbox and MCP sessions,
   updates the turn record and calls `Agent.turnEnded`. The controller
   withdraws the turn's approvals, queues steering the turn never read, and
   starts the next queued message.

A failed run is saved too: Restate Harness closes unfinished tool calls and adds a
note on the failure, so the next turn knows what happened. The turn record
says `failed` with the reason. A reply cut off at the output token limit
fails the turn the same way. Restate Harness saves the partial reply marked
`cutOff`, and gives its tool calls failed results without running them; the
UI marks the reply as cut off.

## Long conversations

Before each model call, Restate Harness measures the context the model would read.
Past `AGENT_COMPACT_AT_TOKENS`, or when the next request would not fit
`AGENT_CONTEXT_WINDOW`, the compactor model summarizes the older messages,
and the newest stay verbatim. The run stores the summary in the conversation,
under its own key, and the next turn starts from the summary and the messages
after it. The history keeps every message, so the UI still shows the
whole conversation.

## Steering and interruption

The controller resolves a Restate signal on the turn's invocation:
`steering` with `{message, data: {id}}`, or `interrupt` with a reason.
Restate Harness reads both itself, through the run's `steeringSignal` and
`interruptSignal` options
([`session/turn.ts`](../packages/libs/core/src/session/turn.ts)).

- **Steering** is read between steps and saved as a runtime note. The Restate Harness
  `steering` progress event returns the message's `data`, so the turn reports
  which messages it took, also when it is cancelled. If a turn ends before it
  reads one, the controller queues it as the next turn's input; no message is
  lost. A turn takes at most 32 steering messages.
- **Interruption** cancels running work. Restate Harness asks the model for a short
  summary without tools and saves it; the turn record says `interrupted`. An
  interrupt can carry a replacement request, which the controller queues in
  the same call, so it starts the next turn.

Every way a turn ends reaches the controller, which clears its running turn
only then: a completed, stopped or interrupted run, an error while setting up,
running or cleaning up the turn (the turn fails), and a cancelled invocation.

## Approvals and guardrails

A tool with `needsApproval`, the `humanApproval` tool, and a guardrail that
calls `context.approve()` all go through the Restate Harness approval flow: it calls
`onApproval` and then waits on a signal named in the request. The session
forwards the request to the controller, which lists it for the UI.
`resolveApproval` resolves that signal with `true` or `false`.

Guardrails run in the Restate Harness `beforeTool` hook
([`session/guardrails.ts`](../packages/libs/core/src/session/guardrails.ts)),
before each tool call:

- **A guardrail in code**, for the demo: a `getWeather` call for Paris asks a
  human, with the guardrail ID `paris-weather`. Every other city runs at once.
  It needs no model, so it decides the same way on every run.
- **Natural-language rules in the profile.** The hook asks the guardrail
  model about each tool call, with structured output: allow, deny with a
  reason the model receives, or ask a human.

## Sub-agents

- A **fork** (`forkAgentTool`) is a copy of the agent for one task, inside the
  turn.
- A **specialist** (`agentTool`) is another agent definition run inside the
  turn, here a web researcher.
- A **child agent** is a persistent agent: the parent's controller creates it
  with a fixed profile, and `messageSubAgent` gives it a task. That tool is a
  background tool. It sends `Agent.delegate` to the child with an awakeable,
  and the child's controller resolves the awakeable with the turn's end. If
  the parent's wait is cancelled, it interrupts the child.

  A child never has more tools than its parent: a wider selection is rejected,
  and the child reaches only the MCP servers it is explicitly granted. Its
  conversation is read-only to the user, who can open it and stop its turn;
  only the parent gives it tasks.

## The UI

The web app's proxy reads the controller and the session, and long-polls the
notification revision. On each change it reads only what changed: history
from the first running turn's record onward, activity, approvals, profile or
schedules. The transcript groups the Restate Harness messages into rows: user input,
steering, a tool step with each call's outcome (a background call takes its
later result), the answer, and a marker where a turn was interrupted,
stopped or failed ([`transcript-entries.ts`](../packages/apps/web/src/transcript-entries.ts)).
