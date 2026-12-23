// The tests with coverage. Each line and branch of src/ must run. The page (src/page) runs only in a browser, so page.test.ts counts its
// lines in Chromium and fails when one of them never ran.
import { spawnSync } from "node:child_process"

const flags = [
  "--test",
  // It also counts for all tests of one browser together, which take about a minute.
  "--test-timeout=240000",
  "--experimental-test-coverage",
  "--test-coverage-include=src/**",
  "--test-coverage-exclude=src/page/**",
  "--test-coverage-lines=100",
  "--test-coverage-branches=100",
  "--test-coverage-functions=100",
]
const { status } = spawnSync(process.execPath, [...flags, "tests/*.test.ts"], { stdio: "inherit" })
process.exitCode = status ?? 1
