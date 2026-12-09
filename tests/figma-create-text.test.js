import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const plugin = readFileSync(
  new URL("../src/cursor_mcp_plugin/code.js", import.meta.url),
  "utf8",
);

function createFixture({ loadFontAsync = async () => {}, rejectCharacters = false } = {}) {
  let characters = "";
  const node = {
    id: "1:2",
    type: "TEXT",
    name: "",
    fontName: { family: "Inter", style: "Regular" },
    width: 0,
    height: 0,
    get characters() {
      return characters;
    },
    set characters(text) {
      if (rejectCharacters) throw new Error("cannot update characters");
      characters = text;
      this.width = text.length * 10;
    },
    remove() {
      this.removed = true;
    },
  };
  const messages = [];
  const currentPage = {
    id: "0:1",
    appendChild(child) {
      child.parent = this;
    },
  };
  const figma = {
    ui: { postMessage: (message) => messages.push(message) },
    currentPage,
    clientStorage: { getAsync: async (key) => key === "analyticsClientId" ? "test" : undefined },
    createText: () => node,
    loadFontAsync,
    showUI() {},
    on() {},
  };
  runInNewContext(plugin, {
    figma,
    __html__: "",
    console: { error() {}, warn() {} },
  });
  return {
    node,
    messages,
    createText: (text) => figma.ui.onmessage({
      type: "execute-command",
      id: "create-text",
      command: "create_text",
      params: { text },
    }),
  };
}

test("create_text waits for characters before reporting size and success", async () => {
  const started = Promise.withResolvers();
  const finished = Promise.withResolvers();
  let calls = 0;
  const fixture = createFixture({
    async loadFontAsync() {
      if (++calls === 2) {
        started.resolve();
        await finished.promise;
      }
    },
  });
  const response = fixture.createText("Hello");

  try {
    await started.promise;
    await setImmediate();
    assert.equal(fixture.messages.some((message) => message.id === "create-text"), false);
  } finally {
    finished.resolve();
    await response;
  }

  const message = fixture.messages.find((item) => item.id === "create-text");
  assert.equal(message.type, "command-result");
  assert.equal(message.result.characters, "Hello");
  assert.equal(message.result.width, 50);
  assert.equal(message.result.parentId, "0:1");
});

test("create_text reports failed character assignment and removes the blank node", async () => {
  const fixture = createFixture({ rejectCharacters: true });
  await fixture.createText("Hello");
  const message = fixture.messages.find((item) => item.id === "create-text");

  assert.equal(message.type, "command-error");
  assert.equal(fixture.node.removed, true);
});
