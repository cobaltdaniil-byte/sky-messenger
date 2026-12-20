import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { chromium } from "playwright";

const projectRoot = process.cwd();
const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".webm": "audio/webm",
};

test("Chromium decodes incoming WebM/Opus, prepares indexed WAV and seeks to one second", async () => {
  const server = createServer(async (request, response) => {
    try {
      const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
      const relative = pathname.startsWith("/") ? pathname.slice(1) : pathname;
      const target = resolve(projectRoot, relative);
      const allowedRoot = target.startsWith(resolve(projectRoot, ".test-build") + sep) ||
        target.startsWith(resolve(projectRoot, "test/fixtures") + sep);
      if (!allowedRoot) {
        response.writeHead(404).end();
        return;
      }
      const body = await readFile(target);
      response.writeHead(200, {
        "Content-Type": contentTypes[extname(target)] ?? "application/octet-stream",
        "Cache-Control": "no-store",
      });
      response.end(body);
    } catch {
      response.writeHead(404).end();
    }
  });

  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });

  let browser;
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${address.port}/test/fixtures/voice-seek-browser.html`);
    const result = await page.evaluate(() => window.runVoiceSeekRegression());
    assert.equal(result.mimeType, "audio/wav");
    assert.ok(result.duration > 1.8 && result.duration < 2.2,
      `unexpected decoded duration: ${result.duration}`);
    assert.ok(Math.abs(result.currentTime - 1) < 0.1,
      `browser failed to seek to 1 second: ${result.currentTime}`);
  } finally {
    await browser?.close();
    await new Promise((resolveClose, reject) => {
      server.close((error) => error ? reject(error) : resolveClose());
    });
  }
});
