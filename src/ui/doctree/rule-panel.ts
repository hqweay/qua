/** 「按标签自动收录」：挑一个标签，先看会收进来哪些，再开启。 */
import { t } from '../../core/infra/msg.ts'

export interface RulePreview {
  names: readonly string[]
  /** 打了这个标签、但不是页面也不是标签的块数；`null` ＝ 还没数出来 */
  plain: number | null
}

export interface RulePanelDeps {
  /** 收到哪一页（路径） */
  where: string
  tags: readonly { id: string; name: string }[]
  current: string | null
  preview: (tagId: string) => RulePreview
  /** 普通块的个数要去库里数：数完回来再画一次 */
  countPlain: (tagId: string, done: () => void) => void
  apply: (tagId: string) => void
  stop: () => void
  close: () => void
}

/** 名字最多先列这么多：这一步回答「对不对」，不是把清单读完 */
const NAMES = 8

export function renderRulePanel(host: HTMLElement, d: RulePanelDeps): void {
  host.classList.add('doctree-rule')
  let picked = d.current
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ''): HTMLElementTagNameMap[K] => {
    const node = document.createElement(tag)
    node.className = className
    if (text !== '') node.textContent = text
    return node
  }
  const search = el('input', 'ui-field')
  search.type = 'search'
  search.placeholder = t('ui.doctree.rulePick')
  const list = el('div', 'doctree-rule-tags')
  const result = el('div', 'doctree-rule-result')
  const foot = el('div', 'doctree-rule-foot')

  const action = (label: string, run: () => void, primary = false): HTMLButtonElement => {
    const btn = el('button', primary ? 'ui-btn doctree-rule-go' : 'ui-btn', label)
    btn.type = 'button'
    btn.addEventListener('click', run)
    return btn
  }

  const paintTags = (): void => {
    const q = search.value.trim().toLocaleLowerCase()
    const hits = d.tags.filter((x) => q === '' || x.name.toLocaleLowerCase().includes(q))
    list.replaceChildren(
      ...hits.map((x) => {
        const btn = el('button', 'doctree-rule-tag ui-ellipsis', x.name)
        btn.type = 'button'
        btn.setAttribute('aria-pressed', String(x.id === picked))
        btn.addEventListener('click', () => {
          picked = x.id
          paintTags()
          paintResult()
        })
        return btn
      }),
    )
    if (hits.length === 0) list.append(el('p', 'doctree-card-note', t('ui.doctree.ruleNoTag')))
  }

  const paintResult = (): void => {
    result.hidden = picked === null
    const go = action(t(d.current === null ? 'ui.doctree.ruleStart' : 'ui.doctree.ruleSave'), () => picked && d.apply(picked), true)
    go.disabled = picked === null || picked === d.current
    const cancel = action(t('ui.doctree.cancel'), d.close)
    foot.replaceChildren(...(d.current === null ? [] : [action(t('ui.doctree.ruleStop'), d.stop)]), cancel, go)
    if (picked === null) return
    const tag = picked
    const p = d.preview(tag)
    if (p.plain === null) d.countPlain(tag, () => picked === tag && host.isConnected && paintResult())
    const more = p.names.length - NAMES
    result.replaceChildren(
      el('strong', '', p.names.length > 0 ? t('ui.doctree.ruleHits', { n: p.names.length }) : t('ui.doctree.ruleNone')),
      ...(p.names.length > 0
        ? [el('p', 'doctree-rule-names', p.names.slice(0, NAMES).join('、') + (more > 0 ? t('ui.doctree.ruleMore', { n: more }) : ''))]
        : [el('p', 'doctree-card-note', t('ui.doctree.ruleNoneHint'))]),
      ...(p.plain !== null && p.plain > 0 ? [el('p', 'doctree-card-note', t('ui.doctree.rulePlain', { n: p.plain }))] : []),
    )
  }

  search.addEventListener('input', paintTags)
  host.replaceChildren(el('h3', '', t('ui.doctree.ruleTitle')), el('p', 'doctree-card-note', t('ui.doctree.ruleInto', { where: d.where })), search, list, result, foot)
  paintTags()
  paintResult()
  window.setTimeout(() => search.focus({ preventScroll: true }), 0)
}
