import dgram from "node:dgram";
import net from "node:net";
import { randomBytes } from "node:crypto";

const host = process.argv[2] ?? "194.147.114.241";
const port = 3478;
const magicCookie = 0x2112a442;
const transactionId = randomBytes(12);
const request = Buffer.alloc(20);
request.writeUInt16BE(0x0001, 0);
request.writeUInt16BE(0, 2);
request.writeUInt32BE(magicCookie, 4);
transactionId.copy(request, 8);

function checkUdpStun() {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket("udp4");
    const timeout = setTimeout(() => {
      socket.close();
      reject(new Error("No public STUN Binding Success response from " + host + ":" + port + "/udp"));
    }, 5000);
    socket.once("error", (error) => {
      clearTimeout(timeout);
      try { socket.close(); } catch { /* already closed */ }
      reject(error);
    });
    socket.once("message", (response) => {
      clearTimeout(timeout);
      socket.close();
      const valid = response.length >= 20 &&
        response.readUInt16BE(0) === 0x0101 &&
        response.readUInt32BE(4) === magicCookie &&
        response.subarray(8, 20).equals(transactionId);
      if (!valid) {
        reject(new Error("TURN endpoint returned an invalid STUN response."));
        return;
      }
      resolve();
    });
    socket.send(request, port, host, (error) => {
      if (error) {
        clearTimeout(timeout);
        socket.close();
        reject(error);
      }
    });
  });
}

function checkTcpPort() {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    const timeout = setTimeout(() => {
      socket.destroy();
      reject(new Error("Public TURN TCP port did not accept a connection."));
    }, 5000);
    socket.once("connect", () => {
      clearTimeout(timeout);
      socket.end();
      resolve();
    });
    socket.once("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
  });
}

await checkUdpStun();
console.log("[turn-check] TURN_UDP_STUN_OK " + host + ":" + port);
await checkTcpPort();
console.log("[turn-check] TURN_TCP_PORT_OK " + host + ":" + port);
