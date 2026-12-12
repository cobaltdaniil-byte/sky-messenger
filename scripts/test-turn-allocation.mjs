import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { randomInt, randomUUID } from "node:crypto";

const host = process.env.TURN_TEST_HOST;
if (!host || !/^[0-9.]+$/.test(host)) {
  throw new Error("A valid local TURN test address is required.");
}

const environment = await readFile("/etc/sky-messenger/turn.env", "utf8");
const secret = environment.match(/^TURN_SHARED_SECRET=(.+)$/m)?.[1]?.trim();
if (!secret || secret.length < 32) {
  throw new Error("The protected TURN shared secret is unavailable.");
}

const peerPort = randomInt(40_000, 48_000);
const username = String(Math.floor(Date.now() / 1000) + 300) + ":sky-turn-health-" +
  randomUUID().replaceAll("-", "").slice(0, 12);

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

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
      "-e", host,
      "-r", String(peerPort),
    ];
    if (transport === "tcp") args.unshift("-t");
    args.push(host);

    const child = spawn("turnutils_uclient", args, { stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      reject(new Error("TURN " + transport.toUpperCase() + " allocation/relay test timed out."));
    }, 12_000);

    child.stdout.on("data", (chunk) => { output += chunk.toString(); });
    child.stderr.on("data", (chunk) => { output += chunk.toString(); });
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
      if (code !== 0) {
        const useful = output.split("\n").filter((line) =>
          /error|fail|denied|timed out|received|allocation|relay/i.test(line)
        ).slice(-8).join("\n");
        reject(new Error("TURN " + transport.toUpperCase() +
          " allocation/relay test exited with code " + code +
          (useful ? ": " + useful : ".")));
        return;
      }
      resolve(output);
    });
  });
}

const peer = spawn("turnutils_peer", ["-L", host, "-p", String(peerPort)], {
  stdio: ["ignore", "ignore", "ignore"],
});

try {
  await wait(350);
  if (peer.exitCode !== null) {
    throw new Error("The temporary TURN relay echo peer did not start.");
  }

  await runClient("udp", 3478);
  console.log("[turn-check] TURN_UDP_3478_ALLOCATION_AND_RELAY_OK");

  await runClient("tcp", 3478);
  console.log("[turn-check] TURN_TCP_3478_ALLOCATION_AND_RELAY_OK");

  await runClient("udp", 443);
  console.log("[turn-check] TURN_UDP_443_ALLOCATION_AND_RELAY_OK");
} finally {
  if (peer.exitCode === null) {
    peer.kill("SIGTERM");
    await Promise.race([
      new Promise((resolve) => peer.once("close", resolve)),
      wait(1_000),
    ]);
    if (peer.exitCode === null) peer.kill("SIGKILL");
  }
}
