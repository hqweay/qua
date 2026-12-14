/**
 * **正文染色范围**：面板与块配置弹窗共用的一组独立行。
 *
 * 染色是颜色的**传播策略**，不是颜色值本身：和「图标与颜色」分家，一个决定一行。
 * 有颜色才出现（含当前为「关」的空档——看得见状态，也看得见能点）；无色时整组不画，
 * 选色回来后由宿主重画出现。控件直接写命令，不藏在二级浮层里。
 */
import {
  COLOR_PROP,
  DYE_PROP,
  dyeConfigOf,
  hasList,
  isColorValue,
  prop,
  type Block,
  type DyePatch,
  type DyeScope,
} from '../../core/index.ts'
import { t } from '../../core/infra/msg.ts'
import { labeledRow } from './props-chrome.ts'
import type { ConfigSectionsCtx } from './config-sections.ts'

interface ScopeOption {
  value: DyeScope | null
  label: string
}

function scopeRowsOf(b: Block): {
  key: 'self' | 'member'
  title: string
  icon: string
  options: ScopeOption[]
}[] {
  const rows: {
    key: 'self' | 'member'
    title: string
    icon: string
    options: ScopeOption[]
  }[] = [
    {
      key: 'self',
      title: t('ui.dye.self'),
      icon: 'lucide:highlighter',
      options: [
        { value: null, label: t('ui.dye.off') },
        { value: 'line', label: t('ui.dye.selfLine') },
        { value: 'tree', label: t('ui.dye.selfTree') },
      ],
    },
  ]
  if (hasList(b, 'tag')) {
    rows.push({
      key: 'member',
      title: t('ui.dye.member'),
      icon: 'lucide:tags',
      options: [
        { value: null, label: t('ui.dye.off') },
        { value: 'line', label: t('ui.dye.memberLine') },
        { value: 'tree', label: t('ui.dye.memberTree') },
      ],
    })
  }
  return rows
}

function writeFallback(ctx: ConfigSectionsCtx, key: 'self' | 'member', value: DyeScope | null): void {
  const cur = ctx.block()
  if (!cur) return
  ctx.write(() => {
    const next = { ...dyeConfigOf(cur) }
    if (value === null) delete next[key]
    else next[key] = value
    const props = { ...(cur.props ?? {}) }
    if (next.self === undefined && next.member === undefined) delete props[DYE_PROP]
    else {
      props[DYE_PROP] = {
        ...(next.self !== undefined ? { self: next.self } : {}),
        ...(next.member !== undefined ? { member: next.member } : {}),
      }
    }
    if (Object.keys(props).length === 0) delete cur.props
    else cur.props = props
  })
}

/**
 * 给画面追加染色行（按当前模型建；宿主写后重画会现读最新档位）。
 * 返回追加的行（调用方可据此决定是否包容器），无色时不建任何节点。
 */
export function dyeScopeRows(ctx: ConfigSectionsCtx): HTMLElement[] {
  const b = ctx.block()
  if (!b) return []
  const color = prop<unknown>(b, COLOR_PROP)
  if (typeof color !== 'string' || !isColorValue(color)) return []
  const cfg = dyeConfigOf(b)
  const out: HTMLElement[] = []
  for (const row of scopeRowsOf(b)) {
    const current = cfg[row.key] ?? null
    const seg = document.createElement('div')
    seg.className = 'dye-scope-seg'
    seg.setAttribute('role', 'group')
    seg.setAttribute('aria-label', row.title)
    for (const opt of row.options) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'ui-btn dye-scope-btn'
      btn.textContent = opt.label
      btn.dataset.dyeScope = row.key
      btn.dataset.dyeValue = opt.value ?? 'off'
      const on = current === opt.value
      btn.setAttribute('aria-pressed', on ? 'true' : 'false')
      if (on) btn.dataset.active = '1'
      btn.addEventListener('click', () => {
        const live = ctx.block()
        if (!live) return
        if ((dyeConfigOf(live)[row.key] ?? null) === opt.value) return
        const patch: DyePatch = row.key === 'self' ? { self: opt.value } : { member: opt.value }
        if (ctx.setDye) ctx.setDye(patch)
        else writeFallback(ctx, row.key, opt.value)
      })
      seg.appendChild(btn)
    }
    const el = labeledRow(`prop-dye-${row.key}`, row.title, seg, row.icon)
    el.dataset.dyeScope = row.key
    out.push(el)
  }
  return out
}
