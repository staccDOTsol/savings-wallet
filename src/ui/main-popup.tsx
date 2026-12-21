import "../core/buffer-polyfill.ts";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/tokens.css";
import "./styles/wallet.css";
import { App } from "./App.tsx";

const params = new URLSearchParams(window.location.search);
if (params.get("approval") || params.get("view") === "sidepanel") {
  document.body.classList.add("mode-window");
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App mode="popup" />
  </StrictMode>,
);
