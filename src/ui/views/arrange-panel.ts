/**
 * **分组和排序**：一块面板，选项直接摊开，点了当场生效、面板不关。
 *
 * 属性再多，外面也只有一行：填得最多的几个放外面，其余进「更多」（能搜、认拼音，写着几条有）。
 * 此刻正用着的那个一定在外面——被收进「更多」就看不出现在按什么排的了。
 */
import { t } from '../../core/infra/msg.ts'
import { fuzzyNameTermsMatch } from '../../core/search/pinyin-match.ts'
import { matchingNameOf } from '../../core/search/name-match.ts'
import { renderIcon } from '../../view/icons.ts'

export interface ArrangeOption {
  id: string
  label: string
  names?: readonly string[]
  icon?: string
  /** 这批结果里几条有它；内置项（时间、标题…）不写 */
  count?: number
  disabled?: boolean
  tip?: string
}

export interface ArrangeAxis {
  /** `''` ＝ 没设 */
  current: string
  /** 没设那一格叫什么（「不分」「默认」） */
  none: string
  /** 按该露面的先后排好 */
  options: readonly ArrangeOption[]
  /** 设着但说不成一个词（多个排序键） */
  custom?: string
  dir?: 'asc' | 'desc'
  pick: (id: string) => void
}

export interface ArrangeAction {
  id: string
  icon: string
  label: string
  hint?: string
  /** 做完留在面板里（折叠／展开） */
  stay?: boolean
  run: () => void
}

export interface ArrangeModel {
  group?: ArrangeAxis
  sort?: ArrangeAxis
  limit?: { value: number; write: (n: number) => void }
  actions: readonly ArrangeAction[]
}

type AxisKey = 'group' | 'sort'
/** 外面放几个：再多一行就放不下 */
const SHOWN: Record<AxisKey, number> = { group: 4, sort: 3 }
const LIMITS = [0, 10, 20, 50]

export function shownOptions(axis: ArrangeAxis, max: number): ArrangeOption[] {
  const out = axis.options.slice(0, max)
  const cur = axis.options.find((o) => o.id === axis.current)
  if (cur && !out.includes(cur)) out[out.length - 1] = cur
  return out
}

/** 返回「照现状重画」：别处改了分组、换了视图时由宿主调 */
export function renderArrange(host: HTMLElement, read: () => ArrangeModel, close: () => void): () => void {
  host.classList.add('arrange')
  let more: AxisKey | '' = ''
  let query = ''

  const chip = (key: string, o: ArrangeOption, on: boolean, run: () => void): HTMLButtonElement => {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'arrange-chip ui-bare'
    b.dataset.arrange = key
    b.setAttribute('aria-pressed', on ? 'true' : 'false')
    b.disabled = o.disabled === true
    if (o.tip) b.dataset.tip = o.tip
    if (o.icon) {
      const ico = document.createElement('span')
      ico.className = 'arrange-ico'
      renderIcon(ico, o.icon, 'circle-help', 'sm')
      b.append(ico)
    }
    const name = document.createElement('span')
    name.className = 'ui-ellipsis'
    name.textContent = o.label
    b.append(name)
    b.addEventListener('click', () => {
      run()
      paint(key)
    })
    return b
  }

  const line = (icon: string, label: string, chips: readonly HTMLElement[]): HTMLElement => {
    const row = document.createElement('div')
    row.className = 'arrange-line'
    const head = document.createElement('span')
    head.className = 'arrange-label'
    renderIcon(head, icon, 'circle-help', 'sm')
    head.append(document.createTextNode(label))
    const body = document.createElement('div')
    body.className = 'arrange-chips'
    body.append(...chips)
    row.append(head, body)
    return row
  }

  const pick = (key: AxisKey, id: string): void => {
    more = ''
    query = ''
    read()[key]?.pick(id)
  }

  const axisLine = (key: AxisKey, axis: ArrangeAxis): HTMLElement[] => {
    const shown = shownOptions(axis, SHOWN[key])
    const rest = axis.options.length - shown.length
    const label = (o: ArrangeOption): ArrangeOption =>
      o.id !== axis.current || axis.dir === undefined
        ? o
        : { ...o, label: `${o.label} ${axis.dir === 'desc' ? '↓' : '↑'}`, tip: t('ui.view.arrange.flip') }
    const chips: HTMLElement[] = [
      chip(`${key}:`, { id: '', label: axis.none }, axis.current === '' && axis.custom === undefined, () => pick(key, '')),
      ...(axis.custom !== undefined ? [chip(`${key}:custom`, { id: '', label: axis.custom }, true, () => undefined)] : []),
      ...shown.map((o) => chip(`${key}:${o.id}`, label(o), o.id === axis.current, () => pick(key, o.id))),
    ]
    if (rest > 0) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'arrange-chip arrange-more ui-bare'
      b.dataset.arrange = `${key}:more`
      b.setAttribute('aria-expanded', more === key ? 'true' : 'false')
      b.textContent = `${t('ui.view.arrange.more')} ${rest}`
      b.addEventListener('click', () => {
        more = more === key ? '' : key
        query = ''
        paint(more === '' ? `${key}:more` : 'find')
      })
      chips.push(b)
    }
    const out = [
      line(key === 'group' ? 'lucide:rows-3' : 'lucide:arrow-down-up', t(key === 'group' ? 'ui.view.arrange.group' : 'ui.view.arrange.sort'), chips),
    ]
    if (more === key) out.push(drop(key, axis, shown))
    return out
  }

  const drop = (key: AxisKey, axis: ArrangeAxis, shown: readonly ArrangeOption[]): HTMLElement => {
    const box = document.createElement('div')
    box.className = 'arrange-drop'
    const input = document.createElement('input')
    input.className = 'arrange-find'
    input.dataset.arrange = 'find'
    input.spellcheck = false
    input.placeholder = t('ui.view.arrange.find')
    input.setAttribute('aria-label', t('ui.view.arrange.find'))
    input.value = query
    const list = document.createElement('div')
    list.className = 'arrange-list'
    const fill = (): void => {
      // 没打字时只列外面没有的；打了字就全部找，外面那几个也找得到
      const hits = axis.options.filter((o) =>
        query === '' ? !shown.includes(o) : fuzzyNameTermsMatch(o.label, query) || matchingNameOf(o.names ?? [], query) !== null,
      )
      list.replaceChildren(
        ...hits.map((o) => {
          const b = chip(`${key}:${o.id}`, o, o.id === axis.current, () => pick(key, o.id))
          if (o.count !== undefined) {
            const n = document.createElement('span')
            n.className = 'arrange-count'
            n.textContent = t('ui.view.arrange.coverage', { n: o.count })
            b.append(n)
          }
          return b
        }),
      )
      if (hits.length > 0) return
      const p = document.createElement('p')
      p.className = 'arrange-empty'
      p.textContent = t('ui.view.arrange.noHit')
      list.append(p)
    }
    const read = (): void => {
      query = input.value.trim()
      fill()
    }
    input.addEventListener('input', (e) => {
      if (!(e instanceof InputEvent && e.isComposing)) read()
    })
    input.addEventListener('compositionend', read)
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing) return
      e.preventDefault()
      list.querySelector<HTMLButtonElement>('button:enabled')?.click()
    })
    fill()
    box.append(input, list)
    return box
  }

  const paint = (focus?: string): void => {
    const m = read()
    const parts: HTMLElement[] = []
    if (m.group) parts.push(...axisLine('group', m.group))
    if (m.sort) parts.push(...axisLine('sort', m.sort))
    if (m.limit) {
      const { value, write } = m.limit
      const steps = LIMITS.includes(value) ? LIMITS : [...LIMITS, value].sort((a, b) => a - b)
      parts.push(
        line('lucide:list', t('ui.view.arrange.show'), steps.map((n) =>
          chip(`limit:${n}`, { id: String(n), label: n === 0 ? t('ui.view.arrange.all') : t('ui.view.arrange.first', { n }) }, n === value, () => write(n)),
        )),
      )
    }
    if (m.actions.length > 0) {
      const foot = document.createElement('div')
      foot.className = 'arrange-foot'
      foot.append(
        ...m.actions.map((a) => {
          const b = document.createElement('button')
          b.type = 'button'
          b.className = 'arrange-chip ui-bare'
          b.dataset.arrange = `act:${a.id}`
          const ico = document.createElement('span')
          ico.className = 'arrange-ico'
          renderIcon(ico, a.icon, 'circle-help', 'sm')
          b.append(ico, document.createTextNode(a.label))
          if (a.hint) {
            const h = document.createElement('span')
            h.className = 'arrange-count'
            h.textContent = a.hint
            b.append(h)
          }
          b.addEventListener('click', () => {
            if (a.stay) {
              a.run()
              paint(`act:${a.id}`)
              return
            }
            close()
            a.run()
          })
          return b
        }),
      )
      parts.push(foot)
    }
    host.replaceChildren(...parts)
    if (focus !== undefined) host.querySelector<HTMLElement>(`[data-arrange="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true })
  }
  paint()
  return () => {
    const at = document.activeElement
    const key = at instanceof HTMLElement && host.contains(at) ? at.dataset.arrange : undefined
    // 正在打字找属性：重画会把输入法里没打完的字冲掉
    if (key !== 'find') paint(key)
  }
}
