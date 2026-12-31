import { expect, test } from "bun:test";
import vm from "node:vm";
import { useFigma } from "./use-figma.mjs";

const source = await Bun.file(new URL("../src/cursor_mcp_plugin/code.js", import.meta.url)).text();

function fixture() {
  const page = { id: "0:1", name: "Page", children: [], async loadAsync() {} };
  const target = {
    id: "1:2", parent: page, name: "Card", type: "RECTANGLE", opacity: 1,
    strokeWeight: 3, strokeStyleId: "", boundVariables: { strokes: [] },
    strokes: [{
      type: "GRADIENT_LINEAR",
      gradientTransform: [[0.5, 0.5, 0], [-0.5, 0.5, 0.5]],
      gradientStops: [
        { position: 0, color: { r: 1, g: 0, b: 0, a: 1 } },
        { position: 0.8, boundVariables: {}, color: { r: 0, g: 0, b: 1, a: 0.5 } },
      ],
    }],
  };
  page.selection = [target];
  const figma = {
    currentPage: page, showUI() {}, on() {}, ui: { postMessage() {} },
    clientStorage: { async getAsync() { return "test"; } },
  };
  const context = vm.createContext({ figma, __html__: "" });
  vm.runInContext(source, context);
  const calls = [];
  const client = {
    async callTool({ name, arguments: args }) {
      calls.push({ name, args });
      const text = name === "join_channel"
        ? `Successfully joined channel: ${args.channel}`
        : JSON.stringify(await context.handleCommand(name, args));
      return { content: [{ type: "text", text }] };
    },
  };
  const run = (edit) => useFigma(client, "test", edit);
  return { run, page, target, calls, command: context.handleCommand };
}

test("read once and send only changed fields, preserving stroke geometry", async () => {
  const { run, target, calls } = fixture();
  const expected = structuredClone(target.strokes);
  expected[0].gradientStops[1].color.a = 0.4;
  const updated = await run(async (figma) => {
    const node = await figma.getNodeByIdAsync(target.id);
    expect(await figma.getNodeByIdAsync(target.id)).toBe(node);
    node.strokeStopColors.at(-1).a *= 0.8;
  });
  expect(calls.map((call) => call.name)).toEqual([
    "join_channel", "get_document_info", "get_selection", "get_editable_node", "apply_node_patch",
  ]);
  expect(Object.keys(calls.at(-1).args.patch)).toEqual(["strokeStopColors"]);
  expect(target.strokes).toEqual(expected);
  expect(target.strokeWeight).toBe(3);
  expect(updated[0].strokeStopColors[1].a).toBe(0.4);
});

test("unchanged, failed and read-only edits send no patch", async () => {
  const { run, target, calls } = fixture();
  await run((f) => f.getNodeByIdAsync(target.id));
  await expect(run(async (f) => {
    (await f.getNodeByIdAsync(target.id)).opacity = 0;
    throw new Error("cancelled");
  })).rejects.toThrow("cancelled");
  await expect(run(async (f) => {
    (await f.getNodeByIdAsync(target.id)).name = "Changed";
  })).rejects.toThrow("Cannot edit");
  expect(calls.some((call) => call.name === "apply_node_patch")).toBe(false);
});

test("reject stale gradients and deselected targets", async () => {
  const { run, target, page } = fixture();
  await expect(run(async (f) => {
    (await f.getNodeByIdAsync(target.id)).opacity = 0;
    target.strokes[0].gradientTransform[0][0] = 0.9;
  })).rejects.toThrow("Node changed");
  await expect(run(async (f) => {
    (await f.getNodeByIdAsync(target.id)).opacity = 0;
    page.selection = [];
  })).rejects.toThrow("not selected");
  expect(target.opacity).toBe(1);
});

test("validate the entire patch at the plugin boundary and accept zero", async () => {
  const { command, target } = fixture();
  const nodeId = target.id;
  const { version, node } = await command("get_editable_node", { nodeId });
  const apply = (patch) => command("apply_node_patch", { nodeId, expected: version, patch });
  const colors = structuredClone(node.strokeStopColors);
  colors[0].a = -1;
  for (const patch of [
    {}, { opacity: 2 }, { opacity: 0, name: "changed" },
    { opacity: 0, strokeStopColors: [] }, { opacity: 0, strokeStopColors: colors },
  ]) {
    await expect(apply(patch)).rejects.toThrow();
    expect(target.opacity).toBe(1);
  }
  expect((await apply({ opacity: 0 })).node.opacity).toBe(0);
});

test("omit unsupported paints, styles and variable bindings", async () => {
  const { command, target } = fixture();
  const read = async () => (await command("get_editable_node", { nodeId: target.id })).node;
  const paint = target.strokes[0];
  target.strokeStyleId = "S:1";
  expect(await read()).not.toHaveProperty("strokeStopColors");
  target.strokeStyleId = "";
  target.strokes = [paint, paint];
  expect(await read()).not.toHaveProperty("strokeStopColors");
  target.strokes = [{ type: "SOLID" }];
  expect(await read()).not.toHaveProperty("strokeStopColors");
  target.strokes = [paint];
  paint.gradientStops[1].boundVariables = { color: { id: "V:1" } };
  target.boundVariables = { opacity: { id: "V:2" } };
  expect(await read()).toEqual({ id: target.id, type: target.type, name: target.name });
});

test("stop after a conflict and identify earlier confirmed edits", async () => {
  const { page, target, run } = fixture();
  const second = { ...target, id: "1:3" };
  page.selection.push(second);
  await expect(run(async (f) => {
    (await f.getNodeByIdAsync(target.id)).opacity = 0.7;
    (await f.getNodeByIdAsync(second.id)).opacity = 0.7;
    second.opacity = 0.6;
  })).rejects.toThrow("Check 1:3. Confirmed edits: 1:2");
  expect(target.opacity).toBe(0.7);
  expect(second.opacity).toBe(0.6);
});

test("restore opacity if Figma rejects the stroke assignment", async () => {
  const { target, run } = fixture();
  const original = target.strokes;
  Object.defineProperty(target, "strokes", {
    get() { return original; },
    set() { throw new Error("Paint rejected"); },
  });
  await expect(run(async (f) => {
    const draft = await f.getNodeByIdAsync(target.id);
    draft.opacity = 0.5;
    draft.strokeStopColors[0].r = 0;
  })).rejects.toThrow("Paint rejected");
  expect(target.opacity).toBe(1);
});
