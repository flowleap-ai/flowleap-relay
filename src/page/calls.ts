// The calls of the page to the relay (PROTOCOL.md, "The page of the person"). Each one goes to the origin of the page and carries the token
// of the link, never the secret.
import type { Id } from "../crypto/index.ts"

export type LinkView =
  | { state: "open"; endsAt: string; key: string }
  | { state: "answered"; by: "you"; answeredAt: string }
  | { state: "answered"; by: "other"; answeredAt: string; linkId: Id; key: string; notice: string }
  | { state: "closed"; endsAt: string }

/** The relay said no. The same call gets the same answer again. */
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
const LONGEST_PAUSE = 15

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
  // A proxy before the relay can answer with a page of its own.
  let code = status === 413 ? "too_large" : "unknown"
  try {
    code = String(JSON.parse(body).error)
  } catch {}
  return new Refused(code)
}

export type Calls = ReturnType<typeof callsOf>

export function callsOf(token: string) {
  const authorization = `Bearer ${token}`

  async function call(method: string, path: string, body?: string): Promise<Uint8Array<ArrayBuffer>> {
    const stop = new AbortController()
    const silence = watchSilence(SILENT, () => stop.abort())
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

  async function json(method: string, path: string, body?: string) {
    const bytes = await call(method, path, body)
    try {
      return JSON.parse(new TextDecoder().decode(bytes))
    } catch {
      // The page of a hotel network, for example: it answers in place of the relay until the person signs in.
      throw new Later()
    }
  }

  return {
    view: (): Promise<LinkView> => json("GET", ""),
    form: () => call("GET", "/form"),
    answer: (body: string): Promise<{ answeredAt: string }> => json("POST", "/answer", body),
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
          progress(event.loaded)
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
function pause(seconds: number, signal: AbortSignal | undefined): Promise<void> {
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
      await pause(error.seconds || Math.min(2 ** tries, LONGEST_PAUSE), signal)
      signal?.throwIfAborted()
      waiting(false)
    }
  }
}
