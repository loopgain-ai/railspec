import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

async function loadHashScrollModule() {
  const res = await build({
    entryPoints: ["src/hooks/useHashScroll.ts"],
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
  });
  const code = res.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`;
  return import(dataUrl);
}

test("scrollToLocationHash scrolls to matching element on initial hash load", async (t) => {
  const { scrollToLocationHash } = await loadHashScrollModule();

  const origWindow = globalThis.window;
  const origDocument = globalThis.document;
  t.after(() => {
    if (origWindow === undefined) delete globalThis.window;
    else globalThis.window = origWindow;
    if (origDocument === undefined) delete globalThis.document;
    else globalThis.document = origDocument;
  });

  const calls = [];
  const elements = new Map([
    [
      "guardrails",
      {
        scrollIntoView(opts) {
          calls.push({ id: "guardrails", opts });
        },
      },
    ],
    [
      "my section",
      {
        scrollIntoView(opts) {
          calls.push({ id: "my section", opts });
        },
      },
    ],
  ]);

  globalThis.document = {
    getElementById(id) {
      return elements.get(id) ?? null;
    },
  };

  // Matching hash scrolls instantly to start
  globalThis.window = { location: { hash: "#guardrails" } };
  assert.equal(scrollToLocationHash(), true);
  assert.deepEqual(calls, [
    { id: "guardrails", opts: { behavior: "instant", block: "start" } },
  ]);

  // URL-encoded hash is decoded before lookup
  calls.length = 0;
  globalThis.window = { location: { hash: "#my%20section" } };
  assert.equal(scrollToLocationHash("smooth"), true);
  assert.deepEqual(calls, [
    { id: "my section", opts: { behavior: "smooth", block: "start" } },
  ]);

  // Empty, bare '#', missing target, and malformed URI component return false safely
  calls.length = 0;
  for (const hash of ["", "#", "#nonexistent", "#%E0%A4%A"]) {
    globalThis.window = { location: { hash } };
    assert.equal(scrollToLocationHash(), false);
  }
  assert.equal(calls.length, 0);
});
