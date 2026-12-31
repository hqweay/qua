import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

test('表格几何变化重算虚拟窗口，窄宿主仍由自身滚动盒承载横向溢出', () => {
  const viewTable = read('src/ui/views/view-table.ts')
  const style = read('src/styles/view-table.css')

  assert.match(viewTable, /new ResizeObserver\(\(\) => this\.windowIfNeeded\(\)\)/, '滚动盒尺寸变化复用虚拟窗口重算入口')
  assert.match(viewTable, /viewportResize\.observe\(this\.scroll\)/, '观察实际滚动盒，涵盖隐藏重显与宿主尺寸变化')
  assert.match(viewTable, /viewportResize\.disconnect\(\)/, '释放 ViewTable 生命周期内的观察器')
  assert.match(style, /\.tv-scroll\s*\{[^}]*overflow:\s*auto;/s, '列宽超出窄侧栏时由表格滚动盒提供横向访问')
  assert.match(viewTable, /this\.rendered\.size === oldLength/, '只有旧行完整挂载时才可保留并追加 DOM')
  assert.match(viewTable, /this\.rows\.every\(\(row, i\) => row\.block\.id === sorted\[i\]\?\.block\.id\)/, '旧行必须与新结果严格同序前缀')
  assert.match(viewTable, /this\.patchAll\(\)[\s\S]*?this\.body\.appendChild\(this\.makeRow\(row\)\)/, '追加时先修补旧行，再只挂新尾行')
  assert.match(viewTable, /sorted\.length < VIRTUAL_FROM/, '跨入虚拟化规模时退回完整重建')
})
