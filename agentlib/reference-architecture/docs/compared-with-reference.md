# Compared with the original reference

This project rebuilds the [agent reference architecture](https://github.com/restatedev/agent)
on agentlib. The original has the same `Agent` controller and `AgentSession`,
with a hand-written durable agent loop. Here, agentlib runs the turn.

## Size

The core package has 4,008 lines of source, against 9,923 in the original
reference:

| Part | Original | This project |
| --- | --- | --- |
| The turn runtime, `session/` | 4,566 | 667 |
| The controller, `agent/` | 1,680 | 1,184 |
| The tools, `tools/` | 1,002 | 831 |
| The model layer, `model/` | 860 | 94 |

The rest of the reduction comes from the code-mode guest, which agentlib
provides.

## Behavior left out

Some behaviors of the original were left out, because they need a lot of code
for little difference to users, or because agentlib does them its own way:

- **Its own tool API and transcript format.** Tools are agentlib tools, and
  the history is agentlib's messages plus a small turn record.
- **Context projection.** Earlier turns reach the model as saved, tool calls
  included. When the context grows past the compaction threshold, agentlib
  summarizes the older messages, and later turns start from that summary.
- **Guardrail extras.** There is no second confirming pass, no reuse of
  approvals within a turn, and no review of the final answer.
- **Queue extras.** Each queued message is its own turn; several queued
  messages are not batched into one turn. Only a recurring schedule's repeated
  firings are dropped while its last message waits.
- **The MCP catalog cache across turns.** Each turn lists each server's tools
  once.
- **A reason with an approval decision.** agentlib's approval signal is yes or
  no.
- **The AG-UI bridge.** The web app does not serve AG-UI events. agentlib's
  [AG-UI example](https://github.com/restatedev/agentlib/blob/main/packages/examples/src/lessons/18_ag_ui.ts)
  shows how to build one from `onProgress`.
- **`createCallback` waits in a second tool.** `createCallback` returns the
  URLs, and the background tool `waitForCallback` waits for the call.

## The agentlib version

The app depends on agentlib 0.3.1 from npm. Version 0.3.0 is the first release
in which a run saves the conversation while it is active and when it fails,
stores a long turn's summary in the conversation, and keeps a reply that is
cut off at the output token limit. Version 0.3.1 renames
`LazyStateConversation` to `Conversation`.

Building the app surfaced a few small agentlib changes worth making:

- A public reader for a conversation's message count. The app reads
  `Conversation`'s metadata key directly to record where a turn starts
  ([`session/conversation.ts`](../packages/libs/core/src/session/conversation.ts)).
- A documented format, with a type and a parser, for the runtime notes
  agentlib saves: steering, background results and failures. The app parses
  them itself ([`types/src/runtime-notes.ts`](../packages/libs/types/src/runtime-notes.ts)).
- An optional reason with an approval decision, passed to the model.
- The AI SDK as a peer dependency, so that the app's providers and agentlib's
  `aiModel` share one version. Today the app casts the provider's model.
