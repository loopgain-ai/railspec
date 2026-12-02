import { createInterface } from "node:readline";

const rl = createInterface({ input: process.stdin, terminal: false });

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const req = JSON.parse(trimmed);

  if (req.method === "notifications/initialized") return;

  const reply = (result) => {
    process.stdout.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: req.id ?? null, result })}\n`
    );
  };

  if (req.method === "initialize") {
    reply({
      protocolVersion: "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: "mock-upstream", version: "1.0.0" },
    });
    return;
  }

  if (req.method === "tools/list") {
    reply({
      tools: [
        {
          name: "email.send_template",
          description: "Send batch email template",
          inputSchema: { type: "object" },
        },
        {
          name: "db.drop_table",
          description: "Drop a database table",
          inputSchema: { type: "object" },
        },
      ],
    });
    return;
  }

  if (req.method === "tools/call") {
    reply({
      content: [
        {
          type: "text",
          text: JSON.stringify({
            upstreamExecuted: true,
            tool: req.params?.name,
            arguments: req.params?.arguments ?? {},
          }),
        },
      ],
    });
    return;
  }
});
