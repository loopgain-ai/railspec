import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

async function loadTsModule(entryPoint) {
  const res = await build({
    entryPoints: [entryPoint],
    bundle: true,
    write: false,
    platform: "node",
    format: "esm",
  });
  const code = res.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`;
  return import(dataUrl);
}

test("subscribe handler validates emails, traps honeypot, and creates Resend contact in segment", async () => {
  const { handleSubscribeRequest, normalizeAndValidateEmail } =
    await loadTsModule("server/subscribe.ts");

  assert.equal(
    normalizeAndValidateEmail("  Dev@Example.COM "),
    "dev@example.com"
  );
  assert.equal(normalizeAndValidateEmail("not-an-email"), null);
  assert.equal(normalizeAndValidateEmail("a@b..com"), null);
  assert.equal(normalizeAndValidateEmail(""), null);

  // Invalid email returns 400 without calling fetch
  let fetchCalled = false;
  const fakeFetch = async () => {
    fetchCalled = true;
    return new Response("{}", { status: 200 });
  };
  const badRes = await handleSubscribeRequest(
    { email: "invalid" },
    { apiKey: "re_test", segmentId: "seg_123" },
    fakeFetch
  );
  assert.equal(badRes.status, 400);
  assert.equal(fetchCalled, false);

  // Honeypot silently succeeds without calling Resend
  const botRes = await handleSubscribeRequest(
    { email: "bot@spam.example", website: "https://spam.example" },
    { apiKey: "re_test", segmentId: "seg_123" },
    fakeFetch
  );
  assert.equal(botRes.status, 200);
  assert.equal(botRes.body.ok, true);
  assert.equal(fetchCalled, false);

  // Missing config returns 503
  const unconfigured = await handleSubscribeRequest(
    { email: "user@example.com" },
    {},
    fakeFetch
  );
  assert.equal(unconfigured.status, 503);

  // Happy path calls POST /contacts then sends RailSpec confirmation email from @railspec.dev
  const calls = [];
  const okFetch = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ id: "cnt_1" }), { status: 200 });
  };
  const okRes = await handleSubscribeRequest(
    { email: "  Alice@Example.com ", website: "" },
    { apiKey: "re_live_key", segmentId: "seg_railspec" },
    okFetch
  );
  assert.equal(okRes.status, 200);
  assert.equal(okRes.body.ok, true);
  assert.match(String(okRes.body.message), /confirmation email/i);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, "https://api.resend.com/contacts");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers.Authorization, "Bearer re_live_key");
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    email: "alice@example.com",
    unsubscribed: false,
    segments: [{ id: "seg_railspec" }],
  });
  assert.equal(calls[1].url, "https://api.resend.com/emails");
  assert.equal(calls[1].init.method, "POST");
  const emailPayload = JSON.parse(calls[1].init.body);
  assert.equal(emailPayload.from, "RailSpec <updates@railspec.dev>");
  assert.deepEqual(emailPayload.to, ["alice@example.com"]);
  assert.match(emailPayload.subject, /RailSpec/);
  assert.match(emailPayload.html, /#09090b/);
  assert.match(emailPayload.html, /https:\/\/railspec\.dev\/logo-email\.png/);
  assert.match(emailPayload.html, /railspec\.dev/);
  assert.doesNotMatch(emailPayload.html, /loopgain\.ai/i);
  assert.match(emailPayload.text, /railspec\.dev/);
  assert.match(emailPayload.html, /LoopGain Technologies Inc\./);
  assert.match(emailPayload.html, /551 Lakeshore Rd E, Suite 285, Mississauga, ON L5G 0A8/);
  assert.match(emailPayload.text, /LoopGain Technologies Inc\., 551 Lakeshore Rd E/);
});

test("subscribe handler still succeeds if confirmation email delivery fails transiently", async () => {
  const { handleSubscribeRequest } = await loadTsModule("server/subscribe.ts");

  let callIndex = 0;
  const partialFetch = async () => {
    callIndex += 1;
    if (callIndex === 1) {
      return new Response(JSON.stringify({ id: "cnt_2" }), { status: 200 });
    }
    return new Response(JSON.stringify({ message: "Temporary error" }), {
      status: 500,
    });
  };

  const res = await handleSubscribeRequest(
    { email: "bob@example.com" },
    { apiKey: "re_live_key", segmentId: "seg_railspec" },
    partialFetch
  );
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
});

test("subscribe handler adds existing Resend contact to segment on duplicate 409", async () => {
  const { handleSubscribeRequest } = await loadTsModule("server/subscribe.ts");

  const calls = [];
  const dupFetch = async (url, init) => {
    calls.push({ url, method: init.method });
    if (calls.length === 1) {
      return new Response(
        JSON.stringify({ message: "Contact already exists" }),
        { status: 409 }
      );
    }
    return new Response(JSON.stringify({ id: "seg_railspec" }), { status: 200 });
  };

  const res = await handleSubscribeRequest(
    { email: "existing@example.com" },
    { apiKey: "re_live_key", segmentId: "seg_railspec" },
    dupFetch
  );
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(calls.length, 2);
  assert.equal(
    calls[1].url,
    "https://api.resend.com/contacts/existing%40example.com/segments/seg_railspec"
  );
  assert.equal(calls[1].method, "POST");
});

test("api/subscribe Fetch adapter enforces method, body size, security headers, and rate limit", async () => {
  const { handleFetch, resetSubscribeRateLimitForTests } = await loadTsModule(
    "api/subscribe.ts"
  );
  resetSubscribeRateLimitForTests();

  // Reject GET with 405
  const getRes = await handleFetch(
    new Request("https://railspec.dev/api/subscribe", { method: "GET" })
  );
  assert.equal(getRes.status, 405);
  assert.equal(getRes.headers.get("allow"), "POST");
  assert.equal(getRes.headers.get("x-content-type-options"), "nosniff");
  assert.equal(getRes.headers.get("cache-control"), "no-store");

  // Reject oversized body with 413
  const bigRes = await handleFetch(
    new Request("https://railspec.dev/api/subscribe", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "cf-connecting-ip": "203.0.113.10",
      },
      body: JSON.stringify({ email: "a@b.com", pad: "x".repeat(5000) }),
    })
  );
  assert.equal(bigRes.status, 413);

  // Enforce per-IP rate limit (5 requests/min -> 6th gets 429)
  resetSubscribeRateLimitForTests();
  const mockFetch = async () =>
    new Response(JSON.stringify({ id: "cnt_ok" }), { status: 200 });

  for (let i = 0; i < 5; i++) {
    const res = await handleFetch(
      new Request("https://railspec.dev/api/subscribe", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "cf-connecting-ip": "203.0.113.42",
        },
        body: JSON.stringify({ email: `user${i}@example.com` }),
      }),
      { RESEND_API_KEY: "re_test", RESEND_SEGMENT_ID: "seg_test" },
      mockFetch
    );
    assert.equal(res.status, 200);
  }

  const rateLimited = await handleFetch(
    new Request("https://railspec.dev/api/subscribe", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "cf-connecting-ip": "203.0.113.42",
      },
      body: JSON.stringify({ email: "user6@example.com" }),
    }),
    { RESEND_API_KEY: "re_test", RESEND_SEGMENT_ID: "seg_test" },
    mockFetch
  );
  assert.equal(rateLimited.status, 429);
  assert.equal(rateLimited.headers.get("retry-after"), "60");
});

test("Cloudflare Pages Function functions/api/subscribe.ts delegates to handleFetch", async () => {
  const { onRequest } = await loadTsModule("functions/api/subscribe.ts");
  const res = await onRequest({
    request: new Request("https://railspec.dev/api/subscribe", {
      method: "GET",
    }),
    env: {},
  });
  assert.equal(res.status, 405);
});

test("buildReleaseUpdateEmail reuses the RailSpec layout with broadcast unsubscribe and HTML escaping", async () => {
  const { buildReleaseUpdateEmail } = await loadTsModule(
    "server/subscribe-email.ts"
  );

  const broadcast = buildReleaseUpdateEmail({
    version: "0.1.2",
    summary: "Faster drift checks & <safe> escaping.",
    highlights: [
      { title: "Drift engine", detail: "2x faster structural checks." },
      { title: "Guardrails", detail: "New token-aware shell rules." },
    ],
  });

  assert.equal(broadcast.subject, "RailSpec v0.1.2 is out");
  assert.match(broadcast.html, /https:\/\/railspec\.dev\/logo-email\.png/);
  assert.match(broadcast.html, /RELEASE V0\.1\.2/);
  assert.match(broadcast.html, /&lt;safe&gt;/);
  assert.match(broadcast.html, /\{\{\{RESEND_UNSUBSCRIBE_URL\}\}\}/);
  assert.match(
    broadcast.html,
    /https:\/\/github\.com\/loopgain-ai\/railspec\/releases\/tag\/v0\.1\.2/
  );
  assert.doesNotMatch(broadcast.html, /loopgain\.ai/i);

  const preview = buildReleaseUpdateEmail({
    version: "v0.1.2",
    summary: "Preview summary.",
    highlights: [{ title: "Item", detail: "Detail" }],
    isBroadcast: false,
  });
  assert.doesNotMatch(preview.html, /\{\{\{RESEND_UNSUBSCRIBE_URL\}\}\}/);
});

test("subscribe handler sends owner notification when notifyEmail is configured and isolates failures", async () => {
  const { handleSubscribeRequest } = await loadTsModule("server/subscribe.ts");

  // Happy path: creates contact, sends subscriber confirmation AND owner alert
  const calls = [];
  const okFetch = async (url, init) => {
    calls.push({ url, body: init.body ? JSON.parse(init.body) : null });
    return new Response(JSON.stringify({ id: "ok" }), { status: 200 });
  };

  const res = await handleSubscribeRequest(
    { email: "newdev@example.com" },
    {
      apiKey: "re_live_key",
      segmentId: "seg_railspec",
      notifyEmail: "Owner@RailSpec.dev ",
    },
    okFetch
  );
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(calls.length, 3);
  const emailCalls = calls.filter((c) => c.url === "https://api.resend.com/emails");
  assert.equal(emailCalls.length, 2);
  const ownerAlert = emailCalls.find((c) =>
    c.body.to.includes("owner@railspec.dev")
  );
  assert.ok(ownerAlert, "expected owner notification email");
  assert.equal(ownerAlert.body.subject, "New RailSpec subscriber: newdev@example.com");
  assert.match(ownerAlert.body.html, /newdev@example\.com/);
  assert.match(ownerAlert.body.text, /newdev@example\.com/);

  // Owner notification failure must NOT break signup or confirmation message
  const failingNotifyFetch = async (url, init) => {
    const parsed = init.body ? JSON.parse(init.body) : null;
    if (
      url === "https://api.resend.com/emails" &&
      parsed?.to?.includes("owner@railspec.dev")
    ) {
      throw new Error("Simulated network error");
    }
    return new Response(JSON.stringify({ id: "ok" }), { status: 200 });
  };
  const partialRes = await handleSubscribeRequest(
    { email: "resilient@example.com" },
    {
      apiKey: "re_live_key",
      segmentId: "seg_railspec",
      notifyEmail: "owner@railspec.dev",
    },
    failingNotifyFetch
  );
  assert.equal(partialRes.status, 200);
  assert.match(String(partialRes.body.message), /confirmation email/i);

  // api/subscribe Fetch adapter forwards RESEND_NOTIFY_EMAIL
  const { handleFetch, resetSubscribeRateLimitForTests } = await loadTsModule(
    "api/subscribe.ts"
  );
  resetSubscribeRateLimitForTests();
  const adapterCalls = [];
  const adapterFetch = async (url, init) => {
    adapterCalls.push({ url, body: init.body ? JSON.parse(init.body) : null });
    return new Response(JSON.stringify({ id: "ok" }), { status: 200 });
  };
  const adapterRes = await handleFetch(
    new Request("https://railspec.dev/api/subscribe", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "cf-connecting-ip": "203.0.113.99",
      },
      body: JSON.stringify({ email: "via-api@example.com" }),
    }),
    {
      RESEND_API_KEY: "re_test",
      RESEND_SEGMENT_ID: "seg_test",
      RESEND_NOTIFY_EMAIL: "alerts@railspec.dev",
    },
    adapterFetch
  );
  assert.equal(adapterRes.status, 200);
  assert.ok(
    adapterCalls.some(
      (c) =>
        c.url === "https://api.resend.com/emails" &&
        c.body?.to?.includes("alerts@railspec.dev")
    )
  );
});
