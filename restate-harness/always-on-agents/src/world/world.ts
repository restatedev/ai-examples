// The sample apps. Reads are shared handlers, so many agents read at once;
// writes are exclusive and quick. `stats` shows that a crash did not repeat a
// fetch or a comment.
import * as restate from "@restatedev/restate-sdk-gen";
import {worldContract, type WorldData, type WorldStats} from "../contracts/world.js";

const empty: WorldData = {issues: [], web: []};
const noStats: WorldStats = {fetches: {}, commented: [], created: []};

function* data(): restate.Operation<WorldData> {
  return (yield* restate.sharedState().get<WorldData>("data")) ?? empty;
}
function* stats(): restate.Operation<WorldStats> {
  return (yield* restate.sharedState().get<WorldStats>("stats")) ?? structuredClone(noStats);
}
function* record(change: (s: WorldStats) => void): restate.Operation<void> {
  const s = (yield* restate.state().get<WorldStats>("stats")) ?? structuredClone(noStats);
  change(s);
  restate.state().set("stats", s);
}
const matches = (text: string, query: string) =>
  query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .some((word) => text.toLowerCase().includes(word));

export const world = restate.implement(worldContract, {
  handlers: {
    *listIssues() {
      return (yield* data()).issues.map(({number, title}) => ({number, title}));
    },
    *readIssue({number}) {
      return (yield* data()).issues.find((i) => i.number === number) ?? null;
    },
    *commentOnIssue({number, body}) {
      const d = yield* data();
      const issues = d.issues.map((i) =>
        i.number === number ? {...i, comments: [...i.comments, body]} : i,
      );
      restate.state().set("data", {...d, issues});
      yield* record((s) => s.commented.push({number, body}));
      return {commented: true as const};
    },
    *createIssue({title, body}) {
      const d = yield* data();
      const number = Math.max(0, ...d.issues.map((i) => i.number)) + 1;
      restate
        .state()
        .set("data", {...d, issues: [...d.issues, {number, title, body, comments: []}]});
      yield* record((s) => s.created.push(`issue #${number}: ${title}`));
      return {number};
    },
    *searchWeb({query}) {
      return (yield* data()).web
        .filter((p) => matches(`${p.title} ${p.text}`, query))
        .map(({url, title}) => ({url, title}));
    },
    *fetchPage({url}) {
      yield* record((s) => (s.fetches[url] = (s.fetches[url] ?? 0) + 1));
      return (yield* data()).web.find((p) => p.url === url) ?? null;
    },
    *seed(fixtures) {
      restate.state().set("data", fixtures);
      restate.state().set("stats", noStats);
    },
    *stats() {
      return yield* stats();
    },
  },
});
