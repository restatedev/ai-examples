// Tool-grant rules shared by the runtime and the web app. Kept free of zod so
// browser code can import it without the schema library.

import type {AgentTools, ToolSelection} from "./index.js";

/** Whether a tool selection includes `name`. */
export function toolSelected(selection: ToolSelection, name: string): boolean {
  return selection.mode === "all" || selection.names.includes(name);
}

/**
 * Whether an MCP server's tools are available: its explicit grant decides,
 * otherwise the agent's `mcpDefault`.
 */
export function mcpServerGranted(tools: AgentTools, serverId: string): boolean {
  const grant = tools.mcp.find((item) => item.serverId === serverId);
  return grant
    ? grant.tools.mode === "all" || grant.tools.names.length > 0
    : tools.mcpDefault !== "disabled";
}

/**
 * A child agent's tools: the requested selection, or the parent's when there
 * is none. A child never gets more than its parent has, so a wider request is
 * denied, naming the part that exceeds the parent's access. The child reaches
 * only the MCP servers it is explicitly granted, so a server connected later
 * needs an explicit grant to reach it.
 */
export function childTools(
  parent: AgentTools,
  requested: AgentTools | null,
): {tools: AgentTools} | {denied: string} {
  const tools = requested ?? parent;
  if (!within(tools.builtin, parent.builtin))
    return {denied: "the built-in tool selection"};
  if (!within(tools.dynamic, parent.dynamic))
    return {denied: "the Restate handler selection"};
  const wider = tools.mcp.find((grant) => {
    const allowed = mcpAccess(parent, grant.serverId);
    return !allowed || !within(grant.tools, allowed);
  });
  if (wider) return {denied: `MCP server ${JSON.stringify(wider.serverId)}`};
  return {tools: {...tools, mcpDefault: "disabled"}};
}

/** Whether `requested` selects no more than `allowed`. */
function within(requested: ToolSelection, allowed: ToolSelection): boolean {
  return (
    allowed.mode === "all" ||
    (requested.mode === "selected" &&
      requested.names.every((name) => allowed.names.includes(name)))
  );
}

/** What an agent may use of one MCP server, through a grant or its default. */
function mcpAccess(
  tools: AgentTools,
  serverId: string,
): ToolSelection | undefined {
  const grant = tools.mcp.find((item) => item.serverId === serverId);
  if (grant) return grant.tools;
  return tools.mcpDefault === "disabled" ? undefined : {mode: "all"};
}
