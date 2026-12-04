// The real web, in place of the sample pages: OpenAI's web search, or Tavily
// when TAVILY_API_KEY is set. Pages are read with a plain request. SAMPLE_WEB=1
// keeps the sample pages.
// Each call runs as an asyncTool: its result is journaled, so after a crash a
// finished search isn't run (or paid for) again.
import {TerminalError} from "@restatedev/restate-sdk";
import {asyncTool, type Tool} from "@restatedev/harness";
import {z} from "zod";

const PAGE_CHARS = 6000;

export const realWeb = () =>
  process.env.SAMPLE_WEB !== "1" && Boolean(process.env.TAVILY_API_KEY || process.env.OPENAI_API_KEY);

export function webTools<C>(): Record<string, Tool<C>> {
  return {
    searchWeb: asyncTool({
      description: "Search the web. Returns what it found, with the source URLs.",
      input: z.object({query: z.string().min(1)}),
      execute: ({query}) => (process.env.TAVILY_API_KEY ? tavily(query) : openaiSearch(query)),
    }),
    fetchPage: asyncTool({
      description: "Read a web page's text.",
      input: z.object({url: z.string().url()}),
      async execute({url}) {
        const response = await request(url, {headers: {"user-agent": "always-on-agents-example"}});
        const html = await response.text();
        return {url, text: textOf(html).slice(0, PAGE_CHARS)};
      },
    }),
  };
}

/** OpenAI's built-in web search, through the Responses API: an answer with its sources. */
async function openaiSearch(query: string) {
  const response = await request("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
    },
    body: JSON.stringify({
      model: process.env.AGENT_MODEL ?? "gpt-5.4",
      tools: [{type: "web_search"}],
      input: `Search the web for: ${query}\nAnswer with the facts you found, briefly.`,
    }),
  });
  type Part = {
    type: string;
    text?: string;
    annotations?: {type: string; url?: string; title?: string}[];
  };
  const reply = (await response.json()) as {output?: {type: string; content?: Part[]}[]};
  const parts = (reply.output ?? [])
    .filter((o) => o.type === "message")
    .flatMap((o) => o.content ?? [])
    .filter((p) => p.type === "output_text");
  const sources = parts
    .flatMap((p) => p.annotations ?? [])
    .filter((a) => a.type === "url_citation" && a.url)
    .map((a) => ({title: a.title ?? "", url: a.url!}));
  return {
    answer: parts.map((p) => p.text ?? "").join("\n"),
    sources: [...new Map(sources.map((s) => [s.url, s])).values()],
  };
}

async function tavily(query: string) {
  const response = await request("https://api.tavily.com/search", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${process.env.TAVILY_API_KEY}`,
    },
    body: JSON.stringify({query, max_results: 5}),
  });
  const reply = (await response.json()) as {
    results?: {title: string; url: string; content: string}[];
  };
  return (reply.results ?? []).map(({title, url, content}) => ({title, url, content}));
}

/** Rate limits and server errors may pass: retry. Other errors go to the model. */
async function request(url: string, init: RequestInit): Promise<Response> {
  const response = await fetch(url, {...init, signal: AbortSignal.timeout(60_000)});
  if (response.status === 408 || response.status === 429 || response.status >= 500)
    throw new Error(`${new URL(url).host} answered ${response.status}`);
  if (!response.ok)
    throw new TerminalError(`${new URL(url).host} answered ${response.status}`, {
      errorCode: response.status,
    });
  return response;
}

/** A page's readable text: no scripts, styles or tags. */
function textOf(html: string): string {
  return html
    .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}
