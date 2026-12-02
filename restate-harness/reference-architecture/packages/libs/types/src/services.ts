// Restate service contracts shared by the implementation in core and typed
// callers. Kept apart from index.ts so browser clients that only need wire
// types do not load the server-side SDK.

import {iface} from "@restatedev/restate-sdk-gen";
import {z} from "zod";

import {
  AgentActivitySchema,
  AgentDeliverySchema,
  AgentInitializationSchema,
  AgentMetadataSchema,
  AgentNotificationSnapshotSchema,
  AgentNotificationSubscriptionSchema,
  AgentNotificationTopicSchema,
  AgentNotificationUnsubscribeSchema,
  AgentNotificationWatchRequestSchema,
  AgentProfileSchema,
  ActiveTurnSchema,
  ApprovalRequestSchema,
  ApprovalResolutionSchema,
  ApprovalSchema,
  AskRequestSchema,
  AskResultSchema,
  ChildAgentSchema,
  HistoryPageSchema,
  HistoryRequestSchema,
  InterruptRequestSchema,
  MemoryIdRequestSchema,
  MemoryIndexEntrySchema,
  MemoryReadRequestSchema,
  MemorySchema,
  MemorySearchRequestSchema,
  MemoryUpdateResultSchema,
  MemoryUpdateSchema,
  ProfileUpdateSchema,
  ScheduleCancellationResultSchema,
  ScheduledMessageSchema,
  ScheduleIdRequestSchema,
  ScheduleMutationResultSchema,
  ScheduleSpecSchema,
  SteerRequestSchema,
  SubAgentConfigSchema,
  ToolCatalogSchema,
  TurnEndSchema,
  TurnRequestSchema,
} from "./index.js";
import {AGENT_SERVICE_NAME, AGENT_SESSION_SERVICE_NAME} from "./targets.js";

const turnId = z.string().min(1);

/** The controller of one agent: everything except running the turn itself. */
export const AgentDefinition = iface.object(AGENT_SERVICE_NAME, {
  // Getting messages to the agent
  ask: iface.schemas({input: AskRequestSchema, output: AskResultSchema}),
  steer: iface.schemas({input: SteerRequestSchema, output: z.boolean()}),
  interrupt: iface.schemas({
    input: InterruptRequestSchema,
    output: z.boolean(),
  }),
  deliver: iface.schemas({input: AgentDeliverySchema, output: z.void()}),
  activity: iface.schemas({input: z.void(), output: AgentActivitySchema}),

  // Who the agent is
  initialize: iface.schemas({
    input: AgentInitializationSchema,
    output: z.void(),
  }),
  retire: iface.schemas({
    input: z.object({parentAgentId: z.string().optional()}),
    output: z.void(),
  }),
  metadata: iface.schemas({input: z.void(), output: AgentMetadataSchema}),
  profile: iface.schemas({input: z.void(), output: AgentProfileSchema}),
  updateProfile: iface.schemas({input: ProfileUpdateSchema, output: z.void()}),
  toolCatalog: iface.schemas({input: z.void(), output: ToolCatalogSchema}),
  children: iface.schemas({input: z.void(), output: z.array(ChildAgentSchema)}),

  // What the agent remembers
  searchMemories: iface.schemas({
    input: MemorySearchRequestSchema,
    output: z.array(MemoryIndexEntrySchema),
  }),
  readMemories: iface.schemas({
    input: MemoryReadRequestSchema,
    output: z.array(MemorySchema),
  }),
  deleteMemory: iface.schemas({
    input: MemoryIdRequestSchema,
    output: z.boolean(),
  }),

  // What is scheduled
  createSchedule: iface.schemas({
    input: ScheduleSpecSchema.extend({turnId: turnId.optional()}),
    output: ScheduleMutationResultSchema,
  }),
  cancelSchedule: iface.schemas({
    input: ScheduleIdRequestSchema.extend({turnId: turnId.optional()}),
    output: ScheduleCancellationResultSchema,
  }),
  schedules: iface.schemas({
    input: z.void(),
    output: z.array(ScheduledMessageSchema),
  }),

  // What waits for a human
  approvals: iface.schemas({input: z.void(), output: z.array(ApprovalSchema)}),
  resolveApproval: iface.schemas({
    input: ApprovalResolutionSchema,
    output: z.boolean(),
  }),

  // What changed
  notifications: iface.schemas({
    input: z.void(),
    output: AgentNotificationSnapshotSchema,
  }),
  watch: iface.schemas({
    input: AgentNotificationWatchRequestSchema,
    output: AgentNotificationSnapshotSchema,
  }),

  // Internal: called by AgentSession, timers, parent agents and the Agent itself
  fire: iface.schemas({input: ScheduleIdRequestSchema, output: z.void()}),
  updateMemory: iface.schemas({
    input: MemoryUpdateSchema,
    output: MemoryUpdateResultSchema,
  }),
  requestApproval: iface.schemas({
    input: ApprovalRequestSchema,
    output: z.void(),
  }),
  turnProgress: iface.schemas({input: ActiveTurnSchema, output: z.void()}),
  turnEnded: iface.schemas({input: TurnEndSchema, output: z.void()}),
  createSubAgent: iface.schemas({
    input: SubAgentConfigSchema.extend({turnId}),
    output: ChildAgentSchema,
  }),
  deleteSubAgent: iface.schemas({
    input: z.object({turnId, agentId: z.string().min(1)}),
    output: z.boolean(),
  }),
  delegate: iface.schemas({
    input: z.object({
      parentAgentId: z.string().min(1),
      message: z.string().trim().min(1),
      /** An awakeable the child resolves with its answer when the task's turn ends. */
      replyTo: z.string().min(1),
    }),
    output: z.void(),
  }),
  publish: iface.schemas({
    input: AgentNotificationTopicSchema,
    output: z.void(),
  }),
  subscribe: iface.schemas({
    input: AgentNotificationSubscriptionSchema,
    output: AgentNotificationSnapshotSchema.nullable(),
  }),
  unsubscribe: iface.schemas({
    input: AgentNotificationUnsubscribeSchema,
    output: z.void(),
  }),
});

/** One agent's conversation, and the turn that runs on it. */
export const AgentSessionDefinition = iface.object(AGENT_SESSION_SERVICE_NAME, {
  history: iface.schemas({
    input: HistoryRequestSchema,
    output: HistoryPageSchema,
  }),
  doTurn: iface.schemas({input: TurnRequestSchema, output: TurnEndSchema}),
  retire: iface.schemas({input: z.void(), output: z.void()}),
});
