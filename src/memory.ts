import type { Limits } from "./limits.ts"
import { Refusal } from "./refusal.ts"

/**
 * The JSON bodies that are in memory: each one that arrives, and each one that a caller still reads. Slow callers can hold many at a time,
 * so all of them have a limit, and the firm and the links of one credential have a share: no firm can use the room of the others.
 */
export class Memory {
  readonly #limits: Limits
  readonly #held = new Map<string, number>()
  #total = 0

  constructor(limits: Limits) {
    this.#limits = limits
  }

  /** Hold this many bytes for a credential, until the caller of this method calls the result. A single body always has room. */
  hold(credentialId: string, bytes: number): () => void {
    this.check(credentialId, bytes)
    this.#add(credentialId, bytes)
    return () => this.#add(credentialId, -bytes)
  }

  /** Refuse when there is no room for this many bytes now. */
  check(credentialId: string, bytes: number): void {
    const held = this.#held.get(credentialId) ?? 0
    const overShare = held > 0 && held + bytes > this.#limits.memoryPerCredential
    const overAll = this.#total > 0 && this.#total + bytes > this.#limits.memoryBytes
    if (overShare || overAll) throw new Refusal("busy")
  }

  #add(credentialId: string, bytes: number): void {
    const held = (this.#held.get(credentialId) ?? 0) + bytes
    if (held) this.#held.set(credentialId, held)
    else this.#held.delete(credentialId)
    this.#total += bytes
  }
}
