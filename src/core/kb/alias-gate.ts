/**
 * **同步创建入口的「先核定再重放」闸**。
 *
 * 事务与命令面都是同步的，而「这个名字在库里归谁」在部分装载下是**异步**答案
 * （`BlockStore.aliasState` 的 `unchecked`）。闸把两件事分开：
 *
 * - 名字的归属已经确定（`owned`／`absent`，或整库模式）⇒ 返回 `false`，调用方照常往下走；
 * - 还没核定 ⇒ 去问一次库，回来**重放这次动作**，返回 `true`（这次已被接住）。
 *
 * 为什么不能在事务里等：`Tx` 是同步的；把 await 留在入口这一层，判据（不许建第二个
 * 同名身份）就仍然住在 `ensureTagInTx`／`ensurePageInTx` 里，一处都不用改。
 * 「问不到」（库读失败）不重放：留成 `unchecked`，动作这次不做，下次再按还能再问。
 *
 * 每次打开过程中，每个名字只会走这一趟（问到的答案在 store 里成为定论）。
 */
import type { AliasState } from './types.ts'
import { AliasClaimError, AliasUncheckedError, UnloadedAliasError } from './unsupported.ts'

/**
 * 闸只需要两格能力；`BlockStore` 与 `KbClient` 都天然满足（编辑器持前者、命令持后者）。
 */
export interface AliasGateWorld {
  aliasState(name: string): AliasState
  prepareAlias?(names: readonly string[]): Promise<void>
}

export interface AliasClaimWorld {
  aliasState?: (name: string) => AliasState
  aliasClaimState?: (name: string) => AliasState
}

/** Why a persisted address claim cannot be used by an active write. */
export function aliasClaimBlockReason(
  world: AliasClaimWorld,
  name: string,
): 'trash' | 'unloaded' | undefined {
  const claim = world.aliasClaimState?.(name) ?? world.aliasState?.(name)
  if (!claim || claim.kind !== 'owned') return undefined
  const active = world.aliasState?.(name)
  if (active?.kind === 'owned' && active.id === claim.id) return undefined
  return claim.loaded ? 'trash' : 'unloaded'
}

export function refuseAliasClaim(world: AliasClaimWorld, name: string): void {
  const state = world.aliasState?.(name)
  if (state?.kind === 'unchecked') throw new AliasUncheckedError(name)
  const claim = world.aliasClaimState?.(name)
  const reason = aliasClaimBlockReason(world, name)
  if (reason === 'trash' && claim?.kind === 'owned') {
    throw new AliasClaimError(name, `is still claimed by deleted block ${claim.id}`)
  }
  if (reason === 'unloaded' && claim?.kind === 'owned') throw new UnloadedAliasError(name, claim.id)
  if (state?.kind === 'owned' && !state.loaded) throw new UnloadedAliasError(name, state.id)
}

export function deferAliasGate(world: AliasGateWorld, name: string, replay: () => void): boolean {
  if (name.trim() === '') return false
  if (world.aliasState(name).kind !== 'unchecked') return false
  if (!world.prepareAlias) return false
  // 方法调用保留接收者：两边的实现都靠 `this`（store 的事实表）
  void world.prepareAlias([name]).then(() => {
    if (world.aliasState(name).kind === 'unchecked') return
    replay()
  })
  return true
}

/** 带装载口的世界：`BlockStore` 与 `KbClient` 都天然满足（同一台 store 的两张脸） */
export interface AliasLoadWorld extends AliasGateWorld {
  ensureLoaded?(ids: readonly string[], then: () => void): void
  ensureBlockLoaded?(ids: readonly string[], then: () => void): void
}

/**
 * **「先装再重放」的闸**：归属已核定、但块还没进工作集 ⇒ 先把它装进来，回头重放这次动作。
 *
 * 与 `deferAliasGate` 是同一件事的下半截：前者问「名字归谁」，这一闸装「归谁的那块」。
 * 装载后重放走的是同一条入口、见的是同一份已装载语义（补露面、成环检查、打开文档都按
 * 已装载那条路走）——调用方不必为未装载再发明一套 id-only 的偏离路径；只有「写入只认 id、
 * 且已装载路径本来就不碰目标」的动作（如选区转引用）才适合绕过这一闸直接落 id。
 *
 * `light`：只装块本身一行（单块轻装），不读子树首窗。只需要块本身的动作（补露面、改指向、
 * 触发词落点）走它——读一页首窗（≤2000 行）只为给一块补露面，等待全花在用不上的行上；
 * 要打开它、要子树／祖先链的（按名打开、成环检查）不走 light。
 *
 * 装完仍没装进来（装载口缺席／读失败）⇒ 不重放：动作这次不做，别在原地打转。
 * 每次打开过程里每个名字只走这一趟（装进来之后它就是已装载块，闸自动放行）。
 */
export function deferUnloadedAlias(
  world: AliasLoadWorld,
  name: string,
  replay: () => void,
  opts?: { light?: boolean },
): boolean {
  if (name.trim() === '') return false
  const state = world.aliasState(name)
  if (state.kind !== 'owned' || state.loaded) return false
  // light 优先单块轻装；世界没有轻装口时退回全量装载（语义不变，只是慢一截）
  const load = opts?.light && world.ensureBlockLoaded ? world.ensureBlockLoaded : world.ensureLoaded
  if (!load) return false
  // 方法调用保留接收者：两边的实现都靠 `this`（store 的事实表）
  load.call(world, [state.id], () => {
    const now = world.aliasState(name)
    if (now.kind === 'owned' && !now.loaded) return
    replay()
  })
  return true
}
