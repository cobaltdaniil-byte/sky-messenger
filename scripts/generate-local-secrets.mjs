import { randomBytes } from "node:crypto";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as opaque from "@serenity-kit/opaque";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const localDir = join(root, "local");
const workerSecretsPath = join(localDir, ".dev.vars");
const localStatePath = join(root, ".wrangler", "local-state");
const viteEnvPath = join(root, ".env.local");
const requiredSecrets = [
  "OPAQUE_SERVER_SETUP",
  "OPAQUE_DUMMY_REGISTRATION_RECORD",
  "AUTH_INDEX_SECRET",
  "OWNER_BOOTSTRAP_TOKEN",
];

function parseEnv(text) {
  const values = new Map();
  for (const line of text.split(/\r?\n/u)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/u);
    if (!match) continue;
    let value = match[2] ?? "";
    if ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    values.set(match[1], value);
  }
  return values;
}

function envLine(name, value) {
  if (typeof value !== "string" || !value || /[\r\n]/u.test(value)) {
    throw new TypeError(`Invalid local secret value for ${name}`);
  }
  return `${name}=${JSON.stringify(value)}`;
}

async function readOptional(path) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

async function ensureVitePin(publicKey) {
  const existingText = await readOptional(viteEnvPath);
  const existing = parseEnv(existingText ?? "");
  const currentPin = existing.get("VITE_OPAQUE_SERVER_PUBLIC_KEY");
  if (currentPin && currentPin !== publicKey) {
    throw new Error(
      ".env.local contains a different VITE_OPAQUE_SERVER_PUBLIC_KEY. " +
      "The local OPAQUE setup was not changed; reconcile the key manually before continuing.",
    );
  }
  if (currentPin === publicKey) return;
  const prefix = existingText && !existingText.endsWith("\n") ? "\n" : "";
  await writeFile(
    viteEnvPath,
    `${existingText ?? ""}${prefix}${envLine("VITE_OPAQUE_SERVER_PUBLIC_KEY", publicKey)}\n`,
    { encoding: "utf8", mode: 0o600 },
  );
}

async function refuseKeyRotationWhenLocalDataExists() {
  try {
    const entries = await readdir(localStatePath);
    if (entries.length > 0) {
      throw new Error(
        "Local D1 data exists but local/.dev.vars is missing. " +
        "Refusing to generate a new OPAQUE identity that would make existing accounts inaccessible.",
      );
    }
  } catch (error) {
    if (error?.code === "ENOENT") return;
    throw error;
  }
}

await mkdir(localDir, { recursive: true });
await opaque.ready;

const existingSecretsText = await readOptional(workerSecretsPath);
if (existingSecretsText !== null) {
  const existing = parseEnv(existingSecretsText);
  for (const name of requiredSecrets) {
    if (!existing.get(name)) {
      throw new Error(`local/.dev.vars exists but is missing ${name}; refusing to rotate local identity silently.`);
    }
  }
  const publicKey = opaque.server.getPublicKey(existing.get("OPAQUE_SERVER_SETUP"));
  await ensureVitePin(publicKey);
  process.stdout.write("Local OPAQUE secrets already exist and the Vite public-key pin matches. No keys were rotated.\n");
  process.exit(0);
}

await refuseKeyRotationWhenLocalDataExists();
const serverSetup = opaque.server.createSetup();
const publicKey = opaque.server.getPublicKey(serverSetup);
const dummyPassword = randomBytes(32).toString("base64url");
const dummyStart = opaque.client.startRegistration({
  password: dummyPassword,
  keyStretching: "memory-constrained",
});
const dummyResponse = opaque.server.createRegistrationResponse({
  serverSetup,
  userIdentifier: "sky-opaque-dummy-login-v1",
  registrationRequest: dummyStart.registrationRequest,
});
const dummyFinish = opaque.client.finishRegistration({
  clientRegistrationState: dummyStart.clientRegistrationState,
  registrationResponse: dummyResponse.registrationResponse,
  password: dummyPassword,
});
if (typeof dummyFinish.registrationRecord !== "string" || !dummyFinish.registrationRecord) {
  throw new TypeError("OPAQUE did not create a valid dummy registration record");
}

const secrets = {
  OPAQUE_SERVER_SETUP: serverSetup,
  OPAQUE_DUMMY_REGISTRATION_RECORD: dummyFinish.registrationRecord,
  AUTH_INDEX_SECRET: randomBytes(32).toString("base64url"),
  OWNER_BOOTSTRAP_TOKEN: randomBytes(32).toString("base64url"),
};
const secretsText = Object.entries(secrets).map(([name, value]) => envLine(name, value)).join("\n") + "\n";

// Create the server secrets file exclusively: never replace an existing OPAQUE identity.
await writeFile(workerSecretsPath, secretsText, { encoding: "utf8", mode: 0o600, flag: "wx" });
try {
  await ensureVitePin(publicKey);
} catch (error) {
  const { unlink } = await import("node:fs/promises");
  await unlink(workerSecretsPath);
  throw error;
}

try {
  await stat(workerSecretsPath);
} catch (error) {
  throw new Error("Local OPAQUE secret provisioning could not be verified.", { cause: error });
}

process.stdout.write(
  "Created local-only OPAQUE secrets and a matching Vite public-key pin.\n" +
  "The OPAQUE server setup is now paired with this local D1 environment.\n" +
  "Do not delete or regenerate local/.dev.vars while retaining local D1 data.\n" +
  "Both files are ignored by Git; no secret values were printed.\n",
);
