import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  agentRunBudgetKey,
  buildAgentSpawnSpec,
  createAgentHostOps,
  hiddenSpawnOptions,
  pauseAgentRunBudget,
  pauseAgentRunBudgetDuring,
  processTimeoutMs,
  resolveExecutable,
} from '../electron/ai/agents.ts'
import { createPausableBudgetTimer } from '../electron/ai/budget-timer.ts'
import { CLI_CHAT_TIMEOUT_MS } from '../src/core/ai/agents.ts'

function fakeTimerClock() {
  let now = 0
  let seq = 0
  const timers = new Map<number, { at: number; fn: () => void }>()
  return {
    now: () => now,
    schedule: (fn: () => void, ms: number): number => {
      const id = ++seq
      timers.set(id, { at: now + ms, fn })
      return id
    },
    cancel: (handle: unknown): void => {
      timers.delete(handle as number)
    },
    advance: (ms: number): void => {
      const target = now + ms
      for (;;) {
        let next: [number, { at: number; fn: () => void }] | null = null
        for (const entry of timers) {
          if (entry[1].at > target) continue
          if (next === null || entry[1].at < next[1].at || (entry[1].at === next[1].at && entry[0] < next[0])) next = entry
        }
        if (next === null) break
        now = next[1].at
        timers.delete(next[0])
        next[1].fn()
      }
      now = target
    },
    pending: () => timers.size,
  }
}

const sleepMs = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

test('hiddenSpawnOptions：非登录子进程无 shell、无分离、不分配可见控制台', () => {
  const noInput = hiddenSpawnOptions({ FOO: '1' }, false)
  assert.equal(noInput.shell, false)
  assert.equal(noInput.windowsHide, true)
  assert.equal(noInput.detached, false)
  assert.equal(noInput.windowsVerbatimArguments, false)
  assert.deepEqual(noInput.stdio, ['ignore', 'pipe', 'pipe'])
  assert.equal(noInput.env.FOO, '1')
  const withInput = hiddenSpawnOptions({}, true)
  assert.deepEqual(withInput.stdio, ['pipe', 'pipe', 'pipe'])
  const withCwd = hiddenSpawnOptions({}, false, '/tmp/empty-cwd')
  assert.equal(withCwd.cwd, '/tmp/empty-cwd')
  assert.equal('cwd' in noInput, false)
})

test('buildAgentSpawnSpec：原生 exe 直接调用；js 走当前运行时；cmd/ps1 不进 shell 包装', () => {
  const exe = 'C:/tools/codex.exe'
  const native = buildAgentSpawnSpec(exe, ['--version'], { X: '1' }, 'win32')
  assert.ok(!('error' in native))
  assert.equal(native.exe, exe)
  assert.deepEqual(native.argv, ['--version'])
  assert.equal(native.env.X, '1')

  const managed = buildAgentSpawnSpec(
    'C:/npm/node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe',
    ['bash'],
    {},
    'win32',
  )
  assert.ok(!('error' in managed))
  assert.equal(managed.env.CODEX_MANAGED_PACKAGE_ROOT, 'C:/npm/node_modules/@openai/codex')
  assert.equal(managed.env.CODEX_MANAGED_BY_NPM, '1')

  const js = 'C:/tools/agent/lib/bin.js'
  const script = buildAgentSpawnSpec(js, ['--version'], {}, 'win32')
  assert.ok(!('error' in script))
  assert.equal(script.exe, process.execPath)
  assert.deepEqual(script.argv, [js, '--version'])

  for (const shim of ['C:/tools/tool.cmd', 'C:/tools/tool.bat', 'C:/tools/tool.ps1']) {
    assert.deepEqual(buildAgentSpawnSpec(shim, ['--version'], {}, 'win32'), { error: 'spawn' }, `${shim} 不得走 cmd/PowerShell 包装`)
  }
})

test('resolveExecutable：Codex 优先原生二进制，绕开会再 spawn 的 codex.js 包装', async () => {
  const root = await mkdtemp(join(tmpdir(), 'qua-agent-resolve-'))
  try {
    const npmRoot = join(root, 'npm', 'node_modules')
    const wrapper = join(npmRoot, '@openai', 'codex', 'bin', 'codex.js')
    const native = join(
      npmRoot, '@openai', 'codex', 'node_modules', '@openai', 'codex-win32-x64',
      'vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe',
    )
    await mkdir(dirname(wrapper), { recursive: true })
    await writeFile(wrapper, '')
    await mkdir(dirname(native), { recursive: true })
    await writeFile(native, '')
    const env = { APPDATA: root, PATH: '' }
    assert.equal(resolveExecutable('codex', 'codex', undefined, env, 'win32', 'x64'), native)
    assert.equal(resolveExecutable('codex', 'codex', 'codex.cmd', env, 'win32', 'x64'), native)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('空临时工作目录：createTempDir 创建目录、removeTempDir 清理且拒绝越界路径', async () => {
  const ops = createAgentHostOps()
  assert.equal(typeof ops.createTempDir, 'function')
  const dir = ops.createTempDir!()
  assert.ok(dir)
  assert.equal((await stat(dir!)).isDirectory(), true)
  ops.removeTempDir!(dir!)
  await assert.rejects(stat(dir!))
  // 非 qua-agent-work- 前缀/临时目录外路径不得删除
  const outside = await mkdtemp(join(tmpdir(), 'qua-not-agent-'))
  try {
    ops.removeTempDir!(outside)
    assert.equal((await stat(outside)).isDirectory(), true)
    ops.removeTempDir!('/definitely/not/tmp')
  } finally {
    await rm(outside, { recursive: true, force: true })
  }
})

test('非登录 runProcess：超时与 abort 立即收敛、杀掉子进程并清理计时器', async () => {
  const root = await mkdtemp(join(tmpdir(), 'qua-agent-run-'))
  try {
    const script = join(root, 'hang.js')
    const pidFile = join(root, 'pid.txt')
    await writeFile(
      script,
      `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000)`,
    )
    const ops = createAgentHostOps()
    const waitPid = async () => {
      for (let i = 0; i < 100; i++) {
        try {
          const pid = Number((await readFile(pidFile, 'utf8')).trim())
          if (pid > 0) return pid
        } catch {
          /* not started yet */
        }
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      throw new Error('child pid file was not written')
    }
    const dead = async (pid: number) => {
      for (let i = 0; i < 40; i++) {
        try {
          process.kill(pid, 0)
        } catch {
          return true
        }
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      return false
    }
    const ac = new AbortController()
    const started = Date.now()
    const running = ops.run(script, [], { timeoutMs: 10000, signal: ac.signal })
    const pid = await waitPid()
    ac.abort()
    const aborted = await running
    assert.equal(aborted.error, 'aborted')
    assert(Date.now() - started < 5000, 'abort 应立即使 run 收敛')
    assert.equal(await dead(pid), true, 'abort 后子进程应被终止')

    await rm(pidFile, { force: true })
    const t0 = Date.now()
    const timedOut = await ops.run(script, [], { timeoutMs: 1000 })
    assert.equal(timedOut.error, 'timeout')
    assert(Date.now() - t0 < 5000, '超时应收敛')
    assert.equal(await dead(await waitPid()), true, '超时后子进程应被终止')

    const pre = new AbortController()
    pre.abort()
    const immediate = await ops.run(script, [], { timeoutMs: 1000, signal: pre.signal })
    assert.equal(immediate.error, 'aborted')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('子进程时限不再钳制到 180 秒；exit 后后代占着 stdout 管道也能及时按退出码收尾', async () => {
  assert.equal(processTimeoutMs(10), 1000)
  assert.equal(processTimeoutMs(CLI_CHAT_TIMEOUT_MS), CLI_CHAT_TIMEOUT_MS)
  assert.ok(CLI_CHAT_TIMEOUT_MS > 180_000, '宿主必须接受超过旧 180 秒的对话预算')

  const root = await mkdtemp(join(tmpdir(), 'qua-agent-exit-'))
  try {
    const script = join(root, 'exit-with-holder.js')
    await writeFile(script, `
const { spawn } = require('node:child_process')
spawn(process.execPath, ['-e', 'setTimeout(() => {}, 2500)'], { stdio: ['ignore', 1, 2] })
process.stdout.write('early done\\n')
process.exit(0)
`)
    const ops = createAgentHostOps()
    const chunks: string[] = []
    const started = Date.now()
    const result = await ops.run(script, [], { timeoutMs: 10000, onStdout: chunk => chunks.push(chunk) })
    const elapsed = Date.now() - started
    assert.equal(result.ok, true)
    assert.equal(result.code, 0)
    assert.match(result.stdout, /early done/)
    assert.match(chunks.join(''), /early done/)
    assert.ok(elapsed < 1800, `进程 exit 后不应等到后代释放管道/超时：${elapsed}ms`)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('可暂停预算计时器：暂停清底层计时、嵌套租约配平、重复/迟到释放安全并统计等待', () => {
  const clock = fakeTimerClock()
  let fired = 0
  const timer = createPausableBudgetTimer(100, () => {
    fired += 1
  }, {
    now: clock.now,
    schedule: clock.schedule,
    cancel: clock.cancel,
  })
  assert.equal(clock.pending(), 1)
  clock.advance(40)
  const outer = timer.pause()
  assert.equal(clock.pending(), 0, '暂停时应清掉底层计时器')
  clock.advance(500)
  const inner = timer.pause()
  assert.equal(timer.wasPaused(), true)
  clock.advance(100)
  outer.release()
  outer.release()
  clock.advance(100)
  assert.equal(fired, 0, '嵌套租约未全部释放前不恢复计时')
  inner.release()
  assert.equal(clock.pending(), 1)
  clock.advance(59)
  assert.equal(fired, 0)
  clock.advance(1)
  assert.equal(fired, 1)
  assert.equal(timer.waitedMs(), 700)
  inner.release()
  timer.pause().release()
  clock.advance(1000)
  assert.equal(fired, 1, '已触发/迟到释放不得再次触发')

  const disposedClock = fakeTimerClock()
  let disposedFired = 0
  const disposed = createPausableBudgetTimer(100, () => {
    disposedFired += 1
  }, {
    now: disposedClock.now,
    schedule: disposedClock.schedule,
    cancel: disposedClock.cancel,
  })
  disposedClock.advance(30)
  const lease = disposed.pause()
  disposedClock.advance(200)
  disposed.dispose()
  assert.equal(disposed.waitedMs(), 200)
  lease.release()
  disposed.pause().release()
  disposedClock.advance(1000)
  assert.equal(disposedFired, 0, 'dispose 后不得再触发超时')
})

test('runProcess 预算暂停：等待中不超时、恢复按剩余继续，等待异常也恢复且登记收尾清理', async () => {
  const root = await mkdtemp(join(tmpdir(), 'qua-agent-pause-'))
  try {
    const script = join(root, 'hang.js')
    await writeFile(script, 'setInterval(() => {}, 1000)')
    const ops = createAgentHostOps()

    const key = agentRunBudgetKey(1, 'wait-question')
    // processTimeoutMs 的下限是 1000ms；等待超过 1000ms 才能证明预算确实被冻结而非恰好未到点
    const running = ops.run(script, [], { timeoutMs: 1000, budgetKey: key })
    let settled = false
    running.then(() => { settled = true })
    const outcome = await pauseAgentRunBudgetDuring(key, async () => {
      await sleepMs(1200)
      return 'answered'
    })
    assert.equal(outcome, 'answered')
    assert.equal(settled, false, '等待用户回答的 1200ms 不应计入 1000ms 预算')
    const result = await running
    assert.equal(result.error, 'timeout')
    assert.equal(result.waited, true)
    assert.ok((result.waitedMs ?? 0) >= 1100, `等待时长应被记录：${result.waitedMs}`)
    assert.equal(pauseAgentRunBudget(key), null, '收尾后登记应删除')

    const throwKey = agentRunBudgetKey(1, 'wait-throw')
    const started = Date.now()
    const runAfterThrow = ops.run(script, [], { timeoutMs: 1000, budgetKey: throwKey })
    const failedWait = pauseAgentRunBudgetDuring(throwKey, () => {
      throw new Error('broker exploded')
    })
    await assert.rejects(failedWait, /broker exploded/)
    const afterThrow = await runAfterThrow
    assert.equal(afterThrow.error, 'timeout', '等待同步异常后必须恢复预算并正常超时')
    assert.ok(Date.now() - started < 3000)
    assert.equal(pauseAgentRunBudget(throwKey), null)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('runProcess 预算暂停：等待中取消立即收敛；按 senderId/runId 隔离只暂停对应 run', async () => {
  const root = await mkdtemp(join(tmpdir(), 'qua-agent-pause-cancel-'))
  try {
    const script = join(root, 'hang.js')
    await writeFile(script, 'setInterval(() => {}, 1000)')
    const ops = createAgentHostOps()

    const cancelKey = agentRunBudgetKey(2, 'cancel-me')
    const ac = new AbortController()
    const cancelRun = ops.run(script, [], { timeoutMs: 10_000, signal: ac.signal, budgetKey: cancelKey })
    const releaseCancel = pauseAgentRunBudget(cancelKey)
    assert.ok(releaseCancel)
    const t0 = Date.now()
    ac.abort()
    const cancelled = await cancelRun
    assert.equal(cancelled.error, 'aborted')
    assert.ok(Date.now() - t0 < 3000, '暂停中取消应立即使 run 收敛')
    assert.equal(cancelled.waited, true)
    releaseCancel!()
    releaseCancel!()
    assert.equal(pauseAgentRunBudget(cancelKey), null)

    const keyA = agentRunBudgetKey(11, 'same')
    const keyB = agentRunBudgetKey(12, 'same')
    const runA = ops.run(script, [], { timeoutMs: 1000, budgetKey: keyA })
    const releaseA = pauseAgentRunBudget(keyA)
    assert.ok(releaseA)
    let aDone = false
    runA.then(() => { aDone = true })
    const runB = ops.run(script, [], { timeoutMs: 1000, budgetKey: keyB })
    const resultB = await runB
    assert.equal(resultB.error, 'timeout')
    assert.equal(resultB.waited, undefined)
    await sleepMs(300)
    assert.equal(aDone, false, '不同 senderId 的同 runId 不得被一起暂停')
    releaseA!()
    const resultA = await runA
    assert.equal(resultA.error, 'timeout')
    assert.equal(resultA.waited, true)
    assert.equal(pauseAgentRunBudget(keyA), null)
    assert.equal(pauseAgentRunBudget(keyB), null)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('resolveExecutable：Windows npm/pnpm 启动器解包到实际 exe/js，而不是把启动器交给 cmd/PowerShell', async (t) => {
  if (process.platform !== 'win32') {
    t.skip('Windows shim 解析只在 win32 文件系统上验证')
    return
  }
  const root = await mkdtemp(join(tmpdir(), 'qua-agent-shim-'))
  try {
    const targetExe = join(root, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe')
    await mkdir(dirname(targetExe), { recursive: true })
    await writeFile(targetExe, '')
    const cmdShim = join(root, 'claude.cmd')
    await writeFile(cmdShim, `@ECHO off\r\n"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*\r\n`)
    const ps1Shim = join(root, 'claude.ps1')
    await writeFile(ps1Shim, `#!/usr/bin/env pwsh\n& "$basedir/node_modules/@anthropic-ai/claude-code/bin/claude.exe" $args\n`)
    const env = { APPDATA: root, PATH: '' }
    assert.equal(resolveExecutable('claude', 'claude', cmdShim, env, 'win32', 'x64'), targetExe)
    assert.equal(resolveExecutable('claude', 'claude', ps1Shim, env, 'win32', 'x64'), targetExe)

    const targetJs = join(root, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')
    await mkdir(dirname(targetJs), { recursive: true })
    await writeFile(targetJs, '')
    const jsShim = join(root, 'dsh.cmd')
    await writeFile(jsShim, `@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\@deepseek-ai\\dsh\\lib\\bin.js" %*\r\n`)
    assert.equal(resolveExecutable('deepseek-harness', 'dsh', jsShim, env, 'win32', 'x64'), targetJs)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
