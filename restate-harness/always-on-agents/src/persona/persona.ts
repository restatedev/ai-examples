// The Persona object. `deliver` runs one turn and holds the object while it
// runs; Restate queues the next work behind it. The shared handlers answer
// while a turn runs: chat steers it, interrupt stops it, status and history
// show it.
import * as restate from "@restatedev/restate-sdk-gen";
import {Conversation} from "@restatedev/harness";
import {personaContract} from "../contracts/persona.js";
import {readMemory} from "./memory.js";
import {activeTurn, messageCount, overheard, PRELOAD, runTurn, steer, stop, tookAsSteering} from "./turn.js";

export const persona = restate.implement(personaContract, {
  handlers: {
    *deliver(work) {
      if (yield* tookAsSteering(work)) return {status: "skipped" as const, text: "Already taken as steering."};
      const personaId = restate.handlerRequest().key!;
      const end = yield* runTurn(personaId, work);
      if (!end) return {status: "skipped" as const, text: `No persona ${personaId}.`};
      return {status: end.status, text: end.text};
    },

    *chat({text}) {
      // Always queue it; if a turn runs, also steer it. The queued copy is skipped
      // if the turn took it, and runs if the turn ended first.
      const id = restate.rand().uuidv4();
      const key = restate.handlerRequest().key!;
      restate.sendClient(personaContract, key).deliver({id, kind: "chat", text});
      return {steered: yield* steer(text, id)};
    },
    *overhear({n, from, text}) {
      // The id matches the queued lobby work's, so a turn that takes it skips that work.
      return yield* steer(overheard(from, text), `lobby-${n}-${restate.handlerRequest().key!}`);
    },
    *interrupt({reason}) {
      return yield* stop(reason);
    },
    *status() {
      return {active: yield* activeTurn()};
    },
    *history(input) {
      const conversation = new Conversation();
      if (input?.last === undefined) return yield* conversation.page(input?.from, input?.limit);
      const count = yield* messageCount();
      return yield* conversation.page(Math.max(0, count - input.last), input.last);
    },
    *memory() {
      return yield* readMemory();
    },
  },
  options: {
    // The conversation grows forever: preload only small keys.
    state: {preload: PRELOAD},
    handlers: {
      chat: {shared: true},
      // Beside a running turn, not queued behind it: that's the turn it steers.
      overhear: {shared: true},
      interrupt: {shared: true},
      status: {shared: true},
      history: {shared: true},
      memory: {shared: true},
    },
  },
});
