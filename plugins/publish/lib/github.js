// GitHub Contents API 的最小客户端：只依赖传入的 fetch（面板里传 qua.fetch），不碰 qua 全局。
import { base64ToUtf8, blobUrlOf } from './assemble.js'

const API = 'https://api.github.com'

const encodePath = (path) => String(path).split('/').filter((s) => s !== '').map(encodeURIComponent).join('/')

function headers(token) {
  return {
    accept: 'application/vnd.github+json',
    'content-type': 'application/json',
    'x-github-api-version': '2022-11-28',
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  }
}

function contentsUrl({ owner, repo, path }) {
  return `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodePath(path)}`
}

function messageOf(response) {
  try {
    const body = JSON.parse(response.text)
    if (body && typeof body.message === 'string') return body.message
  } catch {
    // 非 JSON 错误响应按状态码报
  }
  return `GitHub returned ${response.status}`
}

function parseJson(response, what) {
  try {
    return JSON.parse(response.text)
  } catch {
    throw new Error(`${what}: GitHub returned invalid JSON (${response.status})`)
  }
}

export async function fileExists(fetchFn, target) {
  const url = `${contentsUrl(target)}?ref=${encodeURIComponent(target.branch)}`
  const r = await fetchFn(url, { method: 'GET', headers: headers(target.token) })
  if (r.status === 404) return { exists: false }
  if (!r.ok) throw new Error(`GitHub: ${messageOf(r)}`)
  const body = parseJson(r, 'file check')
  return { exists: true, sha: typeof body.sha === 'string' ? body.sha : undefined }
}

/** GET a file: fixed branch ref; missing is a state, not an error */
export async function getFile(fetchFn, target) {
  const url = `${contentsUrl(target)}?ref=${encodeURIComponent(target.branch)}`
  const r = await fetchFn(url, { method: 'GET', headers: headers(target.token) })
  if (r.status === 404) return { status: 'missing' }
  if (!r.ok) throw new Error(`GitHub: ${messageOf(r)}`)
  const body = parseJson(r, 'read file')
  const sha = typeof body.sha === 'string' ? body.sha : undefined
  const text = typeof body.content === 'string' && body.content !== '' ? base64ToUtf8(body.content) : null
  const htmlUrl = typeof body.html_url === 'string' && body.html_url !== '' ? body.html_url : blobUrlOf({ ...target, path: body.path || target.path })
  return { status: 'ok', sha, text, htmlUrl }
}

export async function putFile(fetchFn, target) {
  // 409 = sha 过期/并发写：按当前远端重读一次再试
  for (let attempt = 0; attempt < 2; attempt++) {
    const body = {
      message: target.message,
      content: target.contentBase64,
      branch: target.branch,
      ...(target.sha ? { sha: target.sha } : {}),
    }
    const r = await fetchFn(contentsUrl(target), { method: 'PUT', headers: headers(target.token), body: JSON.stringify(body) })
    if (r.status === 409 && attempt === 0) {
      const current = await fileExists(fetchFn, target)
      if (current.exists && current.sha) {
        target = { ...target, sha: current.sha }
        continue
      }
    }
    if (!r.ok) throw new Error(`GitHub: ${messageOf(r)}`)
    const data = parseJson(r, 'write file')
    const htmlUrl = data?.content?.html_url || blobUrlOf({ ...target, path: data?.content?.path || target.path })
    return { sha: data?.content?.sha, htmlUrl }
  }
  throw new Error('GitHub: write conflict')
}

export async function deleteFile(fetchFn, target) {
  let sha = target.sha
  if (!sha) {
    const current = await getFile(fetchFn, target)
    if (current.status === 'missing') return { status: 'missing' }
    sha = current.sha
  }
  const r = await fetchFn(contentsUrl(target), {
    method: 'DELETE',
    headers: headers(target.token),
    body: JSON.stringify({ message: target.message, sha, branch: target.branch }),
  })
  if (r.status === 404) return { status: 'missing' }
  if (!r.ok) throw new Error(`GitHub: ${messageOf(r)}`)
  return { status: 'deleted' }
}
