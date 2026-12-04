import {serve} from "@restatedev/restate-sdk";
import {board} from "./board.js";
import {lobby} from "./lobby.js";
import {persona} from "./persona/persona.js";
import {profile} from "./profile/profile.js";
import {requests} from "./requests.js";
import {researcherService} from "./researcher.js";
import {world} from "./world/world.js";

await serve({
  services: [
    // The user's account, and one object per persona.
    profile,
    persona,
    // Workers a persona fans out to, and the waiting for teammates' replies.
    researcherService,
    requests,
    // The room where the user and every persona talk in the open, and the task board.
    lobby,
    board,
    // The connected apps, with sample data.
    world,
  ],
  port: Number(process.env.PORT ?? 9080),
});
