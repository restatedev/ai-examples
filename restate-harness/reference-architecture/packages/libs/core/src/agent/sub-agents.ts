// Child agents: persistent agents this agent created with createSubAgent. A
// child is an Agent of its own, with its parent's ID in its metadata, so only
// the parent can give it tasks or retire it. Its profile is fixed when it is
// created: the parent's, narrowed by the parent.

import {
  type AgentConfig,
  type ChildAgent,
  childTools,
} from "@restate-agents/types";
import {AgentDefinition} from "@restate-agents/types/services";
import * as restate from "@restatedev/restate-sdk-gen";

import {listState, objectKey} from "../state.js";
import {
  type AgentHandlers,
  conflict,
  forbidden,
  requireLive,
} from "./guards.js";
import * as notifications from "./notifications.js";
import * as profile from "./profile.js";
import {isActive} from "./turns.js";

const children = listState<ChildAgent>("children");
const MAX_CHILDREN = 16;

export const handlers: AgentHandlers<
  "children" | "createSubAgent" | "deleteSubAgent"
> = {
  *children() {
    return yield* children.get();
  },

  *createSubAgent({turnId, name, instructions, tools, webSearchEnabled}) {
    yield* requireLive();
    if (!(yield* isActive(turnId)))
      throw conflict("Only the running turn can create sub-agents");
    const all = yield* children.get();
    if (all.length >= MAX_CHILDREN)
      throw conflict(`An agent can have at most ${MAX_CHILDREN} sub-agents`);
    const parent = yield* profile.read();
    const granted = childTools(parent.tools, tools ?? null);
    if ("denied" in granted)
      throw forbidden(
        `A sub-agent cannot have more tools than you: ${granted.denied} asks for more than you have. Narrow the selection, or pass null to give it your tools.`,
      );
    const config: AgentConfig = {
      instructions: [parent.instructions, instructions]
        .filter(Boolean)
        .join("\n\n"),
      guardrails: parent.guardrails,
      tools: granted.tools,
      webSearchEnabled: parent.webSearchEnabled && (webSearchEnabled ?? true),
    };
    const agentId = `${objectKey()}.${restate.rand().uuidv4().slice(0, 8)}`;
    yield* restate
      .client(AgentDefinition, agentId)
      .initialize({name, parentAgentId: objectKey(), profile: config});
    const child: ChildAgent = {agentId, name, parentAgentId: objectKey()};
    children.set([...all, child]);
    yield* notifications.publish("profile");
    return child;
  },

  *deleteSubAgent({turnId, agentId}) {
    if (!(yield* isActive(turnId)))
      throw conflict("Only the running turn can delete sub-agents");
    const all = yield* children.get();
    if (!all.some((child) => child.agentId === agentId)) return false;
    yield* restate
      .sendClient(AgentDefinition, agentId)
      .retire({parentAgentId: objectKey()});
    children.set(all.filter((child) => child.agentId !== agentId));
    yield* notifications.publish("profile");
    return true;
  },
};

/** Retires every child, for a parent that is retired. */
export function* retireAll(): restate.Operation<void> {
  for (const {agentId} of yield* children.get())
    yield* restate
      .sendClient(AgentDefinition, agentId)
      .retire({parentAgentId: objectKey()});
  children.clear();
}
