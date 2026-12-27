/**
 * 图表引擎（单独一个 chunk）：只在真有图表要画时才加载，不进首屏。
 * 只收用得到的几种图与 SVG 渲染，整包要大好几倍。
 */
import { BarChart, LineChart, PieChart, ScatterChart } from 'echarts/charts'
import { DatasetComponent, GridComponent, LegendComponent, TitleComponent, TooltipComponent } from 'echarts/components'
import { init, use } from 'echarts/core'
import { SVGRenderer } from 'echarts/renderers'

use([BarChart, LineChart, PieChart, ScatterChart, DatasetComponent, GridComponent, LegendComponent, TitleComponent, TooltipComponent, SVGRenderer])

export const mountEngine = (el: HTMLElement) => init(el, null, { renderer: 'svg' })
