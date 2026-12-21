#!/usr/bin/env node
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const source = join(root, 'electron', 'mcp-cli.ts')
const compiled = join(root, 'dist-electron', 'qua-cli.cjs')

if (existsSync(source)) {
  const { runQuaCli } = await import(pathToFileURL(source).href)
  process.exitCode = await runQuaCli(process.argv.slice(2))
} else if (existsSync(compiled)) {
  await import(pathToFileURL(compiled).href)
} else {
  process.stderr.write('qua: CLI entry not found (run pnpm build:electron or use a source checkout)\n')
  process.exitCode = 2
}
