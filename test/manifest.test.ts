/** A toolbox with no UI: no launcher in the manifest, no chips or flags in the code or at run time. */

import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ADA, module, start } from "./harness";

const TOP = join(import.meta.dir, "..");

test("the manifest declares no launcher", () => {
  const manifest = JSON.parse(readFileSync(join(TOP, "prifly-extension.json"), "utf8"));
  expect(manifest).not.toHaveProperty("launch");
  expect(manifest.main).toBe("index.ts");
});

test("no source file shows chips or flags a launcher", () => {
  const sources = readdirSync(TOP).filter((name) => name.endsWith(".ts"));
  expect(sources.length).toBeGreaterThan(10);
  for (const name of sources) {
    const source = readFileSync(join(TOP, name), "utf8");
    expect({ name, show: /\bapi\.show\b|\.show\(/.test(source) }).toEqual({ name, show: false });
    expect({ name, flag: /\bapi\.flag\b|\.flag\(/.test(source) }).toEqual({ name, flag: false });
  }
});

test("the module exports activate and nothing of a launcher", () => {
  expect(typeof module.activate).toBe("function");
  for (const name of ["choices", "open", "launch", "launched", "action", "move"]) {
    expect(module).not.toHaveProperty(name);
  }
});

test("a run with reads and writes shows nothing and flags nothing", async () => {
  const h = await start();
  try {
    await h.api.callTool("instagram_inbox", {});
    await h.api.callTool("instagram_thread", { id: ADA });
    await h.api.callTool("instagram_send", { threadId: ADA, text: "hi" });
    expect(h.api.shown).toEqual([]);
    expect(h.api.flags.size).toBe(0);
    expect(h.api.prompts).toEqual([]);
  } finally {
    await h.cleanup();
  }
});

test("the session instructions describe the toolbox, not chips or drafts", () => {
  const prompt = readFileSync(join(TOP, "prompt.md"), "utf8");
  expect(prompt).toContain("Not done: you cancelled");
  expect(prompt).toContain("confirm card");
  expect(prompt).not.toMatch(/chip|draft/i);
});
