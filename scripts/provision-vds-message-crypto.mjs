import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  timingSafeEqual,
} from "node:crypto";
import { lstat, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";

const envPath = "/etc/sky-messenger/message.env";
const tempPath = envPath + ".tmp";
const base64Url = /^[A-Za-z0-9_-]+$/u;

function parseEnvironment(text) {
  const values = new Map();
  for (const line of text.split(/\\r?\\n/u)) {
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
  try {
    const metadata = await lstat(envPath);
    if (!metadata.isFile() || metadata.isSymbolicLink()) {
      throw new Error("Message encryption environment path is not a regular file.");
    }
    const existing = parseEnvironment(await readFile(envPath, "utf8"));
    verifyKeyPair(existing);
    console.log("SKY message encryption key pair verified and preserved.");
    return;
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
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
    "MESSAGE_ENCRYPTION_PUBLIC_KEY=" + publicKey + "\\n" +
    "MESSAGE_ENCRYPTION_PRIVATE_KEY=" + privateKey + "\\n";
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
