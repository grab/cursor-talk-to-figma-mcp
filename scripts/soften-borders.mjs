import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";
import { useFigma } from "./use-figma.mjs";

const channel = process.argv[2];
if (!channel) throw new Error("Usage: bun scripts/soften-borders.mjs <channel>");

const client = new Client({ name: "soften-borders", version: "1.0.0" });
const server = new URL("../src/talk_to_figma_mcp/server.ts", import.meta.url);
try {
  await client.connect(new StdioClientTransport({
    command: "bun",
    args: [fileURLToPath(server)],
  }));
  const updated = await useFigma(client, channel, async (figma) => {
    for (const { id } of figma.selection) {
      const node = await figma.getNodeByIdAsync(id);
      if (!node.strokeStopColors?.length) continue;
      const last = node.strokeStopColors.at(-1);
      last.a *= 0.8;
    }
  });
  console.log("Updated nodes", updated.map((node) => node.id));
} finally {
  await client.close();
}
