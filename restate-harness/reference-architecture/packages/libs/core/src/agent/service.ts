// Agent is the controller of one agent: a Virtual Object keyed by the agent's
// ID. Its exclusive handlers serialize every decision about the running turn,
// the queue, the profile, approvals, schedules and children. It never runs a
// turn itself: AgentSession.doTurn does, and reports back.
//
// Each concern lives in a module of its own, which owns its state and
// publishes its notification topic; this file only assembles them.

import {AgentDefinition} from "@restate-agents/types/services";
import * as restate from "@restatedev/restate-sdk-gen";

import {
  askRetention,
  coordinationRetention,
  interactionRetention,
  noRetention,
} from "../retention.js";
import * as approvals from "./approvals.js";
import * as lifecycle from "./lifecycle.js";
import * as memories from "./memories.js";
import * as notifications from "./notifications.js";
import * as profile from "./profile.js";
import * as schedules from "./schedules.js";
import * as subAgents from "./sub-agents.js";
import * as turns from "./turns.js";

const shared = (retention: object) => ({shared: true, ...retention});
// Called by AgentSession, timers, parent agents or the Agent itself only.
const internal = (retention: object) => ({ingressPrivate: true, ...retention});

export const Agent = restate.implement(AgentDefinition, {
  handlers: {
    ...turns.handlers,
    ...lifecycle.handlers,
    ...profile.handlers,
    ...memories.handlers,
    ...approvals.handlers,
    ...schedules.handlers,
    ...subAgents.handlers,
    ...notifications.handlers,
  },
  options: {
    enableLazyState: true,
    handlers: {
      ask: askRetention,
      steer: interactionRetention,
      interrupt: interactionRetention,
      deliver: noRetention,
      activity: shared(noRetention),

      initialize: coordinationRetention,
      retire: coordinationRetention,
      metadata: shared(noRetention),
      profile: shared(noRetention),
      updateProfile: noRetention,
      toolCatalog: shared(noRetention),
      children: shared(noRetention),

      searchMemories: shared(noRetention),
      readMemories: shared(noRetention),
      deleteMemory: noRetention,

      createSchedule: coordinationRetention,
      cancelSchedule: coordinationRetention,
      schedules: shared(noRetention),

      approvals: shared(noRetention),
      resolveApproval: coordinationRetention,

      notifications: shared(coordinationRetention),
      watch: {
        ...shared(coordinationRetention),
        inactivityTimeout: {seconds: 1},
      },

      fire: internal(coordinationRetention),
      updateMemory: internal(noRetention),
      requestApproval: internal(coordinationRetention),
      turnProgress: internal(noRetention),
      turnEnded: internal(coordinationRetention),
      createSubAgent: internal(coordinationRetention),
      deleteSubAgent: internal(coordinationRetention),
      delegate: internal(coordinationRetention),
      publish: internal(noRetention),
      subscribe: internal(coordinationRetention),
      unsubscribe: internal(coordinationRetention),
    },
  },
});
