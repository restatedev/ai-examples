// The model every persona and researcher uses. Each model call is journaled:
// after a crash, a finished call is not made (or paid for) again.
import {openai} from "@ai-sdk/openai";
import {aiModel} from "@restatedev/harness/provider";

export const model = aiModel({
  model: openai(process.env.AGENT_MODEL ?? "gpt-5.4"),
  retry: {
    maxAttempts: 3,
    initialInterval: {milliseconds: 500},
    exponentiationFactor: 2,
    maxInterval: {seconds: 5},
  },
});
