import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)

export async function runProbe(name, electron = false) {
  const file = fileURLToPath(new URL(`./probe-${name}.mjs`, import.meta.url))
  const env = {
    ...process.env, QUA_NO_DEV: '1', QUA_SHOT_DIR: '',
    QUA_MEM_ONLY: '', QUA_MEM_REPORT: '0', QUA_MATRIX_REPORT: '0',
    QUA_MATRIX_ELECTRON: electron ? '1' : '0', QUA_SPLIT_ELECTRON: electron ? '1' : '0',
  }
  try {
    const { stdout } = await run(process.execPath, [file], { env, windowsHide: true })
    return stdout.trim().split('\n').at(-1)
  } catch (e) {
    throw new Error([e.message, e.stdout].filter(Boolean).join('\n').trim(), { cause: e })
  }
}
