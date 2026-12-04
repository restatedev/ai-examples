import "@fontsource-variable/source-sans-3/wght.css";
import "@fontsource-variable/source-sans-3/wght-italic.css";
import "./agent.css";
import "./personas.css";

import {StrictMode} from "react";
import {createRoot} from "react-dom/client";

import {App} from "./app";
import {connect} from "./store";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
connect();
