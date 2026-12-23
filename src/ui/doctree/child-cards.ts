/**
 * 页面正文下方的**子页卡片**：这一页在资料库里有下级时，一张卡一页，直接看得到里面写了什么。
 *
 * 只读预览：卡片回答「下面有什么」，要改就点标题进去。内容由装配层按需装好再给，
 * 这里不等：没装好的先画标题，装好后由装配层再叫一次 `sync`。
 */
import type { DocTreeNode, OpenAction } from '../../core/index.ts'
import { openActionOf } from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import { renderIcon } from '../../view/icons.ts'

export interface PreviewLine {
  text: string
  depth: number
}

export interface ChildCardsDeps {
  label: (n: DocTreeNode) => string
  icon: (n: DocTreeNode) => string
  /** 正文开头几行；`null` ＝ 还没装好（装配层已经在装） */
  preview: (n: DocTreeNode) => readonly PreviewLine[] | null
  open: (n: DocTreeNode, place: OpenAction) => void
  add: (n: DocTreeNode) => void
  editRule: (n: DocTreeNode, trigger: HTMLElement) => void
  tagName: (id: string) => string
  retag: (n: DocTreeNode) => void
  pin: (n: DocTreeNode) => void
}

/** 先画这么多张：自动收录可能一次来几百页，全画会把正文压在下面很远 */
const FIRST = 24
/** 有正文的卡下面再列几条子页就够指路，剩下的报个数 */
const KID_LINKS = 6

export class ChildCards {
  readonly root = document.createElement('section')
  private readonly deps: ChildCardsDeps
  private shown = FIRST
  private node: DocTreeNode | null = null

  constructor(deps: ChildCardsDeps) {
    this.deps = deps
    this.root.className = 'doctree-children'
    this.root.contentEditable = 'false'
    this.root.addEventListener('click', (e) => {
      const el = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-child]') : null
      const n = el && this.node ? findKid(this.node, el.dataset.child!) : null
      if (!n) return
      e.preventDefault()
      e.stopPropagation()
      this.deps.open(n, openActionOf(e))
    })
  }

  sync(node: DocTreeNode | null): void {
    if (node?.id !== this.node?.id) this.shown = FIRST
    this.node = node
    const parts: HTMLElement[] = []
    if (node) {
      if (node.origin === 'kept' && node.parent?.rule && !node.parent.rule.gone) parts.push(this.keptNotice(node, node.parent.rule.tag))
      if (node.rule) parts.push(this.ruleLine(node))
      if (node.kids.length > 0) parts.push(this.head(node), this.grid(node))
    }
    this.root.hidden = parts.length === 0
    this.root.replaceChildren(...parts)
  }

  private head(node: DocTreeNode): HTMLElement {
    const el = line('doctree-children-head')
    const name = document.createElement('span')
    name.textContent = t('ui.doctree.children')
    const count = document.createElement('span')
    count.className = 'doctree-children-count'
    count.textContent = String(node.kids.length)
    const add = document.createElement('button')
    add.type = 'button'
    add.className = 'dock-btn'
    add.dataset.tip = t('ui.doctree.newChild')
    add.setAttribute('aria-label', t('ui.doctree.newChild'))
    renderIcon(add, 'lucide:plus', 'plus')
    add.addEventListener('click', () => this.deps.add(node))
    el.append(name, count, add)
    return el
  }

  private grid(node: DocTreeNode): HTMLElement {
    const el = document.createElement('div')
    el.className = 'doctree-grid'
    for (const kid of node.kids.slice(0, this.shown)) el.appendChild(this.card(kid))
    const rest = node.kids.length - this.shown
    if (rest <= 0) return el
    const wrap = document.createElement('div')
    const more = button(t('ui.doctree.showMore', { n: rest }), () => {
      this.shown += FIRST * 2
      this.sync(this.node)
    })
    wrap.append(el, more)
    return wrap
  }

  private card(n: DocTreeNode): HTMLElement {
    const el = document.createElement('article')
    el.className = 'doctree-card'
    const head = this.link(n, 'doctree-card-head')
    el.appendChild(head)
    const lines = this.deps.preview(n)
    if (lines && lines.length > 0) {
      const body = document.createElement('div')
      body.className = 'doctree-card-body'
      for (const l of lines) {
        const p = document.createElement('p')
        p.className = 'ui-ellipsis'
        p.style.setProperty('--depth', String(l.depth))
        p.textContent = l.text
        body.appendChild(p)
      }
      el.appendChild(body)
    }
    if (n.kids.length > 0) {
      const kids = document.createElement('div')
      kids.className = 'doctree-card-kids'
      const room = lines && lines.length > 0 ? KID_LINKS : KID_LINKS * 2
      for (const k of n.kids.slice(0, room)) kids.appendChild(this.link(k, 'doctree-card-kid'))
      if (n.kids.length > room) {
        const more = document.createElement('span')
        more.className = 'doctree-card-note'
        more.textContent = t('ui.doctree.moreKids', { n: n.kids.length - room })
        kids.appendChild(more)
      }
      el.appendChild(kids)
    } else if (lines && lines.length === 0) {
      const note = document.createElement('p')
      note.className = 'doctree-card-note'
      note.textContent = t('ui.doctree.blankPage')
      el.appendChild(note)
    }
    return el
  }

  private link(n: DocTreeNode, className: string): HTMLElement {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = className
    btn.dataset.child = n.id
    const icon = document.createElement('span')
    icon.className = 'doctree-icon'
    renderIcon(icon, this.deps.icon(n), 'file-text')
    const name = document.createElement('span')
    name.className = 'ui-ellipsis'
    name.textContent = this.deps.label(n)
    btn.append(icon, name)
    return btn
  }

  private ruleLine(node: DocTreeNode): HTMLElement {
    const el = line('doctree-note')
    const rule = node.rule!
    if (rule.gone) el.dataset.warn = '1'
    const icon = document.createElement('span')
    icon.className = 'doctree-icon'
    renderIcon(icon, rule.gone ? 'lucide:triangle-alert' : 'lucide:zap', 'zap')
    const text = document.createElement('span')
    text.textContent = rule.gone ? t('ui.doctree.ruleGoneLine') : t('ui.doctree.ruleLine', { tag: this.deps.tagName(rule.tag), n: rule.count })
    const edit = button(t(rule.gone ? 'ui.doctree.rulePickOther' : 'ui.doctree.ruleEdit'), () => this.deps.editRule(node, edit))
    el.append(icon, text, edit)
    return el
  }

  private keptNotice(node: DocTreeNode, tag: string): HTMLElement {
    const el = line('doctree-note')
    el.dataset.warn = '1'
    const icon = document.createElement('span')
    icon.className = 'doctree-icon'
    renderIcon(icon, 'lucide:triangle-alert', 'triangle-alert')
    const text = document.createElement('span')
    text.textContent = t('ui.doctree.keptLine', { tag: this.deps.tagName(tag), n: node.kids.length })
    el.append(icon, text, button(t('ui.doctree.retag'), () => this.deps.retag(node)), button(t('ui.doctree.pin'), () => this.deps.pin(node)))
    return el
  }
}

function findKid(node: DocTreeNode, id: string): DocTreeNode | null {
  for (const k of node.kids) {
    if (k.id === id) return k
    const deep = k.kids.find((x) => x.id === id)
    if (deep) return deep
  }
  return null
}

function line(className: string): HTMLElement {
  const el = document.createElement('div')
  el.className = className
  return el
}

function button(label: string, run: () => void): HTMLButtonElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'ui-btn'
  btn.textContent = label
  btn.addEventListener('click', run)
  return btn
}
