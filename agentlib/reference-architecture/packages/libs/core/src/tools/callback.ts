// Callbacks let the model hand out a URL and wait until something outside the
// agent calls it: a job in another system, a remote coding agent, a webhook.
// Whoever holds the URL completes the wait, and whatever they POST becomes the
// result.
//
// The URL is a Restate awakeable. Restate's ingress accepts the POST and
// completes the awakeable, so no handler of this app is on the callback path:
//
//   POST {CALLBACK_BASE_URL}/restate/awakeables/{callbackId}/resolve  body = result
//   POST {CALLBACK_BASE_URL}/restate/awakeables/{callbackId}/reject   body = reason
//
// The model needs the URL before it waits, so these are two tools:
// `createCallback` returns the URLs at once, and `waitForCallback` is a
// background tool, so the agent keeps working while it waits. The awakeable's
// future stays in the turn's context between the two calls. That is
// replay-safe: both run in the same doTurn invocation, in journal order.

import {ToolError} from "@restatedev/agentlib";
import * as restate from "@restatedev/restate-sdk-gen";
import {z} from "zod";

import {errorMessage, isCancellation} from "../errors.js";
import {raceBranches} from "../tasks.js";
import {turnTool} from "./context.js";

/** Restate's ingress as the caller reaches it. */
const CALLBACK_BASE_URL = (
  process.env.CALLBACK_BASE_URL?.trim() || "http://localhost:8080"
).replace(/\/+$/, "");

/** One day: a wait holds its turn open until the callback arrives or times out. */
const MAX_TIMEOUT_SECONDS = 86_400;

export const createCallback = turnTool({
  description:
    "Create a callback URL for work that happens outside this agent and can report back over HTTP. Create it before starting the work, give the worker the resolveUrl with an instruction such as 'when done, POST your result to <resolveUrl>' (and the rejectUrl for failures), then call waitForCallback with the callbackId. Do not poll.",
  input: z.object({
    purpose: z
      .string()
      .min(1)
      .describe("What the callback is for, e.g. 'remote build done'."),
  }),
  describe: ({purpose}) => ({name: "Create callback", details: {purpose}}),
  *execute({purpose}, {context}) {
    const {id, promise} = restate.awakeable(restate.serde.binary);
    context.callbacks.set(id, promise);
    const url = `${CALLBACK_BASE_URL}/restate/awakeables/${id}`;
    return {
      callbackId: id,
      purpose,
      resolveUrl: `${url}/resolve`,
      rejectUrl: `${url}/reject`,
    };
  },
});

export const waitForCallback = turnTool({
  description:
    "Wait in the background until a callback from createCallback is called, or the timeout passes. You get a pending result at once and the posted body later; keep working or answer in the meantime.",
  input: z.object({
    callbackId: z
      .string()
      .min(1)
      .describe("The callbackId createCallback returned."),
    timeoutSeconds: z
      .number()
      .int()
      .min(1)
      .max(MAX_TIMEOUT_SECONDS)
      .describe(`How long to wait, from 1 to ${MAX_TIMEOUT_SECONDS} seconds.`),
  }),
  background: true,
  describe: {name: "Wait for callback"},
  *execute({callbackId, timeoutSeconds}, {context, callId}) {
    const callback = context.callbacks.get(callbackId);
    if (!callback)
      throw new ToolError(
        `No callback ${callbackId} was created in this turn`,
        "not_found",
      );
    try {
      const selected = yield* raceBranches({
        callback,
        timeout: restate.sleep(timeoutSeconds * 1_000, `callback-${callId}`),
      });
      if (selected.tag === "timeout")
        throw new ToolError(
          `The callback was not called within ${timeoutSeconds} seconds`,
          "timeout",
        );
      return callbackBody(selected.value);
    } catch (error) {
      if (isCancellation(error) || error instanceof ToolError) throw error;
      // A POST to the reject URL rejects the awakeable with its body.
      throw new ToolError(
        `The callback reported a failure: ${errorMessage(error)}`,
        "rejected",
      );
    } finally {
      context.callbacks.delete(callbackId);
    }
  },
});

/** Callers post arbitrary bytes, so the body is decoded as text. */
function callbackBody(body: Uint8Array): string {
  if (body.length === 0) return "The callback was called with an empty body.";
  return new TextDecoder().decode(body);
}
