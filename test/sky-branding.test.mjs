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

  assert.match(html, /<title>SKY — мессенджер<\\/title>/u);
  assert.match(html, /name="application-name" content="SKY"/u);
  assert.match(html, /name="apple-mobile-web-app-title" content="SKY"/u);
  assert.match(html, /href="\\/favicon.svg"/u);
  assert.match(main, /sky-brand-mark\\.svg/u);
  assert.match(main, /sky-send-dove-v17\\.svg\\?rev=18/u);
  assert.doesNotMatch(main, /KOBA/u);
  assert.doesNotMatch(localization, /KOBA/u);

  assert.equal(manifest.name, "SKY — защищённый мессенджер");
  assert.equal(manifest.short_name, "SKY");
  assert.deepEqual(
    manifest.icons.map(({ src, type }) => [src, type]),
    [
      ["/icon-192.svg", "image/svg+xml"],
      ["/icon-512.svg", "image/svg+xml"],
    ],
  );
  assert.match(favicon, /sky-bg/u);
  assert.match(brandMark, /aria-label="Голубь SKY"/u);
  assert.match(sendMark, /aria-label="Голубь SKY"/u);

  assert.match(serviceWorker, /sky-static-v22/u);
  for (const asset of ["/icon-192.svg", "/icon-512.svg", "/sky-brand-mark.svg", "/sky-send-dove-v17.svg"]) {
    assert.ok(serviceWorker.includes(asset), "PWA cache should precache " + asset);
  }
  assert.doesNotMatch(serviceWorker, /sky-send-dove-v16\\.svg/u);
});
