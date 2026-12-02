// Creating and retiring an agent. An agent also comes into being with its
// first message; `initialize` names it and sets its profile up front, as a
// parent does for a child.

import type {AgentMetadata} from "@restate-agents/types";
import {AgentSessionDefinition} from "@restate-agents/types/services";
import * as restate from "@restatedev/restate-sdk-gen";

import {objectKey} from "../state.js";
import * as approvals from "./approvals.js";
import {
  type AgentHandlers,
  conflict,
  forbidden,
  isDeleted,
  readMetadata,
  requireLive,
} from "./guards.js";
import * as notifications from "./notifications.js";
import * as profile from "./profile.js";
import * as schedules from "./schedules.js";
import * as subAgents from "./sub-agents.js";
import {stopAll} from "./turns.js";

export const handlers: AgentHandlers<"initialize" | "retire" | "metadata"> = {
  /** Creates the agent once. A retry changes nothing; the parent is immutable. */
  *initialize({profile: initial, ...metadata}) {
    yield* requireLive();
    const existing = yield* restate.state().get<AgentMetadata>("metadata");
    if (existing) {
      if (existing.parentAgentId !== metadata.parentAgentId)
        throw conflict("An agent's parent is immutable");
      return;
    }
    restate.state().set("metadata", metadata);
    if (initial)
      yield* profile.write({
        instructions: initial.instructions ?? null,
        guardrails: initial.guardrails,
        tools: initial.tools,
        webSearchEnabled: initial.webSearchEnabled,
      });
    else yield* notifications.publish("profile");
  },

  /** Deletes the agent and its children. Only the parent retires a child. */
  *retire({parentAgentId}) {
    if ((yield* readMetadata()).parentAgentId !== parentAgentId)
      throw forbidden("Only the parent can retire a child");
    if (yield* isDeleted()) return;
    restate.state().set("deleted", true);
    yield* stopAll("The agent was deleted");
    yield* approvals.clearAll();
    yield* schedules.clearAll();
    yield* subAgents.retireAll();
    yield* profile.clear();
    // One-way: AgentSession.retire queues behind the interrupted turn.
    yield* restate.sendClient(AgentSessionDefinition, objectKey()).retire();
    yield* notifications.publish("profile");
  },

  *metadata() {
    yield* requireLive();
    return yield* readMetadata();
  },
};
