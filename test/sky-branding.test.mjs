import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("SKY branding is consistent across the web app and PWA shell", () => {
  const html = read("index.html");
  const main = read("src/client/main.ts");
  const localization = read("src/client/localization.ts");
  const manifest = JSON.parse(read("public/manifest.webmanifest"));
  const favicon = read("public/favicon.svg");
  const brandMark = read("public/sky-brand-mark.svg");
  const sendMark = read("public/sky-send-dove-v17.svg");
  const serviceWorker = read("public/sw.js");

  assert.ok(html.includes("<title>SKY — мессенджер</title>"));
  assert.ok(html.includes('name="application-name" content="SKY"'));
  assert.ok(html.includes('name="apple-mobile-web-app-title" content="SKY"'));
  assert.ok(html.includes('href="/favicon.svg?rev=20261220-voice-stability"'));
  assert.ok(main.includes("sky-brand-mark.svg"));
  assert.ok(main.includes("admin-sidebar-mark"));

  assert.ok(main.includes("sky-send-dove-v17.svg?rev=18"));
  assert.doesNotMatch(main, /KOBA/u);
  assert.doesNotMatch(localization, /KOBA/u);
  assert.ok(!main.includes("sky-send-dove-v16.svg"));

  assert.equal(manifest.name, "SKY — защищённый мессенджер");
  assert.equal(manifest.short_name, "SKY");
  assert.deepEqual(
    manifest.icons.map(({ src, type }) => [src, type]),
    [
      ["/icon-192.svg", "image/svg+xml"],
      ["/icon-512.svg", "image/svg+xml"],
    ],
  );
  assert.ok(favicon.includes("sky-bg"));
  assert.ok(brandMark.includes('aria-label="Голубь SKY"'));
  assert.ok(sendMark.includes('aria-label="Голубь SKY"'));

  assert.ok(serviceWorker.includes("sky-static-v22"));
  for (const asset of ["/icon-192.svg", "/icon-512.svg", "/sky-brand-mark.svg", "/sky-send-dove-v17.svg"]) {
    assert.ok(serviceWorker.includes(asset), "PWA cache should precache " + asset);
  }
  assert.ok(!serviceWorker.includes("sky-send-dove-v16.svg"));
});
