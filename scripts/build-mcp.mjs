import { chmodSync, copyFileSync, existsSync, mkdirSync } from "node:fs";
import { build } from "esbuild";

const banner = {
  js: "#!/usr/bin/env node\nimport { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
};

mkdirSync("dist-mcp", { recursive: true });

await Promise.all([
  build({
    entryPoints: ["mcp/guardrail-server.ts"],
    outfile: "dist-mcp/guardrail-server.mjs",
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node20",
    banner,
  }),
  build({
    entryPoints: ["cli/intent-cli.ts"],
    outfile: "dist-mcp/intent-cli.mjs",
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node20",
    banner,
  }),
]);

chmodSync("dist-mcp/guardrail-server.mjs", 0o755);
chmodSync("dist-mcp/intent-cli.mjs", 0o755);

if (existsSync("dist-mcp-app/index.html")) {
  copyFileSync("dist-mcp-app/index.html", "dist-mcp/studio-app.html");
}

// Stage self-contained runtime artifacts into the Antigravity plugin bundle
if (existsSync("integrations/antigravity/plugin.json")) {
  mkdirSync("integrations/antigravity/bin", { recursive: true });
  copyFileSync(
    "dist-mcp/guardrail-server.mjs",
    "integrations/antigravity/bin/guardrail-server.mjs"
  );
  copyFileSync(
    "dist-mcp/intent-cli.mjs",
    "integrations/antigravity/bin/intent-cli.mjs"
  );
  chmodSync("integrations/antigravity/bin/guardrail-server.mjs", 0o755);
  chmodSync("integrations/antigravity/bin/intent-cli.mjs", 0o755);
  if (existsSync("dist-mcp/studio-app.html")) {
    copyFileSync(
      "dist-mcp/studio-app.html",
      "integrations/antigravity/bin/studio-app.html"
    );
  }
}

console.log(
  "Built dist-mcp/guardrail-server.mjs, dist-mcp/intent-cli.mjs, and staged plugin binaries"
);
