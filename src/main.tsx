import { StrictMode } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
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
    const app = (
      <StrictMode>
        <Root />
      </StrictMode>
    );
    const currentPath =
      window.location.pathname.replace(/\/+$/, "") || "/";
    const ssrPath = rootEl.getAttribute("data-ssr-path");
    if (rootEl.hasChildNodes() && ssrPath === currentPath) {
      hydrateRoot(rootEl, app);
    } else {
      createRoot(rootEl).render(app);
    }
  }
}

void mount();
