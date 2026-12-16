import {
  encode,
  mlsMessageDecoder,
  mlsMessageEncoder,
  type MlsMessage,
} from "ts-mls";

export const MAX_MLS_WIRE_MESSAGE_BYTES = 4 * 1024 * 1024;

/**
 * Serializes a complete MLS wire message using the pinned ts-mls TLS codec.
 * The returned Uint8Array is an independent byte sequence suitable for an
 * opaque transport or a durable retry queue.
 */
export function encodeMlsWireMessage(message: MlsMessage): Uint8Array {
  const serialized = encode(mlsMessageEncoder, message);
  if (
    serialized.byteLength === 0 ||
    serialized.byteLength > MAX_MLS_WIRE_MESSAGE_BYTES
  ) {
    serialized.fill(0);
    throw new Error("MLS wire message exceeds the allowed size");
  }
  return serialized;
}

/**
 * Parses one complete MLS wire message, rejecting truncation, trailing bytes
 * and oversized input. ts-mls decoders return views into their source buffer;
 * this function clones the parsed structure before wiping its private input
 * copy, so no returned byte field aliases the temporary serialization.
 */
export function decodeMlsWireMessage(input: Uint8Array): MlsMessage {
  if (
    !(input instanceof Uint8Array) ||
    input.byteLength === 0 ||
    input.byteLength > MAX_MLS_WIRE_MESSAGE_BYTES
  ) {
    throw new Error("Invalid or oversized MLS wire message");
  }

  const owned = input.slice();
  try {
    const decoded = mlsMessageDecoder(owned, 0);
    if (!decoded) {
      throw new Error("Malformed MLS wire message");
    }
    if (decoded[1] !== owned.byteLength) {
      throw new Error("MLS wire message contains trailing bytes");
    }

    // Make every decoded Uint8Array and collection independent from 'owned'.
    return structuredClone(decoded[0]);
  } finally {
    owned.fill(0);
  }
}
