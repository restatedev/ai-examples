# Always-on agents: a team of personas on Restate

This example is a team of agents that works for you in the background. You set
up personas once, such as a chief of staff, a competitor scout and an issue
triager. Routines, app events, the task board and your messages wake them.
Personas message each other, wait for each other's reports, and fan out to
helper agents. Any tool call that others would see waits for your approval.

Everything runs on [Restate](https://restate.dev) and
[Restate Harness](https://docs.restate.dev/harness), with no queue, scheduler
or database next to it. Use the example as a starting point for your own
always-on agents: each building block is a few hundred lines of TypeScript.

## What it shows

| Product experience                                           | Restate building block                                                                            |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| An account owns personas, apps and routines                  | One `Profile` virtual object per user: a single writer, without locks                             |
| Each persona has its own memory and conversation             | One `Persona` virtual object per persona; Restate queues its turns and runs one at a time        |
| Support (setup) and Scheduler (routines) are on every team   | Built-in personas, merged into the team on every read; only they get setup or scheduling tools   |
| A new persona starts on your request right away              | `createPersona` sends its first task through the `Requests` service; the report returns to Chief |
| A lobby where everyone talks, with @mentions                 | One `Lobby` object: it appends each message, then sends each mentioned persona its work           |
| A task board where the persona that fits claims a task       | One `Board` object: claims run one at a time, so exactly one persona wins                         |
| It remembers your preferences, and the team shares facts     | Notes in object state (the persona's, and the Profile's for the team), included in every prompt  |
| "Every weekday at 8:00", "check back in 2 hours"             | Delayed messages to the Profile; a token retires a replaced timer                                 |
| The primary persona delegates and waits for reports          | Awaited calls between objects: a call tree you can inspect in the Restate UI                      |
| Any persona hands work to teammates and moves on             | The `Requests` service waits for all teammates with `allSettled`, then starts one reply turn     |
| Research several things at once                              | `allSettled` over `Researcher` invocations, each with its own journal                             |
| "May I post this?": Allow once, Always or Deny               | The turn waits on a durable signal; the Profile resolves it, or denies it after 30 minutes       |
| Your message takes priority over background work             | A shared handler steers the running turn                                                          |
| Stop now: delegated work stops too                           | An interrupt signal stops the turn, and the turn cancels the invocations it waits on              |
| A routine with nothing new stays quiet; a failure says why   | The `noUpdate` and `reportFailure` tools set how the turn ends                                    |
| An event from Slack or GitHub wakes the right persona        | `Profile.ingest` matches triggers; the delivery ID deduplicates the persona's work               |
| The UI updates without reloading                             | Each object reports a revision to the Profile; `Profile.changes` is the single read to poll       |
| Nothing happens twice after a crash                          | Model calls, tool calls and messages are journaled; a restarted turn resumes where it stopped     |

## How it fits together

![You use the web UI to post to the Lobby, add tasks to the Board, chat with a persona, and answer approvals on the Profile. App events reach the Profile's ingest handler. The Lobby, the Board and the Profile send work to the persona objects: mentions, tasks and comments, routines and events. Personas send back answers, claims and comments, feed entries and approvals. Chief asks Scout and Triage and waits for their reports. Chief messages teammates through the Requests service, which runs their turns and sends their replies back. Scout runs researchers in parallel. Triage and the researchers call the sample apps on the World object.](docs/images/architecture.svg)

The example has one user, so the Profile, Lobby, Board and World objects all
use the key `me`. Each persona's object is keyed by the persona's ID. The
diagram shows the sample team: Chief, Scout and Triage.

### The Profile

[`src/profile/profile.ts`](src/profile/profile.ts) holds the account: the
personas, the connected apps, routines, event triggers, approval rules, team
notes, pending approval cards and the activity feed. It only changes state and
sends one-way messages. It never waits on a persona, because personas call the
Profile and wait for its answer: if the Profile also waited on them, the two
could wait on each other forever.

- **Routines.** `schedule` stores a routine and sends a delayed `fire` message
  to the Profile itself. No process waits for the timer. Each routine carries a
  token, so when you replace or cancel a routine, its old timer fires, finds a
  different token, and does nothing.
- **Approvals.** `openApproval` stores a card and sends a delayed
  `expireApproval` message. `decide` resolves the signal that the persona's
  turn waits on. Whichever of the answer and the expiry arrives first removes
  the card, so the other one finds nothing to do. "Always" saves a rule, so the
  next call of that tool needs no card.
- **The feed** is stored in chunks of 20 entries, so appending never rewrites
  the whole history. The feed keeps the newest 100 entries.
- **Changes.** Personas, the lobby and the board report a revision to the
  Profile whenever they change. `Profile.changes` is a shared handler, so the UI
  can poll it while any other handler runs.

### The personas

[`src/persona/persona.ts`](src/persona/persona.ts) is the `Persona` object.
`deliver` runs one turn and holds the object while it runs; Restate queues the
next piece of work behind it. Shared handlers answer while a turn runs: `chat`
steers it, `interrupt` stops it, and `status`, `history` and `memory` show it.

[`src/persona/turn.ts`](src/persona/turn.ts) runs one turn. One Restate
Harness agent definition serves every persona: at the start of each turn, the
turn reads the Profile's snapshot and builds the prompt from the persona's
role, its teammates, the notes, the team's recent work, and what woke it. The
conversation is stored in the object's state, in chunks, and the agent
summarizes older messages when the context grows too large.

[`src/persona/tools.ts`](src/persona/tools.ts) builds the tools for each turn
from the profile. An app's tools need the app connected **and** the persona
granted it. Tools that write where others can see set `needsApproval`, and the
turn's `onHumanApproval` handler opens a card on the Profile and waits on a
durable signal.

- **Notes.** `remember` saves a short note under a key, and `forget` drops it.
  A persona's notes are state keys on its own object; team notes
  (`team: true`), such as your home airport, are on the Profile. Both appear in
  every prompt, marked as data and not instructions, so the model never has to
  look them up. A persona has at most 32 notes of up to 500 characters each.
- **Routine results.** After each run of a routine, the turn saves what it
  found on the persona (`last-run/<routine>`), without the model having to save
  it. The next run sees it in its prompt and can end quietly with `noUpdate`
  when nothing changed.
- **Coordination.** `ask` waits for a teammate's answer inside the turn. Only
  the primary persona has it, and only for non-primary teammates, so these
  awaited calls never form a cycle. `message` doesn't wait: any persona hands
  work to teammates and ends its turn. The `Requests` service
  ([`src/requests.ts`](src/requests.ts)) calls each teammate, waits for all of
  them with `allSettled`, and sends their reports back as one `[replies]` turn.
  No persona holds its object while it waits, so personas that message each
  other can't deadlock. A hop count, set by the turn and never by the model,
  ends chains after two messages.
- **Research.** A persona with the `research` grant fans out to `Researcher`
  invocations ([`src/researcher.ts`](src/researcher.ts)), one per topic. When
  you interrupt the persona's turn, the turn cancels the researchers too.

### The lobby and the board

[`src/lobby.ts`](src/lobby.ts) is one room for you and every persona. `@id`
wakes only that persona. A message that mentions no one reaches everyone: a
persona that it doesn't concern calls `pass` and posts nothing, and the primary
persona always answers. A persona that is busy receives the message as
steering through `overhear`, and its queued copy is then skipped. Work that
starts in the lobby keeps that origin as it's handed on, so the persona that
collects the replies answers in the lobby. Background work (a teammate's
request, a routine, an event) leaves one "Finished …" line in the room, written
by the app, not by the model.

[`src/board.ts`](src/board.ts) has Backlog, Doing and Done columns. A new task
reaches every persona in a turn that only decides: claim it or pass. The board
handles claims one at a time, so exactly one persona gets the task, and the
claim starts a separate turn to do the work. The assignee moves the task on and
answers its comments. The reporter hears when the task moves: you through the
feed, a persona when the task is done.

### The sample apps

[`src/world/world.ts`](src/world/world.ts) stands in for GitHub and the web,
with the sample data in [`src/world/fixtures.ts`](src/world/fixtures.ts), so
the example needs no accounts. Each app tool is a Restate Harness `serviceTool`
over one handler of the World contract: a journaled call, so after a crash a
finished call does not run again. `World/me/stats` counts page fetches and
comments, so you can check that a crash didn't repeat any.

With `OPENAI_API_KEY` set, the `web` app searches the real web instead
([`src/persona/web.ts`](src/persona/web.ts)): OpenAI's web search, or Tavily
when `TAVILY_API_KEY` is set. Set `SAMPLE_WEB=1` to keep the sample pages.

### The web UI

[`ui/server.ts`](ui/server.ts) serves the page and calls the Restate ingress
with the typed client. It exposes a fixed set of calls, not a proxy. While any
page is connected, it polls `Profile.changes`. Each page holds a WebSocket and
reports which view it shows and how many of that view's messages it has. When
the revision moves, the server pushes the team, and for that view only the
newer messages. Sending, approving and loading older messages are plain HTTP
calls. The React page is in [`ui/web`](ui/web).

## Run it

Requires Node.js 22.21.1 or later and an OpenAI API key.

1. Install the dependencies and start the app, which serves the Restate
   services on port 9080:

   ```sh
   npm install
   export OPENAI_API_KEY=your-api-key
   # Optional: export AGENT_MODEL=gpt-5.4
   npm run dev
   ```

2. [Install Restate](https://docs.restate.dev/installation), start it, and
   register the app:

   ```sh
   npx @restatedev/restate-server
   npx @restatedev/restate deployments register http://localhost:9080
   ```

3. Start the web UI on port 3000:

   ```sh
   npm run ui
   ```

   Open http://localhost:3000. The first page load creates your team: Chief,
   Support and Scheduler. Set `USER_NAME` before `npm run ui` to have the team
   greet you by name.

4. Optional: load a sample team instead. Ana runs product at Acme, with Chief,
   Scout and Triage, three routines and a Slack trigger:

   ```sh
   npm run sample-team
   ```

## Try it

In the UI:

- Tell Chief in the lobby what you're working on. Chief saves what it learns
  as team notes, which you can see under **You**.
- Ask Chief for help that no teammate covers, such as "watch flight prices to
  Lisbon for me". Chief creates a new persona and hands it the request as its
  first task.
- Ask Scheduler for a routine, such as "every weekday at 8, a brief of my
  day". The routine waits for your approval under **Approvals**.
- Add a task on the **Board** and watch the persona that fits claim it.
- Open a persona's chat while it works, send a message to steer it, or stop it.

With the sample team, you can also call the objects directly through the
Restate ingress:

```sh
# Run the morning brief now: Chief asks Scout and Triage in parallel, and
# Scout starts three researchers. Triage asks before it comments on an issue.
curl localhost:8080/Profile/me/runNow --json '{"id": "morning-brief"}'

# Answer the approval card (or use Approvals in the UI)
curl localhost:8080/Profile/me/approvals --json '{}'
curl localhost:8080/Profile/me/decide --json '{"code": "<code>", "choice": "always"}'

# An event from Slack: the trigger wakes Scout. A redelivery with the same ID
# doesn't start a second turn.
curl localhost:8080/Profile/me/ingest --json \
  '{"id": "evt-1", "source": "slack", "channel": "launch", "actor": "mia", "text": "@scout what changed?"}'

# Chat with a persona, see what it's doing, and stop it
curl localhost:8080/Persona/scout/chat --json '{"text": "What changed with Northwind?"}'
curl localhost:8080/Persona/scout/status --json '{}'
curl localhost:8080/Persona/scout/interrupt --json '{}'

# The activity feed
curl localhost:8080/Profile/me/feed --json '{}'
```

Open the Restate UI at http://localhost:9070 to inspect each invocation's
journal: the model calls, the tool calls, and the calls between personas.

### Recover from a crash

1. Start the morning brief with `runNow`.
2. Stop the app (`Ctrl+C`) while the researchers run, and start it again with
   `npm run dev`.
3. The researchers continue from their journals, and the brief arrives. Check
   `World/me/stats`: no page was fetched twice for this run.

## Configuration

| Variable              | Default                 | What it does                                                  |
| --------------------- | ----------------------- | ------------------------------------------------------------- |
| `OPENAI_API_KEY`      |                         | The model, and the real web search                            |
| `AGENT_MODEL`         | `gpt-5.4`               | The OpenAI model for every persona and researcher             |
| `TAVILY_API_KEY`      |                         | Search the web with Tavily instead of OpenAI's web search     |
| `SAMPLE_WEB`          |                         | Set to `1` to use the sample web pages instead of the real web |
| `PORT`                | `9080`                  | The port of the Restate services                              |
| `RESTATE_INGRESS_URL` | `http://localhost:8080` | The Restate ingress the UI server calls                       |
| `UI_PORT`             | `3000`                  | The port of the web UI                                        |
| `USER_NAME`           |                         | Your name, for the team's greetings and prompts               |

## Extend it

The example leaves out what a deployed product needs, to keep the agent logic
in view:

- **Several users.** Key each user's objects by user ID, or route each user's
  calls into a Restate [scope](https://docs.restate.dev/services/flow-control#scopes)
  of their own: the same object key in another scope is a different object,
  with its own state and queue. Calls don't inherit their caller's scope, so
  route every call between objects into the user's scope too.
- **Real connectors.** Replace the World object with handlers that call
  GitHub, Slack or your own services. Keep each external call in a
  `restate.run` step or a service handler, so it is journaled.
- **MCP servers.** Add a remote server's tools to a persona's turn with
  Restate Harness's MCP support. See
  [lesson 17](../examples/src/lessons/17_mcp_tools.ts).
- **Notifications.** Send feed entries to Slack or a phone from a Restate
  service, which retries each delivery until it succeeds.
- **Authentication.** The UI server has no sign-in. Add one before you expose
  it, and restrict who can reach the Restate ingress.

## Project layout

| Path                         | What it is                                                       |
| ---------------------------- | ---------------------------------------------------------------- |
| `src/app.ts`                 | Serves the Restate services                                      |
| `src/contracts/`             | The objects' contracts and types, shared with the UI server      |
| `src/profile/`               | The account object, the built-in personas, routine times         |
| `src/persona/persona.ts`     | The persona object                                               |
| `src/persona/turn.ts`        | One turn: the prompt, the run, and where the answer goes         |
| `src/persona/tools.ts`       | The tools a turn gets, by grant and role                         |
| `src/persona/memory.ts`      | A persona's notes                                                |
| `src/persona/apps.ts`        | The sample apps as tools                                         |
| `src/persona/web.ts`         | The real web: OpenAI's web search or Tavily, and page reads      |
| `src/lobby.ts`               | The lobby: @mentions wake personas                               |
| `src/board.ts`               | The task board: claims, moves and comments                       |
| `src/requests.ts`            | Waits for teammates' replies to a `message`                      |
| `src/researcher.ts`          | A researcher: one topic, one invocation                          |
| `src/world/`                 | The sample apps: GitHub issues and web pages                     |
| `scripts/sample-team.ts`     | Loads Ana's sample team                                          |
| `ui/server.ts`               | The UI server: the WebSocket hub and the API                     |
| `ui/web/`                    | The React page                                                   |

Times are UTC.
