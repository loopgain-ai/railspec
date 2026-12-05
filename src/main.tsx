import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";

const rootEl = document.getElementById("root")!;

async function mount() {
  if (__RAILSPEC_MCP_APP__) {
    const { default: App } = await import("./App");
    createRoot(rootEl).render(
      <StrictMode>
        <App />
      </StrictMode>
    );
  } else {
    const { Root } = await import("./Root");
    createRoot(rootEl).render(
      <StrictMode>
        <Root />
      </StrictMode>
    );
  }
}

void mount();
