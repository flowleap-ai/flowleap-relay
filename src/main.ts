import { limitsFrom, wholeNumber } from "./limits.ts"
import { startRelay } from "./server.ts"
import { Store } from "./store.ts"

process.umask(0o077)
const { env } = process
const store = new Store({ data: env.RELAY_DATA ?? "", limits: limitsFrom(env), now: Date.now })
const relay = await startRelay({
  store,
  port: wholeNumber(env, "RELAY_PORT", 8787),
  host: env.RELAY_HOST ?? "127.0.0.1",
  proxyHops: wholeNumber(env, "RELAY_PROXY_HOPS", 0),
  log: (line) => process.stdout.write(`${line}\n`),
})

for (const signal of ["SIGTERM", "SIGINT"] as const)
  process.once(signal, async () => {
    await relay.close()
    store.close()
  })
