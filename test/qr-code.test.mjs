import test from "node:test";
import assert from "node:assert/strict";
import { generateQrMatrix, renderQrCodeSvg } from "../.test-build/src/client/qr-code.js";

test("the public profile QR code uses a valid fixed-size matrix", () => {
  const matrix = generateQrMatrix("https://msg.cobaltinc.ru/?sky=123456789");
  assert.equal(matrix.length, 29);
  assert.equal(matrix.every((row) => row.length === 29), true);
  assert.equal(matrix.flat().some(Boolean), true);
});

test("profile QR renders locally as an SVG without an external QR service", () => {
  const svg = renderQrCodeSvg("https://msg.cobaltinc.ru/?sky=123456789");
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg, /QR-код профиля SKY/);
  assert.match(svg, /<path d="/);
  assert.equal(svg.includes("qrserver"), false);
});
