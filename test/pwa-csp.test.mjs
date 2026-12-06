import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("PWA CSP permits WebAssembly without enabling general JavaScript eval", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const match = html.match(/<meta\\s+http-equiv="Content-Security-Policy"\\s+content="([^"]+)"/iu);
  assert.ok(match, "index.html must declare a Content Security Policy");

  const policy = match[1];
  assert.match(policy, /(?:^|;)\\s*script-src\\s+'self'\\s+'wasm-unsafe-eval'(?:\\s|;|$)/u);
  assert.doesNotMatch(policy, /(?:^|;)\\s*script-src[^;]*'unsafe-eval'/u);
  assert.match(policy, /(?:^|;)\\s*object-src\\s+'none'(?:\\s|;|$)/u);
  assert.match(policy, /(?:^|;)\\s*default-src\\s+'self'(?:\\s|;|$)/u);
});
