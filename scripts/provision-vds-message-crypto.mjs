import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  timingSafeEqual,
} from "node:crypto";
import { chmod, lstat, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { Pool } from "pg";

const envPath = "/etc/sky-messenger/message.env";
const tempPath = envPath + ".tmp";
const base64Url = /^[A-Za-z0-9_-]+$/u;

function parseEnvironment(text) {
  const values = new Map();
  for (const line of text.split(/\r?\n/u)) {
    if (!line || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    if (separator <= 0) throw new Error("Malformed message encryption environment file.");
    const name = line.slice(0, separator);
    if (values.has(name)) throw new Error("Duplicate message encryption environment variable.");
    values.set(name, line.slice(separator + 1));
  }
  const publicKey = values.get("MESSAGE_ENCRYPTION_PUBLIC_KEY");
  const privateKey = values.get("MESSAGE_ENCRYPTION_PRIVATE_KEY");
  if (!publicKey || !privateKey || !base64Url.test(publicKey) || !base64Url.test(privateKey)) {
    throw new Error("Message encryption key pair is incomplete or malformed.");
  }
  return { publicKey, privateKey };
}

function verifyKeyPair({ publicKey, privateKey }) {
  const publicBytes = Buffer.from(publicKey, "base64url");
  const privateBytes = Buffer.from(privateKey, "base64url");
  try {
    const privateObject = createPrivateKey({
      key: privateBytes,
      format: "der",
      type: "pkcs8",
    });
    const derivedPublic = createPublicKey(privateObject).export({
      format: "der",
      type: "spki",
    });
    if (derivedPublic.byteLength !== publicBytes.byteLength ||
        !timingSafeEqual(derivedPublic, publicBytes)) {
      throw new Error("Stored message encryption public/private keys do not match.");
    }
  } finally {
    privateBytes.fill(0);
    publicBytes.fill(0);
  }
}

async function provision() {
  if (process.getuid?.() !== 0) {
    throw new Error("Run message encryption key provisioning as root.");
  }
  await mkdir(dirname(envPath), { recursive: true, mode: 0o750 });
  let existingFile = false;
  try {
    const metadata = await lstat(envPath);
    existingFile = true;
    if (!metadata.isFile() || metadata.isSymbolicLink()) {
      throw new Error("Message encryption environment path is not a regular file.");
    }
    const existing = parseEnvironment(await readFile(envPath, "utf8"));
    verifyKeyPair(existing);
    console.log("SKY message encryption key pair verified and preserved.");
    return;
  } catch (error) {
    if (!existingFile && error?.code === "ENOENT") {
      // The first installation has no message-key file yet.
    } else {
      if (!process.env.DATABASE_URL) {
        throw new Error("Cannot safely repair the message encryption file without PostgreSQL verification.");
      }
      const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
      let cloudMessages = 0;
      try {
        const result = await pool.query(
          `SELECT COUNT(*)::int AS total
           FROM encrypted_messages
           WHERE envelope_json::jsonb ->> 'algorithm' = $1`,
          ["RSA-OAEP-256+A256GCM"],
        );
        cloudMessages = Number(result.rows[0]?.total ?? 0);
      } finally {
        await pool.end();
      }
      if (cloudMessages !== 0) {
        throw new Error("Cannot replace an invalid message key file: cloud messages already depend on it.");
      }
      const backupPath = envPath + ".invalid." + Date.now();
      await rename(envPath, backupPath);
      await chmod(backupPath, 0o600);
      console.log("Invalid first-install key file archived; PostgreSQL confirms no cloud messages depend on it.");
    }
  }

  const pair = generateKeyPairSync("rsa", {
    modulusLength: 3072,
    publicKeyEncoding: { type: "spki", format: "der" },
    privateKeyEncoding: { type: "pkcs8", format: "der" },
  });
  const publicKey = Buffer.from(pair.publicKey).toString("base64url");
  const privateKey = Buffer.from(pair.privateKey).toString("base64url");
  verifyKeyPair({ publicKey, privateKey });
  const content =
    "MESSAGE_ENCRYPTION_PUBLIC_KEY=" + publicKey + "\n" +
    "MESSAGE_ENCRYPTION_PRIVATE_KEY=" + privateKey + "\n";
  const handle = await open(tempPath, "wx", 0o600);
  try {
    await handle.writeFile(content, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(tempPath, envPath);
  await rm(tempPath, { force: true });
  console.log("SKY message encryption key pair created once and stored outside the repository.");
}

await provision().catch((error) => {
  console.error("[sky-message-crypto] " + (error instanceof Error ? error.message : "provisioning_failed"));
  process.exitCode = 1;
});
