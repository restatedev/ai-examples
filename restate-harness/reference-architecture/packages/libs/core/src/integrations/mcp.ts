// MCP servers the operator configured, as Restate Harness `mcpTools`. Each turn
// snapshots the catalog of every server the agent may use; the tools are
// deferred, so the model finds them with tool search instead of seeing every
// schema in every request.
//
// MCP_SERVERS_JSON holds the servers: a JSON array of
// {id, url, protocol: "stateless" | "stateful", tokenEnv?}. A token is read
// from the variable `tokenEnv` names, only when a call is made, and is never
// journaled.

import {
  type AgentTools,
  type McpServer,
  mcpServerGranted,
  McpServerSchema,
  toolSelected,
} from "@restate-agents/types";
import type {Tool} from "@restatedev/harness";
import {mcpTools, type McpToolSet} from "@restatedev/harness/mcp";
import {TerminalError} from "@restatedev/restate-sdk";
import * as restate from "@restatedev/restate-sdk-gen";
import {z} from "zod";

import {errorMessage, isCancellation} from "../errors.js";

const ServersSchema = z.array(McpServerSchema).max(32);

/** The configured servers. Throws without echoing the configuration, which may hold secrets. */
export function readMcpServers(env = process.env): McpServer[] {
  try {
    const servers = ServersSchema.parse(
      JSON.parse(env.MCP_SERVERS_JSON ?? "[]"),
    );
    if (new Set(servers.map(({id}) => id)).size !== servers.length)
      throw new Error();
    for (const {url} of servers) {
      const parsed = new URL(url);
      if (
        !["http:", "https:"].includes(parsed.protocol) ||
        parsed.username ||
        parsed.password
      )
        throw new Error();
    }
    return servers;
  } catch {
    throw new TerminalError(
      "Invalid MCP_SERVERS_JSON: use unique server IDs, an HTTP URL without credentials, a protocol, and an optional tokenEnv naming a *_MCP_TOKEN variable",
    );
  }
}

/** The configured servers, read once and journaled. */
export function* configuredMcpServers(): restate.Operation<McpServer[]> {
  return yield* restate.run(async () => readMcpServers(), {
    name: "mcp-servers",
  });
}

export type TurnMcp = {
  tools: Record<string, Tool<unknown>>;
  /** Servers or tools that are unavailable this turn, for the model to know. */
  warnings: string[];
  close(): restate.Operation<void>;
};

/** Connects to every server the agent may use. A server that fails is skipped with a warning. */
export function* turnMcpTools(
  grants: AgentTools,
  servers: McpServer[],
): restate.Operation<TurnMcp> {
  const sets: McpToolSet[] = [];
  const warnings: string[] = [];
  for (const server of servers) {
    if (!mcpServerGranted(grants, server.id)) continue;
    const selection = grants.mcp.find(
      ({serverId}) => serverId === server.id,
    )?.tools;
    try {
      const set = yield* mcpTools({
        url: server.url,
        namespace: server.id,
        protocol: server.protocol,
        *token() {
          return server.tokenEnv
            ? process.env[server.tokenEnv]?.trim()
            : undefined;
        },
        allow: (name) => !selection || toolSelected(selection, name),
        deferred: true,
      });
      sets.push(set);
      warnings.push(
        ...set.warnings.map((warning) => `${server.id}: ${warning}`),
      );
    } catch (error) {
      if (isCancellation(error)) throw error;
      warnings.push(
        `MCP server ${server.id} is unavailable: ${errorMessage(error)}`,
      );
    }
  }
  return {
    tools: Object.assign({}, ...sets.map((set) => set.tools)),
    warnings,
    *close() {
      for (const set of sets) {
        try {
          yield* set.close();
        } catch (error) {
          if (isCancellation(error)) throw error;
          restate
            .logger()
            .warn(`Closing an MCP session failed: ${errorMessage(error)}`);
        }
      }
    },
  };
}
