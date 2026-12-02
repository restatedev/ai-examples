// Restate handlers as tools, through the Restate Harness `restateTools`: it reads the
// handlers registered with Restate from the admin API, once per turn, and
// offers the ones annotated as tools. An agent may use the ones its profile
// grants, named `service/handler`. The app's own services are never offered.

import {
  type AgentTools,
  type ToolDescriptor,
  toolSelected,
} from "@restate-agents/types";
import {
  AGENT_SERVICE_NAME,
  AGENT_SESSION_SERVICE_NAME,
} from "@restate-agents/types/targets";
import type {Tool} from "@restatedev/harness";
import {restateTools} from "@restatedev/harness/discovery";
import type * as restate from "@restatedev/restate-sdk-gen";

import {agentConfig} from "../agent-config.js";
import {errorMessage, isCancellation} from "../errors.js";

const OWN_SERVICES = new Set([AGENT_SERVICE_NAME, AGENT_SESSION_SERVICE_NAME]);

function* discover(allow: (id: string) => boolean, reservedNames: string[]) {
  return yield* restateTools({
    adminUrl: agentConfig.restateAdmin.url,
    *token() {
      return (
        process.env[agentConfig.restateAdmin.tokenEnv]?.trim() || undefined
      );
    },
    allow: ({service, handler}) =>
      !OWN_SERVICES.has(service) && allow(`${service}/${handler}`),
    reservedNames,
  });
}

/** The handlers this agent may use, as deferred tools. Discovery failing leaves them out. */
export function* turnRestateTools(
  grants: AgentTools,
  reservedNames: string[],
): restate.Operation<{
  tools: Record<string, Tool<unknown>>;
  warnings: string[];
}> {
  if (grants.dynamic.mode === "selected" && grants.dynamic.names.length === 0)
    return {tools: {}, warnings: []};
  try {
    const found = yield* discover(
      (id) => toolSelected(grants.dynamic, id),
      reservedNames,
    );
    const tools = Object.fromEntries(
      Object.entries(found.tools).map(([name, tool]) => [
        name,
        {...tool, deferred: true},
      ]),
    );
    return {tools, warnings: found.warnings};
  } catch (error) {
    if (isCancellation(error)) throw error;
    return {
      tools: {},
      warnings: [`Restate handler discovery failed: ${errorMessage(error)}`],
    };
  }
}

/** Every handler an operator could grant, for the tool settings in the UI. */
export function* restateToolCatalog(
  reservedNames: string[],
): restate.Operation<ToolDescriptor[]> {
  try {
    const found = yield* discover(() => true, reservedNames);
    return Object.entries(found.tools).map(([name, tool]) => {
      const target = found.targets[name];
      return {
        name: `${target.service}/${target.handler}`,
        description: tool.description,
      };
    });
  } catch (error) {
    if (isCancellation(error)) throw error;
    return [];
  }
}
