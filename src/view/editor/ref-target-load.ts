import { isUuidv7Hex } from '../../core/model/ids.ts'
import type { BlockStore } from '../../core/model/store.ts'
import type { BlockEditor } from './editor.ts'

export function isUnloadedRefTarget(store: BlockStore, id: string): boolean {
  return store.partial && isUuidv7Hex(id) && !store.isLoaded(id)
}

/** 同一轮装行只发一批。查无结果或读失败的目标留到下次装文档再试，重画不能触发循环。 */
export function refTargetLoader(ed: Pick<BlockEditor, 'store' | 'viewEpoch' | 'renderRefSources'>) {
  const attempted = new Set<string>()
  const pending: string[] = []
  let epoch = -1
  return (id: string): void => {
    const { store, viewEpoch } = ed
    if (!isUnloadedRefTarget(store, id)) return
    if (epoch !== viewEpoch) {
      epoch = viewEpoch
      attempted.clear()
      pending.length = 0
    }
    if (attempted.has(id)) return
    attempted.add(id)
    if (pending.push(id) > 1) return
    queueMicrotask(() => {
      if (ed.viewEpoch !== viewEpoch) return
      const ids = pending.splice(0)
      store.ensureBlockLoaded(ids, () => {
        if (ed.viewEpoch !== viewEpoch) return
        const loaded = ids.filter(key => store.find(key))
        for (const key of loaded) attempted.delete(key)
        if (loaded.length) ed.renderRefSources(loaded)
      })
    })
  }
}
