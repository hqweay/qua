export type AcpCatalogResult =
  | { ok: true; entries: AcpCatalogEntry[] }
  | { ok: false; reason: 'network' | 'bad-response' | 'unsupported' }

export interface AcpCatalogEntry {
  id: string
  name: string
  version: string
  source: string
  license: string
  command: string
  args: string[]
  kind: 'binary' | 'npx' | 'uvx'
}
