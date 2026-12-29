import { displayNameOf } from '../../src/core/identity/alias.ts'
import { tagIdsOf } from '../../src/core/identity/tags.ts'
import { relationsFrom } from '../../src/core/infra/index-port.ts'
import { hasList, type Block } from '../../src/core/model/model.ts'
import { plainText } from '../../src/core/model/runs.ts'
import { walkForest } from '../../src/core/model/walk.ts'
import { candidates, edgeLabel, evaluate, evaluateUnion, rules, type Hit, type RuleScope } from './model.ts'
import { sample, sampleIndex, tagId } from './sample.ts'

type Group = { name: string; ids: readonly number[] }

const groups: Group[] = [
  { name: '页面里的笔记和标签', ids: [7, 6, 3] },
  { name: '谁提到了这个标签', ids: [2, 1, 4, 5] },
  { name: '这些页面提到了什么', ids: [8, 10, 9] },
  { name: '谁提到了这些页面或标签', ids: [12, 11, 16, 15] },
  { name: '谁提到了页里的笔记', ids: [13, 17, 14] },
]
const { blocks, parentOf } = sampleIndex

const directory = required<HTMLDivElement>('rule-directory')
const inspector = required<HTMLElement>('inspector')
const title = required<HTMLHeadingElement>('rule-title')
const description = required<HTMLParagraphElement>('rule-description')
const pageSelect = required<HTMLSelectElement>('page')
const resultSearch = required<HTMLInputElement>('search')
const directorySearch = required<HTMLInputElement>('filter')
const hitContainer = required<HTMLDivElement>('hits')
const workspace = required<HTMLElement>('results-workspace')
const count = required<HTMLSpanElement>('count')
const pathPanel = required<HTMLDivElement>('path-panel')
const tagChip = required<HTMLSpanElement>('tag-chip')
const pageLabel = required<HTMLLabelElement>('page-label')
const scopeSeparator = required<HTMLSpanElement>('scope-separator')
const aliasNotice = required<HTMLParagraphElement>('alias-notice')
const multiOpen = required<HTMLButtonElement>('multi-open')
const multiAll = required<HTMLButtonElement>('multi-all')
const multiDialog = required<HTMLDialogElement>('multi-dialog')
const multiList = required<HTMLDivElement>('multi-list')
const multiSearch = required<HTMLInputElement>('multi-search')
const multiCount = required<HTMLElement>('multi-count')
const multiSelectAll = required<HTMLButtonElement>('multi-select-all')
const multiDone = required<HTMLButtonElement>('multi-done')
const multiCancel = required<HTMLButtonElement>('multi-cancel')
const drawer = required<HTMLElement>('sample-drawer')
const shade = required<HTMLDivElement>('drawer-shade')
const openButton = required<HTMLButtonElement>('open-sample')
let selectedRule = 7
let multiRuleIds: number[] | null = null
let draftRuleIds = new Set<number>()
let selectedButton: HTMLButtonElement | undefined
let currentHits: Hit[] = []
const ruleButtons = new Map<number, HTMLButtonElement>()
const narrowLayout = window.matchMedia('(max-width: 900px)')
const allRuleIds = rules.map((rule) => rule.id)

const startTag = blocks.get(tagId)
tagChip.textContent = `#${startTag ? nameFor(startTag) : '番剧'}`

function required<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id)
  if (!element) throw new Error(`Missing preview element: ${id}`)
  return element as T
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function selectedRuleData() {
  return rules.find((rule) => rule.id === selectedRule) ?? rules[0]
}

function membersOfScope(scope: RuleScope): Block[] {
  if (scope === 'tag') return []
  return candidates(sampleIndex, tagId, scope).flatMap((candidate) => {
    const block = blocks.get(candidate.id)
    return block ? [block] : []
  })
}

function renderScope(scope: RuleScope): void {
  const hasChoices = scope !== 'tag' && multiRuleIds === null
  pageSelect.hidden = pageLabel.hidden = scopeSeparator.hidden = !hasChoices
  if (!hasChoices) return
  const previous = pageSelect.value
  const members = membersOfScope(scope)
  pageSelect.replaceChildren()
  const all = el('option', undefined, scope === 'aliases' ? '全部页面与标签' : '全部页面')
  all.value = ''
  pageSelect.append(all)
  for (const member of members) {
    const option = document.createElement('option')
    option.value = member.id
    option.textContent = hasList(member, 'tag') ? `#${nameFor(member)}` : nameFor(member)
    pageSelect.append(option)
  }
  pageSelect.value = members.some((member) => member.id === previous) ? previous : ''
}

function renderDirectory(): void {
  const query = directorySearch.value.trim().toLocaleLowerCase()
  directory.replaceChildren()
  ruleButtons.clear()
  for (const group of groups) {
    const section = el('section', 'group')
    section.classList.toggle('active-group', multiRuleIds === null
      ? group.ids.includes(selectedRule)
      : group.ids.some((id) => multiRuleIds!.includes(id)))
    const label = el('div', 'group-label', group.name)
    const list = el('div', 'rule-list')
    section.append(label, list)
    const groupedRules = group.ids.map((id) => rules.find((item) => item.id === id))
      .filter((rule): rule is (typeof rules)[number] => rule !== undefined)
    for (const rule of groupedRules) {
      if (query && !`${rule.id} ${rule.name} ${rule.description}`.toLocaleLowerCase().includes(query)) continue
      const button = el('button', 'rule-button')
      button.type = 'button'
      button.dataset.rule = String(rule.id)
      button.setAttribute('aria-current', String(multiRuleIds === null && selectedRule === rule.id))
      button.setAttribute('aria-pressed', String(multiRuleIds !== null && multiRuleIds.includes(rule.id)))
      ruleButtons.set(rule.id, button)
      button.setAttribute('aria-label', `${String(rule.id).padStart(2, '0')} ${rule.name}`)
      const number = el('span', 'rule-no', String(rule.id).padStart(2, '0'))
      const name = el('span', undefined, rule.name)
      button.append(number, name)
      button.addEventListener('click', () => {
        selectedRule = rule.id
        multiRuleIds = null
        resultSearch.value = ''
        updateRuleSelection()
        runQuery()
        button.focus({ preventScroll: true })
        button.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      })
      list.append(button)
    }
    if (list.childElementCount > 0) directory.append(section)
  }
}

function updateRuleSelection(): void {
  for (const [id, button] of ruleButtons) {
    button.setAttribute('aria-current', String(multiRuleIds === null && id === selectedRule))
    button.setAttribute('aria-pressed', String(multiRuleIds !== null && multiRuleIds.includes(id)))
  }
}

function textFor(block: Block): string {
  return plainText(block.content).trim()
}

function nameFor(block: Block): string {
  return displayNameOf(block).trim() || '未命名内容'
}

function tagsFor(block: Block): string[] {
  return tagIdsOf(block).flatMap((id) => {
    const tag = blocks.get(id)
    return tag ? [`#${nameFor(tag)}`] : []
  })
}

function pageFor(block: Block): Block | undefined {
  let cursor: Block | null | undefined = block
  while (cursor) {
    if (hasList(cursor, 'page')) return cursor
    const parentId = parentOf.get(cursor.id)
    cursor = parentId ? blocks.get(parentId) : undefined
  }
  return undefined
}

function matches(block: Block, query: string): boolean {
  if (!query) return true
  const page = pageFor(block)
  return [nameFor(block), textFor(block), ...(page ? [nameFor(page)] : []), ...tagsFor(block)]
    .join(' ').toLocaleLowerCase().includes(query)
}

function iconFor(block: Block): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('width', '16')
  svg.setAttribute('height', '16')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.7')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  const d = hasList(block, 'tag') ? 'M10 3 6 21M18 3l-4 18M4 9h17M3 15h17'
    : hasList(block, 'page') ? 'M5 4.5h9l5 5v10H5zM14 4.5v5h5'
      : 'M12 3.5 20 8v8l-8 4.5L4 16V8zM4.5 8.2l7.5 4.3 7.5-4.3M12 12.5v8'
  path.setAttribute('d', d)
  svg.append(path)
  return svg
}

function runQuery(): void {
  if (multiRuleIds !== null) {
    title.textContent = multiRuleIds.length === allRuleIds.length ? '全部范围' : `多选范围（${multiRuleIds.length} 项）`
    description.textContent = '符合任一范围的内容都会出现，同一条只列一次。'
    renderScope('tag')
    aliasNotice.replaceChildren(el('strong', undefined, '查找范围'), document.createTextNode('　从 #番剧 的页面、标签或页内笔记找内容，重复结果只列一次。'))
    aliasNotice.hidden = false
    currentHits = evaluateUnion(sampleIndex, tagId, multiRuleIds)
    selectedButton = undefined
    hitContainer.scrollTop = 0
    renderResults()
    return
  }
  const rule = selectedRuleData()
  title.textContent = rule.name
  description.textContent = rule.description
  renderScope(rule.scope)
  aliasNotice.replaceChildren(el('strong', undefined, '查找范围'), document.createTextNode('　按页面或标签身份筛选。普通笔记即使有名字，仍按笔记处理。'))
  aliasNotice.hidden = rule.scope !== 'aliases' && ![4, 8, 10].includes(rule.id)
  currentHits = evaluate(sampleIndex, tagId, rule.id, pageSelect.value || undefined)
  selectedButton = undefined
  hitContainer.scrollTop = 0
  renderResults()
}

function renderResults(): void {
  inspector.hidden = narrowLayout.matches
  if (inspector.parentElement !== workspace) workspace.append(inspector)
  const query = resultSearch.value.trim().toLocaleLowerCase()
  const visible = currentHits.filter((hit) => {
    const block = blocks.get(hit.id)
    return block ? matches(block, query) : false
  })
  const selected = narrowLayout.matches ? undefined : visible.find(h => h.id === selectedButton?.dataset.hit) ?? visible[0]
  selectedButton = undefined
  count.replaceChildren()
  count.append(document.createTextNode('显示 '))
  const shown = el('strong', undefined, String(visible.length))
  count.append(shown, document.createTextNode(` / ${currentHits.length} 条`))
  hitContainer.replaceChildren()
  if (visible.length === 0) {
    const empty = el('div', 'empty')
    const mark = el('div', 'empty-mark', '∅')
    const heading = el('strong', undefined, currentHits.length ? '没有匹配的结果' : '暂时没有找到内容')
    const hint = el('div', undefined, currentHits.length ? '试试标题、正文或标签中的其他文字。' : '换一个条件或页面范围看看。')
    empty.append(mark, heading, hint)
    hitContainer.append(empty)
    renderPath(undefined)
    return
  }
  for (const hit of visible) {
    const block = blocks.get(hit.id)
    if (!block) continue
    const button = el('button', 'hit')
    button.type = 'button'
    button.dataset.hit = block.id
    if (hit === selected) selectedButton = button
    button.setAttribute('aria-current', String(hit === selected))
    button.setAttribute('aria-controls', 'inspector')
    if (narrowLayout.matches) button.setAttribute('aria-expanded', 'false')
    const icon = el('span', 'hit-icon')
    icon.append(iconFor(block))
    const body = el('span', 'hit-body')
    body.append(el('span', 'hit-title', nameFor(block)))
    const text = textFor(block)
    if (text && text !== nameFor(block)) body.append(el('span', 'hit-text', text))
    const meta = el('span', 'hit-meta')
    const page = pageFor(block)
    if (page && page.id !== block.id) meta.append(el('span', 'page-chip', nameFor(page)))
    for (const tag of tagsFor(block)) meta.append(el('span', 'mini-tag', tag))
    if (meta.childElementCount) body.append(meta)
    const arrow = el('span', 'hit-arrow', '›')
    button.append(icon, body, arrow)
    button.addEventListener('click', () => selectHit(button, hit))
    hitContainer.append(button)
  }
  renderPath(selected)
}

function selectHit(button: HTMLButtonElement, hit: Hit): void {
  const compact = narrowLayout.matches
  const collapse = compact && selectedButton === button
  selectedButton?.setAttribute('aria-current', 'false')
  if (compact) selectedButton?.setAttribute('aria-expanded', 'false')
  selectedButton = collapse ? undefined : button
  selectedButton?.setAttribute('aria-current', 'true')
  inspector.hidden = collapse
  renderPath(collapse ? undefined : hit)
  if (compact && !collapse) {
    button.setAttribute('aria-expanded', 'true')
    button.after(inspector)
    inspector.scrollIntoView({ block: 'nearest' })
  }
}

function renderPath(hit: Hit | undefined): void {
  pathPanel.replaceChildren()
  if (!hit || hit.path.length === 0) {
    pathPanel.append(el('div', 'path-empty', '选中一条结果后，这里会显示从 #番剧 开始的查找过程。'))
    return
  }
  const wrap = el('div', 'path-wrap')
  const list = el('ol', 'path')
  hit.path.forEach((step, index) => {
    const block = blocks.get(step.id)
    if (!block) return
    const item = el('li', 'path-item')
    item.dataset.node = step.id
    const node = el('span', 'path-node')
    const label = el('span', 'path-node-label', hasList(block, 'tag') ? `#${nameFor(block)}` : nameFor(block))
    item.append(node, label)
    if (index > 0) item.append(el('span', 'path-relation', step.via || '关系'))
    const preview = textFor(block)
    if (preview && preview !== nameFor(block) && index > 0) item.append(el('span', 'path-preview', preview))
    if (index === hit.path.length - 1) item.classList.add('path-end')
    list.append(item)
  })
  wrap.append(list)
  pathPanel.append(wrap)
  pathPanel.append(el('p', 'path-note', multiRuleIds
    ? `经过 ${hit.path.length - 1} 次查找。同一条只列一次。这里展示其中一条查找路径。`
    : `经过 ${hit.path.length - 1} 次查找，同一条内容只显示一次。`))
}

function renderMultiList(): void {
  const query = multiSearch.value.trim().toLocaleLowerCase()
  multiList.replaceChildren()
  for (const group of groups) {
    const groupRules = group.ids.map((id) => rules.find((rule) => rule.id === id))
      .filter((rule): rule is (typeof rules)[number] => rule !== undefined)
      .filter((rule) => !query || `${rule.id} ${rule.name} ${rule.description}`.toLocaleLowerCase().includes(query))
    if (!groupRules.length) continue
    const section = el('section', 'multi-group')
    section.append(el('h3', 'multi-group-title', group.name))
    for (const rule of groupRules) {
      const label = el('label', 'multi-option')
      const checkbox = document.createElement('input')
      checkbox.type = 'checkbox'
      checkbox.value = String(rule.id)
      checkbox.checked = draftRuleIds.has(rule.id)
      checkbox.setAttribute('aria-label', `${String(rule.id).padStart(2, '0')} ${rule.name}`)
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) draftRuleIds.add(rule.id)
        else draftRuleIds.delete(rule.id)
        updateMultiCount()
      })
      const body = el('span', 'multi-option-body')
      body.append(el('span', 'multi-option-name', `${String(rule.id).padStart(2, '0')}　${rule.name}`))
      body.append(el('span', 'multi-option-description', rule.description))
      label.append(checkbox, body)
      section.append(label)
    }
    multiList.append(section)
  }
  if (!multiList.childElementCount) multiList.append(el('p', 'multi-empty', '没有匹配的范围'))
}

function updateMultiCount(): void {
  multiCount.textContent = `已选 ${draftRuleIds.size} / ${allRuleIds.length} 项`
  multiDone.disabled = draftRuleIds.size === 0
  multiSelectAll.textContent = `全选 ${allRuleIds.length} 项`
}

function openMulti(): void {
  draftRuleIds = new Set(multiRuleIds ?? [selectedRule])
  multiSearch.value = ''
  renderMultiList()
  updateMultiCount()
  multiDialog.showModal()
  multiOpen.setAttribute('aria-expanded', 'true')
  multiSearch.focus()
}

function closeMulti(): void {
  if (multiDialog.open) multiDialog.close()
  multiOpen.setAttribute('aria-expanded', 'false')
  multiOpen.focus()
}

function cancelMulti(): void {
  closeMulti()
}

function applyMulti(ids: readonly number[]): void {
  const picked = [...new Set(ids)].filter((id) => allRuleIds.includes(id)).sort((a, b) => a - b)
  if (picked.length === 0) return
  selectedRule = picked[0]!
  multiRuleIds = picked.length === 1 ? null : picked
  resultSearch.value = ''
  updateRuleSelection()
  runQuery()
}

function renderTree(): void {
  const tree = required<HTMLDivElement>('sample-tree')
  tree.replaceChildren()
  walkForest(sample, (block, context) => {
    const row = el('div', `tree-row depth-${Math.min(context.path.length - 1, 3)}`)
    const icon = el('span', 'tree-icon')
    icon.append(iconFor(block))
    const name = el('span', 'tree-name', nameFor(block))
    row.append(icon, name)
    const tags = tagsFor(block)
    if (tags.length) name.append(el('span', 'tree-tags', tags.join(' ')))
    for (const edge of relationsFrom(sampleIndex, block.id)) {
      const target = blocks.get(edge.to)
      if (!target || edge.kind === 'tag') continue
      const label = edgeLabel(sampleIndex, edge, 'out')
      const times = edge.count && edge.count > 1 ? ` ×${edge.count}` : ''
      name.append(el('span', 'tree-edge', `${label} → ${nameFor(target)}${times}`))
    }
    tree.append(row)
  })
}

function setDrawer(open: boolean): void {
  drawer.hidden = !open
  shade.hidden = !open
  openButton.setAttribute('aria-expanded', String(open))
  if (open) required<HTMLButtonElement>('close-sample').focus()
  else openButton.focus()
}

directorySearch.addEventListener('input', renderDirectory)
resultSearch.addEventListener('input', renderResults)
pageSelect.addEventListener('change', () => {
  resultSearch.value = ''
  runQuery()
})
openButton.addEventListener('click', () => setDrawer(true))
required<HTMLButtonElement>('close-sample').addEventListener('click', () => setDrawer(false))
shade.addEventListener('click', () => setDrawer(false))
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && multiDialog.open) {
    event.preventDefault()
    cancelMulti()
    return
  }
  if (event.key === 'Escape' && !drawer.hidden) setDrawer(false)
})
multiOpen.addEventListener('click', openMulti)
multiAll.addEventListener('click', () => applyMulti(allRuleIds))
multiDialog.addEventListener('cancel', (event) => {
  event.preventDefault()
  cancelMulti()
})
multiDialog.addEventListener('click', (event) => {
  if (event.target === multiDialog) cancelMulti()
})
multiCancel.addEventListener('click', cancelMulti)
multiSearch.addEventListener('input', renderMultiList)
multiSelectAll.addEventListener('click', () => {
  draftRuleIds = new Set(allRuleIds)
  renderMultiList()
  updateMultiCount()
})
required<HTMLButtonElement>('multi-clear').addEventListener('click', () => {
  draftRuleIds.clear()
  renderMultiList()
  updateMultiCount()
})
multiDone.addEventListener('click', () => {
  if (!draftRuleIds.size) return
  const ids = [...draftRuleIds]
  closeMulti()
  applyMulti(ids)
})
narrowLayout.addEventListener('change', () => renderResults())

renderTree()
renderDirectory()
runQuery()
