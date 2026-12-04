// Loads a sample team into a running app: Ana, who runs product at Acme, with
// Chief, Scout and Triage, three routines and a Slack trigger.
//   npm run sample-team [-- <ingress URL>]
// Without it, the UI starts you with Chief and the built-ins, and you build
// the team by asking Chief.
import type {SetupInput} from "../src/contracts/profile.js";

const team: SetupInput = {
  facts: {name: "Ana"},
  personas: [
    {
      id: "chief",
      name: "Chief",
      role: "Ana's chief of staff. Sends the morning brief and keeps the others on track.",
      grants: ["github"],
      primary: true,
    },
    {
      id: "scout",
      name: "Scout",
      role: "Watches competitors' pricing and launches.",
      grants: ["web", "research"],
      primary: false,
    },
    {
      id: "triage",
      name: "Triage",
      role: "Triages Orbit's GitHub issues and answers what it can.",
      grants: ["github"],
      primary: false,
    },
  ],
  apps: ["github", "web"],
  routines: [
    {
      id: "morning-brief",
      personaId: "chief",
      instruction: "Send Ana her morning brief: ask Scout and Triage what changed.",
      when: {daily: {hour: 8, minute: 0, weekdaysOnly: true}},
    },
    {
      id: "competitor-check",
      personaId: "scout",
      instruction: "Check Northwind, Zephyr and Kite for pricing changes and launches.",
      when: {every: {minutes: 360}},
    },
    {
      id: "issue-digest",
      personaId: "triage",
      instruction: "Summarize new GitHub issues on acme/orbit.",
      when: {daily: {hour: 9, minute: 0, weekdaysOnly: true}},
    },
  ],
  triggers: [
    {
      id: "ask-scout",
      personaId: "scout",
      source: "slack",
      channel: "launch",
      phrase: "@scout",
      instruction: "Answer in a line.",
    },
  ],
};

const ingress = process.argv[2] ?? "http://localhost:8080";
const response = await fetch(`${ingress}/Profile/me/setup`, {
  method: "POST",
  headers: {"content-type": "application/json"},
  body: JSON.stringify(team),
});
console.log("Profile/me/setup", response.status, await response.text());
