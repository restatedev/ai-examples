// Tools that act in the agent's persistent sandbox. The first one a turn calls
// provisions or resumes the sandbox (sandbox/turn.ts); the turn suspends it
// when it ends. Each operation is one journaled step.

import * as restate from "@restatedev/restate-sdk-gen";
import {z} from "zod";

import type {SandboxClient} from "../sandbox/index.js";
import {type TurnContext, turnTool} from "./context.js";

export const listFiles = turnTool({
  description:
    "List files at one path in the agent's persistent sandbox. Use '.' for the working directory.",
  input: z.object({
    path: z.string().min(1).describe("Directory path to list."),
  }),
  describe: ({path}) => ({name: "List files", details: {path}}),
  *execute({path}, {context}) {
    return yield* inSandbox(
      context,
      "listFiles",
      IDEMPOTENT,
      (client, signal) => client.listFiles(path, {signal}),
    );
  },
});

export const readFile = turnTool({
  description: "Read one UTF-8 text file from the agent's persistent sandbox.",
  input: z.object({
    path: z.string().min(1).describe("Path of the text file to read."),
  }),
  describe: ({path}) => ({name: "Read file", details: {path}}),
  *execute({path}, {context}) {
    return yield* inSandbox(
      context,
      "readFile",
      IDEMPOTENT,
      async (client, signal) =>
        clipped(await client.readFile(path, {signal}), "file"),
    );
  },
});

export const writeFile = turnTool({
  description:
    "Write one complete UTF-8 text file in the agent's persistent sandbox, replacing what it held.",
  input: z.object({
    path: z.string().min(1).describe("Path of the text file to write."),
    content: z.string().describe("The complete new contents of the file."),
  }),
  describe: ({path}) => ({name: "Write file", details: {path}}),
  *execute({path, content}, {context}) {
    // Writing the complete contents again converges on the same file.
    return yield* inSandbox(
      context,
      "writeFile",
      IDEMPOTENT,
      async (client, signal) => {
        await client.writeFile(path, content, {signal});
        return `Wrote ${Buffer.byteLength(content)} bytes to ${path}`;
      },
    );
  },
});

export const executeCommand = turnTool({
  description:
    "Run one shell command in the agent's persistent sandbox and wait for it to exit. To leave work running, start it in the background from the command itself.",
  input: z.object({
    command: z.string().min(1).describe("The shell command."),
    cwd: z
      .string()
      .min(1)
      .nullable()
      .describe("Working directory, or null for the sandbox default."),
    timeoutSeconds: z
      .number()
      .int()
      .min(1)
      .max(3_600)
      .nullable()
      .describe("Timeout in seconds, or null for the provider default."),
  }),
  describe: ({command}) => ({name: "Run command", details: {command}}),
  *execute({command, cwd, timeoutSeconds}, {context}) {
    // A command is not idempotent, and a transport error can arrive after it
    // ran. Report the failure instead of running it again; the model can
    // inspect the workspace.
    return yield* inSandbox(
      context,
      "executeCommand",
      {maxAttempts: 1},
      async (client, signal) => {
        const result = await client.executeCommand(
          {
            command,
            cwd: cwd ?? undefined,
            timeoutMs:
              timeoutSeconds === null ? undefined : timeoutSeconds * 1_000,
          },
          {signal},
        );
        return {
          ...result,
          stdout: clipped(result.stdout, "stdout"),
          stderr: clipped(result.stderr, "stderr"),
        };
      },
    );
  },
});

/** Reads, listings and whole-file writes are safe to repeat, a few times. */
const IDEMPOTENT: restate.RetryOptions = {
  maxAttempts: 3,
  initialInterval: {milliseconds: 500},
  maxInterval: {seconds: 2},
};

/** Large output is clipped before it is journaled. Restate Harness previews what remains. */
const MAX_CHARS = 1_000_000;

function clipped(text: string, what: string): string {
  if (text.length <= MAX_CHARS) return text;
  return `${text.slice(0, MAX_CHARS)}\n[${what} clipped: ${text.length - MAX_CHARS} more characters]`;
}

function* inSandbox<T>(
  context: TurnContext,
  name: string,
  retry: restate.RetryOptions,
  operation: (client: SandboxClient, signal: AbortSignal) => Promise<T>,
): restate.Operation<T> {
  const client = yield* context.sandbox.client();
  return yield* restate.run(({signal}) => operation(client, signal), {
    name,
    retry,
  });
}
