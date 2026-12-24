import { PANEL_TOKENS, type PanelTheme } from '../../core/plugin/panel.ts'

/** 读出应用此刻的外观。变量里可能还套着 `light-dark()`：对方有自己的亮暗档，原样送过去就能解 */
export function panelTheme(): PanelTheme {
  const cs = getComputedStyle(document.body)
  return {
    scheme: document.body.dataset.themeResolved ?? 'light',
    tokens: Object.fromEntries(PANEL_TOKENS.map((k) => [k, cs.getPropertyValue(k).trim()])),
  }
}
