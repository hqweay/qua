import {
  DEFAULT_PERMALINK_PATTERN,
  PROP_BLOG_URL,
  PROP_GITHUB_URL,
  PROP_PUBLISH_DATE,
  PUBLISHED_TAG,
  assetFileName,
  assetUrlOf,
  blobUrlOf,
  composePost,
  frontmatterOf,
  hasCjk,
  isNoop,
  localDateOf,
  localDateTimeOf,
  localTimestampOf,
  parseFrontmatter,
  parseGithubBlobUrl,
  permalinkOf,
  pickTimestamp,
  postDirOf,
  postPathOf,
  postUrlOf,
  randomDigits,
  replaceAssets,
  slugFromPath,
  slugify,
  tagsOfBlock,
  titleOfBlock,
  utf8ToBase64,
} from './lib/assemble.js'
import { deleteFile, fileExists, getFile, putFile } from './lib/github.js'

const zh = qua.locale.startsWith('zh')
const T = zh
  ? {
      heading: '发布到博客',
      refresh: '刷新',
      publish: '发布',
      update: '更新',
      unpublish: '下架',
      confirmUnpublish: '再点一次确认下架',
      titleLabel: '标题',
      slugLabel: 'Slug',
      permalinkLabel: 'Permalink',
      preview: '预览',
      assets: '图片',
      noTarget: '还没有要发布的目标：右键一块，选「发布到博客…」。',
      targetMissing: '目标块不存在或已删除。重新右键一块再打开。',
      needConfig: '先在 设置 → 插件 → 发布到博客 里填写：',
      noTitle: '标题不能为空。',
      noSlug: 'slug 为空：请手动填写，或检查翻译。',
      translateFailed: '翻译失败，slug 留空；请手动填写',
      translateEmpty: '翻译结果为空',
      truncated: '内容被读取预算截断，不能当作全文发布。',
      incomplete: '内容还没有完整装载，请打开这页后再试。',
      badReceipt: '已发布记录的 github_url 解析不了；请检查块的 github_url 属性。',
      remoteMissing: '远端文件不存在，提交时会按当前路径重建。',
      remoteReadFailed: '读取远端失败',
      pathExists: '目标路径已存在',
      noChange: '内容没有变化，已跳过上传并保留本地回执。',
      publishedOk: '已发布。',
      updatedOk: '已更新。',
      unpublishedOk: '已下架并清掉本地回执。',
      assetTooLarge: '资产太大（最多 8 MB）',
      fileLabel: '文件',
      firstPublish: '首次发布',
      alreadyPublished: '已发布',
      destination: '目标',
      assetsCount: '图片',
      assetsSummary: (n) => `${n} 张`,
      none: '无',
    }
  : {
      heading: 'Publish to blog',
      refresh: 'Refresh',
      publish: 'Publish',
      update: 'Update',
      unpublish: 'Unpublish',
      confirmUnpublish: 'Click again to unpublish',
      titleLabel: 'Title',
      slugLabel: 'Slug',
      permalinkLabel: 'Permalink',
      preview: 'Preview',
      assets: 'Images',
      noTarget: 'No target yet: right-click a block and choose “Publish to blog…”.',
      targetMissing: 'The target block no longer exists. Right-click a block again.',
      needConfig: 'Fill in Settings → Plugins → Publish to blog first:',
      noTitle: 'Title is required.',
      noSlug: 'Slug is empty: enter one manually or check translation.',
      translateFailed: 'Translation failed; slug left empty — enter one manually',
      translateEmpty: 'Translation returned empty',
      truncated: 'The content was truncated by the read budget; it cannot be published as a full post.',
      incomplete: 'The content is not fully loaded; open the page first and try again.',
      badReceipt: 'The github_url receipt cannot be parsed; check the block property.',
      remoteMissing: 'The remote file is missing; submitting will recreate it at the current path.',
      remoteReadFailed: 'Could not read the remote file',
      pathExists: 'Target path already exists',
      noChange: 'No content changes; skipped upload and kept the local receipt.',
      publishedOk: 'Published.',
      updatedOk: 'Updated.',
      unpublishedOk: 'Unpublished and cleared the local receipt.',
      assetTooLarge: 'Asset is too large (max 8 MB)',
      fileLabel: 'File',
      firstPublish: 'First publish',
      alreadyPublished: 'Published',
      destination: 'Destination',
      assetsCount: 'Images',
      assetsSummary: (n) => `${n} image(s)`,
      none: 'none',
    }

const CONFIG_LABELS = zh
  ? {
      blogOwner: '博客仓库 owner',
      blogRepo: '博客仓库名',
      blogBranch: '博客分支',
      blogPath: '文章目录',
      blogUrl: '文章地址前缀',
      blogToken: 'GitHub token',
      imagePath: '图床目录',
      imageBaseUrl: '图片公开地址前缀',
      imageOwner: '图床 owner',
      imageRepo: '图床仓库名',
      imageBranch: '图床分支',
      imageToken: '图床 token',
    }
  : {
      blogOwner: 'Blog owner',
      blogRepo: 'Blog repo',
      blogBranch: 'Blog branch',
      blogPath: 'Post directory',
      blogUrl: 'Post URL base',
      blogToken: 'GitHub token',
      imagePath: 'Image directory',
      imageBaseUrl: 'Image public URL base',
      imageOwner: 'Image owner',
      imageRepo: 'Image repo',
      imageBranch: 'Image branch',
      imageToken: 'Image token',
    }

const $ = (id) => /** @type {HTMLElement} */ (document.getElementById(id))
const html = {
  app: $('app'),
  skeleton: $('skeleton'),
  loaded: $('loaded'),
  targetCard: $('targetCard'),
  refresh: /** @type {HTMLButtonElement} */ ($('refresh')),
  notice: $('notice'),
  configHint: $('configHint'),
  empty: $('empty'),
  editor: $('editor'),
  targetTitle: $('targetTitle'),
  targetMeta: $('targetMeta'),
  title: /** @type {HTMLInputElement} */ ($('title')),
  titleLabel: $('titleLabel'),
  slug: /** @type {HTMLInputElement} */ ($('slug')),
  slugLabel: $('slugLabel'),
  permalink: /** @type {HTMLInputElement} */ ($('permalink')),
  permalinkLabel: $('permalinkLabel'),
  warn: $('warn'),
  meta: $('meta'),
  submit: /** @type {HTMLButtonElement} */ ($('submit')),
  unpublish: /** @type {HTMLButtonElement} */ ($('unpublish')),
  previewLabel: $('previewLabel'),
  preview: $('preview'),
  assetsBox: $('assetsBox'),
  assetsTitle: $('assetsTitle'),
  assets: $('assets'),
}
document.title = T.heading
html.skeleton.setAttribute('aria-label', zh ? '正在加载' : 'Loading')
html.refresh.textContent = T.refresh
html.titleLabel.textContent = T.titleLabel
html.slugLabel.textContent = T.slugLabel
html.permalinkLabel.textContent = T.permalinkLabel
html.previewLabel.textContent = T.preview
html.assetsTitle.textContent = T.assets

const state = {
  seq: 0,
  slugSeq: 0,
  loading: false,
  busy: false,
  config: {},
  targetId: '',
  block: null,
  rendered: null,
  published: false,
  publishedUrl: '',
  publishDate: '',
  remoteTarget: null,
  remote: null,
  title: '',
  slug: '',
  permalink: '',
  date: '',
  slugTouched: false,
  permalinkTouched: false,
  permalinkRand: '',
  warning: '',
  blocking: '',
  empty: '',
  notice: null,
  confirmUnpublish: false,
  pendingAt: 0,
  queuedTarget: null,
}

const errText = (e) => (e instanceof Error ? e.message : String(e))

function configMissing(cfg, needImages) {
  const out = []
  const missing = (key) => String(cfg?.[key] ?? '').trim() === ''
  for (const key of ['blogOwner', 'blogRepo', 'blogBranch', 'blogPath', 'blogUrl', 'blogToken']) {
    if (missing(key)) out.push(key)
  }
  if (needImages) {
    if (missing('imagePath')) out.push('imagePath')
    if (missing('imageBaseUrl')) out.push('imageBaseUrl')
    if (cfg?.imageMode === 'github') {
      for (const key of ['imageOwner', 'imageRepo', 'imageBranch']) if (missing(key)) out.push(key)
      if (String(cfg?.imageToken ?? '').trim() === '' && missing('blogToken')) out.push('imageToken')
    } else if (missing('blogToken')) {
      // 跟随博客仓库时复用 blogToken；已在基础列表里报过
    }
  }
  return out
}

function propOf(block, label) {
  const fields = Array.isArray(block?.fields) ? block.fields : []
  const filled = fields.find((f) => f && f.label === label && f.filled && f.value !== undefined)
  if (filled) return String(filled.value ?? '')
  const raw = block?.props?.[label]
  return typeof raw === 'string' ? raw : ''
}

function fieldId(block, label) {
  const fields = Array.isArray(block?.fields) ? block.fields : []
  const found = fields.find((f) => f && f.label === label)
  return found ? found.propId : ''
}

function tagIdOf(block, name) {
  const tags = Array.isArray(block?.tags) ? block.tags : []
  const ids = Array.isArray(block?.tagIds) ? block.tagIds : []
  const at = tags.indexOf(name)
  return at >= 0 ? ids[at] ?? '' : ''
}

function setNotice(text, kind = 'info') {
  state.notice = text ? { text, kind } : null
}

function updateNotice() {
  const n = state.notice
  html.notice.hidden = !n
  html.notice.textContent = n ? n.text : ''
  if (n) html.notice.dataset.kind = n.kind
  else delete html.notice.dataset.kind
}

function updateConfigHint(missing) {
  html.configHint.hidden = missing.length === 0
  if (missing.length === 0) {
    html.configHint.textContent = ''
    return
  }
  const labels = missing.map((key) => CONFIG_LABELS[key] ?? key)
  html.configHint.textContent = `${T.needConfig} ${labels.join('、')}`
}

function assetsOf() {
  return Array.isArray(state.rendered?.assets) ? state.rendered.assets : []
}

function renderAssets() {
  const assets = assetsOf()
  html.assetsBox.hidden = assets.length === 0
  if (assets.length === 0) {
    html.assets.replaceChildren()
    return
  }
  html.assets.replaceChildren(
    ...assets.map((asset) => {
      const row = document.createElement('li')
      const name = document.createElement('span')
      name.textContent = assetFileName(asset.hash, asset.ext)
      const type = document.createElement('span')
      type.textContent = asset.mime
      row.append(name, type)
      return row
    }),
  )
}

function syncPermalink() {
  if (state.permalinkTouched) return
  if (state.permalinkRand === '') state.permalinkRand = randomDigits(8)
  const pattern = String(state.config?.permalinkPattern ?? DEFAULT_PERMALINK_PATTERN)
  state.permalink = permalinkOf(pattern, {
    slug: state.slug,
    title: state.title,
    date: state.date || localDateOf(),
    random: state.permalinkRand,
  })
}

function previewParts() {
  if (!state.block || !state.rendered) return null
  const now = localTimestampOf()
  const date = state.date || now
  const updated = state.published ? now : date
  const fm = frontmatterOf({
    permalink: state.permalink,
    title: state.title.trim(),
    date,
    updated,
    comments: state.config?.comments !== false,
    toc: state.config?.toc !== false,
    tags: tagsOfBlock(state.block),
  })
  return {
    text: composePost(fm, state.rendered.markdown),
    destination: (() => {
      if (state.published && state.remoteTarget) {
        return postPathOf(postDirOf(state.remoteTarget.path), state.slug)
      }
      const dir = String(state.config?.blogPath ?? '').trim()
      return state.slug ? postPathOf(dir, state.slug) : ''
    })(),
  }
}

function resetTargetState() {
  state.block = null
  state.rendered = null
  state.published = false
  state.publishedUrl = ''
  state.publishDate = ''
  state.remoteTarget = null
  state.remote = null
  state.title = ''
  state.slug = ''
  state.permalink = ''
  state.date = ''
  state.slugTouched = false
  state.permalinkTouched = false
  state.permalinkRand = ''
  state.warning = ''
  state.blocking = ''
}

function updateView() {
  const showSkeleton = state.loading && !state.block
  html.skeleton.hidden = !showSkeleton
  html.loaded.hidden = showSkeleton
  html.app.setAttribute('aria-busy', showSkeleton ? 'true' : 'false')
  if (showSkeleton) return
  const hasBlock = Boolean(state.block)
  html.targetCard.hidden = !hasBlock
  html.empty.hidden = hasBlock || state.empty === ''
  if (!hasBlock) {
    if (state.empty !== '') html.empty.textContent = state.empty
    html.editor.hidden = true
    html.configHint.hidden = true
    updateNotice()
    return
  }
  html.editor.hidden = false
  html.targetTitle.textContent = titleOfBlock(state.block) || T.noTitle
  html.targetMeta.textContent = state.published
    ? `${T.alreadyPublished} · ${state.publishedUrl}`
    : T.firstPublish

  if (html.title.value !== state.title) html.title.value = state.title
  if (html.slug.value !== state.slug) html.slug.value = state.slug
  if (html.permalink.value !== state.permalink) html.permalink.value = state.permalink

  const assets = assetsOf()
  const cfgMissing = configMissing(state.config, assets.length > 0)
  updateConfigHint(cfgMissing)
  renderAssets()

  const parts = previewParts()
  html.preview.textContent = parts ? parts.text : ''
  const metaParts = []
  if (parts && parts.destination) {
    metaParts.push(`${T.destination}: ${state.config?.blogOwner ?? ''}/${state.config?.blogRepo ?? ''}@${state.config?.blogBranch ?? ''} · ${parts.destination}`)
  }
  metaParts.push(state.published ? T.alreadyPublished : T.firstPublish)
  metaParts.push(`${T.assetsCount}: ${assets.length ? T.assetsSummary(assets.length) : T.none}`)
  html.meta.textContent = metaParts.join(' · ')

  const warns = []
  if (state.blocking) warns.push(state.blocking)
  if (state.warning) warns.push(state.warning)
  if (!state.blocking && state.title.trim() === '') warns.push(T.noTitle)
  if (!state.blocking && state.slug === '') warns.push(T.noSlug)
  html.warn.hidden = warns.length === 0
  html.warn.textContent = warns.join(' ')

  const blocked = state.loading || state.busy || Boolean(state.blocking) || cfgMissing.length > 0 || state.title.trim() === '' || state.slug === '' || !state.rendered
  html.submit.disabled = blocked
  html.submit.textContent = state.published ? T.update : T.publish
  html.unpublish.hidden = !state.published
  html.unpublish.disabled = state.loading || state.busy || configMissing(state.config, false).length > 0
  html.unpublish.textContent = state.confirmUnpublish ? T.confirmUnpublish : T.unpublish
  html.title.disabled = state.busy || state.loading
  html.slug.disabled = state.busy || state.loading
  html.permalink.disabled = state.busy || state.loading
  html.refresh.disabled = state.busy || state.loading
  updateNotice()
}

async function slugForTitle(title) {
  const clean = String(title ?? '').trim()
  if (clean === '') return { slug: '', warning: '' }
  if (!hasCjk(clean)) {
    const s = slugify(clean)
    return { slug: s, warning: s === '' ? T.noSlug : '' }
  }
  const key = String(state.config?.translateKey ?? '').trim()
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(clean.slice(0, 500))}&langpair=zh-CN|en${key ? `&de=${encodeURIComponent(key)}` : ''}`
  try {
    const r = await qua.fetch(url, { method: 'GET' })
    if (!r.ok) throw new Error(String(r.status))
    const data = JSON.parse(r.text)
    const translated = String(data?.responseData?.translatedText ?? '').trim()
    if (translated === '') throw new Error(T.translateEmpty)
    if (/MYMEMORY WARNING/i.test(translated)) throw new Error(T.translateEmpty)
    const s = slugify(translated)
    return { slug: s, warning: s === '' ? T.noSlug : '' }
  } catch (e) {
    return { slug: '', warning: `${T.translateFailed}: ${errText(e)}` }
  }
}

function nextSlugForTitle() {
  const seq = ++state.slugSeq
  void slugForTitle(state.title).then((r) => {
    if (seq !== state.slugSeq || state.published || state.slugTouched) return
    state.slug = r.slug
    state.warning = r.warning
    syncPermalink()
    updateView()
  })
}

async function ensureSchema() {
  const tag = await qua.api('ensure-tag', { name: PUBLISHED_TAG })
  const owner = { id: tag.tagId }
  const gh = await qua.api('ensure-property', { label: PROP_GITHUB_URL, kind: 'text', format: 'url', ownerTag: owner })
  const blog = await qua.api('ensure-property', { label: PROP_BLOG_URL, kind: 'text', format: 'url', ownerTag: owner })
  const date = await qua.api('ensure-property', { label: PROP_PUBLISH_DATE, kind: 'date', format: 'datetime', ownerTag: owner })
  const schema = {
    tagId: tag.tagId,
    [PROP_GITHUB_URL]: gh.propId,
    [PROP_BLOG_URL]: blog.propId,
    [PROP_PUBLISH_DATE]: date.propId,
  }
  await qua.data.set('schema', schema)
  return schema
}

async function writeReceipt(blockId, githubUrl, blogUrl, publishDate) {
  const schema = await ensureSchema()
  await qua.api('update-block', {
    block: { id: blockId },
    addTags: [{ id: schema.tagId }],
    props: {
      [schema[PROP_GITHUB_URL]]: githubUrl,
      [schema[PROP_BLOG_URL]]: blogUrl,
      [schema[PROP_PUBLISH_DATE]]: publishDate,
    },
  })
}

async function clearReceipt(block) {
  const tagId = tagIdOf(block, PUBLISHED_TAG)
  const props = {}
  for (const label of [PROP_GITHUB_URL, PROP_BLOG_URL, PROP_PUBLISH_DATE]) {
    const id = fieldId(block, label)
    if (id) props[id] = null
  }
  const args = { block: { id: block.id } }
  if (tagId) args.removeTags = [{ id: tagId }]
  if (Object.keys(props).length > 0) args.props = props
  if (tagId || Object.keys(props).length > 0) await qua.api('update-block', args)
}

function imageTargetOf(cfg) {
  const mode = cfg.imageMode === 'github' ? 'github' : 'blogRepo'
  if (mode === 'github') {
    return {
      owner: String(cfg.imageOwner ?? '').trim(),
      repo: String(cfg.imageRepo ?? '').trim(),
      branch: String(cfg.imageBranch ?? '').trim(),
      path: String(cfg.imagePath ?? '').trim(),
      token: String(cfg.imageToken || cfg.blogToken || '').trim(),
    }
  }
  return {
    owner: String(cfg.blogOwner ?? '').trim(),
    repo: String(cfg.blogRepo ?? '').trim(),
    branch: String(cfg.blogBranch ?? '').trim(),
    path: String(cfg.imagePath ?? '').trim(),
    token: String(cfg.imageToken || cfg.blogToken || '').trim(),
  }
}

async function uploadAssets(cfg, assets) {
  if (assets.length === 0) return {}
  const base = String(cfg.imageBaseUrl ?? '').trim()
  const target = imageTargetOf(cfg)
  if (base === '' || target.owner === '' || target.repo === '' || target.branch === '' || target.path === '' || target.token === '') {
    throw new Error(`${T.needConfig} ${configMissing(cfg, true).map((k) => CONFIG_LABELS[k] ?? k).join('、')}`)
  }
  const urls = {}
  let next = 0
  const worker = async () => {
    for (;;) {
      const at = next++
      if (at >= assets.length) return
      const asset = assets[at]
      if (Object.prototype.hasOwnProperty.call(urls, asset.hash)) continue
      const file = assetFileName(asset.hash, asset.ext)
      const remotePath = `${target.path.replace(/\/+$/, '')}/${file}`
      const exists = await fileExists(qua.fetch, { ...target, path: remotePath })
      if (!exists.exists) {
        const data = await qua.api('read-asset', { hash: asset.hash })
        await putFile(qua.fetch, {
          ...target,
          path: remotePath,
          contentBase64: data.base64,
          message: `Upload image ${file}`,
        })
      }
      urls[asset.hash] = assetUrlOf(base, file)
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, assets.length) }, () => worker()))
  return urls
}

function requireReady() {
  if (!state.block || !state.rendered) throw new Error(T.targetMissing)
  if (state.blocking) throw new Error(state.blocking)
  if (state.title.trim() === '') throw new Error(T.noTitle)
  if (state.slug === '') throw new Error(T.noSlug)
}

async function doPublish() {
  requireReady()
  const cfg = state.config
  const assets = assetsOf()
  const needImages = assets.length > 0
  const missingCfg = configMissing(cfg, needImages)
  if (missingCfg.length > 0) {
    throw new Error(`${T.needConfig} ${missingCfg.map((k) => CONFIG_LABELS[k] ?? k).join('、')}`)
  }
  const nowStamp = localTimestampOf()
  const date = state.date || nowStamp
  const updated = state.published ? nowStamp : date
  const urls = await uploadAssets(cfg, assets)
  const replaced = replaceAssets(state.rendered.markdown, urls)
  if (replaced.missing.length > 0) throw new Error(`对照不到上传结果的图片：${replaced.missing.join(', ')}`)
  if (/qua-asset:\/\//.test(replaced.markdown)) throw new Error(zh ? '正文里还有未能替换的库内资产引用' : 'Some library asset references were not replaced')
  const content = composePost(
    frontmatterOf({
      permalink: state.permalink,
      title: state.title.trim(),
      date,
      updated,
      comments: cfg.comments !== false,
      toc: cfg.toc !== false,
      tags: tagsOfBlock(state.block),
    }),
    replaced.markdown,
  )
  const blog = {
    owner: String(cfg.blogOwner ?? '').trim(),
    repo: String(cfg.blogRepo ?? '').trim(),
    branch: String(cfg.blogBranch ?? '').trim(),
    token: String(cfg.blogToken ?? '').trim(),
  }
  const blogUrl = postUrlOf(cfg.blogUrl, state.slug, state.permalink)
  const base64 = utf8ToBase64(content)

  if (state.published) {
    const remoteTarget = state.remoteTarget
    if (!remoteTarget) throw new Error(T.badReceipt)
    const oldPath = remoteTarget.path
    const newPath = postPathOf(postDirOf(oldPath), state.slug)
    const samePath = newPath === oldPath
    const old = await getFile(qua.fetch, { ...remoteTarget, token: blog.token })
    if (!samePath) {
      const collision = await fileExists(qua.fetch, { ...remoteTarget, path: newPath, token: blog.token })
      if (collision.exists) throw new Error(`${T.pathExists}: ${newPath}`)
    }
    if (samePath && old.status === 'ok' && old.text !== null && isNoop(old.text, content)) {
      const githubUrl = old.htmlUrl || blobUrlOf({ ...remoteTarget, path: oldPath })
      await writeReceipt(state.block.id, githubUrl, blogUrl, state.publishDate || localDateTimeOf())
      state.flash = { text: T.noChange, kind: 'ok' }
      await load()
      return
    }
    const put = await putFile(qua.fetch, {
      owner: remoteTarget.owner,
      repo: remoteTarget.repo,
      branch: remoteTarget.branch,
      path: newPath,
      token: blog.token,
      contentBase64: base64,
      message: `Update ${state.title.trim()}`,
      ...(samePath && old.status === 'ok' && old.sha ? { sha: old.sha } : {}),
    })
    if (!samePath) {
      await deleteFile(qua.fetch, {
        owner: remoteTarget.owner,
        repo: remoteTarget.repo,
        branch: remoteTarget.branch,
        path: oldPath,
        token: blog.token,
        message: `Remove old path ${slugFromPath(oldPath)}`,
        ...(old.status === 'ok' && old.sha ? { sha: old.sha } : {}),
      })
    }
    const target = { ...remoteTarget, path: newPath }
    await writeReceipt(state.block.id, put.htmlUrl || blobUrlOf(target), blogUrl, state.publishDate || localDateTimeOf())
    state.flash = { text: T.updatedOk, kind: 'ok' }
    await load()
    return
  }

  const path = postPathOf(cfg.blogPath, state.slug)
  const existing = await fileExists(qua.fetch, { ...blog, path })
  if (existing.exists) throw new Error(`${T.pathExists}: ${path}`)
  const put = await putFile(qua.fetch, {
    ...blog,
    path,
    contentBase64: base64,
    message: `Publish ${state.title.trim()}`,
  })
  const target = { owner: blog.owner, repo: blog.repo, branch: blog.branch, path }
  await writeReceipt(state.block.id, put.htmlUrl || blobUrlOf(target), blogUrl, state.publishDate || localDateTimeOf())
  state.flash = { text: T.publishedOk, kind: 'ok' }
  await load()
}

async function doUnpublish() {
  if (!state.published) return
  const cfg = state.config
  const target = parseGithubBlobUrl(state.publishedUrl)
  if (!target) throw new Error(T.badReceipt)
  const missingCfg = configMissing(cfg, false)
  if (missingCfg.length > 0) {
    throw new Error(`${T.needConfig} ${missingCfg.map((k) => CONFIG_LABELS[k] ?? k).join('、')}`)
  }
  await deleteFile(qua.fetch, {
    ...target,
    token: String(cfg.blogToken ?? '').trim(),
    message: `DELETE post ${state.slug || slugFromPath(target.path)}`,
    ...(state.remote?.sha ? { sha: state.remote.sha } : {}),
  })
  await clearReceipt(state.block)
  state.flash = { text: T.unpublishedOk, kind: 'ok' }
  await load()
}

async function runBusy(task) {
  if (state.busy) return
  state.busy = true
  state.confirmUnpublish = false
  setNotice('', 'info')
  updateView()
  try {
    await task()
  } catch (e) {
    setNotice(errText(e), 'error')
  } finally {
    state.busy = false
    updateView()
  }
}

async function load() {
  const seq = ++state.seq
  state.slugSeq++
  state.loading = true
  state.busy = false
  state.confirmUnpublish = false
  state.blocking = ''
  state.warning = ''
  state.empty = ''
  state.slugTouched = false
  if (state.flash) {
    state.notice = state.flash
    state.flash = null
  } else {
    state.notice = null
  }
  updateView()
  const settle = (p) => p.then((value) => ({ ok: true, value }), (error) => ({ ok: false, error }))
  try {
    const [cfgRaw, pending] = await Promise.all([qua.settings(), qua.data.get('pending')])
    if (seq !== state.seq) return
    state.config = cfgRaw || {}
    const cfg = state.config
    const targetId = pending && typeof pending.blockId === 'string' ? pending.blockId : ''
    state.pendingAt = pending && typeof pending.at === 'number' ? pending.at : 0
    state.targetId = targetId
    if (targetId === '') {
      resetTargetState()
      state.empty = T.noTarget
      return
    }
    if (state.block && state.block.id !== targetId) {
      resetTargetState()
      updateView()
    } else if (!state.block) {
      updateView()
    }
    const gotP = settle(qua.api('get-block', { block: { id: targetId } }))
    const renderedP = settle(qua.api('render-markdown', {
      block: { id: targetId },
      format: 'markdown-document',
      omitRootTitle: true,
      textMode: cfg.markdownTextMode === 'literal' ? 'literal' : 'raw',
    }))
    const gotRes = await gotP
    if (seq !== state.seq) return
    if (!gotRes.ok) throw gotRes.error
    const got = gotRes.value
    if (!got.exists || !got.block) {
      resetTargetState()
      state.empty = T.targetMissing
      return
    }
    const block = got.block
    const publishedUrl = propOf(block, PROP_GITHUB_URL)
    const publishDate = propOf(block, PROP_PUBLISH_DATE)
    const published = publishedUrl !== ''
    const title0 = titleOfBlock(block)
    let blocking = ''
    let remoteTarget = null
    let remoteP = null
    let slugP = null
    if (published) {
      const target = parseGithubBlobUrl(publishedUrl)
      if (!target) blocking = T.badReceipt
      else {
        remoteTarget = target
        if (configMissing(cfg, false).length === 0) {
          remoteP = settle(getFile(qua.fetch, { ...target, token: String(cfg.blogToken ?? '').trim() }))
        }
      }
    } else {
      slugP = slugForTitle(title0)
    }
    const renderedRes = await renderedP
    if (seq !== state.seq) return
    if (!renderedRes.ok) throw renderedRes.error
    const rendered = renderedRes.value
    if (rendered.truncated) blocking = blocking || T.truncated
    else if (rendered.incomplete) blocking = blocking || T.incomplete

    let title = title0
    let slug = ''
    let date = published ? pickTimestamp({ publishDate, now: localTimestampOf() }) : localTimestampOf()
    let warning = ''
    let remote = null
    let remotePermalink = ''
    if (published) {
      if (remoteTarget) {
        slug = slugFromPath(remoteTarget.path)
        if (remoteP) {
          const fileRes = await remoteP
          if (seq !== state.seq) return
          if (fileRes.ok) {
            const file = fileRes.value
            if (file.status === 'ok') {
              remote = { target: remoteTarget, sha: file.sha, text: file.text, htmlUrl: file.htmlUrl }
              const fm = parseFrontmatter(file.text || '')
              if (fm && typeof fm.title === 'string' && fm.title.trim() !== '') title = fm.title
              date = pickTimestamp({ remoteDate: fm?.date, publishDate, now: date })
              if (typeof fm?.permalink === 'string') remotePermalink = fm.permalink.trim()
            } else {
              warning = T.remoteMissing
            }
          } else {
            warning = `${T.remoteReadFailed}: ${errText(fileRes.error)}`
          }
        }
      }
    } else {
      const result = await slugP
      if (seq !== state.seq) return
      slug = result.slug
      warning = result.warning
    }
    state.block = block
    state.rendered = rendered
    state.publishedUrl = publishedUrl
    state.publishDate = publishDate
    state.published = published
    state.remoteTarget = remoteTarget
    state.remote = remote
    state.blocking = blocking
    state.title = title
    state.slug = slug
    state.date = date
    state.warning = warning
    if (published && remotePermalink !== '') {
      state.permalink = remotePermalink
      state.permalinkTouched = true
    } else {
      state.permalinkRand = state.permalinkRand || randomDigits(8)
      state.permalink = permalinkOf(String(cfg.permalinkPattern ?? DEFAULT_PERMALINK_PATTERN), {
        slug,
        title,
        date,
        random: state.permalinkRand,
      })
      state.permalinkTouched = false
    }
    if (state.slug === '' && state.warning === '') state.warning = T.noSlug
  } catch (e) {
    if (seq === state.seq) setNotice(errText(e), 'error')
  } finally {
    if (seq === state.seq) {
      state.loading = false
      updateView()
      const queued = state.queuedTarget
      state.queuedTarget = null
      if (queued && (queued.at === 0 || queued.at !== state.pendingAt)) void load()
    }
  }
}

html.refresh.addEventListener('click', () => {
  void load()
})
html.title.addEventListener('input', () => {
  state.title = html.title.value
  state.confirmUnpublish = false
  if (!state.published && !state.slugTouched) nextSlugForTitle()
  syncPermalink()
  updateView()
})
html.slug.addEventListener('input', () => {
  state.slug = html.slug.value.trim()
  state.slugTouched = true
  state.confirmUnpublish = false
  if (state.warning === T.noSlug || state.warning.startsWith(T.translateFailed)) state.warning = ''
  syncPermalink()
  updateView()
})
html.permalink.addEventListener('input', () => {
  state.permalink = html.permalink.value.trim()
  state.permalinkTouched = true
  state.confirmUnpublish = false
  updateView()
})
html.submit.addEventListener('click', () => {
  void runBusy(doPublish)
})
html.unpublish.addEventListener('click', () => {
  if (!state.published || state.busy) return
  if (!state.confirmUnpublish) {
    state.confirmUnpublish = true
    updateView()
    return
  }
  void runBusy(doUnpublish)
})

qua.on('message', (m) => {
  if (!m || m.type !== 'target' || typeof m.blockId !== 'string') return
  const at = typeof m.at === 'number' ? m.at : 0
  if (at !== 0 && state.pendingAt === at) return
  if (state.loading) {
    state.queuedTarget = { blockId: m.blockId, at }
    return
  }
  void load()
})
qua.on('settings', (values) => {
  if (values && typeof values === 'object') {
    state.config = values
    syncPermalink()
    updateView()
  }
})

void load()
