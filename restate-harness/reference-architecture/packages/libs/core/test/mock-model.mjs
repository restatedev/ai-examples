// A scripted model behind an OpenAI-compatible chat completions endpoint, for
// end-to-end tests. Each scenario is keyed by a word in the turn's input
// ("SCENARIO weather", ...), and the reply depends on what the turn has seen
// so far: tool results, steering and background results.

import {createServer} from "node:http";

const RUNTIME = '{"source":"agent-runtime"';

const text = (content) =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((part) => part.text ?? "").join("")
      : "";

let ids = 0;
const call = (name, input) => ({
  id: `call_${++ids}`,
  type: "function",
  function: {name, arguments: JSON.stringify(input)},
});

/**
 * The reply to one request: {content, tool_calls?, finish?, promptTokens?},
 * or {status} for an HTTP error.
 */
export function respond(body) {
  const messages = body.messages ?? [];
  if (body.response_format?.type === "json_schema") return judge(messages);
  const system = messages
    .filter((m) => m.role === "system")
    .map((m) => text(m.content))
    .join("\n");
  // The Restate Harness compactor, summarizing the older part of a turn's context.
  if (system.includes("Summarize the earlier part of an AI agent's context"))
    return {content: "SUMMARY-OF-EARLIER-WORK"};
  if (!body.tools?.length)
    return {content: "Summary: stopped while work was running."};

  const isInput = (m) =>
    m.role === "user" && !text(m.content).startsWith(RUNTIME);
  const start = messages.findLastIndex(isInput);
  const input = text(messages[start]?.content);
  const turn = messages.slice(start + 1);
  const results = turn
    .filter((m) => m.role === "tool")
    .map((m) => text(m.content));
  const notes = turn
    .filter((m) => m.role === "user")
    .map((m) => text(m.content));
  const called = turn.some(
    (m) => m.role === "assistant" && m.tool_calls?.length,
  );
  const background = notes.find((note) =>
    note.includes("background-tool-result"),
  );

  if (
    input.includes("SCENARIO weather") ||
    input.includes("SCENARIO guarded") ||
    input.includes("SCENARIO paris")
  ) {
    const city = input.includes("SCENARIO paris") ? "Paris" : "Berlin";
    if (results.length === 0)
      return {
        content: "Checking the weather.",
        tool_calls: [call("getWeather", {city})],
      };
    return {content: `Weather result: ${results[0]}`};
  }
  if (input.includes("SCENARIO sleep")) {
    if (!called)
      return {
        content: "Starting a timer.",
        tool_calls: [call("sleep", {milliseconds: 120_000})],
      };
    if (background) return {content: "The timer finished."};
    if (notes.some((note) => note.includes('"type":"steering"')))
      return {content: "Noted your update."};
    return {content: "Waiting for the timer."};
  }
  if (input.includes("SCENARIO remember")) {
    if (results.length === 0)
      return {
        content: "Saving that.",
        tool_calls: [
          call("manageMemory", {
            changes: [
              {
                operation: "create",
                id: null,
                description: "favorite color",
                content: "blue",
              },
            ],
          }),
        ],
      };
    return {content: "Saved."};
  }
  if (input.includes("SCENARIO fail")) return {status: 400};
  if (input.includes("SCENARIO cutoff"))
    return {content: "A reply that goes on and on", finish: "length"};
  if (input.includes("SCENARIO compact")) {
    // Reports a context past the compaction threshold, so the next step
    // summarizes the turn's long input.
    if (results.length === 0)
      return {
        content: "Checking the weather.",
        tool_calls: [call("getWeather", {city: "Berlin"})],
        promptTokens: 30_000,
      };
    return {content: "Done with the long request."};
  }
  if (input.includes("SCENARIO after-compact")) {
    const all = messages.map((m) => text(m.content)).join("\n");
    const summary = all.includes("SUMMARY-OF-EARLIER-WORK") ? "yes" : "no";
    const old = all.includes("filler filler") ? "yes" : "no";
    return {content: `summary:${summary} old-input:${old}`};
  }
  if (input.includes("SCENARIO delegate")) {
    if (results.length === 0)
      return {
        content: "Creating a helper.",
        tool_calls: [
          call("createSubAgent", {
            name: "helper",
            instructions: null,
            tools: null,
            webSearchEnabled: null,
          }),
        ],
      };
    if (results.length === 1) {
      const {output} = JSON.parse(results[0]);
      return {
        content: "Handing it the task.",
        tool_calls: [
          call("messageSubAgent", {
            agentId: output.agentId,
            message: "child task",
          }),
        ],
      };
    }
    if (background) return {content: `Child said: ${background}`};
    return {content: "Waiting for the helper."};
  }
  if (input.includes("child task")) return {content: "Child answer"};
  if (input.includes("SCENARIO schedule")) {
    if (results.length === 0)
      return {
        content: "Scheduling.",
        tool_calls: [
          call("createSchedule", {
            scheduleId: "ping",
            message: "scheduled ping",
            delaySeconds: 1,
            repeatEverySeconds: null,
            whenBusy: "queue",
          }),
        ],
      };
    return {content: "Scheduled."};
  }
  if (input.includes("scheduled ping")) return {content: "Pong."};
  return {content: `Hello. You said: ${input.slice(0, 60)}`};
}

/** The guardrail judge: weather lookups in a guarded turn need a human. */
function judge(messages) {
  const evidence = messages.map((m) => text(m.content)).join("\n");
  const guarded =
    evidence.includes("SCENARIO guarded") && evidence.includes("getWeather");
  return {
    content: JSON.stringify(
      guarded
        ? {
            decision: "require_approval",
            guardrailId: "weather-needs-ok",
            reason: "Weather lookups need approval",
            question: "Look up the weather?",
          }
        : {
            decision: "allow",
            guardrailId: null,
            reason: "No rule applies",
            question: null,
          },
    ),
  };
}

export function startMockModel(port) {
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      const reply = respond(JSON.parse(raw || "{}"));
      if (reply.status) {
        res.writeHead(reply.status, {"content-type": "application/json"});
        res.end(
          JSON.stringify({
            error: {message: "The scripted model rejected this request"},
          }),
        );
        return;
      }
      const {content, tool_calls, finish, promptTokens = 100} = reply;
      res.writeHead(200, {"content-type": "application/json"});
      res.end(
        JSON.stringify({
          id: "chatcmpl-test",
          object: "chat.completion",
          created: 1,
          model: "scripted",
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content,
                ...(tool_calls ? {tool_calls} : {}),
              },
              finish_reason: finish ?? (tool_calls ? "tool_calls" : "stop"),
            },
          ],
          usage: {
            prompt_tokens: promptTokens,
            completion_tokens: 10,
            total_tokens: promptTokens + 10,
          },
        }),
      );
    });
  });
  return new Promise((resolve) =>
    server.listen(port, "127.0.0.1", () => resolve(server)),
  );
}
