/**
 * 门禁编排 —— `pnpm gate`（全量）／`pnpm gate:web`（不含 Electron）／`pnpm gate:fast`（只跑碰得到的）。
 *
 * **为什么不是 package.json 里那条 `&&` 链**：那条链把彼此独立的检查全串着跑，
 *   而门禁的墙钟时间几乎全花在「真 Chrome／真 Electron 各起一次、每条用例冷启一个文档」上
 *   —— 串行等于多核里只用一个核。这里快的原因是**并发**，不是少跑：断言口径一条没改。
 *
 * 只按**产物依赖**分三段，段内互相独立：
 *   ① lint · typecheck · arch:check · check:visual · test:core   静态／纯内存，零依赖，也最便宜 ⇒ 先跑，红了就别构建
 *   ② build:test · build:electron          ③ 的输入
 *   ③ check:electron（真 Electron；浏览器冒烟暂不维护，不再默认跑）
 *
 * 每一步都是 **package.json 里已有的那条命令** —— 编排只决定「跑哪些、怎么并发」，
 *   不自己拼命令行（另拼一份就等于有第二个真相，改了一边忘了另一边）。
 *
 * `--fast` 的口径见 `fastPlan()`：按 git 改动判「这次碰得到哪几支」，跳过碰不到的，
 *   并**逐条列出跳过了什么**。它**不是**收工门禁 —— 收工／提交／CI 跑全量。
 */
import { spawn, execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir, availableParallelism, loadavg } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const CPUS = availableParallelism()

const argv = process.argv.slice(2)
const FAST = argv.includes('--fast')
const NO_ELECTRON = argv.includes('--no-electron')
// 浏览器冒烟（checks/smoke.mjs、checks/dock-smoke.mjs）暂不维护：默认门禁不跑，脚本保留可手动点射。
const VERBOSE = process.env.QUA_GATE_VERBOSE === '1'
/** 只打「这次会跑哪些」不真跑：分类表是手工映射，得能一眼核它 */
const PLAN_ONLY = argv.includes('--plan')
/**
 * 冒烟切片数。
 *
 * 按**核数**定（8 核 ⇒ 4 片），不按当时的负载让路：做过的两组对照里，
 *   串行整组与分片整组**红的是同一批用例**——并发没有制造过失败。
 *   机器忙时分片依然比串行快 1.5–2.5 倍（同一条红在负载下本来就会红，那不是并发的锅）。
 *   `--shards=N` 覆盖。
 */
function shardBudget() {
  return Math.max(1, Math.min(4, Math.floor(CPUS / 2)))
}

const shardArg = argv.find((a) => a.startsWith('--shards='))
/** 显式路径（`pnpm gate:fast -- src/core/x.ts`）：明知改了什么时省一次 git 调用 */
const givenPaths = argv.filter((a) => !a.startsWith('--') && a !== '--')
const SHARDS = shardArg ? Math.max(1, Number(shardArg.slice('--shards='.length)) || 1) : shardBudget()

/* ------------------------------------------------------------------ 输出小工具 */

const C = {
  dim: (s) => `\u001b[2m${s}\u001b[0m`,
  green: (s) => `\u001b[32m${s}\u001b[0m`,
  red: (s) => `\u001b[31m${s}\u001b[0m`,
  yellow: (s) => `\u001b[33m${s}\u001b[0m`,
  bold: (s) => `\u001b[1m${s}\u001b[0m`,
}
/** 中日韩字符占两列；标签里有中文，直接 `padEnd` 会错位 */
const width = (s) => [...s].reduce((w, c) => w + (/[\u1100-\uFFFD]/.test(c) ? 2 : 1), 0)
const pad = (s, n) => s + ' '.repeat(Math.max(1, n - width(s)))
const secs = (ms) => `${(ms / 1000).toFixed(1)}s`

/** 从各步输出里抠出那条**可粘贴的结论**（门禁的验收口径就是这一行） */
function evidenceOf(label, out) {
  if (label === 'arch:check') {
    const m = /硬断言 (\d+)\/(\d+) 过/.exec(out)
    if (m) return `硬断言 ${m[1]}/${m[2]}`
  }
  if (label === 'test:core') {
    // node 的 spec reporter 打的是 `ℹ pass 270`（旧版是 `# pass`），两种都认
    const p = /^[ℹ#]\s*pass (\d+)/m.exec(out)
    if (p) return `${p[1]}/${Number(p[1]) + Number(/^[ℹ#]\s*fail (\d+)/m.exec(out)?.[1] ?? 0)}`
  }
  const m = /(\d+)\/(\d+) 通过/.exec(out)
  return m ? `${m[1]}/${m[2]}` : ''
}

/* ------------------------------------------------------------------ 跑一个子进程 */

function runScript(script, env, params = []) {
  return new Promise((resolve) => {
    const t0 = Date.now()
    // Windows 的 pnpm.cmd 不能直接 spawn。用同一个 Node 运行包脚本，避免经 shell 拼接测试路径。
    const native = process.platform === 'win32'
    const command = native ? process.execPath : 'pnpm'
    const args = native ? ['--run', script, '--', ...params] : ['-s', 'run', script, ...params]
    const child = spawn(command, args, {
      cwd: ROOT,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    let settled = false
    const done = (code) => {
      if (settled) return
      settled = true
      resolve({ code, ms: Date.now() - t0, out })
    }
    child.stdout.on('data', (d) => (out += d))
    child.stderr.on('data', (d) => (out += d))
    child.on('error', (e) => {
      out += `\n${e.message}`
      done(127)
    })
    child.on('close', (code) => done(code ?? 1))
  })
}

/**
 * 一步 = 一条 package.json 脚本。给浏览器那几步加 `QUA_NO_DEV=1`：
 *   门禁验的是**构建产物**，不该跟 5180 上可能属于**另一棵树**的 dev server 通话。
 */
const step = (label, script, env = {}) => ({
  label,
  run: () => runScript(script, env),
})

const BROWSER = { QUA_NO_DEV: '1' }
/**
 * 失败名单：冒烟红的用例名落盘在这里，重跑那轮只跑名单（`QUA_SMOKE_ONLY_FAILED=1`）。
 * 批次全绿时删掉 —— 名单跨轮残留会让下一轮 only-failed 重跑僵尸用例。
 */
const FAILURES_FILE = join(ROOT, 'checks/.smoke-failures.json')
const STEPS = {
  // lint 只扫 tsc 不看的三个目录（tests/checks/scripts）：那三处才是它独占的地盘
  lint: step('lint', 'lint'),
  typecheck: step('typecheck', 'typecheck'),
  'arch:check': step('arch:check', 'arch:check'),
  'check:visual': step('check:visual', 'check:visual'),
  'test:core': step('test:core', 'test:core'),
  'build:test': step('build:test', 'build:test'),
  'build:electron': step('build:electron', 'build:electron'),
  'check:dock': step('check:dock', 'check:dock', BROWSER),
  'check:electron': step('check:electron', 'check:electron'),
  smoke: { label: `冒烟（${SHARDS} 片）`, run: () => runSmoke() },
}

/* ------------------------------------------------------------------ 冒烟（切片并发） */

/**
 * 起 N 个进程切片跑同一份用例集，各自把结果写成 JSON，这里合并成**一份**报告。
 *
 * ⚠️ 合并端必须验「切片有没有漏东西」：每条用例只归一片，漏掉的那条**不报错**、
 *    只是不见了 —— 静默少测是分片唯一能悄悄失效的地方。两条判据：
 *    ① 每片报告的 `total` 必须一致（各片看到的是同一份用例集）；
 *    ② 合并后的条数必须**等于** `total`。
 */
async function runSmoke() {
  const dir = await mkdtemp(join(tmpdir(), 'qua-gate-'))
  const t0 = Date.now()
  const rs = await Promise.all(
    Array.from({ length: SHARDS }, async (_, i) => {
      const r = await runScript('check:smoke', {
        ...BROWSER,
        QUA_SMOKE_SHARD: `${i}/${SHARDS}`,
        QUA_SMOKE_REPORT: join(dir, `s${i}.json`),
      })
      console.log(`    ${r.code === 0 ? C.green('✓') : C.red('✗')} 冒烟${SHARDS > 1 ? ` ${i + 1}/${SHARDS}` : ''} ${secs(r.ms)}`)
      return r
    }),
  )

  let total = null
  const cases = []
  const problems = []
  /** 分片退出码留到最后判：它只解释「这一片首跑有用例红」，重跑转绿之后这条理由就不成立了 */
  const shardExits = new Map()
  /** 每片看到的用例名：判「这一片的 1 还剩没有理由」时要知道它自己红了哪几条 */
  const shardNames = new Map()
  for (const [i, r] of rs.entries()) {
    if (r.code !== 0) shardExits.set(i, r.code)
    let rep = null
    try {
      rep = JSON.parse(await readFile(join(dir, `s${i}.json`), 'utf8'))
    } catch {
      problems.push(`冒烟 ${i + 1}/${SHARDS} 没留下报告（进程异常退出？）`)
      continue
    }
    if (total === null) total = rep.total
    else if (rep.total !== total) problems.push(`冒烟 ${i + 1}/${SHARDS} 看到的用例数 ${rep.total} ≠ ${total}`)
    shardNames.set(i, (rep.cases ?? []).map((c) => c.name))
    cases.push(...rep.cases)
  }
  if (total !== null && cases.length !== total) {
    problems.push(`切片漏了用例：合并后 ${cases.length} 条，应有 ${total} 条`)
  }
  cases.sort((a, b) => a.idx - b.idx)
  await rm(dir, { recursive: true, force: true })

  /**
   * **分片均衡度（只测量，不改分配）**：切片按声明序号取模 ⇒ 等条数不等于等时长，
   *   而门禁的墙钟由最慢那一片决定。这里把账摆出来：每片的条数与用例耗时合计、
   *   最长／均值。要不要按耗时装箱，由这份数据决定——凭「应该不均」去改分配
   *   是拿稳定性换猜测。
   *   按 `idx % SHARDS` 归片与切片的判据同源；耗时由 `check()` 自己记。
   */
  const perShard = Array.from({ length: SHARDS }, () => ({ count: 0, ms: 0 }))
  for (const c of cases) {
    const s = perShard[c.idx % SHARDS]
    s.count += 1
    s.ms += c.ms ?? 0
  }
  const meanMs = perShard.reduce((a, s) => a + s.ms, 0) / Math.max(1, perShard.length)
  const worstMs = Math.max(...perShard.map((s) => s.ms), 0)
  if (cases.length) {
    console.log(
      `    用例耗时：${perShard.map((s, i) => `${i + 1}=${secs(s.ms)}（${s.count} 条）`).join(' · ')}` +
        (meanMs > 0 ? ` · 最长/均值 ${(worstMs / meanMs).toFixed(2)}` : ''),
    )
  }

  let failures = cases.filter((c) => !c.ok && !c.known)
  const knownFailures = cases.filter((c) => !c.ok && c.known)

  /**
   * 偶发红的机械化：「挂了先原样重跑一次，第二次还挂才当回归」。
   * 护栏：只重跑**一次**、只跑**失败名单**里的用例（名单落盘 ⇒ only-failed 模式），
   * 绝不扩成整片；重跑红仍是红，没有第二次机会；重跑那轮自身没留下可信报告也按原失败判红
   * —— 换来的回报写在 `flaky` 里，报告单列，绝不混进「全过」里装看不见。
   */
  const flaky = []
  // ⚠️ 触发条件只看「有用例红」：分片退出码 1 本来就会进 `problems`（任何一条用例红都这样），
  // 把 problems 排除在外会让重跑在分片模式下永远不触发（真踩过）。infra 问题（没报告等）
  // 不该触发重跑 —— 那时 failures 多半也是空的。
  if (failures.length > 0) {
    await writeFile(FAILURES_FILE, JSON.stringify({ savedAt: new Date().toISOString(), names: failures.map((c) => c.name) }, null, 2))
    console.log(`    ↻ 失败 ${failures.length} 条 → 按名单只重跑这一轮（checks/.smoke-failures.json）`)
    const dir2 = await mkdtemp(join(tmpdir(), 'qua-gate-retry-'))
    const r2 = await runScript('check:smoke', {
      ...BROWSER,
      QUA_SMOKE_ONLY_FAILED: '1',
      QUA_SMOKE_REPORT: join(dir2, 'retry.json'),
    })
    let retry = null
    try {
      retry = JSON.parse(await readFile(join(dir2, 'retry.json'), 'utf8'))
    } catch {}
    await rm(dir2, { recursive: true, force: true })
    if (!retry) {
      // 可信判据是「有没有报告」：退出码 1 本来就是「重跑了、还是红」的正常出口
      // （真踩过：把 code!==0 也当「没报告」，重跑仍红时打出误导性的 infra 告警）
      problems.push(`失败重跑那轮没留下可信报告（退出码 ${r2.code}）——按原失败判红`)
    } else {
      const stillRed = []
      for (const f of failures) {
        const again = retry.cases.find((c) => c.name === f.name)
        if (again?.ok) flaky.push(f)
        else stillRed.push(again && !again.ok ? { ...f, msg: again.msg } : f)
      }
      failures = stillRed
      if (failures.length === 0) await rm(FAILURES_FILE, { force: true })
      if (flaky.length) {
        console.log(
          `    ${C.yellow('FLAKY')} 重跑转绿 ${flaky.length} 条（只重跑一次）：${flaky.map((c) => c.name.split(' ')[0]).join(' · ')}`,
        )
      }
    }
  } else if (failures.length === 0 && problems.length === 0) {
    // 批次全绿 ⇒ 名单过期，删掉，防下一轮 only-failed 重跑僵尸用例
    await rm(FAILURES_FILE, { force: true })
  }

  /**
   * **分片退出码按最终结果判**：一片进程以 1 退出，理由只有一个——它自己有用例首跑红。
   * 那几条若在重跑里转绿（FLAKY），这个 1 就是**历史事实**，不能拿它否掉重跑的结果：
   * 否则「挂了先原样重跑一次」这条机制永远换不来绿，FLAKY 也就等于红（实测：迁移断言
   * 那条转绿之后批次仍判红）。仍算问题的只剩两种：这一片**还有**红用例（真回归），
   * 或它没留下可信报告（上面已单独记）。
   */
  const redNames = new Set(failures.map((c) => c.name))
  for (const [i, code] of shardExits) {
    const names = shardNames.get(i)
    if (!names) continue
    if (names.some((n) => redNames.has(n))) problems.push(`冒烟 ${i + 1}/${SHARDS} 退出码 ${code}`)
  }

  return {
    code: problems.length || failures.length ? 1 : 0,
    ms: Date.now() - t0,
    out: rs.map((r, i) => `--- 冒烟 ${i + 1}/${SHARDS} ---\n${r.out}`).join('\n'),
    problems,
    failures,
    knownFailures,
    flaky,
    evidence: `${cases.length - failures.length - knownFailures.length}/${cases.length}${
      knownFailures.length ? `（${knownFailures.length} 条已知失败）` : ''
    }${flaky.length ? `（${flaky.length} 条重跑转绿）` : ''}`,
  }
}

/* ------------------------------------------------------------------ 跑一组（组内并发） */

/**
 * 组内并发，谁先完成先打状态行（有进度感）；红了的那步把**完整输出**打出来
 *   —— 证据原文，别让人去猜。
 */
async function runGroup(title, items, env = {}) {
  console.log(`\n${C.bold(title)}`)
  for (const it of items) console.log(`  ${C.dim(`▶ ${it.label}`)}`)
  const red = []
  /** 已知失败：即使这一步整体算过，也要逐条打出来 */
  const knownRows = []
  /** 重跑一次才转绿的（并发偶发）：不判红，但必须看得见，绝不混进「全过」 */
  const flakyRows = []
  await Promise.all(
    items.map(async (it) => {
      const r = await it.run(env)
      const ok = r.code === 0
      const ev = r.evidence ?? (ok ? evidenceOf(it.label, r.out) : '')
      if (!ok) red.push({ it, r })
      for (const c of r.knownFailures ?? []) knownRows.push({ it, c })
      for (const c of r.flaky ?? []) flakyRows.push({ it, c })
      console.log(`  ${ok ? C.green('✓') : C.red('✗')} ${pad(it.label, 18)} ${secs(r.ms).padStart(6)}${ev ? `   ${C.dim(`（${ev}）`)}` : ''}`)
      if (ok && VERBOSE) console.log(r.out.replace(/^/gm, '      '))
    }),
  )
  for (const { it, r } of red) {
    console.log(`\n${C.red(`✗ ${it.label} 输出`)}\n${r.out.replace(/^/gm, '      ')}`)
    for (const p of r.problems ?? []) console.log(`      ${C.red(p)}`)
    for (const c of r.failures ?? []) {
      console.log(`      ${C.red('FAIL')}  ${c.name}\n            ${String(c.msg).replace(/\n/g, '\n            ')}`)
    }
    if (r.failures?.length) {
      console.log(`      ${C.dim('单跑排查（只跑失败名单）：QUA_SMOKE_ONLY_FAILED=1 pnpm check:smoke')}`)
    }
  }
  // 已知失败：不判红，但**必须**看得见（否则「放行」会退化成「不知道」）
  for (const { c } of knownRows) {
    console.log(`\n      ${C.yellow('KNOWN')}  ${c.name}\n            ${C.yellow(`已知失败（不判红）：${c.known}`)}`)
  }
  for (const { c } of flakyRows) {
    console.log(`\n      ${C.yellow('FLAKY')}  ${c.name}\n            ${C.yellow('重跑一次转绿（并发时序抖动，不当回归修）')}`)
  }
  return red.length === 0
}

/* ------------------------------------------------------------------ 范围选择（--fast） */

/**
 * 「这次改动碰得到哪几支」。
 *
 * 判据只有两条：① 路径落在哪个目录 ⇒ 哪一支；② **认不出来的一律按「全量」**。
 * ⚠️ 这是一份**手工映射**：它一旦错，就会跳掉本该跑的用例，而跳掉的用例不会报错。
 *    所以它只服务 `--fast`，且 `--fast` 的输出里必须写明「跳过了什么、收工请跑 pnpm gate」。
 */
const AREA = {
  core: '核心与单测',
  web: '浏览器可见（view／ui／app／main／样式）',
  electron: 'Electron 壳',
  meta: '门禁与构建自身',
  docs: '文档',
}

/** 全量的组成 —— 也是 `--fast` 算「跳过了什么」的参照 */
const FULL = {
  base: ['lint', 'typecheck', 'arch:check', 'check:visual', 'test:core'],
  build: ['build:test', 'build:electron'],
  after: ['check:electron'],
}
const NAME = { smoke: '浏览器冒烟' }

function fastPlan(paths) {
  const hit = new Set()
  const unknown = []
  /** 只改了 `tests/*.test.ts` ⇒ 可以只跑这几个文件，不必跑全部 713 条 */
  const testFiles = []
  let coreSrc = false
  for (const p of paths) {
    if (/^(docs\/|\.github\/)/.test(p) || /\.md$/.test(p) || /^(LICENSE|\.gitattributes|\.gitignore)$/.test(p)) hit.add('docs')
    else if (p.startsWith('electron/')) hit.add('electron')
    else if (p.startsWith('tests/')) {
      hit.add('core')
      if (/\.test\.ts$/.test(p)) testFiles.push(p)
    } else if (p.startsWith('src/core/')) {
      hit.add('core')
      coreSrc = true
    } else if (p.startsWith('src/') || p === 'index.html') hit.add('web')
    // 一个测试文件只影响它自己那一支：改一条冒烟用例不该付全套门禁的价。
    // `scripts/harness.mjs` 被冒烟与布局共用（Electron 那套自己起壳，不用它）。
    else if (p === 'checks/smoke.mjs' || p === 'checks/dock-smoke.mjs' || p === 'scripts/harness.mjs') hit.add('web')
    else if (p === 'checks/electron-smoke.mjs') hit.add('electron')
    else if (p.startsWith('checks/') || p.startsWith('scripts/')) hit.add('meta')
    else if (/^(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|vite\.config\.ts|tsconfig[\w.]*\.json|\.node-version|\.npmrc)$/.test(p)) hit.add('meta')
    else unknown.push(p)
  }
  // 认不出来 / 改的是门禁与构建自身 ⇒ 这套映射没有发言权，全量
  const full = unknown.length > 0 || hit.has('meta')
  const why = unknown.length ? `认不出的路径：${unknown.join('、')}` : hit.has('meta') ? '改动落在门禁／构建自身' : ''
  const areas = [...hit].map((a) => AREA[a] ?? a)
  if (full) return assemble({ paths, areas, full, why, testFiles: [], ...FULL })

  const web = hit.has('web')
  const electron = hit.has('electron')
  return assemble({
    paths,
    areas,
    full: false,
    why,
    // 改了 `src/core/` 就不知道哪几个测试文件覆盖它 ⇒ 全跑；只改测试文件才收窄
    testFiles: coreSrc ? [] : testFiles,
    base: hit.has('core') || web || electron ? FULL.base : [],
    // Electron 冒烟读的是 dist/index.html ⇒ 也要 build:test；但它不在 Chrome 里跑，与 view 改动互不相干
    build: [...(web || electron ? ['build:test'] : []), ...(electron ? ['build:electron'] : [])],
    after: [...(electron ? ['check:electron'] : [])],
  })
}

/** 补齐 `skipped`：**跳过什么必须逐条列出来**，不能只报跑了什么 */
function assemble(p) {
  const ran = new Set([...p.base, ...p.build, ...p.after])
  const skipped = [...FULL.base, ...FULL.build, ...FULL.after].filter((k) => !ran.has(k)).map((k) => NAME[k] ?? k)
  return { ...p, skipped }
}

function gitChangedPaths() {
  const git = (args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim()
  const list = [...git(['diff', '--name-only', 'HEAD']).split('\n'), ...git(['ls-files', '--others', '--exclude-standard']).split('\n')]
  return [...new Set(list.filter(Boolean))]
}

/* ------------------------------------------------------------------ 主流程 */

const t0 = Date.now()

let plan
if (FAST) {
  let paths = givenPaths
  if (!paths.length) {
    try {
      paths = gitChangedPaths()
    } catch {
      paths = null
    }
  }
  if (paths === null) {
    plan = assemble({ paths: [], areas: [], full: true, why: '取不到 git 改动（不是 git 仓库？）', testFiles: [], ...FULL })
  } else {
    plan = fastPlan(paths)
  }
  const label = plan.full ? C.yellow('全量（--fast 判不出范围）') : 'fast'
  console.log(`\n${C.bold(`门禁 · ${label}`)}${plan.why ? C.dim(` —— ${plan.why}`) : ''}`)
  console.log(`  改动：${plan.paths.length ? plan.paths.join('  ') : '（无）'}`)
  console.log(`  沾到的面：${plan.areas.length ? plan.areas.join(' ／ ') : '（无）'}`)
  if (plan.testFiles?.length) console.log(`  单测只跑：${plan.testFiles.join('  ')}`)
  if (plan.skipped.length) console.log(`  跳过：${plan.skipped.join(' · ')}`)
  if (!plan.full) console.log(`  ${C.yellow('⚠ fast 不是收工门禁 —— 跳过的那几步都可能被这次改动弄红；收工前跑 pnpm gate')}`)
} else {
  console.log(`\n${C.bold('门禁 · 全量')}${C.dim(`（${CPUS} 核 · load ${loadavg()[0].toFixed(1)} · 浏览器冒烟暂不维护，跳过）`)}`)
}

const baseKeys = plan ? plan.base : ['lint', 'typecheck', 'arch:check', 'check:visual', 'test:core']
let buildKeys = plan ? plan.build : ['build:test', 'build:electron']
let afterKeys = plan ? plan.after : ['check:electron']
// `--no-electron`：`build:electron` 的唯一读者是 `check:electron`，不跑它就不必构建壳
if (NO_ELECTRON) {
  afterKeys = afterKeys.filter((k) => k !== 'check:electron')
  buildKeys = buildKeys.filter((k) => k !== 'build:electron')
}

/**
 * 取一步的命令。
 *
 * 唯一带参数的一步是 `test:core`：`--fast` 判出「只改了测试文件」时只跑那几个文件
 *   （`pnpm test:one <文件…>`），否则跑全部 700 多条。判据在 `fastPlan()`：
 *   动了 `src/core/` 就不知道哪几个测试覆盖它，那种情况一律全跑。
 */
function stepFor(key) {
  if (key === 'test:core' && plan?.testFiles?.length) {
    const files = plan.testFiles
    return {
      label: `test:core（${files.length} 个文件）`,
      run: () => runScript('test:one', {}, files),
    }
  }
  return { ...STEPS[key] }
}

if (PLAN_ONLY) {
  const show = (K) => (K.length ? K.map((k) => stepFor(k).label).join(' · ') : '（跳过）')
  console.log(`  ① 静态与单测：${show(baseKeys)}`)
  console.log(`  ② 构建：${show(buildKeys)}`)
  console.log(`  ③ 真 Electron：${show(afterKeys)}\n`)
  process.exit(0)
}

function finish(failWhy) {
  console.log(`\n${C.red('门禁没过')} —— ${failWhy}\n`)
  process.exit(1)
}

if (baseKeys.length) {
  const ok = await runGroup('① 静态与单测（并发）', baseKeys.map(stepFor))
  if (!ok) finish('① 红了，构建与后续检查都没跑')
}

if (buildKeys.length) {
  const ok = await runGroup('② 构建（并发）', buildKeys.map(stepFor))
  if (!ok) finish('② 红了，没有可信产物，Electron 检查不跑')
}

if (afterKeys.length) {
  const ok = await runGroup('③ 真 Electron（并发）', afterKeys.map(stepFor), BROWSER)
  if (!ok) finish('见上面的 ✗')
}

console.log(`\n${C.green('门禁全绿')} · ${secs(Date.now() - t0)}\n`)
