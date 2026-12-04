// A researcher: one topic, its own durable invocation. The persona's `research`
// tool starts several at once; each has its own journal and retries, and shows
// up on its own in the Restate UI.
import * as restate from "@restatedev/restate-sdk-gen";
import {agent} from "@restatedev/harness";
import {model} from "./model.js";
import {appTools} from "./persona/apps.js";

export const researcherContract = restate.iface.service("Researcher", {
  research: restate.iface.json<{topic: string}, string>({
    description: "Research one topic on the web and report the facts with their sources.",
  }),
});

const researcher = agent({
  name: "researcher",
  model,
  instructions:
    "You research one topic on the web. Search, read the most relevant page or two, and " +
    "report the facts in two or three lines, each with its URL. No guesses.",
  maxSteps: 6,
});

export const researcherService = restate.implement(researcherContract, {
  handlers: {
    *research({topic}) {
      const result = yield* researcher.run(topic, {tools: appTools<undefined>("web")});
      return result.status === "completed" ? result.output : (result.output ?? result.reason);
    },
  },
});
