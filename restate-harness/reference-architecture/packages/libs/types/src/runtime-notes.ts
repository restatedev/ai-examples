// Restate Harness saves a few runtime notes into the conversation as user messages
// whose content is JSON with `source: "agent-runtime"`: accepted steering, the
// result of a background tool, and why a run failed or was cancelled. The
// model reads them as context; a UI shows them as what they are. This parser
// is the one place that knows their shape. It is free of zod so browser code
// can import it.

export type RuntimeNote =
  | {type: "steering"; message: string}
  | {
      type: "background-tool-result";
      operationId: string;
      name: string;
      result: unknown;
    }
  | {type: "run-failed" | "run-cancelled"; message: string}
  | {type: "other"; note: Record<string, unknown>};

/** The runtime note a user message carries, or undefined for the user's own text. */
export function runtimeNote(content: string): RuntimeNote | undefined {
  if (!content.startsWith("{")) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) return undefined;
  const note = value as Record<string, unknown>;
  if (note.source !== "agent-runtime") return undefined;
  switch (note.type) {
    case "steering":
      return {type: "steering", message: String(note.message ?? "")};
    case "background-tool-result":
      return {
        type: "background-tool-result",
        operationId: String(note.operationId ?? ""),
        name: String(note.name ?? ""),
        result: note.result,
      };
    case "run-failed":
    case "run-cancelled":
      return {type: note.type, message: String(note.message ?? "")};
    default:
      return {type: "other", note};
  }
}
