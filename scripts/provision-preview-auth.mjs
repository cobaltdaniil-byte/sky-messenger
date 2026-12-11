import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as opaque from "@serenity-kit/opaque";

const CONFIG_PATH = "wrangler.browser-preview.jsonc";
const REQUIRED_SECRETS = [
  "OPAQUE_SERVER_SETUP",
  "OPAQUE_DUMMY_REGISTRATION_RECORD",
  "AUTH_INDEX_SECRET",
  "OWNER_BOOTSTRAP_TOKEN",
];

function writeOutput(name, value) {
  const line = `${name}=${value}\n`;
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, line, "utf8");
  } else {
    process.stdout.write(line);
  }
}

function addMask(value) {
  if (process.env.GITHUB_ACTIONS === "true") {
    process.stdout.write(`::add-mask::${value}\n`);
  }
}

function putSecrets(secrets) {
  const tempFile = join(tmpdir(), `sky-preview-secrets-${process.pid}.json`);
  writeFileSync(tempFile, JSON.stringify(secrets), { encoding: "utf8", mode: 0o600, flag: "wx" });

  try {
    const result = spawnSync(
      "npx",
      ["wrangler", "secret", "bulk", tempFile, "--config", CONFIG_PATH],
      {
        encoding: "utf8",
        env: { ...process.env, CI: "true" },
        maxBuffer: 1024 * 1024,
      },
    );
    if (result.error || result.status !== 0) {
      const details = String(result.stderr || result.stdout || result.error?.message || "")
        .trim()
        .slice(-800);
      throw new Error(`Could not provision isolated Preview secrets. ${details}`);
    }
  } finally {
    rmSync(tempFile, { force: true });
  }
}

function writeConfig(config, publicKey) {
  config.vars = {
    ...(config.vars ?? {}),
    AUTH_ENABLED: "true",
    OPAQUE_SERVER_PUBLIC_KEY: publicKey,
  };
  writeFileSync(CONFIG_PATH, `${JSON.stringify(config, null, 2)}\n`, "utf8");
}

await opaque.ready;

const config = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
if (config.name !== "sky-messenger-pr-1") {
  throw new Error("Refusing to provision secrets for any Worker except sky-messenger-pr-1.");
}

const secretListText = execFileSync(
  "npx",
  ["wrangler", "secret", "list", "--format", "json", "--config", CONFIG_PATH],
  { encoding: "utf8", env: { ...process.env, CI: "true" }, maxBuffer: 1024 * 1024 },
);
const secretList = JSON.parse(secretListText);
if (!Array.isArray(secretList)) {
  throw new Error("Cloudflare did not return a valid Preview Worker secret list.");
}
const existingNames = new Set(
  secretList
    .filter((item) => item && typeof item.name === "string")
    .map((item) => item.name),
);
const present = REQUIRED_SECRETS.filter((name) => existingNames.has(name));

let publicKey;
let bootstrapToken;

if (present.length === 0) {
  if (process.env.SUPPRESS_OWNER_BOOTSTRAP_OUTPUT === "true") {
    throw new Error(
      "Initial Preview owner bootstrap cannot be exposed by a public-repository workflow. " +
      "Provision the first owner code while the repository is private.",
    );
  }
  if (typeof config.vars?.OPAQUE_SERVER_PUBLIC_KEY === "string" &&
      config.vars.OPAQUE_SERVER_PUBLIC_KEY.length > 0) {
    throw new Error(
      "A Preview OPAQUE public-key pin already exists but its Worker secrets are absent. " +
      "Refusing to generate a mismatched server identity.",
    );
  }

  const serverSetup = opaque.server.createSetup();
  publicKey = opaque.server.getPublicKey(serverSetup);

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
    throw new Error("OPAQUE failed to generate the dummy registration record.");
  }

  const secrets = {
    OPAQUE_SERVER_SETUP: serverSetup,
    OPAQUE_DUMMY_REGISTRATION_RECORD: dummyFinish.registrationRecord,
    AUTH_INDEX_SECRET: randomBytes(32).toString("base64url"),
    OWNER_BOOTSTRAP_TOKEN: randomBytes(32).toString("base64url"),
  };
  bootstrapToken = secrets.OWNER_BOOTSTRAP_TOKEN;

  for (const [name, value] of Object.entries(secrets)) {
    if (name !== "OWNER_BOOTSTRAP_TOKEN") addMask(value);
  }
  putSecrets(secrets);

  writeConfig(config, publicKey);
  writeOutput("persist_pin", "true");
  process.stdout.write("Provisioned isolated Preview OPAQUE secrets without printing their values.\n");
  process.stdout.write(`Preview OPAQUE public key: ${publicKey}\n`);

  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      [
        "## One-time first-account setup",
        "",
        "The first account on the isolated Preview database becomes the owner.",
        "Copy this code into **Код первоначальной настройки владельца** in the registration form. It is required only for the first account.",
        "",
        `\u0060\u0060\u0060text\n${bootstrapToken}\n\u0060\u0060\u0060`,
        "",
        "This code is stored only as a Cloudflare Worker secret; it is not committed to Git. Keep it private.",
        "",
      ].join("\n"),
      "utf8",
    );
  }
} else {
  if (present.length !== REQUIRED_SECRETS.length) {
    throw new Error(
      `Preview Worker has only part of its authentication secrets (${present.length}/${REQUIRED_SECRETS.length}). ` +
      "Refusing to rotate or overwrite an existing OPAQUE identity.",
    );
  }

  publicKey = config.vars?.OPAQUE_SERVER_PUBLIC_KEY;
  if (typeof publicKey !== "string" || publicKey.length === 0) {
    throw new Error(
      "Preview OPAQUE secrets already exist, but the matching public-key pin is not stored in wrangler.browser-preview.jsonc. " +
      "Refusing to generate or guess a replacement key.",
    );
  }
  writeConfig(config, publicKey);
  writeOutput("persist_pin", "false");

  if (process.env.ROTATE_OWNER_BOOTSTRAP_TOKEN === "true") {
    bootstrapToken = randomBytes(32).toString("base64url");
    putSecrets({ OWNER_BOOTSTRAP_TOKEN: bootstrapToken });
    if (process.env.SUPPRESS_OWNER_BOOTSTRAP_OUTPUT !== "true") {
    if (process.env.RUNNER_TEMP) {
      const codeFile = join(process.env.RUNNER_TEMP, "sky-preview-owner-bootstrap-code.txt");
      writeFileSync(codeFile, `${bootstrapToken}\\n`, { encoding: "utf8", mode: 0o600 });
      writeOutput("owner_code_generated", "true");
    }
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        [
          "## New one-time first-account setup code",
          "",
          "Use this code in **Код первоначальной настройки владельца** in the registration form. It is valid for the first account on the isolated Preview database.",
          "",
          `\u0060\u0060\u0060text\n${bootstrapToken}\n\u0060\u0060\u0060`,
          "",
          "The matching code is installed as a secret on sky-messenger-pr-1. It is not committed to Git.",
          "",
        ].join("\n"),
        "utf8",
      );
    }
    } else {
      // Rotate the secret without printing it or uploading it to Actions.
      writeOutput("owner_code_generated", "false");
    }
    process.stdout.write("Rotated only the first-account bootstrap code on the isolated Preview Worker.\n");
  } else {
    process.stdout.write("Reusing the existing isolated Preview OPAQUE identity; no secrets were changed.\n");
  }
}

writeOutput("public_key", publicKey);
