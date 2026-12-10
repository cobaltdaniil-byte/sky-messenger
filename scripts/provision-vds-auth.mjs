#!/usr/bin/env node
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  chownSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { execFileSync } from "node:child_process";
import * as opaque from "@serenity-kit/opaque";

const ENV_FILE = process.env.SKY_AUTH_ENV_FILE ?? "/etc/sky-messenger/auth.env";
const REQUIRED = [
  "OPAQUE_SERVER_SETUP_B64",
  "OPAQUE_DUMMY_REGISTRATION_RECORD_B64",
  "AUTH_INDEX_SECRET_B64",
  "OWNER_BOOTSTRAP_TOKEN_B64",
  "OPAQUE_SERVER_PUBLIC_KEY_B64",
];

function decodeCanonical(name, encoded) {
  if (typeof encoded !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw new Error("Invalid protected authentication configuration: " + name);
  }
  const value = Buffer.from(encoded, "base64").toString("utf8");
  if (!value || Buffer.from(value, "utf8").toString("base64") !== encoded) {
    throw new Error("Invalid protected authentication configuration: " + name);
  }
  return value;
}

function readEnvFile(path) {
  const values = {};
  for (const line of readFileSync(path, "utf8").split(/\\r?\\n/u)) {
    if (!line || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    if (separator <= 0) throw new Error("Malformed VDS authentication environment file.");
    const key = line.slice(0, separator);
    if (!/^[A-Z0-9_]+$/u.test(key) || key in values) {
      throw new Error("Malformed VDS authentication environment file.");
    }
    values[key] = line.slice(separator + 1);
  }
  return values;
}

function validateExisting(path) {
  const values = readEnvFile(path);
  for (const name of REQUIRED) {
    if (!values[name]) {
      throw new Error("Existing VDS authentication file is incomplete; refusing to rotate it.");
    }
  }
  const setup = decodeCanonical(REQUIRED[0], values[REQUIRED[0]]);
  const publicKey = decodeCanonical(REQUIRED[4], values[REQUIRED[4]]);
  const expectedPublicKey = opaque.server.getPublicKey(setup);
  if (publicKey !== expectedPublicKey) {
    throw new Error("VDS OPAQUE public-key pin does not match the stored server setup.");
  }
  for (const name of REQUIRED.slice(1, 4)) decodeCanonical(name, values[name]);

  const metadata = statSync(path);
  if ((metadata.mode & 0o777) !== 0o640) chmodSync(path, 0o640);
  execFileSync("chown", ["root:skyapp", path], { stdio: "ignore" });
}

await opaque.ready;

if (typeof process.getuid !== "function" || process.getuid() !== 0) {
  throw new Error("Run VDS authentication provisioning as root; secret values are never printed.");
}

mkdirSync(dirname(ENV_FILE), { recursive: true, mode: 0o750 });
execFileSync("chown", ["root:skyapp", dirname(ENV_FILE)], { stdio: "ignore" });
chmodSync(dirname(ENV_FILE), 0o750);

if (existsSync(ENV_FILE)) {
  validateExisting(ENV_FILE);
  process.stdout.write("[vds-auth] Existing OPAQUE identity validated; no secrets were changed.\\n");
} else {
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
    throw new Error("OPAQUE failed to generate the VDS dummy registration record.");
  }

  const values = {
    OPAQUE_SERVER_SETUP_B64: serverSetup,
    OPAQUE_DUMMY_REGISTRATION_RECORD_B64: dummyFinish.registrationRecord,
    AUTH_INDEX_SECRET_B64: randomBytes(32).toString("base64url"),
    OWNER_BOOTSTRAP_TOKEN_B64: randomBytes(32).toString("base64url"),
    OPAQUE_SERVER_PUBLIC_KEY_B64: publicKey,
  };
  const output = Object.entries(values)
    .map(([name, value]) => name + "=" + Buffer.from(value, "utf8").toString("base64"))
    .join("\\n") + "\\n";
  const tempFile = ENV_FILE + ".tmp-" + process.pid;
  const descriptor = openSync(tempFile, "wx", 0o600);
  try {
    writeFileSync(descriptor, output, "utf8");
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
  try {
    execFileSync("chown", ["root:skyapp", tempFile], { stdio: "ignore" });
    chmodSync(tempFile, 0o640);
    renameSync(tempFile, ENV_FILE);
  } catch (error) {
    try { unlinkSync(tempFile); } catch { /* best-effort cleanup */ }
    throw error;
  }
  process.stdout.write("[vds-auth] Generated a new VDS OPAQUE identity in a root-owned 0640 file.\\n");
}
