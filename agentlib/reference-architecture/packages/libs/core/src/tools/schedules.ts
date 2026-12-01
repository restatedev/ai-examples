// Tools over the agent's schedules. The Agent controller owns them and their
// timers, so a schedule outlives the turn that created it.

import {
  type ScheduledMessage,
  ScheduleIdRequestSchema,
  ScheduleSpecSchema,
} from "@restate-agents/types";
import {AgentDefinition} from "@restate-agents/types/services";
import {ToolError} from "@restatedev/agentlib";
import * as restate from "@restatedev/restate-sdk-gen";
import {z} from "zod";

import {turnTool} from "./context.js";

export const createSchedule = turnTool({
  description:
    "Create or replace a schedule that delivers a request to this agent later, once or repeatedly. It persists after this turn ends. Reuse a scheduleId to replace a schedule. Use whenBusy 'queue' unless the user asks for the message to steer or interrupt running work.",
  input: ScheduleSpecSchema,
  describe: ({scheduleId}) => ({
    name: "Create schedule",
    details: {scheduleId},
  }),
  *execute(spec, {context}) {
    const result = yield* restate
      .client(AgentDefinition, context.agentId)
      .createSchedule({...spec, turnId: context.turnId});
    if (!result.accepted) throw new ToolError(result.error, "rejected");
    return {...result, schedule: withIsoTime(result.schedule)};
  },
});

export const cancelSchedule = turnTool({
  description:
    "Cancel one of this agent's schedules by its scheduleId. Cancelling an unknown schedule succeeds and changes nothing.",
  input: ScheduleIdRequestSchema,
  describe: ({scheduleId}) => ({
    name: "Cancel schedule",
    details: {scheduleId},
  }),
  *execute({scheduleId}, {context}) {
    const result = yield* restate
      .client(AgentDefinition, context.agentId)
      .cancelSchedule({scheduleId, turnId: context.turnId});
    if (!result.accepted) throw new ToolError(result.error, "rejected");
    return {scheduleId, cancelled: result.cancelled};
  },
});

export const listSchedules = turnTool({
  description:
    "List this agent's schedules with their next delivery time, recurrence and what they do when a turn is running.",
  input: z.object({}),
  describe: {name: "List schedules"},
  *execute(_input, {context}) {
    const schedules = yield* restate
      .client(AgentDefinition, context.agentId)
      .schedules();
    return {schedules: schedules.map(withIsoTime)};
  },
});

// The model reads times more reliably as ISO strings than as epoch millis.
function withIsoTime(schedule: ScheduledMessage) {
  return {...schedule, nextRunAt: new Date(schedule.nextRunAt).toISOString()};
}
