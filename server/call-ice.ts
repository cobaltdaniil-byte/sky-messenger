import { createHmac } from "node:crypto";

export interface CallIceServerOptions {
  accountPublicId: string;
  sharedSecret: string;
  publicIp: string;
  udp443Enabled?: boolean;
  nowSeconds?: number;
  lifetimeSeconds?: number;
}

export interface CallIceServerResult {
  iceServers: RTCIceServer[];
  relayAvailable: boolean;
  expiresAt: number;
}

/** RFC 8489 TURN REST credentials: short-lived username + HMAC-SHA1 password. */
export function createCallIceServerConfiguration(
  options: CallIceServerOptions,
): CallIceServerResult {
  const accountPublicId = options.accountPublicId.trim();
  const sharedSecret = options.sharedSecret;
  const publicIp = options.publicIp.trim();
  const nowSeconds = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const lifetimeSeconds = options.lifetimeSeconds ?? 3600;

  if (!accountPublicId || accountPublicId.length > 128 ||
      !sharedSecret || sharedSecret.length < 32 ||
      !/^[0-9a-f:.]+$/i.test(publicIp) ||
      !Number.isSafeInteger(nowSeconds) || !Number.isSafeInteger(lifetimeSeconds) ||
      lifetimeSeconds < 60 || lifetimeSeconds > 86_400) {
    throw new Error("Invalid TURN credential configuration.");
  }

  const expiresAt = nowSeconds + lifetimeSeconds;
  const username = String(expiresAt) + ":" + accountPublicId;
  const credential = createHmac("sha1", sharedSecret)
    .update(username, "utf8")
    .digest("base64");

  return {
    iceServers: [
      { urls: "stun:stun.l.google.com:19302" },
      {
        urls: [
          ...(options.udp443Enabled === true ? ["turn:" + publicIp + ":443?transport=udp"] : []),
          "turn:" + publicIp + ":3478?transport=udp",
          "turn:" + publicIp + ":3478?transport=tcp",
        ],
        username,
        credential,
      },
    ],
    relayAvailable: true,
    expiresAt,
  };
}
