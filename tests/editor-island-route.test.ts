/**
 * **一次点击只由事件路径上最里层那台编辑器回答**：主编辑器的 `blankArea` 点击在
 * 段边 ＋（`.sec-mount` 本身是编辑岛）之后立即按岛界让路；引用/原子/块标/字段入口/
 * 行尾徽标/上下文 chrome 都属于目标所在的编辑器。否则镜像或嵌套编辑器里的 ⌥+点击
 * 会把 `inspect` 的开关拨两次（抽屉刚开就关）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../src/view/editor/editor-events.ts', import.meta.url), 'utf8')

test('blankArea click 的岛界在段边 ＋ 之后、所有行/引用/字段语义之前', () => {
  const click = src.slice(src.indexOf("on(br.blankArea, 'click'"))
  const insertMark = click.indexOf('const insertMark = path.find')
  const guard = click.indexOf('if (inForeignIsland(e)) return')
  assert.ok(insertMark >= 0 && guard > insertMark, '段边 ＋ 在 `.sec-mount` 岛上，必须先于岛界分派')
  const routes = [
    'const backEl = path.find',
    'const crumbEl = path.find',
    'const noteHostEl = path.find',
    'const grpHeadEl = path.find',
    'const countEl = path.find',
    'routeFieldAffordance(path',
    'const refEl = path.find',
    'const atomEl = path.find',
    'const marker = path.find',
  ]
  for (const route of routes) {
    const at = click.indexOf(route)
    assert.ok(at > guard, `「${route}」必须在岛界之后：岛内同一语义归里层编辑器，外层再跑一次会双投`)
  }
  assert.equal(click.split('if (inForeignIsland(e)) return').length - 1, 1, '岛界只设一道，不靠下游分支各自兜底')
})
