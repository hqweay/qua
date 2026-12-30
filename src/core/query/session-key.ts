/**
 * 查询会话的共享键与 LRU 规则。
 *
 * 内核宿主与内存后端都按同一份归一化键复用查询会话：条件走 canonical 形，
 * 排序键只保留影响语义的字段，上下文按 `contextKey` 归一；`limit` 不进键——
 * 它由分页器/调用方在结果上收口，不同 limit 共用同一份判定环境。
 */
import { canonicalNode, contextKey, type QueryContext, type QuerySpec } from './query.ts'

export const QUERY_SESSION_CACHE_LIMIT = 8

export function queryBaseSpec(spec: QuerySpec): QuerySpec {
  return spec.limit !== undefined ? { ...spec, limit: undefined } : spec
}

export function querySessionKey(base: QuerySpec, ctx: QueryContext, hostId?: string): string {
  const sort = base.sort?.map((k) => ({
    by: k.by,
    dir: k.dir,
    ...(k.seed !== undefined ? { seed: k.seed } : {}),
  }))
  return JSON.stringify([
    {
      where: canonicalNode(base.where),
      ...(sort !== undefined ? { sort } : {}),
      ...(base.todayFrom !== undefined ? { todayFrom: base.todayFrom } : {}),
    },
    contextKey(ctx),
    hostId ?? null,
  ])
}

/** 命中先提到队尾，超过上限淘汰最久未用的一项。 */
export function touchQueryLru<K, V>(map: Map<K, V>, key: K, value: V, limit = QUERY_SESSION_CACHE_LIMIT): void {
  map.delete(key)
  map.set(key, value)
  while (map.size > limit) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}
