import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const main = readFileSync(new URL("../src/client/main.ts", import.meta.url), "utf8");
const styles = readFileSync(new URL("../src/client/styles.css", import.meta.url), "utf8");

test("chat search closes when Android soft keyboard is dismissed", () => {
  assert.match(main, /window\.visualViewport\?\.addEventListener\("resize", handleSearchViewportResize\)/);
  assert.match(main, /searchKeyboardWasVisible && currentHeight > searchViewportMaxHeight \* 0\.9/);
  assert.match(main, /setMainSearchOpen\(false\)/);
});

test("chat search clears its filter and releases keyboard focus when closed", () => {
  assert.match(main, /document\.activeElement === mainSearchInput\) mainSearchInput\.blur\(\)/);
  assert.ok(main.includes('filterMessengerLists("");'));
});

test("chat search icon follows the account chip and has no frame or fill", () => {
  const accountPosition = main.indexOf('class="messenger-account-chip"');
  const searchPosition = main.indexOf('class="messenger-search-toggle"');
  assert.ok(accountPosition >= 0 && searchPosition > accountPosition);
  assert.match(styles, /\.messenger-search-toggle\s*\{[^}]*border:\s*0 !important;[^}]*background:\s*transparent !important;/s);
  assert.match(styles, /\.messenger-search-toggle\s*\{[^}]*grid-column:\s*4;/s);
});
