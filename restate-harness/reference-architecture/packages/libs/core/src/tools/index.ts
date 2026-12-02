// The agent's built-in tools, and the set a turn gets. The profile grants
// tools by name; Restate Harness adds its own tools on top (tool search, code mode,
// reading large results), which need no grant.

import {
  type AgentConfig,
  type ToolDescriptor,
  toolSelected,
} from "@restate-agents/types";
import {
  cancelOperationTool,
  humanApprovalTool,
  sleepTool,
  type Tool,
} from "@restatedev/harness";

import {createCallback, waitForCallback} from "./callback.js";
import type {TurnContext} from "./context.js";
import {manageMemory, readMemories, searchMemories} from "./memory.js";
import {executeCommand, listFiles, readFile, writeFile} from "./sandbox.js";
import {cancelSchedule, createSchedule, listSchedules} from "./schedules.js";
import {
  createSubAgent,
  deleteSubAgent,
  forkAgent,
  listSubAgents,
  messageSubAgent,
  research,
} from "./sub-agents.js";
import {getWeather} from "./weather.js";
import {webSearch} from "./web-search.js";

/** Every built-in tool, in the order the model and the tool settings list them. */
export const builtinTools: Record<string, Tool<TurnContext>> = {
  getWeather,
  webSearch,
  research,
  sleep: sleepTool({background: true, maxMilliseconds: 7 * 24 * 3_600_000}),
  humanApproval: humanApprovalTool(),
  cancelOperation: cancelOperationTool(),
  createCallback,
  waitForCallback,
  searchMemories,
  readMemories,
  manageMemory,
  forkAgent,
  createSubAgent,
  messageSubAgent,
  deleteSubAgent,
  listSubAgents,
  createSchedule,
  cancelSchedule,
  listSchedules,
  listFiles,
  readFile,
  writeFile,
  executeCommand,
};

/** Tools that need web search to be enabled. */
const WEB_TOOLS = new Set(["webSearch", "research"]);
/** Tools a child agent never gets: it neither schedules nor has children of its own. */
const TOP_LEVEL_ONLY = new Set([
  "createSchedule",
  "cancelSchedule",
  "listSchedules",
  "createSubAgent",
  "messageSubAgent",
  "deleteSubAgent",
  "listSubAgents",
]);

export const builtinCatalog: ToolDescriptor[] = Object.entries(
  builtinTools,
).map(([name, tool]) => ({name, description: tool.description}));

/** The built-in tools a turn of this agent gets. */
export function grantedBuiltins(
  config: AgentConfig,
  isChild: boolean,
): Record<string, Tool<TurnContext>> {
  return Object.fromEntries(
    Object.entries(builtinTools).filter(
      ([name]) =>
        toolSelected(config.tools.builtin, name) &&
        (config.webSearchEnabled || !WEB_TOOLS.has(name)) &&
        !(isChild && TOP_LEVEL_ONLY.has(name)),
    ),
  );
}
