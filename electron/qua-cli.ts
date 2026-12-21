import { runQuaCli } from './mcp-cli.ts'

runQuaCli(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code
  },
  (e: unknown) => {
    process.stderr.write(`qua mcp: ${e instanceof Error ? e.message : String(e)}\n`)
    process.exitCode = 1
  },
)
