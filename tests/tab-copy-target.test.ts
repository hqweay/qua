import assert from 'node:assert/strict'
import { test } from 'node:test'
import { STRUCT_HANDLERS } from '../src/app/handlers/block.ts'
import { Registry } from '../src/core/commands/registry.ts'
import type { App } from '../src/core/infra/ports.ts'
import { mkBlock } from '../src/core/model/model.ts'
import { BlockStore } from '../src/core/model/store.ts'

const commands = ['copy-block-ref', 'copy-block', 'copy-block-url', 'copy-block-text', 'cut-blocks']

function fixture(mode: 'blocks' | 'text' | 'caret' | 'empty') {
  const [target, a, b] = [mkBlock('same'), mkBlock('same'), mkBlock('same')] as const
  const selected = [a.id, b.id]
  const mirror = mkBlock([{ t: 'ref', id: 'mirror', to: target.id }])
  const copied: { ids: string[]; refs?: { ids: string[]; move?: boolean } }[] = []
  const registry = new Registry({
    ed: {
      store: new BlockStore([target, a, b, mirror]),
      probe: {},
      bsel: {
        hasBlockSelection: () => mode === 'blocks',
        inBlockSelection: (id: string) => selected.includes(id),
        selectedRootIds: () => selected,
        textCoverageIds: () => mode === 'text' ? selected : [],
      },
      focusBlockId: () => mode === 'empty' ? null : a.id,
      rows: () => [],
      clip: { copySnapshot: () => mode === 'empty' ? null : { blockIds: [a.id] } },
    },
    copyBlocks: (ids: string[], opts?: { refs: { ids: string[]; move?: boolean } }) => copied.push({ ids, ...opts }),
    copyBlockUrl: (ids: string[]) => copied.push({ ids }),
  } as unknown as App, STRUCT_HANDLERS)
  const verify = (cmd: string, args: Record<string, unknown>, ids: string[]) => {
    const name = 'core.editor/' + cmd
    assert.deepEqual(registry.decl(name)?.args?.targetIds, { type: 'array' }, name)
    assert.equal(registry.invoke(name, args, Object.keys(args).length ? 'menu' : 'keymap').handled, true, name)
    const refs = cmd === 'cut-blocks' ? { ids, move: true } : { ids }
    const expected = cmd === 'copy-block-text' || cmd === 'copy-block-url' ? { ids } : { ids, refs }
    assert.deepEqual(copied.splice(0), [expected], name + ' ' + mode)
  }
  return { target, selected, verify, registry, copied, mirror }
}

test('页签、搜索结果和代码岛点名单一对象，即使同文或位于选区内也只复制或剪切该块', () => {
  for (const mode of ['text', 'blocks', 'caret'] as const) {
    const { target, selected, verify } = fixture(mode)
    for (const cmd of commands) {
      for (const id of [target.id, selected[1]!]) verify(cmd, { targetIds: [id] }, [id])
    }
  }
})

test('正文块菜单点中选区仍按整组操作，无参复制或剪切取当前选区或光标', () => {
  for (const mode of ['text', 'blocks', 'caret'] as const) {
    const { selected, verify } = fixture(mode)
    for (const cmd of commands) {
      if (mode !== 'caret') verify(cmd, { blockId: selected[1] }, selected)
      verify(cmd, {}, mode === 'caret' ? [selected[0]!] : selected)
    }
  }
})

test('菜单单块复制优先使用 blockId，镜像引用指向源，剪切取宿主，目标缺失不退光标', () => {
  const { registry, target, verify, copied, mirror } = fixture('caret')
  verify('copy-block', { blockId: target.id }, [target.id])
  const copy = (id: string) => registry.invoke('core.editor/copy-block', { blockId: id }, 'menu')
  assert.equal(copy(mirror.id).handled, true)
  assert.deepEqual(copied.pop(), { ids: [mirror.id], refs: { ids: [target.id] } })
  verify('cut-blocks', { targetIds: [mirror.id] }, [mirror.id])
  const missing = mkBlock().id
  copy(missing)
  assert.deepEqual(copied.pop(), { ids: [missing] })
  const empty = fixture('empty')
  assert.equal(empty.registry.invoke('core.editor/copy-block', {}, 'keymap').handled, false)
  assert.deepEqual(empty.copied, [])
})
