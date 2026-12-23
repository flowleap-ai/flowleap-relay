// The tests with coverage. Each line and branch of src/ must run.
import { spawnSync } from "node:child_process"

const flags = [
  "--test",
  "--test-timeout=60000",
  "--experimental-test-coverage",
  "--test-coverage-include=src/**",
  "--test-coverage-lines=100",
  "--test-coverage-branches=100",
  "--test-coverage-functions=100",
]
const { status } = spawnSync(process.execPath, [...flags, "tests/*.test.ts"], { stdio: "inherit" })
process.exitCode = status ?? 1
