import { HELP_LIBRARY_ID } from '../../core/identity/library.ts'
import { LIBRARY_STATE_KEY } from '../../core/storage/device.ts'
import type { LibraryBridge } from '../../core/storage/ipc-adapter.ts'

export async function emptyLibraryStart(
  id: string,
  bridge: Pick<LibraryBridge, 'syncStatus' | 'getSetting'>,
): Promise<'sync' | 'example' | 'personal' | 'personal-with-layout'> {
  // 加入标记在同步服务的库目录里。无法确认时也不能把本地规则推入远端。
  const sync = await bridge.syncStatus?.().catch(() => null)
  if (!sync || typeof sync !== 'object' || !('joinPending' in sync) || sync.joinPending !== false) return 'sync'
  if (id === HELP_LIBRARY_ID) return 'example'
  const state = await bridge.getSetting(LIBRARY_STATE_KEY).catch(() => null)
  return state && typeof state === 'object' && 'status' in state && state.status === 'empty'
    ? 'personal'
    : 'personal-with-layout'
}
