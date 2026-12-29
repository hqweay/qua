import { t } from '../../../core/infra/msg.ts'
import type { PanelTheme } from '../../../core/plugin/panel.ts'
import { widgetPage } from '../../../core/widget/widget.ts'

const elements = (
  'style main header footer section article aside nav div span p h1 h2 h3 h4 h5 h6 strong b i em u small ' +
  'sub sup s mark time br hr pre code kbd blockquote ol ul li dl dt dd figure figcaption details summary ' +
  'table caption colgroup col thead tbody tfoot tr th td label button input textarea select option progress meter'
).split(' ')
const attributes = 'id class style title dir lang colspan rowspan open type value checked selected disabled placeholder min max'.split(' ')

type SafeElement = HTMLElement & {
  setHTML?: (html: string, options: { sanitizer: { elements: string[]; attributes: string[] } }) => void
}

/** 草稿只画静态结构。禁用脚本、导航和子资源，不使用运行 HTML 块的 iframe 或桥。 */
export function widgetDraftPreview(code: string, theme: () => PanelTheme): (host: HTMLElement) => void {
  return host => {
    const root = document.implementation.createHTMLDocument().createElement('div') as SafeElement
    if (!root.setHTML) return
    root.setHTML(code, { sanitizer: { elements, attributes } })
    if (!root.querySelector(':not(style)') && ![...root.childNodes].some(n => n.nodeType === Node.TEXT_NODE && n.textContent?.trim())) return
    const frame = document.createElement('iframe')
    frame.title = t('ui.ask.staticWidget')
    frame.className = 'blk-ask-static'
    frame.setAttribute('sandbox', '')
    frame.referrerPolicy = 'no-referrer'
    frame.inert = true
    frame.srcdoc = widgetPage(root.innerHTML, theme(), 'preview')
    const note = document.createElement('div')
    note.className = 'blk-ask-caption'
    note.textContent = frame.title
    host.append(frame, note)
  }
}
