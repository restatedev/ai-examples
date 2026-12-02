// Public wire contracts of the agent app. Zod schemas are the source of truth
// shared by the Restate services in core, the client and the web app.
//
// The conversation itself comes from Restate Harness: `Message` values as
// `Conversation` stores them. Everything else here is the app around
// it: who the agent is, what it may use, what it remembers, what is scheduled,
// what waits for a human, and what the running turn is doing.

import {z} from "zod";

export {childTools, mcpServerGranted, toolSelected} from "./tool-grants.js";
export {runtimeNote, type RuntimeNote} from "./runtime-notes.js";

export const MessageSchema = z.string().trim().min(1);

export const AskRequestSchema = z.object({message: MessageSchema});
export const SteerRequestSchema = z.object({message: MessageSchema});
export const InterruptRequestSchema = z.object({
  reason: MessageSchema.describe("Why the running turn should stop."),
  message: MessageSchema.optional().describe(
    "A replacement request, queued for the turn after the interrupted one.",
  ),
});

// ---------------------------------------------------------------------------
// Tools an agent may use

const McpServerIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .describe("A unique identifier for one operator-configured MCP server.");

export const McpServerSchema = z.object({
  id: McpServerIdSchema,
  url: z.string().trim().min(1),
  protocol: z.enum(["stateless", "stateful"]),
  // Name only: the service reads the secret when it calls the server. The
  // suffix keeps a typo from sending an unrelated secret to an MCP endpoint.
  tokenEnv: z
    .string()
    .regex(/^[A-Z][A-Z0-9_]*_MCP_TOKEN$/)
    .optional(),
});
export type McpServer = z.infer<typeof McpServerSchema>;

export const ToolSelectionSchema = z.discriminatedUnion("mode", [
  z.object({mode: z.literal("all")}),
  z.object({
    mode: z.literal("selected"),
    names: z.array(z.string().min(1)).max(512),
  }),
]);
export type ToolSelection = z.infer<typeof ToolSelectionSchema>;

export const AgentToolsSchema = z.object({
  /** Whether MCP servers without an entry in `mcp` are available. */
  mcpDefault: z.enum(["configured", "disabled"]).optional(),
  builtin: ToolSelectionSchema,
  /** Restate handlers discovered through the admin API, as `service/handler`. */
  dynamic: ToolSelectionSchema,
  mcp: z
    .array(z.object({serverId: McpServerIdSchema, tools: ToolSelectionSchema}))
    .max(32)
    .refine(
      (items) =>
        new Set(items.map((item) => item.serverId)).size === items.length,
      "Connection IDs must be unique",
    ),
});
export type AgentTools = z.infer<typeof AgentToolsSchema>;

export const DEFAULT_AGENT_TOOLS: AgentTools = {
  builtin: {mode: "all"},
  dynamic: {mode: "selected", names: []},
  mcp: [],
};

export const ToolDescriptorSchema = z.object({
  name: z.string(),
  description: z.string(),
});
export type ToolDescriptor = z.infer<typeof ToolDescriptorSchema>;

/** Every tool an agent could be granted. */
export const ToolCatalogSchema = z.object({
  builtin: z.array(ToolDescriptorSchema),
  dynamic: z.array(ToolDescriptorSchema),
  mcp: z.array(McpServerSchema),
});
export type ToolCatalog = z.infer<typeof ToolCatalogSchema>;

// ---------------------------------------------------------------------------
// Who the agent is

export const AgentMetadataSchema = z.object({
  name: z.string().trim().min(1).max(256),
  parentAgentId: z.string().min(1).optional(),
});
export type AgentMetadata = z.infer<typeof AgentMetadataSchema>;

export const ChildAgentSchema = AgentMetadataSchema.extend({
  agentId: z.string().min(1),
});
export type ChildAgent = z.infer<typeof ChildAgentSchema>;

export const GuardrailSchema = z
  .object({
    id: z
      .string()
      .trim()
      .min(1)
      .describe("A stable identifier, shown with the approvals it opens."),
    rule: z
      .string()
      .trim()
      .min(1)
      .describe(
        "A natural-language policy that allows, denies or requires human approval for a tool call.",
      ),
  })
  .describe("A natural-language policy checked before each tool call.");
export type Guardrail = z.infer<typeof GuardrailSchema>;

const GuardrailListSchema = z
  .array(GuardrailSchema)
  .refine(
    (guardrails) =>
      new Set(guardrails.map(({id}) => id)).size === guardrails.length,
    "guardrail ids must be unique",
  );

/** What an agent is configured with, and what a sub-agent inherits. */
export const AgentConfigSchema = z.object({
  instructions: z.string().optional(),
  guardrails: z.array(GuardrailSchema),
  tools: AgentToolsSchema.default(DEFAULT_AGENT_TOOLS),
  webSearchEnabled: z.boolean().default(true),
});
export type AgentConfig = z.infer<typeof AgentConfigSchema>;

// ---------------------------------------------------------------------------
// What the agent remembers

const MemoryIdSchema = z.string().trim().min(1);
const MemoryDescriptionSchema = z.string().trim().min(1);
const MemoryContentSchema = z.string().trim().min(1);

/** One line of the memory index: a stable ID and a short description. */
export const MemoryIndexEntrySchema = z.object({
  id: MemoryIdSchema,
  description: MemoryDescriptionSchema,
});
export type MemoryIndexEntry = z.infer<typeof MemoryIndexEntrySchema>;

export const MemorySchema = MemoryIndexEntrySchema.extend({
  content: MemoryContentSchema,
});
export type Memory = z.infer<typeof MemorySchema>;

export const MemoryIdRequestSchema = z.object({id: MemoryIdSchema}).strict();
export const MemorySearchRequestSchema = z
  .object({query: z.string().trim().min(1)})
  .strict();
export const MemoryReadRequestSchema = z
  .object({ids: z.array(MemoryIdSchema).min(1)})
  .strict();

export const MemoryChangeSchema = z.discriminatedUnion("operation", [
  z.object({
    operation: z.literal("create"),
    description: MemoryDescriptionSchema,
    content: MemoryContentSchema,
  }),
  z.object({
    operation: z.literal("update"),
    id: MemoryIdSchema,
    description: MemoryDescriptionSchema,
    content: MemoryContentSchema,
  }),
  z.object({operation: z.literal("delete"), id: MemoryIdSchema}),
]);
export type MemoryChange = z.infer<typeof MemoryChangeSchema>;

export const MemoryUpdateSchema = z.object({
  turnId: z.string().min(1),
  changes: z.array(MemoryChangeSchema).min(1),
});
export type MemoryUpdate = z.infer<typeof MemoryUpdateSchema>;

export const MemoryUpdateResultSchema = z.discriminatedUnion("applied", [
  z.object({applied: z.literal(true), ids: z.array(MemoryIdSchema)}),
  z.object({applied: z.literal(false), error: z.string()}),
]);
export type MemoryUpdateResult = z.infer<typeof MemoryUpdateResultSchema>;

/** The configuration plus the memory index, as the profile handler returns it. */
export const AgentProfileSchema = AgentConfigSchema.extend({
  memories: z.array(MemoryIndexEntrySchema).default([]),
});
export type AgentProfile = z.infer<typeof AgentProfileSchema>;

/** A profile change for later turns. Each given field is replaced whole. */
export const ProfileUpdateSchema = z
  .object({
    instructions: z.string().nullable(),
    guardrails: GuardrailListSchema,
    tools: AgentToolsSchema,
    webSearchEnabled: z.boolean(),
  })
  .partial()
  .strict();
export type ProfileUpdate = z.infer<typeof ProfileUpdateSchema>;

export const AgentInitializationSchema = AgentMetadataSchema.extend({
  profile: AgentConfigSchema.optional(),
});
export type AgentInitialization = z.infer<typeof AgentInitializationSchema>;

export const SubAgentConfigSchema = z.object({
  name: z.string().trim().min(1).max(100),
  instructions: z
    .string()
    .trim()
    .min(1)
    .max(16000)
    .nullable()
    .describe("Task-specific instructions, or null to inherit only."),
  tools: AgentToolsSchema.nullable().describe(
    "Null inherits the parent's tools. Otherwise a complete, narrower selection.",
  ),
  webSearchEnabled: z
    .boolean()
    .nullable()
    .describe("Null inherits; false disables web search."),
});
export type SubAgentConfig = z.infer<typeof SubAgentConfigSchema>;

// ---------------------------------------------------------------------------
// Getting messages to the agent

const WhenBusySchema = z
  .enum(["queue", "steer", "interrupt"])
  .describe("What a message does when a turn is running.");
export type WhenBusy = z.infer<typeof WhenBusySchema>;

/** Where a queued or running message came from. */
export const MessageSourceSchema = z.object({
  kind: z.enum(["user", "schedule", "delivery", "parent"]),
  id: z.string().optional(),
});
export type MessageSource = z.infer<typeof MessageSourceSchema>;

export const AskResultSchema = z.discriminatedUnion("decision", [
  z.object({decision: z.literal("start"), turnId: z.string()}),
  z.object({decision: z.literal("queue"), position: z.number().int()}),
]);
export type AskResult = z.infer<typeof AskResultSchema>;

/** A message from another system, such as a webhook or a schedule. */
export const AgentDeliverySchema = z.object({
  source: z.string().trim().min(1),
  sourceId: z.string().trim().min(1).optional(),
  message: MessageSchema,
  whenBusy: WhenBusySchema,
});
export type AgentDelivery = z.infer<typeof AgentDeliverySchema>;

const ScheduleIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .describe("A stable identifier. Reusing it replaces the existing schedule.");

export const ScheduleSpecSchema = z.object({
  scheduleId: ScheduleIdSchema,
  message: z
    .string()
    .trim()
    .min(1)
    .describe("The request to deliver when the schedule is due."),
  delaySeconds: z
    .number()
    .int()
    .min(1)
    .max(31_536_000)
    .describe("Seconds from now until the first delivery."),
  repeatEverySeconds: z
    .number()
    .int()
    .min(1)
    .max(31_536_000)
    .nullable()
    .describe("Seconds between later deliveries, or null for a single one."),
  whenBusy: WhenBusySchema,
});
export type ScheduleSpec = z.infer<typeof ScheduleSpecSchema>;

export const ScheduleIdRequestSchema = ScheduleSpecSchema.pick({
  scheduleId: true,
});

export const ScheduledMessageSchema = ScheduleSpecSchema.omit({
  delaySeconds: true,
}).extend({
  nextRunAt: z
    .number()
    .int()
    .nonnegative()
    .describe("Unix epoch milliseconds of the next delivery."),
});
export type ScheduledMessage = z.infer<typeof ScheduledMessageSchema>;

export const ScheduleMutationResultSchema = z.discriminatedUnion("accepted", [
  z.object({
    accepted: z.literal(true),
    replaced: z.boolean(),
    schedule: ScheduledMessageSchema,
  }),
  z.object({accepted: z.literal(false), error: z.string()}),
]);
export type ScheduleMutationResult = z.infer<
  typeof ScheduleMutationResultSchema
>;

export const ScheduleCancellationResultSchema = z.discriminatedUnion(
  "accepted",
  [
    z.object({accepted: z.literal(true), cancelled: z.boolean()}),
    z.object({accepted: z.literal(false), error: z.string()}),
  ],
);
export type ScheduleCancellationResult = z.infer<
  typeof ScheduleCancellationResultSchema
>;

// ---------------------------------------------------------------------------
// The conversation: Restate Harness messages

const JsonSchema: z.ZodType<unknown> = z.unknown();

export const ToolCallSchema = z.object({
  id: z.string(),
  name: z.string(),
  input: JsonSchema,
  validationError: z.string().optional(),
});
export type ToolCall = z.infer<typeof ToolCallSchema>;

export const ToolResultSchema = z.discriminatedUnion("status", [
  z.object({status: z.literal("success"), output: JsonSchema}),
  z.object({
    status: z.literal("error"),
    code: z.string(),
    message: z.string(),
  }),
  z.object({
    status: z.enum(["denied", "cancelled"]),
    message: z.string(),
  }),
  z.object({status: z.literal("pending"), operationId: z.string()}),
]);
export type ToolResult = z.infer<typeof ToolResultSchema>;

/** One message of the conversation, exactly as Restate Harness saves it. */
export const ConversationMessageSchema = z.discriminatedUnion("role", [
  z.object({role: z.literal("user"), content: z.string()}),
  z.object({
    role: z.literal("assistant"),
    content: z.string(),
    calls: z.array(ToolCallSchema).optional(),
    reasoning: JsonSchema.optional(),
    /** The reply was cut off at the output token limit; its calls never ran. */
    cutOff: z.literal(true).optional(),
  }),
  z.object({
    role: z.literal("tool"),
    callId: z.string(),
    name: z.string(),
    result: ToolResultSchema,
  }),
]);
export type ConversationMessage = z.infer<typeof ConversationMessageSchema>;

export const TurnStatusSchema = z.enum([
  "running",
  "completed",
  "interrupted",
  "stopped",
  "failed",
]);
export type TurnStatus = z.infer<typeof TurnStatusSchema>;

/**
 * One turn's place in the conversation. The messages say what happened; the
 * record says which turn they belong to and how it ended.
 */
export const TurnRecordSchema = z.object({
  turnId: z.string(),
  /** Index of the turn's first message: its input. */
  from: z.number().int().nonnegative(),
  status: TurnStatusSchema,
  source: MessageSourceSchema,
  /** Why the turn was interrupted, stopped or failed. */
  reason: z.string().optional(),
  startedAt: z.number().int(),
  endedAt: z.number().int().optional(),
});
export type TurnRecord = z.infer<typeof TurnRecordSchema>;

export const HistoryRequestSchema = z.object({
  from: z.number().int().nonnegative().default(0),
  limit: z.number().int().min(1).max(100).default(50),
});
export type HistoryRequest = z.input<typeof HistoryRequestSchema>;

export const HistoryPageSchema = z.object({
  messages: z.array(
    z.object({
      index: z.number().int().nonnegative(),
      message: ConversationMessageSchema,
    }),
  ),
  /** The index to ask for next. */
  next: z.number().int().nonnegative(),
  /** The records of the turns whose input is on this page. */
  turns: z.array(TurnRecordSchema),
});
export type HistoryPage = z.infer<typeof HistoryPageSchema>;

// ---------------------------------------------------------------------------
// What is happening right now

/**
 * The running turn, as the controller knows it. The history already lists the
 * calls a step runs: Restate Harness saves a batch's calls before they run. It saves
 * their results only with the next batch, so the turn reports what the
 * history cannot show yet.
 */
export const ActiveTurnSchema = z.object({
  turnId: z.string(),
  /** The step the turn is on: a model call and the tools it asks for. 0 before the first. */
  step: z.number().int().nonnegative(),
  startedAt: z.number().int(),
  /** IDs of calls that finished, whose results may not be saved yet. */
  finished: z.array(z.string()),
  /** Set once an interrupt was sent; the turn is wrapping up. */
  interrupting: z.boolean().optional(),
});
export type ActiveTurn = z.infer<typeof ActiveTurnSchema>;

export const QueuedMessageSchema = z.object({
  id: z.string(),
  message: z.string(),
  source: MessageSourceSchema,
});
export type QueuedMessage = z.infer<typeof QueuedMessageSchema>;

/** The controller's view: the running turn and what waits for it. */
export const AgentActivitySchema = z.object({
  active: ActiveTurnSchema.nullable(),
  queued: z.array(QueuedMessageSchema),
});
export type AgentActivity = z.infer<typeof AgentActivitySchema>;

/** A tool call or guardrail that waits for a human decision. */
export const ApprovalSchema = z.object({
  approvalId: z.string().min(1),
  turnId: z.string().min(1),
  toolName: z.string(),
  input: JsonSchema,
  question: z.string().optional(),
  /** The guardrail that asked, when one did. */
  guardrailId: z.string().optional(),
  requestedAt: z.number().int(),
});
export type Approval = z.infer<typeof ApprovalSchema>;

export const ApprovalResolutionSchema = z.object({
  approvalId: z.string().min(1),
  approved: z.boolean(),
});
export type ApprovalResolution = z.infer<typeof ApprovalResolutionSchema>;

// ---------------------------------------------------------------------------
// Notifications: one revision per agent, one watermark per topic

export const AgentNotificationTopicSchema = z.enum([
  "history",
  "activity",
  "profile",
  "approvals",
  "schedules",
]);
export type AgentNotificationTopic = z.infer<
  typeof AgentNotificationTopicSchema
>;

const AgentNotificationVersionsSchema = z.object({
  history: z.number().int().nonnegative(),
  activity: z.number().int().nonnegative(),
  profile: z.number().int().nonnegative(),
  approvals: z.number().int().nonnegative(),
  schedules: z.number().int().nonnegative(),
});

export const AgentNotificationSnapshotSchema = z.object({
  revision: z.number().int().nonnegative(),
  versions: AgentNotificationVersionsSchema,
});
export type AgentNotificationSnapshot = z.infer<
  typeof AgentNotificationSnapshotSchema
>;

export const AgentNotificationWatchRequestSchema = z.object({
  afterRevision: z.number().int().nonnegative(),
  timeoutSeconds: z.number().int().min(1).max(300).default(300),
});

export const AgentNotificationSubscriptionSchema = z.object({
  afterRevision: z.number().int().nonnegative(),
  awakeableId: z.string().min(1),
});
export type AgentNotificationSubscription = z.infer<
  typeof AgentNotificationSubscriptionSchema
>;

export const AgentNotificationUnsubscribeSchema = z.object({
  awakeableId: z.string().min(1),
});

// ---------------------------------------------------------------------------
// Between the controller and the session (not called by clients)

/** What a turn runs with: a snapshot of the agent when the turn starts. */
export const TurnRequestSchema = AgentConfigSchema.extend({
  message: MessageSchema,
  source: MessageSourceSchema,
  agentName: z.string(),
  parentAgentId: z.string().optional(),
  memoryCount: z.number().int().nonnegative(),
});
export type TurnRequest = z.infer<typeof TurnRequestSchema>;

/** How a turn ended, reported to the controller. */
export const TurnEndSchema = z.object({
  turnId: z.string(),
  status: TurnStatusSchema.exclude(["running"]),
  output: z.string().optional(),
  reason: z.string().optional(),
  /** The steering messages the turn took, by the IDs the controller gave them. */
  consumedSteering: z.array(z.string()),
});
export type TurnEnd = z.infer<typeof TurnEndSchema>;

export const ApprovalRequestSchema = ApprovalSchema.extend({
  /** Where the decision goes: Restate Harness waits on this signal. */
  invocationId: z.string(),
  signalName: z.string(),
});
export type ApprovalRequest = z.infer<typeof ApprovalRequestSchema>;
