// The connected apps as tools. Each tool is one handler of the World object,
// as a `serviceTool`: a journaled RPC, so after a crash a finished call is not
// made again. The handler's description and input schema come from the contract.
import {serviceTool, type Tool} from "@restatedev/harness";
import {ME, type AppKind} from "../contracts/profile.js";
import {worldContract} from "../contracts/world.js";
import {realWeb, webTools} from "./web.js";

type WorldHandler = keyof (typeof worldContract)["_handlers"] & string;

/** Each app's tools: the World handlers they call, and which ones need approval. */
const APPS: Record<AppKind, {read: WorldHandler[]; write: WorldHandler[]}> = {
  github: {read: ["listIssues", "readIssue"], write: ["commentOnIssue", "createIssue"]},
  web: {read: ["searchWeb", "fetchPage"], write: []},
};

/** An app's handlers as tools. Tools that write where others can see ask the user first. */
export function appTools<C>(app: AppKind): Record<string, Tool<C>> {
  // With an OpenAI or Tavily key, the web is the real one.
  if (app === "web" && realWeb()) return webTools<C>();
  const {read, write} = APPS[app];
  const make = (handler: WorldHandler, needsApproval: boolean) =>
    serviceTool<(typeof worldContract)["_handlers"], C>({iface: worldContract, handler, key: ME, needsApproval});
  return Object.fromEntries([...read.map((h) => [h, make(h, false)]), ...write.map((h) => [h, make(h, true)])]);
}
