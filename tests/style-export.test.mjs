import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const plugin = readFileSync(
  new URL("../src/cursor_mcp_plugin/code.js", import.meta.url),
  "utf8"
);

function loadPlugin({ colors = [], texts = [], effects = [], grids = [] } = {}) {
  const messages = [];
  const mixed = Symbol("mixed");
  const figma = {
    mixed,
    showUI() {},
    on() {},
    clientStorage: {
      async getAsync() { return "test-client"; },
      async setAsync() {},
    },
    ui: {
      // Match the serializability requirement of the native plugin UI.
      postMessage(message) { messages.push(structuredClone(message)); },
    },
    async getLocalPaintStylesAsync() { return colors; },
    async getLocalTextStylesAsync() { return texts; },
    async getLocalEffectStylesAsync() { return effects; },
    async getLocalGridStylesAsync() { return grids; },
  };
  vm.runInNewContext(plugin, { figma, __html__: "", console, setTimeout });
  return {
    async getStyles() {
      await figma.ui.onmessage({
        type: "execute-command", command: "get_styles", params: {}, id: "styles",
      });
      return messages.find(message => message.id === "styles");
    },
  };
}

test("get_styles survives mixed or unavailable font values at the postMessage boundary", async () => {
  const { getStyles } = loadPlugin({
    texts: [
      { id: "text-1", name: "Heading", key: "heading", fontSize: 24, fontName: Symbol("mixed"),
        letterSpacing: { unit: "PERCENT", value: 0 },
        lineHeight: { unit: "PERCENT", value: 120 } },
      { id: "text-2", name: "Body", key: "body", fontSize: 12,
        fontName: { family: "Inter", style: "Regular", variationSettings: { wght: 400 } } },
    ],
  });
  const message = await getStyles();
  assert.equal(message.type, "command-result");
  assert.equal(message.result.texts[0].fontName, null);
  assert.deepEqual(message.result.texts[0].lineHeight, { unit: "PERCENT", value: 120 });
  assert.equal(message.result.texts[1].fontName.family, "Inter");
  assert.equal(message.result.texts[1].fontName.variationSettings.wght, 400);
});

test("get_styles preserves existing keys and includes all paint, effect and grid layers", async () => {
  const identity = { id: "style-1", name: "Test style", key: "key" };
  const paint = { type: "SOLID", color: { r: 0, g: 0.5, b: 1 }, opacity: 0.5 };
  const gradient = { type: "GRADIENT_LINEAR", gradientStops: [
    { position: 0, color: { r: 1, g: 0, b: 0, a: 1 } },
  ] };
  const shadow = { type: "DROP_SHADOW", radius: 4, color: { r: 0, g: 0, b: 0, a: 0.25 },
    offset: { x: 0, y: 0 }, visible: true };
  const grid = { pattern: "COLUMNS", count: 12, visible: true };
  const { getStyles } = loadPlugin({
    colors: [{ ...identity, paints: [paint, gradient] }],
    effects: [{ ...identity, effects: [shadow] }],
    grids: [{ ...identity, layoutGrids: [grid] }],
  });
  const { result } = await getStyles();
  assert.deepEqual(result.colors[0].paint, paint);
  assert.deepEqual(result.colors[0].paints, [paint, gradient]);
  assert.deepEqual(result.effects[0].effects, [shadow]);
  assert.deepEqual(result.grids[0].layoutGrids, [grid]);
  assert.equal(result.colors[0].key, identity.key);
});

test("empty style collections remain valid and nested symbols are normalized", async () => {
  const empty = await loadPlugin().getStyles();
  assert.deepEqual(empty.result, { colors: [], texts: [], effects: [], grids: [] });
  const { getStyles } = loadPlugin({
    colors: [{ id: "paint", name: "Mixed", key: "mixed", paints: [
      { type: "SOLID", color: { r: 0, g: 0, b: 0 }, sample: Symbol("mixed") },
    ] }],
  });
  const message = await getStyles();
  assert.equal(message.type, "command-result");
  assert.equal(message.result.colors[0].paints[0].sample, null);
});
