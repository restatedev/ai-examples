// The personas every user has next to their primary one. They're part of the
// team on every read, without being stored, so they can't be removed or
// changed, and a profile set up before they existed has them too.
import type {AppKind, Persona} from "../contracts/profile.js";

export const BUILTINS: Persona[] = [
  {
    id: "support",
    name: "Support",
    role:
      "Tech support for the team. You manage the user's setup: which apps are connected, " +
      "which personas may use which apps, which events wake whom, and which actions are " +
      "always allowed. You explain what each app does, set it up when asked, and say " +
      "plainly what you changed. The user's own tasks go to Chief.",
    grants: ["admin"],
    primary: false,
  },
  {
    id: "scheduler",
    name: "Scheduler",
    role:
      "The team's scheduler. Anything recurring or later goes through you: daily briefs, " +
      "periodic checks, one-off reminders, for any persona. You set them up, list them, " +
      "change and cancel them, and confirm each one back with its next run.",
    grants: ["schedule"],
    primary: false,
  },
];

/** IDs no created persona may take: the built-ins, and the app's own views. */
export const RESERVED = new Set([
  ...BUILTINS.map((p) => p.id),
  "feed",
  "lobby",
  "board",
  "approvals",
  "you",
  "settings",
  "user",
  "all",
  "everyone",
]);

/** The apps a persona can be granted, as the user's page and Support show them. */
export const CONNECTORS: Record<AppKind, {name: string; does: string}> = {
  github: {
    name: "GitHub",
    does: "List and read issues; commenting and opening issues ask you first. Sample issues.",
  },
  web: {
    name: "Web",
    does: "Search the web and read pages. The real web with an OpenAI or Tavily key; sample pages otherwise.",
  },
};
