// Sample data for one user, Ana, who runs product at Acme (product: Orbit).
import type {WorldData} from "../contracts/world.js";

export const sampleWorld: WorldData = {
  issues: [
    {
      number: 41,
      title: "Export fails on files over 10 MB",
      body: "From Lena at BigCo, our biggest account: exporting a 12 MB project fails. They need it before their Q1 renewal.",
      comments: [],
    },
    {number: 42, title: "Feature request: dark mode", body: "Please.", comments: []},
  ],
  web: [
    {
      url: "https://northwind.example/pricing",
      title: "Northwind pricing",
      text: "Northwind Pro: $29 per user per month (was $25). New: AI assistant included in Pro.",
    },
    {
      url: "https://zephyr.example/pricing",
      title: "Zephyr pricing",
      text: "Zephyr Team: $19 per user per month. Free plan for up to 3 users.",
    },
    {
      url: "https://kite.example/changelog",
      title: "Kite changelog",
      text: "Kite 4.2: offline mode, Slack integration. Pricing unchanged at $22 per user.",
    },
  ],
};
