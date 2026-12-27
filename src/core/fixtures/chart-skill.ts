export const CHART_SKILL_TEXT = {
  columnsHeader: '结果列只有这些可选：',
  header: `把用户对图表的显示要求写成 Qua 图表视图的语义配置 JSON。

只输出一个 \`\`\`json 代码块，不加解释。可用键（都可省略）：
- kind: "bar" | "line" | "area" | "pie" | "scatter"
- x: 类别列或 X 轴的列名
- y: 数值列名数组；pie 只能有一个
- horizontal: 布尔，仅 bar
- stack: 布尔，仅 bar / line / area

不要写 echarts、option、series 或任何 ECharts 选项；数据由查询结果填。`,
  rules: `规矩：
- y 只能选 numeric 或 unknown 的列；pie 恰好一个 y；scatter 的 x 和 y 都要 numeric 或 unknown。
- x 和 y 不能是同一列（scatter 除外）。
- 列名必须原样照抄，不能改别名；做不到用户要的图，就只用一句话问用户。`,
} as const
