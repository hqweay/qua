/** 官方发布插件：纯组装函数、GitHub 客户端与包登记（不联网、不打 Electron）。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import {
  PUBLISHED_TAG,
  assetFileName,
  assetUrlOf,
  blobUrlOf,
  composePost,
  DEFAULT_PERMALINK_PATTERN,
  DEFAULT_SLUG_PATTERN,
  frontmatterOf,
  hasCjk,
  isNoop,
  localTimestampOf,
  normalizeTimestamp,
  parseFrontmatter,
  parseGithubBlobUrl,
  permalinkOf,
  pickTimestamp,
  postPathOf,
  postUrlOf,
  randomDigits,
  replaceAssets,
  slugFromPath,
  slugOf,
  slugify,
  tagsOfBlock,
  titleOfBlock,
  utf8ToBase64,
} from '../plugins/qua-publish/lib/assemble.js'
import { deleteFile, fileExists, getFile, putFile } from '../plugins/qua-publish/lib/github.js'
import { buildPluginWorkerSource, parsePluginMessage } from '../src/core/plugin/sandbox.ts'
import { checkPluginDir } from '../electron/plugin-check.ts'

const ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)))
const PLUGIN = join(ROOT, 'plugins/qua-publish')

test('发布纯函数：标题、slug、标签与日期', () => {
  assert.equal(titleOfBlock({ alias: '页面名', text: '正文首行' }), '页面名')
  assert.equal(titleOfBlock({ alias: null, text: '\n正文首行\n第二行' }), '正文首行')
  assert.equal(hasCjk('中文标题'), true)
  assert.equal(hasCjk('Hello'), false)
  assert.equal(slugify('Hello, World!'), 'hello-world')
  assert.equal(slugify('中文'), '')
  assert.equal(slugify('  Café crème  '), 'cafe-creme')
  assert.deepEqual(tagsOfBlock({ tags: ['随笔', PUBLISHED_TAG, '读书'] }), ['随笔', '读书'])
  assert.equal(pickTimestamp({ remoteDate: '2026-01-02', publishDate: '2026-02-03T10:00', now: '2026-12-26 20:15:15' }), '2026-01-02 00:00:00')
  assert.equal(pickTimestamp({ publishDate: '2026-02-03T10:00', now: '2026-12-26 20:15:15' }), '2026-02-03 10:00:00')
  assert.equal(normalizeTimestamp('2026-12-26 20:15:15'), '2026-12-26 20:15:15')
  assert.match(localTimestampOf(), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
})

test('frontmatter：参考形状（permalink/title/date/updated/comments/toc）、可读回；no-op 忽略 updated', () => {
  const fm = frontmatterOf({
    permalink: '/1111-62379/',
    title: '1111',
    date: '2026-12-26 20:15:15',
    updated: '2026-12-26 20:15:15',
    comments: true,
    toc: true,
  })
  assert.equal(fm, ['---', 'permalink: /1111-62379/', 'title: 1111', 'date: "2026-12-26 20:15:15"', 'updated: "2026-12-26 20:15:15"', 'comments: true', 'toc: true', '---'].join('\n'))
  const post = composePost(fm, '# 小节\n\n正文')
  assert.equal(post.endsWith('\n'), true)
  const parsed = parseFrontmatter(post)
  assert.equal(parsed?.title, '1111')
  assert.equal(parsed?.date, '2026-12-26 20:15:15')
  const next = composePost(frontmatterOf({
    permalink: '/1111-62379/',
    title: '1111',
    date: '2026-12-26 20:15:15',
    updated: '2026-12-27 08:00:00',
    comments: true,
    toc: true,
  }), '# 小节\n\n正文')
  assert.equal(isNoop(post, next), true)
  const changed = composePost(fm, '# 小节\n\n改过的正文')
  assert.equal(isNoop(post, changed), false)
  const withTags = frontmatterOf({ title: 'A "quote" \\ line', date: '2026-12-26 20:15:15', updated: '2026-12-26 20:15:15', comments: false, toc: true, tags: ['随笔', '读书'] })
  assert.match(withTags, /title: "A \\"quote\\" \\\\ line"\n/)
  assert.match(withTags, /comments: false\ntoc: true\ntags: \["随笔", "读书"\]/)
})

test('路径、URL、图片回填与回执反解', () => {
  assert.equal(postPathOf('posts', 'hello'), 'posts/hello.md')
  assert.equal(postPathOf('/posts/', 'hello'), 'posts/hello.md')
  assert.equal(slugFromPath('posts/hello.md'), 'hello')
  assert.equal(postUrlOf('https://example.com/posts/', 'hello'), 'https://example.com/posts/hello')
  assert.equal(postUrlOf('https://example.com', '1111-62379', '/1111-62379/'), 'https://example.com/1111-62379/')
  assert.equal(slugOf(DEFAULT_SLUG_PATTERN, { title: '1111', random: '12345678' }), '1111-12345')
  assert.equal(slugOf('{title}', { title: 'Hello World', random: '12345678' }), 'hello-world')
  assert.equal(slugOf(DEFAULT_SLUG_PATTERN, { title: '', random: '12345678' }), '', '空标题不能被随机数兜成有效 slug')
  assert.equal(permalinkOf(DEFAULT_PERMALINK_PATTERN, { slug: '1111-62379', date: '2026-12-26 20:15:15' }), '/1111-62379/')
  assert.equal(permalinkOf('/{year}/{month}/{day}/{slug}/', { slug: 'hello-world', date: '2026-12-26 20:15:15' }), '/2026/12/26/hello-world/')
  assert.equal(permalinkOf(DEFAULT_PERMALINK_PATTERN, { slug: '', date: '2026-12-26 20:15:15' }), '')
  assert.match(randomDigits(8), /^\d{8}$/)
  assert.equal(assetFileName('a'.repeat(64), 'png'), `${'a'.repeat(64)}.png`)
  assert.equal(assetUrlOf('https://img.example.com/', 'x.png'), 'https://img.example.com/x.png')
  const hash = 'b'.repeat(64)
  const replaced = replaceAssets(`![图](qua-asset://${hash})`, { [hash]: 'https://img/x.png' })
  assert.equal(replaced.markdown, '![图](https://img/x.png)')
  assert.deepEqual(replaced.missing, [])
  const missing = replaceAssets(`![图](qua-asset://${hash})`, {})
  assert.deepEqual(missing.missing, [hash])
  const target = { owner: 'me', repo: 'blog', branch: 'main', path: 'posts/hello world.md' }
  const url = blobUrlOf(target)
  assert.equal(url, 'https://github.com/me/blog/blob/main/posts/hello%20world.md')
  assert.deepEqual(parseGithubBlobUrl(url), target)
  assert.equal(parseGithubBlobUrl('https://example.com/x'), null)
})

test('GitHub 客户端：缺文件是状态；读回解码文本；写带 sha；冲突重读一次；删除幂等', async () => {
  const response = (status: number, body: unknown) => ({
    ok: status >= 200 && status < 300,
    status,
    text: typeof body === 'string' ? body : JSON.stringify(body),
    headers: {},
  })
  const seen: { url: string; method: string; body?: string }[] = []
  const fetchOk = async (url: string, init?: { method?: string; body?: string }) => {
    seen.push({ url, method: init?.method ?? 'GET', ...(init?.body !== undefined ? { body: init.body } : {}) })
    if (url.includes('?ref=')) {
      return response(200, {
        sha: 'sha-1',
        content: Buffer.from('---\ntitle: "旧题"\ndate: 2026-01-02\n---\n\n正文').toString('base64'),
        html_url: 'https://github.com/me/blog/blob/main/posts/a.md',
        path: 'posts/a.md',
      })
    }
    if (init?.method === 'PUT') return response(201, { content: { sha: 'sha-2', path: 'posts/a.md' } })
    if (init?.method === 'DELETE') return response(200, {})
    return response(404, { message: 'Not Found' })
  }
  const target = { owner: 'me', repo: 'blog', branch: 'main', path: 'posts/a.md', token: 't' }
  const found = await fileExists(fetchOk, target)
  assert.deepEqual(found, { exists: true, sha: 'sha-1' })
  const missing = await fileExists(async () => response(404, { message: 'Not Found' }), target)
  assert.deepEqual(missing, { exists: false })
  const got = await getFile(fetchOk, target)
  assert.equal(got.status, 'ok')
  assert.equal(got.sha, 'sha-1')
  assert.equal(parseFrontmatter(got.text ?? '')?.title, '旧题')
  const put = await putFile(fetchOk, {
    ...target,
    contentBase64: utf8ToBase64('新内容'),
    message: 'Update',
    sha: 'sha-1',
  })
  assert.equal(put.sha, 'sha-2')
  const putBody = JSON.parse(seen.find((x) => x.method === 'PUT')!.body!)
  assert.equal(putBody.sha, 'sha-1')
  assert.equal(putBody.branch, 'main')
  const deleted = await deleteFile(fetchOk, { ...target, message: 'Delete', sha: 'sha-1' })
  assert.equal(deleted.status, 'deleted')

  // 409：第一次 PUT 报冲突 → 重读 sha → 第二次成功
  let puts = 0
  const fetchConflict = async (url: string, init?: { method?: string; body?: string }) => {
    if (init?.method === 'PUT') {
      puts++
      return puts === 1 ? response(409, { message: 'sha mismatch' }) : response(200, { content: { sha: 'sha-3', path: 'posts/a.md' } })
    }
    if (url.includes('?ref=')) return response(200, { sha: 'sha-4', html_url: 'https://github.com/me/blog/blob/main/posts/a.md' })
    return response(404, {})
  }
  const retried = await putFile(fetchConflict, { ...target, contentBase64: 'eA==', message: 'Update', sha: 'old' })
  assert.equal(puts, 2)
  assert.equal(retried.sha, 'sha-3')

  const missingDelete = await deleteFile(async () => response(404, { message: 'Not Found' }), { ...target, message: 'Delete' })
  assert.equal(missingDelete.status, 'missing')
})

test('发布插件：后台只登记「发布到博客…」命令与右键菜单；插件包检查通过', async () => {
  const js = readFileSync(join(PLUGIN, 'index.js'), 'utf8')
  const sent: unknown[] = []
  const self = { postMessage: (m: unknown) => void sent.push(structuredClone(m)) }
  vm.runInNewContext(buildPluginWorkerSource(js, { id: 'qua-publish', version: '1.3.0', locale: 'zh-CN' }), {
    self, addEventListener: () => {}, Promise,
  })
  const kinds = sent.map((m) => {
    const x = parsePluginMessage(m)
    return x?.type === 'contribute' ? `${x.item.kind}:${x.item.id}:${x.item.on ?? ''}` : x?.type
  })
  assert.deepEqual(kinds, ['command:publish:', 'menu:publish:block', 'ready'])
  const checked = await checkPluginDir(PLUGIN)
  assert.equal(checked.ok, true)
  assert.equal(checked.manifest?.id, 'qua-publish')
  assert.deepEqual(checked.manifest?.hosts, ['https://api.github.com', 'https://api.mymemory.translated.net'])
})
