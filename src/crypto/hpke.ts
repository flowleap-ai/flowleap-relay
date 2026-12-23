// HPKE (RFC 9180) in the mode with a pre-shared key, single shot, on WebCrypto: DHKEM(P-256, HKDF-SHA256), HKDF-SHA256, AES-256-GCM.
// The names follow the RFC, so that a reader can compare each line with sections 4, 4.1 and 5.1. The official test vector of this suite
// is in tests/hpke-vector.json.
import { type Bytes, concat, utf8 } from "./bytes.ts"

const CURVE = { name: "ECDH", namedCurve: "P-256" }
const MODE_PSK = 1
const KEM_SUITE = concat(utf8("KEM"), new Uint8Array([0, 0x10]))
const HPKE_SUITE = concat(utf8("HPKE"), new Uint8Array([0, 0x10, 0, 1, 0, 2]))
const EMPTY = new Uint8Array(0)

/** The bytes of a public key of P-256: 0x04, x and y. */
export const PUBLIC_KEY_BYTES = 65

type Shared = { info: Bytes; psk: Bytes; pskId: Bytes; aad: Bytes }
// Node and the browser give this type under two names, so it comes from the function.
type Key = Awaited<ReturnType<typeof importPublic>>
export type Recipient = { privateKey: Key; publicKey: Bytes }

async function hmac(key: Bytes, data: Bytes): Promise<Bytes> {
  // WebCrypto refuses an HMAC key of zero bytes. HMAC fills a short key with zeros, so one zero byte is the same key.
  const imported = await crypto.subtle.importKey("raw", key.length ? key : new Uint8Array(1), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ])
  return new Uint8Array(await crypto.subtle.sign("HMAC", imported, data))
}

const labeledExtract = (suite: Bytes, salt: Bytes, label: string, ikm: Bytes) =>
  hmac(salt, concat(utf8("HPKE-v1"), suite, utf8(label), ikm))

/** Expand to at most 32 bytes, which is one block of HKDF-SHA256 and all that this suite needs. */
async function labeledExpand(suite: Bytes, prk: Bytes, label: string, info: Bytes, length: number): Promise<Bytes> {
  const labeled = concat(new Uint8Array([0, length]), utf8("HPKE-v1"), suite, utf8(label), info, new Uint8Array([1]))
  return (await hmac(prk, labeled)).slice(0, length)
}

const importPublic = (raw: Bytes) => crypto.subtle.importKey("raw", raw, CURVE, true, [])

async function sharedSecret(privateKey: Key, publicKey: Key, enc: Bytes, recipient: Bytes): Promise<Bytes> {
  const dh = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: publicKey }, privateKey, 256))
  const prk = await labeledExtract(KEM_SUITE, EMPTY, "eae_prk", dh)
  return labeledExpand(KEM_SUITE, prk, "shared_secret", concat(enc, recipient), 32)
}

async function aead(secretOfKem: Bytes, { info, psk, pskId, aad }: Shared, usage: "encrypt" | "decrypt") {
  const context = concat(
    new Uint8Array([MODE_PSK]),
    await labeledExtract(HPKE_SUITE, EMPTY, "psk_id_hash", pskId),
    await labeledExtract(HPKE_SUITE, EMPTY, "info_hash", info),
  )
  const secret = await labeledExtract(HPKE_SUITE, secretOfKem, "secret", psk)
  const key = await labeledExpand(HPKE_SUITE, secret, "key", context, 32)
  const nonce = await labeledExpand(HPKE_SUITE, secret, "base_nonce", context, 12)
  return {
    key: await crypto.subtle.importKey("raw", key, "AES-GCM", false, [usage]),
    algorithm: { name: "AES-GCM", iv: nonce, additionalData: aad },
  }
}

export async function seal(input: Shared & { publicKey: Bytes; plaintext: Bytes }): Promise<{ enc: Bytes; ciphertext: Bytes }> {
  const recipient = await importPublic(input.publicKey)
  // The private half cannot be exported, and nothing keeps it after this call.
  const ephemeral = await crypto.subtle.generateKey(CURVE, false, ["deriveBits"])
  const enc = new Uint8Array(await crypto.subtle.exportKey("raw", ephemeral.publicKey))
  const secret = await sharedSecret(ephemeral.privateKey, recipient, enc, input.publicKey)
  const { key, algorithm } = await aead(secret, input, "encrypt")
  return { enc, ciphertext: new Uint8Array(await crypto.subtle.encrypt(algorithm, key, input.plaintext)) }
}

export async function open(input: Shared & { recipient: Recipient; enc: Bytes; ciphertext: Bytes }): Promise<Bytes> {
  const { privateKey, publicKey } = input.recipient
  const secret = await sharedSecret(privateKey, await importPublic(input.enc), input.enc, publicKey)
  const { key, algorithm } = await aead(secret, input, "decrypt")
  return new Uint8Array(await crypto.subtle.decrypt(algorithm, key, input.ciphertext))
}
