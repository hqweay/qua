/** 「新建插件」用的模板：就是仓库 `examples/plugins/plugin-sample` 那个文件夹，点了才载入。 */
const FILES = import.meta.glob<string>('../../../examples/plugins/plugin-sample/*', { query: '?raw', import: 'default', eager: true })

export const pluginTemplateFiles = (): { path: string; text: string }[] =>
  Object.entries(FILES).map(([path, text]) => ({ path: path.slice(path.lastIndexOf('/') + 1), text }))
