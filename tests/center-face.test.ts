import { test } from 'node:test'
import assert from 'node:assert/strict'
import { editorFaceActive, type CenterFaceFacts } from '../src/core/views/center-face.ts'

const block = (active: boolean, face: 'outline' | 'reader' | 'folder' = 'outline', blockId = 'b1'): CenterFaceFacts => ({
  active,
  blockId,
  face,
})
const surface = (active: boolean, kind: 'utility' | 'derived', id: string): CenterFaceFacts => ({
  active,
  blockId: null,
  face: null,
  surface: kind === 'utility' ? { kind, face: id } : { kind, card: id },
})

test('编辑区判据：只有激活的块页签大纲面（页/日记/zoom/块编辑）才是编辑区', () => {
  assert.equal(editorFaceActive([block(true), block(false, 'outline', 'b2')]), true, '当前块页签的大纲面是编辑区')
  assert.equal(editorFaceActive([block(true, 'outline', 'journal-day')]), true, '日记/任意块根的大纲面同样是编辑区')
  assert.equal(editorFaceActive([block(true, 'reader')]), false, '阅读面不是编辑区')
  assert.equal(editorFaceActive([block(true, 'folder')]), false, '文件夹页不是编辑区')
  assert.equal(editorFaceActive([block(true, 'outline', '')]), false, '无文档（没有根块）时不显示编辑器抬头')
  assert.equal(editorFaceActive([]), false, '没有页签时不显示')
})

test('编辑区判据：设置/助手/搜索等表面页签与回收站派生面都不是编辑区，后台块页签不能顶替露面', () => {
  for (const [kind, id] of [
    ['utility', 'settings'],
    ['utility', 'assistant'],
    ['utility', 'search'],
    ['derived', 'trash'],
  ] as const) {
    assert.equal(editorFaceActive([surface(true, kind, id)]), false, `${id} 面不是编辑区`)
  }
  assert.equal(
    editorFaceActive([surface(true, 'utility', 'settings'), block(false)]),
    false,
    '后台块页签不能让非编辑面重新露出编辑器抬头',
  )
})

test('编辑区判据：缺 face 的事实不当作大纲面（防止只凭 blockId 误判）', () => {
  assert.equal(editorFaceActive([{ active: true, blockId: 'b1' }]), false, '没有 face 不是大纲面')
  assert.equal(editorFaceActive([{ active: true, blockId: 'b1', surface: { kind: 'utility', face: 'search' }, face: 'outline' }]), false, '带表面身份的不算编辑区')
  assert.equal(editorFaceActive([{ active: true, blank: true, blockId: null, face: null }]), false, '空白页签不是编辑区')
})
