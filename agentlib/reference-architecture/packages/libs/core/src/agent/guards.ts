// Identity and authorization checks shared by the Agent handler groups.

import type {AgentMetadata} from "@restate-agents/types";
import type {AgentDefinition} from "@restate-agents/types/services";
import {TerminalError} from "@restatedev/restate-sdk";
import * as restate from "@restatedev/restate-sdk-gen";

import {objectKey} from "../state.js";

type AgentHandlerMap =
  typeof AgentDefinition extends restate.ObjectDescriptor<string, infer H>
    ? restate.ImplementHandlers<H>
    : never;

/** A group of Agent handlers implemented in one module. */
export type AgentHandlers<K extends keyof AgentHandlerMap> = Pick<
  AgentHandlerMap,
  K
>;

export const forbidden = (message: string) =>
  new TerminalError(message, {errorCode: 403});
export const conflict = (message: string) =>
  new TerminalError(message, {errorCode: 409});
export const tooManyRequests = (message: string) =>
  new TerminalError(message, {errorCode: 429});

export function* isDeleted(): restate.Operation<boolean> {
  return (yield* restate.sharedState().get<boolean>("deleted")) ?? false;
}

export function* requireLive(): restate.Operation<void> {
  if (yield* isDeleted())
    throw new TerminalError("Agent has been deleted", {errorCode: 410});
}

/** Stored metadata, or the defaults of an agent created by its first message. */
export function* readMetadata(): restate.Operation<AgentMetadata> {
  return (
    (yield* restate.sharedState().get<AgentMetadata>("metadata")) ?? {
      name: objectKey(),
    }
  );
}

/** Direct callers (the UI, ingress) act on any live agent; a child's profile is fixed. */
export function* requireDirectAccess(): restate.Operation<void> {
  yield* requireTopLevel("A sub-agent's profile is set by its parent");
}

/** Rejects a call on a child agent, which only its parent may direct. */
export function* requireTopLevel(reason: string): restate.Operation<void> {
  yield* requireLive();
  if ((yield* readMetadata()).parentAgentId) throw forbidden(reason);
}
