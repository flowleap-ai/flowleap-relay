// The limits of rate. They count in memory for one minute and then forget, so no address is ever stored.
import { isIPv4 } from "node:net"
import { Refusal } from "./refusal.ts"

const MINUTE = 60_000

export class Rate {
  readonly #now: () => number
  readonly #counts = new Map<string, number>()
  #ends = 0

  constructor(now: () => number) {
    this.#now = now
  }

  /** Count one act, and refuse it when there were more than `most` in this minute. */
  count(kind: string, who: string, most: number): void {
    const count = this.#read(kind, who) + 1
    this.#counts.set(`${kind} ${who}`, count)
    if (count > most) throw new Refusal("too_many_requests")
  }

  /** Refuse when `most` acts are already counted. */
  check(kind: string, who: string, most: number): void {
    if (this.#read(kind, who) >= most) throw new Refusal("too_many_requests")
  }

  #read(kind: string, who: string): number {
    if (this.#now() >= this.#ends) {
      this.#counts.clear()
      this.#ends = this.#now() + MINUTE
    }
    return this.#counts.get(`${kind} ${who}`) ?? 0
  }
}

/**
 * The address that a limit counts for. Each proxy of the operator adds one address at the end of `forwarded`; what stands before those is
 * the word of the caller, and it does not count. One person can use each address of an IPv6 network of 64 bits, so the network counts.
 */
export function callerOf(socket: string, forwarded: string | undefined, proxyHops: number): string {
  const path = [...(forwarded ?? "").split(",").filter((part) => part.trim()), socket]
  const address = path[Math.max(0, path.length - 1 - proxyHops)]!.trim().replace(/^::ffff:(?=\d+\.)/i, "")
  if (isIPv4(address)) return address
  const [head = "", tail = ""] = address.split("::")
  const groups = head.split(":").filter(Boolean)
  const after = tail.split(":").filter(Boolean)
  return [...groups, ...Array(Math.max(0, 8 - groups.length - after.length)).fill("0"), ...after].slice(0, 4).join(":")
}
