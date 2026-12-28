import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";

const html = readFileSync(new URL("../deploy/majestic-government/index.html", import.meta.url), "utf8");
const start = html.indexOf("      function makeTaskCard(task, completed)");
const end = html.indexOf("\n\n      let taskCenterLoadPromise", start);
assert.ok(start >= 0 && end > start, "makeTaskCard must be present in the task page");
const makeTaskCard = html.slice(start, end);

test("makeTaskCard remains valid JavaScript", () => {
  assert.doesNotThrow(() => new Script(makeTaskCard));
});

test("completed tasks place a plain-text disclosure below the compact header", () => {
  assert.match(makeTaskCard, /const completedDetails = completed \? document\.createElement\("div"\) : null;/);
  assert.match(makeTaskCard, /completedDetails\.hidden = true;/);
  assert.match(makeTaskCard, /completedDetailsToggle\.className = "task-completed-details-toggle";/);
  assert.match(makeTaskCard, /completedDetailsToggle\.textContent = clippedPreview/);
  assert.match(makeTaskCard, /completedDetails\.append\(discordInstructionPanel,description,descriptionToggle,meta,taskMain,cardActions\);/);
  assert.match(makeTaskCard, /card\.append\(cardOverview,completedDetailsToggle,completedDetails\);/);
});

test("pending tasks retain their existing expanded card layout", () => {
  assert.match(makeTaskCard, /else \{\s*card\.append\(cardOverview,discordInstructionPanel,description,descriptionToggle,meta,taskMain,cardActions\);\s*\}/);
});

test("completed disclosure synchronizes accessible state and the Discord text toggle", () => {
  assert.match(makeTaskCard, /completedDetailsToggle\.setAttribute\("aria-expanded", String\(expanded\)\);/);
  assert.match(makeTaskCard, /discordInstructionPanel\.hidden = !expanded;/);
  assert.match(html, /\.task-completed-details\[hidden\]\s*\{\s*display:\s*none\s*!important;/);
});

const menuOpenStart = html.indexOf("      function setTaskDocumentMenuOpen");
const menuOpenEnd = html.indexOf("\\n      function revokeTaskDocumentUrls", menuOpenStart);
assert.ok(menuOpenStart >= 0 && menuOpenEnd > menuOpenStart, "document menu handler must be present");
const menuOpenHandler = html.slice(menuOpenStart, menuOpenEnd);

test("document dropdown elevates its card and releases clipping while open", () => {
  const handler = new Script("(" + menuOpenHandler + ")").runInNewContext();
  const pickerClasses = new Set();
  const cardClasses = new Set();
  const menu = { hidden: true };
  const toggle = { attributes: {}, setAttribute(name, value) { this.attributes[name] = value; } };
  const makeClassList = set => ({
    toggle(name, active) {
      if (active) set.add(name);
      else set.delete(name);
    }
  });
  const card = { classList: makeClassList(cardClasses) };
  const picker = {
    classList: makeClassList(pickerClasses),
    querySelector(selector) {
      return selector === ".task-documents-menu" ? menu : toggle;
    },
    closest(selector) {
      return selector === ".task-card" ? card : null;
    }
  };

  handler(picker, true);
  assert.equal(menu.hidden, false);
  assert.equal(toggle.attributes["aria-expanded"], "true");
  assert.ok(pickerClasses.has("is-open"));
  assert.ok(cardClasses.has("is-documents-menu-open"));

  handler(picker, false);
  assert.equal(menu.hidden, true);
  assert.equal(toggle.attributes["aria-expanded"], "false");
  assert.ok(!pickerClasses.has("is-open"));
  assert.ok(!cardClasses.has("is-documents-menu-open"));
  assert.match(html, /task-card\\.is-documents-menu-open[\\s\\S]*?overflow:\\s*visible;/);
  assert.match(html, /task-card\\.is-documents-menu-open[\\s\\S]*?z-index:\\s*140;/);
});
