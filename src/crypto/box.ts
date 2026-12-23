// The parts that each sealed value of the relay shares: the label that binds it to its place, the keys that come from a secret, the box
// (AES-256-GCM) and the fill that hides a length. This file is not public: use index.ts.
import { type Bytes, concat, utf8 } from "./bytes.ts"

/** The first byte of each sealed value. A new format gets a new number, and also a new label. */
export const VERSION = 1
const IV_BYTES = 12

/**
 * The associated data of a sealed value: the protocol, the purpose and the ids. An id has only base64url letters, so no id can hold the
 * line break, and two different places never give the same label.
 */
export const label = (purpose: string, ...ids: (string | number)[]): Bytes => utf8(["flowleap-relay/v1", purpose, ...ids].join("\n"))

/** A key of 32 bytes for one purpose and one form (HKDF-SHA256). */
export async function derive(secret: Bytes, purpose: string, formId: string): Promise<Bytes> {
  const key = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"])
  const algorithm = { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: label(purpose, formId) }
  return new Uint8Array(await crypto.subtle.deriveBits(algorithm, key, 256))
}

const importKey = (key: Bytes, usage: "encrypt" | "decrypt") => crypto.subtle.importKey("raw", key, "AES-GCM", false, [usage])

export async function sealBox(key: Bytes, place: Bytes, plaintext: Bytes): Promise<Bytes> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES))
  const algorithm = { name: "AES-GCM", iv, additionalData: place }
  const body = await crypto.subtle.encrypt(algorithm, await importKey(key, "encrypt"), plaintext)
  return concat(new Uint8Array([VERSION]), iv, new Uint8Array(body))
}

export async function openBox(key: Bytes, place: Bytes, sealed: Bytes): Promise<Bytes> {
  checkVersion(sealed)
  const algorithm = { name: "AES-GCM", iv: sealed.slice(1, 1 + IV_BYTES), additionalData: place }
  return new Uint8Array(await crypto.subtle.decrypt(algorithm, await importKey(key, "decrypt"), sealed.slice(1 + IV_BYTES)))
}

export function checkVersion(sealed: Bytes): void {
  if (sealed[0] !== VERSION) throw new Error("the sealed value has another version")
}

/** JSON with its length before it and zeros after it, up to a multiple of `block`, so that the relay sees only the block count. */
export function pack(value: unknown, block: number): Bytes {
  const json = utf8(JSON.stringify(value))
  const packed = new Uint8Array(Math.ceil((4 + json.length) / block) * block)
  new DataView(packed.buffer).setUint32(0, json.length)
  packed.set(json, 4)
  return packed
}

export function unpack(packed: Bytes): unknown {
  const length = new DataView(packed.buffer, packed.byteOffset).getUint32(0)
  return JSON.parse(new TextDecoder().decode(packed.subarray(4, 4 + length)))
}
