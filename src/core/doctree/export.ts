import { extOf, isAssetHash, isImageMime, type AssetView } from '../infra/assets.ts'
import { zipOf } from '../infra/zip.ts'
import { renderMarkdown, type MarkdownOptions } from '../markdown/render.ts'
import type { Block } from '../model/model.ts'
import { walkDocTree, type DocTreeNode } from './doc-tree.ts'

export async function docTreeZip(
  roots: readonly DocTreeNode[],
  label: (node: DocTreeNode) => string,
  deps: MarkdownOptions & {
    loadPages: (ids: readonly string[]) => Promise<Block[]>
    assetView: (hash: string) => AssetView
    readAsset: (url: string) => Promise<Uint8Array>
  },
): Promise<Uint8Array<ArrayBuffer>> {
  const paths = new Map<string, string>()
  const index: string[] = []
  walkDocTree(roots, (n) => {
    const title = label(n).replace(/\s+/g, ' ').replace(/[\\[\]<>*`_]/g, '\\$&')
    let path = paths.get(n.ref)
    if (!path && n.block) {
      // 以序号命名，允许同名、斜杠和多处放置，目录和原始标题都保留在索引。
      path = `pages/${paths.size + 1}.md`
      paths.set(n.ref, path)
    }
    index.push(`${'  '.repeat(n.depth)}- ${path ? `[${title}](${path})` : title}`)
  })
  const encoder = new TextEncoder()
  const files: { path: string; data: Uint8Array }[] = [
    { path: 'index.md', data: encoder.encode(index.join('\n') + '\n') },
  ]
  const assets = new Map<string, string>()
  const assetPath = (hash: string) => {
    if (!isAssetHash(hash)) throw new Error('invalid asset hash')
    const view = deps.assetView(hash)
    if (!view.url || !view.mime || view.state !== 'ready') throw new Error('asset unavailable')
    const path = `assets/${hash}.${extOf(view.mime)}`
    assets.set(path, view.url)
    return { url: `../${path}`, image: isImageMime(view.mime) }
  }
  const pages = await deps.loadPages([...paths.keys()])
  const byId = new Map(pages.map(page => [page.id, page]))
  const pagePaths = new Map(Array.from(paths, ([id, path]) => [id, `../${path}`] as const))
  for (const [id, path] of paths) {
    const page = byId.get(id)
    if (!page) throw new Error('incomplete collection')
    const text = renderMarkdown('markdown-outline', page, { ...deps, pagePaths, assetPath })
    files.push({ path, data: encoder.encode(text) })
  }
  for (const [path, url] of assets) files.push({ path, data: await deps.readAsset(url) })
  return zipOf(files)
}
