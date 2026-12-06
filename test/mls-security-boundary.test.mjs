import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

async function sourceFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(entries.map(async (entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.isFile() && /\.(?:ts|tsx|js|mjs)$/.test(entry.name) ? [path] : [];
  }));
  return nested.flat();
}

test("unsafe MLS testing authentication is never used by application source", async () => {
  const files = await sourceFiles(fileURLToPath(new URL("../src", import.meta.url)));
  for (const file of files) {
    const content = await readFile(file, "utf8");
    assert.equal(
      content.includes("unsafeTestingAuthenticationService"),
      false,
      `Test-only MLS authentication service must not be used in ${file}`,
    );
  }
});

test("ts-mls is a PWA runtime dependency while the Worker keeps its runtime independent", async () => {
  const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const workerEntry = await readFile(new URL("../src/index.ts", import.meta.url), "utf8");
  assert.equal(packageJson.dependencies?.["ts-mls"], "2.0.0");
  assert.equal(packageJson.devDependencies?.["ts-mls"], undefined);
  assert.equal(workerEntry.includes('from "ts-mls"'), false);
});
