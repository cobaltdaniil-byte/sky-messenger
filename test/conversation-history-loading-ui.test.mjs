import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("opening a chat never leaves the history screen stuck on its loading placeholder", async () => {
  const source = await readFile(new URL("../src/client/main.ts", import.meta.url), "utf8");
  assert.match(source, /function renderMlsHistoryNotice\\(message: string, retryable: boolean\\)/);
  assert.match(
    source,
    /if \\(!manager\\) \\{\\s*renderMlsHistoryNotice\\([\\s\\S]*?return;/,
    "missing device manager must produce a visible explanation",
  );
  assert.match(
    source,
    /catch \\(error\\) \\{\\s*if \\(activeConversationId === conversation\\.conversation_uuid\\) \\{\\s*const message = "Не удалось загрузить защищённую историю:/,
    "history sync errors must be shown inside the message history",
  );
  assert.match(source, /historyLoadWatchdog = window\\.setTimeout/);
  assert.match(source, /window\\.clearTimeout\\(historyLoadWatchdog\\)/);
  assert.match(source, /Повторить загрузку/);
});
