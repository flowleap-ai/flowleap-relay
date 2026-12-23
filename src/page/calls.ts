// The calls of the page to the relay (PROTOCOL.md, "The page of the person"). Each one goes to the origin of the page and carries the token
// of the link, never the secret.
import type { Id } from "../crypto/index.ts"

export type LinkView =
  | { state: "open"; endsAt: string; key: string }
  | { state: "answered"; by: "you"; answeredAt: string }
  | { state: "answered"; by: "other"; answeredAt: string; linkId: Id; key: string; notice: string }
  | { state: "closed"; endsAt: string }

/** The codes that the page acts on, with their status. A page of a proxy, or a code with another status, is not a word of the relay. */
const CODES: Record<string, number> = { not_found: 404, answered: 409, file_missing: 409, closed: 410, quota: 413, too_large: 413 }

/** The relay said no, or something before it. The same call gets the same answer again. */
export class Refused extends Error {
  code: string
  constructor(code: string) {
    super(code)
    this.code = code
  }
}

/** The relay did not answer, or it asks to come later. The same call can work after this many seconds. */
export class Later extends Error {
  seconds: number
  constructor(seconds = 0) {
    super("later")
    this.seconds = seconds
  }
}

/** A connection that gives nothing for this time is lost. A phone does not always say so. */
const SILENT = 30_000
/** The phone can hold the last part of an upload for longer, after it counted that part as sent. */
const SILENT_UPLOAD = 90_000
/** The time for a body besides SILENT: 32 kbit/s is 4 bytes in a millisecond, and half of that is still no lost connection. */
const SLOWEST = 2
const LONGEST_PAUSE = 15
/** The longest time that a relay can ask for. A browser takes a very large number for no time at all. */
const LONGEST_ASKED = 300

/** Calls `stop` when nobody calls `heard` for some time. */
function watchSilence(most: number, stop: () => void) {
  let timer = setTimeout(stop, most)
  return {
    heard() {
      clearTimeout(timer)
      timer = setTimeout(stop, most)
    },
    end: () => clearTimeout(timer),
  }
}

/** What a reply that is no success means. */
function failureOf(status: number, retryAfter: string | null, body: string): Error {
  if (status === 408 || status === 429 || status >= 500) return new Later(Number(retryAfter) || 0)
  try {
    const code = String(JSON.parse(body).error)
    if (CODES[code] === status) return new Refused(code)
  } catch {}
  // A proxy before the relay can answer with a page of its own.
  return new Refused(status === 413 ? "too_large" : "unknown")
}

export type Calls = ReturnType<typeof callsOf>

export function callsOf(token: string) {
  const authorization = `Bearer ${token}`

  async function call(method: string, path: string, body?: string): Promise<Uint8Array<ArrayBuffer>> {
    const stop = new AbortController()
    // `fetch` does not say how much it sent, so a body gets time by its size. An answer has at most about 1 MB.
    const silence = watchSilence(SILENT + (body?.length ?? 0) / SLOWEST, () => stop.abort())
    try {
      const request: RequestInit = { method, headers: { authorization }, credentials: "omit", redirect: "error", signal: stop.signal }
      const response = await fetch(`/v1/link${path}`, body === undefined ? request : { ...request, body })
      const parts: Uint8Array<ArrayBuffer>[] = []
      const reader = response.body?.getReader()
      for (let part = await reader?.read(); part && !part.done; part = await reader!.read()) {
        silence.heard()
        parts.push(part.value)
      }
      const whole = new Blob(parts)
      if (!response.ok) throw failureOf(response.status, response.headers.get("retry-after"), await whole.text())
      return new Uint8Array(await whole.arrayBuffer())
    } catch (error) {
      throw error instanceof Refused || error instanceof Later ? error : new Later()
    } finally {
      silence.end()
    }
  }

  async function view(method: string, path: string, body?: string): Promise<LinkView> {
    const bytes = await call(method, path, body)
    try {
      const view = JSON.parse(new TextDecoder().decode(bytes))
      if (["open", "answered", "closed"].includes(view.state)) return view
    } catch {}
    // The page of a hotel network, for example: it answers in place of the relay until the person signs in.
    throw new Later()
  }

  return {
    view: () => view("GET", ""),
    form: () => call("GET", "/form"),
    /** Gives the time of the answer, only when the relay says that it has these bytes. */
    async answer(body: string): Promise<string> {
      const now = await view("POST", "/answer", body)
      if (now.state !== "answered" || now.by !== "you") throw new Later()
      return now.answeredAt
    },
    /** An upload that stays is deleted by the relay after a day, so a failure needs nothing. */
    removeFile: (id: Id): void => void call("DELETE", `/files/${id}`).catch(() => {}),

    /** `fetch` cannot say how much it sent, so this is the older way. */
    upload(id: Id, sealed: Blob, signal: AbortSignal, progress: (bytes: number) => void): Promise<void> {
      return new Promise((done, fail) => {
        const request = new XMLHttpRequest()
        const abort = () => request.abort()
        const silence = watchSilence(SILENT_UPLOAD, abort)
        request.upload.addEventListener("progress", (event) => {
          silence.heard()
          // One run in WebKit had a NaN here.
          if (event.loaded) progress(event.loaded)
        })
        request.addEventListener("loadend", () => {
          silence.end()
          signal.removeEventListener("abort", abort)
          const { status } = request
          if (status >= 200 && status < 300) done()
          else fail(status === 0 ? new Later() : failureOf(status, request.getResponseHeader("retry-after"), request.responseText))
        })
        request.open("PUT", `/v1/link/files/${id}`)
        request.setRequestHeader("authorization", authorization)
        signal.addEventListener("abort", abort)
        request.send(sealed)
      })
    },
  }
}

/** Ends after this time, or at once when the device has a connection again, or when `signal` stops. */
export function pause(seconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((done) => {
    const end = () => {
      clearTimeout(timer)
      removeEventListener("online", end)
      signal?.removeEventListener("abort", end)
      done()
    }
    const timer = setTimeout(end, seconds * 1000)
    addEventListener("online", end)
    signal?.addEventListener("abort", end)
  })
}

/** Make the same call until the relay answers it. `waiting` hears when the connection is lost, and when a new try starts. */
export async function untilAnswered<T>(run: () => Promise<T>, waiting: (lost: boolean) => void, signal?: AbortSignal): Promise<T> {
  for (let tries = 0; ; tries++) {
    try {
      return await run()
    } catch (error) {
      signal?.throwIfAborted()
      if (!(error instanceof Later)) throw error
      waiting(true)
      const asked = Math.min(Math.max(error.seconds, 0), LONGEST_ASKED)
      await pause(Math.max(asked, Math.min(2 ** tries, LONGEST_PAUSE)), signal)
      signal?.throwIfAborted()
      waiting(false)
    }
  }
}
