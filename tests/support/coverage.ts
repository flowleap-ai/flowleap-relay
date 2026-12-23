// Which code of the page ran in Chromium. The served file has the lines and columns of the source, so a place in one is a place in the other.
import { readFileSync } from "node:fs"
import type { Page } from "playwright"

type Entry = Awaited<ReturnType<Page["coverage"]["stopJSCoverage"]>>[number]

export class PageCoverage {
  #ran = new Map<string, Uint8Array>()

  add(entries: Entry[]): void {
    for (const { url, source, functions } of entries) {
      const name = new URL(url).pathname.slice(1)
      if (!name.startsWith("src/") || !source) continue
      const ran = this.#ran.get(name) ?? new Uint8Array(source.length)
      const now = new Uint8Array(source.length)
      // An outer range comes before the ranges in it, so the last one that has a place is the right one.
      for (const { ranges } of functions)
        for (const { startOffset, endOffset, count } of ranges) now.fill(count ? 1 : 0, startOffset, endOffset)
      this.#ran.set(
        name,
        ran.map((yes, at) => yes | now[at]!),
      )
    }
  }

  /** The lines of the page with code that never ran, for each file. */
  missing(folder: string): string[] {
    return [...this.#ran]
      .filter(([name]) => name.startsWith(folder))
      .flatMap(([name, ran]) => {
        const source = readFileSync(new URL(`../../${name.replace(/js$/, "ts")}`, import.meta.url), "utf8")
        let at = 0
        return source.split("\n").flatMap((line, number) => {
          const start = at
          // The import has .js and not .ts, which is as long.
          at += line.length + 1
          const isComment = line.trim().startsWith("//")
          const missed = !isComment && [...line].some((letter, column) => !/[\s{}()\],;]/.test(letter) && !ran[start + column])
          return missed ? [`${name}:${number + 1} ${line.trim()}`] : []
        })
      })
  }
}
