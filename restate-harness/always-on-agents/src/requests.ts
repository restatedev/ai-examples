// Messages between personas that don't wait. A persona hands work to its
// teammates and ends its turn; this service waits for them instead. It calls
// each teammate, collects every report (Restate's allSettled is the join), and
// sends them back to the asker as one new piece of work. No persona holds its
// object while it waits, so two personas that message each other can't
// deadlock.
import * as restate from "@restatedev/restate-sdk-gen";
import {SendOpts} from "@restatedev/restate-sdk";
import {personaContract, type Work} from "./contracts/persona.js";

export type Request = {
  /** Work handed on from the lobby or a task: the replies are answered there. */
  origin?: "lobby" | "task";
  /** The task, for work handed on from one. */
  taskId?: string;
  id: string;
  from: string;
  to: string[];
  request: string;
  hops: number;
};

/** A teammate stuck for longer than this gets cancelled and reported as silent. */
const REPLY_WITHIN_MS = 24 * 60 * 60_000;

export const requestsContract = restate.iface.service("Requests", {
  collect: restate.iface.json<Request, void>(),
});

export const requests = restate.implement(requestsContract, {
  handlers: {
    *collect({id, from, to, request, hops, origin, taskId}) {
      const back = {...(origin ? {origin} : {}), ...(taskId ? {taskId} : {})};
      const calls = to.map((teammate) =>
        restate.client(personaContract, teammate).deliver({
          id: `${id}/${teammate}`,
          kind: "request",
          from,
          text: request,
          hops,
          // Work that began in the lobby or on a task stays so down the chain:
          // whoever gets the replies answers there.
          ...back,
        }),
      );
      // Every teammate's report, or a timeout: whichever comes first.
      const first = yield* restate.select({
        all: restate.allSettled(calls),
        late: restate.sleep(REPLY_WITHIN_MS),
      });
      let lines: string[];
      if (first.tag === "all") {
        const settled = yield* first.future;
        lines = settled.map((s, i) => {
          if (s.status === "rejected") return `• ${to[i]}: failed (${String(s.reason)})`;
          return `• ${to[i]} (${s.value.status}): ${s.value.text}`;
        });
      } else {
        for (const call of calls) (yield* call.invocation).cancel();
        lines = [`• No answer within a day from ${to.join(", ")}; their work was cancelled.`];
      }
      const work: Work = {
        id: `${id}/replies`,
        kind: "replies",
        from: to.join(", "),
        text: `Replies to your request "${request}":\n${lines.join("\n")}`,
        // Not one less: a reply counts as a hop too, so two personas can't keep
        // messaging back and forth.
        hops,
        ...back,
      };
      restate.sendClient(personaContract, from).deliver(work, SendOpts.from<Work>({idempotencyKey: work.id}));
    },
  },
});
