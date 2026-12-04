// The sample apps: GitHub issues and the web, one virtual object filled with
// sample data, so the demo runs without accounts. Personas reach them only
// through tools made from this contract (see persona/apps.ts), each call a
// journaled RPC: after a crash, a call that finished is not made again.
import * as restate from "@restatedev/restate-sdk-gen";
import {z} from "zod";

export const issue = z.object({
  number: z.number().int(),
  title: z.string(),
  body: z.string(),
  comments: z.array(z.string()).default([]),
});
export const page = z.object({url: z.string(), title: z.string(), text: z.string()});

export const worldData = z.object({
  issues: z.array(issue),
  web: z.array(page),
});
export type WorldData = z.infer<typeof worldData>;

/** What the apps recorded: how often each page was fetched, and what was written. */
export type WorldStats = {
  fetches: Record<string, number>;
  commented: {number: number; body: string}[];
  created: string[];
};

const read = <I extends z.ZodType, O extends z.ZodType>(description: string, input: I, output: O) =>
  restate.iface.shared.schemas({description, input, output});
const write = <I extends z.ZodType, O extends z.ZodType>(
  description: string,
  input: I,
  output: O,
) => restate.iface.schemas({description, input, output});

export const worldContract = restate.iface.object("World", {
  // GitHub
  listIssues: read(
    "List open issues in the team's repository.",
    z.object({}),
    z.array(z.object({number: z.number(), title: z.string()})),
  ),
  readIssue: read(
    "Read an issue and its comments.",
    z.object({number: z.number().int()}),
    issue.nullable(),
  ),
  commentOnIssue: write(
    "Comment on an issue.",
    z.object({number: z.number().int(), body: z.string()}),
    z.object({commented: z.literal(true)}),
  ),
  createIssue: write(
    "Open an issue.",
    z.object({title: z.string(), body: z.string()}),
    z.object({number: z.number()}),
  ),
  // Web
  searchWeb: read(
    "Search the web. Returns URLs and titles.",
    z.object({query: z.string()}),
    z.array(z.object({url: z.string(), title: z.string()})),
  ),
  fetchPage: write("Fetch a web page's text.", z.object({url: z.string()}), page.nullable()),
  // Setup and inspection
  seed: restate.iface.json<WorldData, void>({description: "Replace the sample data."}),
  stats: restate.iface.shared.json<void, WorldStats>({description: "What the apps recorded."}),
});
