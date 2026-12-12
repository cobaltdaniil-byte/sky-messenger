import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";

const host = process.env.TURN_TEST_HOST ?? "194.147.114.241";
const peerHost = process.env.TURN_PEER_HOST;
const peerPort = Number(process.env.TURN_PEER_PORT);
const secret = process.env.TURN_SHARED_SECRET;

if (!/^[0-9.]+$/.test(host) ||
    !/^[0-9.]+$/.test(peerHost ?? "") ||
    !Number.isInteger(peerPort) || peerPort < 1 || peerPort > 65_535 ||
    !secret || secret.length < 32) {
  throw new Error("External TURN test requires valid host, peer, port and protected shared secret.");
}
if (!/^[0-9a-f]{64}$/i.test(secret)) {
  throw new Error("The protected TURN shared secret has an unexpected format.");
}

const username = String(Math.floor(Date.now() / 1000) + 600) +
  ":sky-external-" + randomUUID().replaceAll("-", "").slice(0, 16);

function runClient(transport, port) {
  return new Promise((resolve, reject) => {
    const args = [
      "-c",
      "-v",
      "-m", "1",
      "-n", "2",
      "-W", secret,
      "-u", username,
      "-p", String(port),
      "-e", peerHost,
      "-r", String(peerPort),
      host,
    ];
    if (transport === "tcp") args.unshift("-t");

    const child = spawn("turnutils_uclient", args, {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      const safeOutput = output.split(secret).join("[redacted]").split("\r").join("");
      const useful = safeOutput.split("\n").filter((line) =>
        /error|fail|denied|timed out|received|allocation|relay|success/i.test(line)
      ).slice(-10).join("\n");
      reject(new Error("External TURN " + transport.toUpperCase() +
        " authenticated allocation/relay test timed out." +
        (useful ? "\n" + useful : "")));
    }, 20_000);

    const collect = (chunk) => {
      output += chunk.toString();
      if (output.length > 64_000) output = output.slice(-64_000);
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      reject(error);
    });
    child.once("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      const safeOutput = output.split(secret).join("[redacted]").split("\r").join("");
        .split(secret).join("[redacted]")
        .split("\r").join("");
      if (code !== 0) {
      const useful = safeOutput.split("\n").filter((line) =>
          /error|fail|denied|timed out|received|allocation|relay|success/i.test(line)
      ).slice(-10).join("\n");
        reject(new Error("External TURN " + transport.toUpperCase() +
          " authenticated allocation/relay test exited with code " + code +
        (useful ? "\n" + useful : "")));
        return;
      }
      const useful = safeOutput.split("\n").filter((line) =>
        /received|allocation|relay|success/i.test(line)
      ).slice(-6);
      resolve(useful);
    });
  });
}

for (const target of [
  { transport: "udp", port: 3478 },
  { transport: "tcp", port: 3478 },
  { transport: "udp", port: 443 },
]) {
  const output = await runClient(target.transport, target.port);
  console.log("[turn-check] TURN_" + target.transport.toUpperCase() +
    "_" + target.port + "_EXTERNAL_AUTHENTICATED_RELAY_OK");
  for (const line of output) console.log("[turn-check] " + line.trim());
}
