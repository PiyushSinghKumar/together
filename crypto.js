const encoder = new TextEncoder();
const decoder = new TextDecoder();
const b64chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

export function bytesToBase64(bytes) {
  let result = "";
  for (const byte of bytes) result += String.fromCharCode(byte);
  return btoa(result).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function base64ToBytes(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]*$/.test(value)) throw new Error("Invalid encoded value");
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(raw, character => character.charCodeAt(0));
}

function concatBytes(...arrays) {
  const length = arrays.reduce((sum, array) => sum + array.length, 0);
  const output = new Uint8Array(length);
  let offset = 0;
  for (const array of arrays) { output.set(array, offset); offset += array.length; }
  return output;
}

async function sha256(value) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", value));
}

export async function createHandshake(roomId, inviteSecret) {
  const inviteSecretBytes = base64ToBytes(inviteSecret);
  const keyPair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", keyPair.publicKey));
  let sessionKey = null;
  let outgoingCounter = 0;
  const outgoingPrefix = crypto.getRandomValues(new Uint8Array(8));
  const seenIncoming = new Set();

  return {
    publicKey: bytesToBase64(publicKey),
    async createProof(role) {
      const key = await crypto.subtle.importKey("raw", inviteSecretBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
      const transcript = encoder.encode(["together/invite-proof/v1", roomId, role, bytesToBase64(publicKey)].join("\n"));
      return bytesToBase64(new Uint8Array(await crypto.subtle.sign("HMAC", key, transcript)));
    },
    async verifyProof(role, publicKeyText, proofText) {
      const key = await crypto.subtle.importKey("raw", inviteSecretBytes, { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
      const transcript = encoder.encode(["together/invite-proof/v1", roomId, role, publicKeyText].join("\n"));
      return crypto.subtle.verify("HMAC", key, base64ToBytes(proofText), transcript);
    },
    async establish(otherPublicKeyText) {
      const otherPublicKeyBytes = base64ToBytes(otherPublicKeyText);
      const otherPublicKey = await crypto.subtle.importKey("raw", otherPublicKeyBytes, { name: "ECDH", namedCurve: "P-256" }, false, []);
      const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: otherPublicKey }, keyPair.privateKey, 256));
      const localFirst = bytesToBase64(publicKey) < otherPublicKeyText;
      const orderedPublic = localFirst ? concatBytes(publicKey, otherPublicKeyBytes) : concatBytes(otherPublicKeyBytes, publicKey);
      const roomBytes = encoder.encode(roomId);
      const context = concatBytes(encoder.encode("together/e2ee/v1"), roomBytes, orderedPublic);
      const salt = await sha256(concatBytes(encoder.encode("together/hkdf-salt/v1"), roomBytes, orderedPublic));
      const hkdfBase = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveKey"]);
      sessionKey = await crypto.subtle.deriveKey(
        { name: "HKDF", hash: "SHA-256", salt, info: context },
        hkdfBase,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"]
      );
      secret.fill(0);
      return true;
    },
    async encrypt(value) {
      if (!sessionKey) throw new Error("No shared key");
      if (outgoingCounter > 0xffffffff) throw new Error("Session message limit reached");
      const iv = new Uint8Array(12);
      iv.set(outgoingPrefix, 0);
      new DataView(iv.buffer).setUint32(8, outgoingCounter++, false);
      const plaintext = encoder.encode(JSON.stringify(value));
      const additionalData = encoder.encode(`together:v1:${roomId}`);
      const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData, tagLength: 128 }, sessionKey, plaintext);
      return { iv: bytesToBase64(iv), data: bytesToBase64(new Uint8Array(encrypted)) };
    },
    async decrypt(envelope) {
      if (!sessionKey) throw new Error("No shared key");
      const iv = base64ToBytes(envelope.iv);
      if (iv.length !== 12 || seenIncoming.has(envelope.iv)) return null;
      const additionalData = encoder.encode(`together:v1:${roomId}`);
      const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData, tagLength: 128 }, sessionKey, base64ToBytes(envelope.data));
      seenIncoming.add(envelope.iv);
      if (seenIncoming.size > 512) seenIncoming.clear();
      return JSON.parse(decoder.decode(plaintext));
    },
    clear() {
      sessionKey = null;
      inviteSecretBytes.fill(0);
      seenIncoming.clear();
      outgoingCounter = 0;
      outgoingPrefix.fill(0);
    }
  };
}

export function randomRoomId() {
  return bytesToBase64(crypto.getRandomValues(new Uint8Array(16)));
}

export function randomInviteSecret() {
  return bytesToBase64(crypto.getRandomValues(new Uint8Array(32)));
}
