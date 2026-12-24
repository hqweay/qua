/**
 * 界面与内核各自打包、各自常驻：更新后旧内核还活着，或只重新构建了一边，两头认得的数据就不一样。
 * 不核对的话，表现是某一种内容偏偏存不进去（内核不认识那个键），看不出是版本的事。
 */
import { SYSTEM_PROP_CHECKS } from '../props/system-props.ts'
import { WORKSPACE_VERSION } from '../storage/shape.ts'

export interface KernelShape {
  workspace: number
  props: readonly string[]
}

export function kernelShape(): KernelShape {
  return { workspace: WORKSPACE_VERSION, props: Object.keys(SYSTEM_PROP_CHECKS).sort() }
}

/** `hello` 的答复里没有这一格 ⇒ 对面是还不会报它的旧内核，也算不一致 */
export function sameKernelShape(hello: unknown, mine: KernelShape = kernelShape()): boolean {
  const theirs = (hello as { shape?: Partial<KernelShape> } | null)?.shape
  return theirs?.workspace === mine.workspace && Array.isArray(theirs.props) && theirs.props.join() === mine.props.join()
}
