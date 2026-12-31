import { isDeepStrictEqual } from "node:util";

// Use a dedicated connected MCP client. Only tool arguments leave this process.
export async function useFigma(client, channel, edit) {
  async function call(name, args = {}) {
    const response = await client.callTool({ name, arguments: args });
    const text = response.content[0].text;
    if (response.isError) throw new Error(text);
    return text;
  }

  const joined = await call("join_channel", { channel });
  if (joined !== `Successfully joined channel: ${channel}`) throw new Error(joined);
  const { currentPage } = JSON.parse(await call("get_document_info"));
  const { selection } = JSON.parse(await call("get_selection"));
  const selected = new Set(selection.map(({ id }) => id));
  const reads = new Map();

  async function read(nodeId) {
    const { node, version } = JSON.parse(await call("get_editable_node", { nodeId }));
    if (node.id !== nodeId) throw new Error("Unexpected node in response");
    return { node, version, draft: structuredClone(node) };
  }

  await edit({
    currentPage,
    selection,
    async getNodeByIdAsync(nodeId) {
      if (!selected.has(nodeId)) throw new Error("Choose a node from the selection");
      if (!reads.has(nodeId)) reads.set(nodeId, read(nodeId));
      return (await reads.get(nodeId)).draft;
    },
  });

  const writes = [];
  for (const { node, version, draft } of await Promise.all(reads.values())) {
    const patch = {};
    for (const key of new Set([...Object.keys(node), ...Object.keys(draft)])) {
      if (isDeepStrictEqual(node[key], draft[key])) continue;
      if (!["opacity", "strokeStopColors"].includes(key) ||
          !Object.hasOwn(node, key) || draft[key] === undefined) {
        throw new Error(`Cannot edit ${key} on ${node.id}`);
      }
      patch[key] = draft[key];
    }
    if (Object.keys(patch).length) {
      writes.push({ nodeId: node.id, expected: version, patch });
    }
  }

  const updated = [];
  for (const write of writes) {
    try {
      const result = JSON.parse(await call("apply_node_patch", write));
      updated.push(result.node);
    } catch (error) {
      const confirmed = updated.map((node) => node.id).join(", ") || "none";
      throw new Error(`Check ${write.nodeId}. Confirmed edits: ${confirmed}. ${error.message}`);
    }
  }
  return updated;
}
