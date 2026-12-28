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
