/**
 * **落盘状态机**：成功才推进、失败保留批次、在途串行、换库不串状态。
 *
 * 这里不测存储实现（那是 `storage.test.ts`／`swap-workspace.test.ts` 的事），
 * 只测装配层的**状态推进时机**——它是「用户以为存上了、下次打开又没了」的唯一来源。
 *
 * 四条判据：
 *   ① 失败的非 genesis 批次放回队首：下一次保存送出的是**同一批**，不是空批；
 *   ② genesis 失败后仍是 genesis：下一次保存仍用 `replace`，不把「盘上还没有这份模型」忘掉；
 *   ③ 在途期间的 `saveNow()` 只记一次「再落一批」，不许两批并发拿走同一份队列；
 *   ④ 换库（`clearPendingOps`）后的在途旧批次：成功不推进新库状态，
 *      失败不回填新库队列。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setupPersistence } from '../src/app/wiring/persistence.ts'
import { kernelShape, sameKernelShape } from '../src/core/kernel/shape-stamp.ts'
import type { Op } from '../src/core/kb/types.ts'

type CommitResult = { ok: true } | { ok: false; error: unknown }
type Call = { ops: Op[]; replace: boolean }

/** 一个最小装配：真 `setupPersistence`，假 store／DOM／提示链路 */
function harness(
  commit: (ops: readonly Op[], replace: boolean) => Promise<CommitResult>,
  opts: { loadedFromDisk?: boolean; readOnly?: boolean; kernel?: unknown; saveDevice?: () => Promise<CommitResult> } = {},
) {
  const calls: Call[] = []
  /** 常驻提示此刻的样子 */
  const notice: { text: string | null; close?: () => void } = { text: null }
  let beforeUnload!: (event: BeforeUnloadEvent) => void
  let reloads = 0
  const g = globalThis as unknown as {
    window: {
      setTimeout: typeof setTimeout
      clearTimeout: typeof clearTimeout
      addEventListener: (type: string, fn: typeof beforeUnload) => void
    }
    document: { addEventListener: () => void }
  }
  g.window = {
    setTimeout, clearTimeout,
    addEventListener: (type, fn) => {
      if (type === 'beforeunload') beforeUnload = fn
    },
  }
  g.document = { addEventListener: () => {} }

  const ws = { blocks: [], activeId: '', savedAt: 0 }
  const deps = {
    reloadAfterSave: () => { reloads++ },
    store: {
      commit: (_ws: unknown, ops: readonly Op[], o?: { replace?: boolean }) => {
        calls.push({ ops: [...ops], replace: o?.replace === true })
        return commit(ops, o?.replace === true)
      },
    },
    deviceStore: { save: opts.saveDevice ?? (async () => ({ ok: true as const })), settle: async () => {} },
    device: { folded: {} },
    /**
     * 落盘路径要按 op 算「脏的顶层 root」（`snapshotRootsOfOps`），它需要一个
     * 按 id 读块的查表。测试只碰落盘队列，块树是空的 ⇒ 查表恒返回 undefined，
     * 于是每个新块都被当成自己的 root（这正是空库的形状）。
     */
    blocks: { blocks: [], swapCount: 0, undoLookup: () => ({ get: () => undefined, parentOf: () => null }) },
    kb: {},
    bootState: { readOnly: opts.readOnly ?? false, notice: null as string | null },
    loadedFromDisk: opts.loadedFromDisk !== false,
    bootOps: [],
    errText: (e: unknown) => String(e),
    layers: { toast: () => {} },
    getChrome: () => ({ showNotice: (text: string | null, close?: () => void) => { notice.text = text; notice.close = close } }),
    ...(opts.kernel ? { kernel: opts.kernel } : {}),
    getWs: () => ws,
    getMainEd: () => undefined,
    isQuiet: () => true,
  }
  // setupPersistence 的依赖面比这里列的多；测试只碰落盘路径，其余保持空实现
  const p = setupPersistence(deps as never)
  function requestReload(): boolean {
    let prevented = false
    beforeUnload({ preventDefault() { prevented = true } } as BeforeUnloadEvent)
    return prevented
  }
  return { p, calls, notice, requestReload, reloads: () => reloads }
}

const op = (id: string): Op => ({ e: 'block', id, op: 'exist', state: 'deleted', at: 1 })

/** 让「then/finally/定时器 0」都跑完 */
async function flush(): Promise<void> {
  await Promise.resolve()
  await new Promise((r) => setTimeout(r, 0))
  await Promise.resolve()
}

test('失败的非 genesis 批次放回队首：下一次保存送出同一批，不是空批', async () => {
  let fail = true
  const { p, calls } = harness(async () => (fail ? { ok: false, error: new Error('disk') } : { ok: true }))
  const batch = op('a')
  p.addOps([batch])
  p.saveNow()
  await flush()
  assert.equal(calls.length, 1, '第一次应发出')
  assert.deepEqual(calls[0]!.ops, [batch])
  assert.equal(calls[0]!.replace, false)

  fail = false
  p.saveNow()
  await flush()
  assert.equal(calls.length, 2, '失败后下一次应重发')
  assert.deepEqual(calls[1]!.ops, [batch], '失败批次不许被清掉')
  p.clearPendingOps()
})

test('genesis 失败后仍按 genesis 重发；成功后才转增量', async () => {
  let fail = true
  const { p, calls } = harness(async () => (fail ? { ok: false, error: new Error('disk') } : { ok: true }), {
    loadedFromDisk: false,
  })
  p.saveNow()
  await flush()
  assert.equal(calls[0]!.replace, true, '第一笔是 genesis')

  fail = false
  p.saveNow()
  await flush()
  assert.equal(calls[1]!.replace, true, '失败后仍是 genesis，不能把「盘上还没这份模型」忘掉')

  p.saveNow()
  await flush()
  assert.equal(calls[2]!.replace, false, 'genesis 成功后下一笔才是增量')
  p.clearPendingOps()
})

test('设备保存失败仍待写；flush 重试成功后才清除待保存状态', async () => {
  let attempts = 0
  const { p } = harness(async () => ({ ok: true }), {
    saveDevice: async () => {
      attempts += 1
      return attempts === 1 ? { ok: false, error: new Error('device disk') } : { ok: true }
    },
  })

  p.scheduleDeviceSave()
  assert.equal(await p.flushDeviceSave(), false, '第一次设备写失败必须如实返回')
  assert.equal(p.hasPendingSave(), true, '失败的设备状态仍待保存')

  assert.equal(await p.flushDeviceSave(), true, '后续 flush 应重试并确认成功')
  assert.equal(attempts, 2, 'flush 不能把失败批次当成已经落盘')
  assert.equal(p.hasPendingSave(), false, '仅成功后才能清除待保存状态')
})

test('只读库收尾跳过库写但仍保存设备状态；普通 flush 仍报告只读失败', async () => {
  let deviceWrites = 0
  const { p, calls } = harness(async () => ({ ok: true }), {
    readOnly: true,
    saveDevice: async () => {
      deviceWrites++
      return deviceWrites === 1 ? { ok: false, error: new Error('device disk') } : { ok: true }
    },
  })

  p.scheduleDeviceSave()
  assert.equal(await p.flushSave(), false, '常规 workspace flush 保留只读失败语义')
  assert.equal(await p.flushForClose(), false, '设备状态真实写失败时仍阻止收尾')
  assert.equal(await p.flushForClose(), true, '只读收尾保留库字节并可重试设备队列')
  assert.equal(calls.length, 0, '只读库内容不得提交')
  assert.equal(deviceWrites, 2, '独立设备状态落盘失败后允许重试')
})

test('可写库收尾仍拒绝 workspace 提交失败', async () => {
  const { p, calls } = harness(async () => ({ ok: false, error: new Error('workspace disk') }))
  p.addOps([op('a')])

  assert.equal(await p.flushForClose(), false, '可写库落盘失败必须阻止收尾')
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0]!.ops, [op('a')], '失败批次仍在原队列')
  p.clearPendingOps()
})

test('刷新遇库提交失败时留下待写批次，再次刷新补存成功才重载', async (t) => {
  let fail = true
  const { p, calls, requestReload, reloads } = harness(async () =>
    fail ? { ok: false, error: new Error('disk') } : { ok: true },
  )
  t.after(p.clearPendingOps)
  p.addOps([op('a')])
  assert.equal(requestReload(), true)
  await flush()
  assert.equal(reloads(), 0)
  assert.equal(p.hasPendingSave(), true)
  fail = false
  assert.equal(requestReload(), true)
  await flush()
  assert.equal(reloads(), 1)
  assert.deepEqual(calls.map((c) => c.ops), [[op('a')], [op('a')]])
  assert.equal(requestReload(), false)
})

test('切语言后设备写失败不重载，重复刷新只等待一次；只读库仍可重试设备保存', async () => {
  let release!: (r: CommitResult) => void
  let writes = 0
  const { p, calls, requestReload, reloads } = harness(async () => ({ ok: true }), {
    readOnly: true,
    loadedFromDisk: false,
    saveDevice: () => {
      writes++
      if (writes === 1) return new Promise((resolve) => { release = resolve })
      return Promise.resolve({ ok: true })
    },
  })
  void p.saveDeviceNow()
  assert.equal(requestReload(), true)
  assert.equal(requestReload(), true)
  await flush()
  assert.equal(reloads(), 0)
  release({ ok: false, error: new Error('device') })
  await flush()
  assert.equal(reloads(), 0)
  assert.equal(writes, 1)
  assert.equal(requestReload(), true)
  await flush()
  assert.equal(reloads(), 1)
  assert.equal(writes, 2)
  assert.equal(calls.length, 0)
  assert.equal(requestReload(), false)
})

test('内核库只拦真实待写，刷新等待设备保存期间新增的事务仍须等回执', async () => {
  let saved!: (r: CommitResult) => void
  let committed!: () => void
  const kernel = {
    request: async () => ({ shape: kernelShape() }),
    tx: () => new Promise<void>((resolve) => { committed = resolve }).then(() => ({ extraOps: [] })),
    flush: async () => {},
  }
  const { p, requestReload, reloads } = harness(async () => ({ ok: true }), {
    kernel,
    loadedFromDisk: false,
    saveDevice: () => new Promise((resolve) => { saved = resolve }),
  })
  assert.equal(requestReload(), false, '内核库不消费本地 genesis 标志')
  void p.saveDeviceNow()
  assert.equal(requestReload(), true)
  await flush()
  p.addOps([op('late')])
  saved({ ok: true })
  await flush()
  assert.equal(reloads(), 1)
  assert.equal(requestReload(), true, '重发的刷新也应拦住新一笔事务')
  committed()
  await flush()
  assert.equal(reloads(), 2)
  assert.equal(requestReload(), false)
})

test('设备直写在途时第二次直写仍进入设备存储队列', async () => {
  let releaseFirst!: (result: CommitResult) => void
  let attempts = 0
  const { p } = harness(async () => ({ ok: true }), {
    saveDevice: () => {
      attempts += 1
      if (attempts === 1) return new Promise((resolve) => { releaseFirst = resolve })
      return Promise.resolve({ ok: true })
    },
  })

  const first = p.saveDeviceNow()
  const second = p.saveDeviceNow()
  assert.equal(attempts, 2, '直写调用必须各自进入 deviceStore 的串行队列')
  releaseFirst({ ok: true })
  assert.equal(await first, true)
  assert.equal(await second, true)
})

test('直写已在途时 flush 等待失败并保留重试计时器', async () => {
  let rejectFirst!: (result: CommitResult) => void
  let attempts = 0
  const { p } = harness(async () => ({ ok: true }), {
    saveDevice: () => {
      attempts += 1
      if (attempts === 1) return new Promise((resolve) => { rejectFirst = resolve })
      return Promise.resolve({ ok: true })
    },
  })

  const direct = p.saveDeviceNow()
  const flushed = p.flushDeviceSave()
  rejectFirst({ ok: false, error: new Error('device disk') })
  assert.equal(await direct, false)
  assert.equal(await flushed, false, 'flush 不得吞掉它正在等待的失败并立即重试')
  assert.equal(attempts, 1, '失败之后应保留退避重试，不在同次 flush 里重复写')
  assert.equal(p.hasPendingSave(), true, '重试计时器仍应算待保存')
  assert.equal(await p.flushDeviceSave(), true, '显式的后续 flush 可以取消退避并重试')
  assert.equal(attempts, 2)
})

test('设备保存期间的新编辑由单次后续写覆盖；并发 flush 共用在途写', async () => {
  let release!: (result: CommitResult) => void
  let attempts = 0
  const { p } = harness(async () => ({ ok: true }), {
    saveDevice: () => {
      attempts += 1
      if (attempts === 1) return new Promise((resolve) => { release = resolve })
      return Promise.resolve({ ok: true })
    },
  })

  p.scheduleDeviceSave()
  const firstFlush = p.flushDeviceSave()
  await Promise.resolve()
  assert.equal(attempts, 1, '第一笔已经在途')

  p.scheduleDeviceSave()
  const secondFlush = p.flushDeviceSave()
  release({ ok: true })
  assert.equal(await firstFlush, true)
  assert.equal(await secondFlush, true)
  assert.equal(attempts, 2, '新代数只补一笔，第二个 flush 不得重复落盘')
  assert.equal(p.hasPendingSave(), false)
})

test('旧设备写超过防抖窗口时，新编辑的计时触发后仍会补写', async () => {
  let release!: (result: CommitResult) => void
  let markSecond!: () => void
  let requests = 0
  let writes = 0
  let tail = Promise.resolve()
  const secondStarted = new Promise<void>((resolve) => { markSecond = resolve })
  const { p } = harness(async () => ({ ok: true }), {
    saveDevice: () => {
      requests += 1
      const write = tail.then(() => {
        writes += 1
        if (writes === 1) return new Promise<CommitResult>((resolve) => { release = resolve })
        markSecond()
        return { ok: true as const }
      })
      tail = write.then(() => undefined, () => undefined)
      return write
    },
  })

  p.scheduleDeviceSave()
  const oldWrite = p.flushDeviceSave()
  await Promise.resolve()
  assert.equal(writes, 1, '旧写已经开始')

  p.scheduleDeviceSave()
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.equal(requests, 2, '防抖 timer 把新写交给存储串行队列')
  assert.equal(writes, 1, '新写等待旧写落定，不得与之并发')
  release({ ok: true })
  await secondStarted
  assert.equal(await oldWrite, true)
  assert.equal(writes, 2, '旧写成功后必须再写期间的新编辑')
  assert.equal(p.hasPendingSave(), false)
})

test('在途期间的 saveNow 只记一次跟随批次：不许两批并发', async () => {
  let release: (() => void) | null = null
  const gate = new Promise<void>((r) => {
    release = r
  })
  let n = 0
  const { p, calls } = harness(async () => {
    n++
    if (n === 1) await gate
    return { ok: true }
  })
  p.addOps([op('a')])
  p.saveNow()
  await flush()
  assert.equal(calls.length, 1)

  p.addOps([op('b')])
  p.saveNow()
  p.saveNow()
  await flush()
  assert.equal(calls.length, 1, '在途时不许再发一批')

  release!()
  await flush()
  await flush()
  assert.equal(calls.length, 2, '在途落完后只跟随一批')
  assert.deepEqual(calls[1]!.ops, [op('b')], '跟随批只含在途期间新产生的 op')
  p.clearPendingOps()
})

for (const oldFailed of [false, true]) {
  test(`换库后的在途旧批次（${oldFailed ? '失败' : '成功'}）：不推进新库状态、不回填新库队列`, async () => {
    let release: (() => void) | null = null
    const gate = new Promise<void>((r) => {
      release = r
    })
    let n = 0
    const { p, calls } = harness(async () => {
      n++
      if (n === 1) {
        await gate
        return oldFailed ? { ok: false, error: new Error('old') } : { ok: true }
      }
      return { ok: true }
    })

    p.addOps([op('old')])
    p.saveNow()
    await flush()
    assert.equal(calls.length, 1)

    // 换库：清队列 + 代数加一；新库的保存被排到在途之后
    p.clearPendingOps()
    p.addOps([op('new')])
    p.saveNow()
    await flush()
    assert.equal(calls.length, 1, '旧批在途时新库也排队')

    release!()
    await flush()
    await flush()
    assert.equal(calls.length, 2, '旧批落完后应发新库那一批')
    assert.deepEqual(calls[1]!.ops, [op('new')], '旧批不许回填／混进新库')
    p.clearPendingOps()
  })
}

test('存失败的提示在存成之后自己收起；再失败会再提示，不是一次会话只说一次', async () => {
  let fail = true
  const { p, notice } = harness(async () => (fail ? { ok: false, error: new Error('disk') } : { ok: true }))
  p.addOps([op('a')])
  p.saveNow()
  await flush()
  assert.match(notice.text ?? '', /disk/)
  fail = false
  p.saveNow()
  await flush()
  assert.equal(notice.text, null, '已经存进去了，提示不该还挂着')
  fail = true
  p.addOps([op('b')])
  p.saveNow()
  await flush()
  assert.match(notice.text ?? '', /disk/, '第二次失败也要说')
  p.clearPendingOps()
})

test('提示能关掉；关掉后重试又失败不马上弹回来', async () => {
  const { p, notice } = harness(async () => ({ ok: false, error: new Error('disk') }))
  p.addOps([op('a')])
  p.saveNow()
  await flush()
  notice.close!()
  assert.equal(notice.text, null)
  p.saveNow()
  await flush()
  assert.equal(notice.text, null)
  p.clearPendingOps()
})

test('内核拒收：提示留到被关掉，之后别的内容存成不会替它收起', async () => {
  let refuse = true
  const kernel = {
    request: async () => ({ shape: kernelShape() }),
    tx: async () => { if (refuse) throw new Error('op batch rejected'); return { extraOps: [] } },
    flush: async () => {},
  }
  const { p, notice } = harness(async () => ({ ok: true }), { kernel })
  p.addOps([op('a')])
  await p.flushSave()
  assert.match(notice.text ?? '', /rejected/)
  refuse = false
  p.addOps([op('b')])
  await p.flushSave()
  assert.match(notice.text ?? '', /rejected/, '那一笔并没有补存，不能悄悄收起')
  notice.close!()
  assert.equal(notice.text, null)
  refuse = true
  p.addOps([op('c')])
  await p.flushSave()
  assert.match(notice.text ?? '', /rejected/, '关掉之后再被拒收要重新提示')
})

test('界面与内核认得的数据不一样：开机就说清楚', async () => {
  const mine = kernelShape()
  assert.equal(sameKernelShape({ shape: mine }), true)
  assert.equal(sameKernelShape({ protocol: 1 }), false, '老内核不报这一格')
  assert.equal(sameKernelShape({ shape: { ...mine, props: mine.props.filter((x) => x !== '_remote') } }), false)
  const { notice } = harness(async () => ({ ok: true }), { kernel: { request: async () => ({ protocol: 1 }) } })
  await flush()
  assert.notEqual(notice.text, null)
  notice.close!()
  assert.equal(notice.text, null)
})
