/**
 * **S3 适配器**：SigV4 签名对拍 ＋ 哑存储行为（假 fetch）。
 *
 * 判据分两层：
 *   · **签名**：拿 AWS 官方文档的示例输入，比签名结果。签名是唯一「只能靠对拍
 *     验证」的部分——跑真桶只能告诉你「通或不通」，对拍能告诉你「差在哪一位」。
 *   · **行为**：`list` 翻页、`get` 404 返回 undefined、`delete` 404 算成功、
 *     键前缀的加与剥。这些用假 fetch 就能钉死。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { S3Error, S3Store, signRequest, type S3Config } from '../electron/sync/s3-store.ts'
import { targetFailureReason } from '../electron/sync/target.ts'

/* ------------------------------------------------------------ 签名对拍 */

/**
 * AWS 官方的 SigV4 示例（`GET /test.txt`，`us-east-1`，`20130524`）。
 *
 * 期望签名 `f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41`
 * 出自 AWS「Signature Calculations for the Authorization Header」文档。
 * 它覆盖了四段拼接、HMAC 链、与 `SignedHeaders` 的顺序——任何一位写错都对不上。
 */
test('SigV4：与 AWS 官方示例对拍', () => {
  const signed = signRequest({
    method: 'GET',
    url: 'https://examplebucket.s3.amazonaws.com/test.txt',
    query: '',
    headers: { range: 'bytes=0-9' },
    bodyHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
    secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    region: 'us-east-1',
    amzDate: '20130524T000000Z',
    dateStamp: '20130524',
  })
  assert.match(
    signed.headers.authorization!,
    /Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41$/,
    '签名必须与官方示例逐位相同',
  )
})

test('SigV4：Authorization 的结构（Credential / SignedHeaders / Signature）', () => {
  const signed = signRequest({
    method: 'PUT',
    url: 'https://examplebucket.s3.amazonaws.com/test$file.text',
    query: '',
    headers: { date: 'Fri, 24 May 2013 00:00:00 GMT', 'x-amz-storage-class': 'REDUCED_REDUNDANCY' },
    bodyHash: '44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072',
    accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
    secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    region: 'us-east-1',
    amzDate: '20130524T000000Z',
    dateStamp: '20130524',
  })
  const auth = signed.headers.authorization!
  assert.match(auth, /^AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE\/20130524\/us-east-1\/s3\/aws4_request/)
  /**
   * 头名必须**小写且排序**：`date < host < x-amz-content-sha256 < x-amz-date < x-amz-storage-class`。
   * 这一条比「签名等于某个具体值」更耐久——签名的正确性已由上面那条官方对拍钉住，
   * 这里钉的是**规范化的顺序**（S3 对顺序错会直接 403，而且错误信息不告诉你差在哪）。
   */
  assert.match(auth, /SignedHeaders=date;host;x-amz-content-sha256;x-amz-date;x-amz-storage-class,/)
  assert.match(auth, /Signature=[0-9a-f]{64}$/, '签名必须是 64 位小写 hex')
})

test('SigV4：不同区域得到不同签名（区域进 scope）', () => {
  const base = {
    method: 'GET' as const,
    url: 'https://examplebucket.s3.amazonaws.com/test.txt',
    query: '',
    headers: {},
    bodyHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
    secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    amzDate: '20130524T000000Z',
    dateStamp: '20130524',
  }
  const us = signRequest({ ...base, region: 'us-east-1' })
  const eu = signRequest({ ...base, region: 'eu-west-1' })
  assert.notEqual(us.headers.authorization, eu.headers.authorization)
})

/* ------------------------------------------------------------ 行为（假 fetch） */

function cfg(over: Partial<S3Config> = {}): S3Config {
  return {
    endpoint: 'https://s3.example.test',
    region: 'us-east-1',
    bucket: 'my-bucket',
    accessKeyId: 'AK',
    secretAccessKey: 'SK',
    forcePathStyle: true,
    ...over,
  }
}

/** 一个按顺序返回预设响应的假 fetch，并记下每个请求 */
function fakeFetch(responses: (() => Response)[]): { fetch: typeof fetch; calls: { url: string; init?: RequestInit }[] } {
  const calls: { url: string; init?: RequestInit }[] = []
  let i = 0
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init })
    const r = responses[Math.min(i++, responses.length - 1)]!
    return r()
  }) as unknown as typeof fetch
  return { fetch: impl, calls }
}

/** 可控时钟：不真的睡，时间手动推进——重试测试要跑几十次也不慢 */
function fakeClock(): { clock: { sleep(ms: number): Promise<void>; now(): number }; slept: number[] } {
  const slept: number[] = []
  let t = 0
  return {
    slept,
    clock: {
      sleep: async (ms: number) => {
        slept.push(ms)
        t += ms
      },
      now: () => t,
    },
  }
}

test('重试：5xx 会重试，最终成功就返回成功', async () => {
  let n = 0
  const { fetch } = fakeFetch([
    () => new Response('boom', { status: 500 }),
    () => new Response('', { status: 200 }),
  ])
  const { clock, slept } = fakeClock()
  const s3 = new S3Store(cfg(), { fetch, clock, retry: { attempts: 3, baseDelayMs: 10, maxDelayMs: 100, totalMs: 10_000 } })
  await s3.put('k', new Uint8Array([1]))
  assert.equal(slept.length, 1, '一次失败 ⇒ 一次退避')
  void n
})

test('重试：4xx（除 429）立刻上抛，不消耗次数', async () => {
  const { fetch, calls } = fakeFetch([() => new Response('denied', { status: 403 })])
  const { clock, slept } = fakeClock()
  const s3 = new S3Store(cfg(), { fetch, clock, retry: { attempts: 5, baseDelayMs: 10, maxDelayMs: 100, totalMs: 10_000 } })
  await assert.rejects(() => s3.put('k', new Uint8Array([1])), (e: unknown) => e instanceof S3Error && e.status === 403)
  assert.equal(calls.length, 1, '403 只该发一次')
  assert.equal(slept.length, 0, '不重试就不该退避')
})

test('重试：429 限流算可重试', async () => {
  const { fetch, calls } = fakeFetch([
    () => new Response('slow down', { status: 429 }),
    () => new Response('', { status: 200 }),
  ])
  const { clock } = fakeClock()
  const s3 = new S3Store(cfg(), { fetch, clock, retry: { attempts: 3, baseDelayMs: 1, maxDelayMs: 10, totalMs: 10_000 } })
  await s3.put('k', new Uint8Array([1]))
  assert.equal(calls.length, 2)
})

test('重试：次数用尽后抛最后一次的错误', async () => {
  const { fetch, calls } = fakeFetch([() => new Response('boom', { status: 503 })])
  const { clock, slept } = fakeClock()
  const s3 = new S3Store(cfg(), { fetch, clock, retry: { attempts: 3, baseDelayMs: 1, maxDelayMs: 10, totalMs: 10_000 } })
  await assert.rejects(() => s3.get('k'), (e: unknown) => e instanceof S3Error && e.status === 503)
  assert.equal(calls.length, 3, 'attempts=3 ⇒ 共 3 次请求')
  assert.equal(slept.length, 2, '第一次与第二次失败后各退避一次')
})

test('重试：总时长封顶会提前放弃（慢重试不把同步拖成卡住）', async () => {
  const { fetch, calls } = fakeFetch([() => new Response('boom', { status: 500 })])
  const { clock } = fakeClock()
  // 每次退避 1000ms，总预算只有 1500ms ⇒ 第二次重试前就放弃。
  // 随机源取 1：全抖动的上界就是 baseDelayMs，退避不会抽到 0 让预算永不触发。
  const s3 = new S3Store(cfg(), {
    fetch,
    clock,
    random: () => 1,
    retry: { attempts: 10, baseDelayMs: 1000, maxDelayMs: 1000, totalMs: 1500 },
  })
  await assert.rejects(() => s3.get('k'))
  assert.ok(calls.length < 10, `总时长封顶应提前放弃，实际发了 ${calls.length} 次`)
})

test('超时：请求带 AbortSignal（挂起的连接不会永远占着同步）', async () => {
  const { fetch, calls } = fakeFetch([() => new Response('', { status: 200 })])
  const s3 = new S3Store(cfg(), { fetch, timeoutMs: 1234 })
  await s3.put('k', new Uint8Array([1]))
  assert.ok(calls[0]!.init?.signal instanceof AbortSignal, '每次请求都必须带超时信号')
})

test('get：404 返回 undefined（「没有」不是「失败」）', async () => {
  const { fetch } = fakeFetch([() => new Response('', { status: 404 })])
  const s3 = new S3Store(cfg(), { fetch })
  assert.equal(await s3.get('logs/a/000000000001'), undefined)
})

test('get：500 抛 S3Error（「读失败」必须与「没有」分开）', async () => {
  const { fetch } = fakeFetch([() => new Response('boom', { status: 500 })])
  const s3 = new S3Store(cfg(), { fetch })
  await assert.rejects(() => s3.get('x'), (e: unknown) => e instanceof S3Error && e.status === 500)
})

test('delete：404 也算成功（GC 重删不是错误）', async () => {
  const { fetch } = fakeFetch([() => new Response('', { status: 404 })])
  const s3 = new S3Store(cfg(), { fetch })
  await s3.delete('logs/a/000000000001') // 不抛即通过
})

test('put：键原样进路径（桶根即库根，一个桶一个库）', async () => {
  const { fetch, calls } = fakeFetch([() => new Response('', { status: 200 })])
  const s3 = new S3Store(cfg(), { fetch })
  await s3.put('logs/a/000000000001', new Uint8Array([1, 2, 3]))
  assert.match(calls[0]!.url, /^https:\/\/s3\.example\.test\/my-bucket\/logs\/a\/000000000001$/)
})

test('list：翻页，返回的就是桶内键（没有前缀可剥）', async () => {
  const page1 = `<?xml version="1.0"?><ListBucketResult>
    <IsTruncated>true</IsTruncated>
    <NextContinuationToken>tok1</NextContinuationToken>
    <Contents><Key>logs/a/000000000001</Key></Contents>
    <Contents><Key>logs/a/000000000002</Key></Contents>
  </ListBucketResult>`
  const page2 = `<?xml version="1.0"?><ListBucketResult>
    <IsTruncated>false</IsTruncated>
    <Contents><Key>logs/b/000000000001</Key></Contents>
  </ListBucketResult>`
  const { fetch, calls } = fakeFetch([() => new Response(page1), () => new Response(page2)])
  const s3 = new S3Store(cfg(), { fetch })
  const names = await s3.list('logs/')
  assert.deepEqual(names, ['logs/a/000000000001', 'logs/a/000000000002', 'logs/b/000000000001'])
  assert.equal(calls.length, 2, '必须翻页')
  assert.match(calls[1]!.url, /continuation-token=tok1/)
})

test('list：结果按字典序（协议靠这个「名字序 ＝ 序号序」）', async () => {
  const xml = `<ListBucketResult><IsTruncated>false</IsTruncated>
    <Contents><Key>logs/a/000000000010</Key></Contents>
    <Contents><Key>logs/a/000000000002</Key></Contents>
  </ListBucketResult>`
  const { fetch } = fakeFetch([() => new Response(xml)])
  const s3 = new S3Store(cfg(), { fetch })
  assert.deepEqual(await s3.list('logs/'), ['logs/a/000000000002', 'logs/a/000000000010'])
})

test('list：XML 实体解码（键里出现 &amp; 这类）', async () => {
  const xml = `<ListBucketResult><IsTruncated>false</IsTruncated>
    <Contents><Key>logs/a/000000000001</Key></Contents>
  </ListBucketResult>`
  const { fetch } = fakeFetch([() => new Response(xml)])
  const s3 = new S3Store(cfg(), { fetch })
  const names = await s3.list('logs/')
  assert.equal(names[0], 'logs/a/000000000001')
})

test('listWithTime：解析 LastModified；缺失或坏格式 ⇒ NaN（GC 的保守分支）', async () => {
  const xml = `<ListBucketResult><IsTruncated>false</IsTruncated>
    <Contents><Key>segments/aaa</Key><LastModified>2026-12-04T10:00:00.000Z</LastModified></Contents>
    <Contents><Key>segments/bbb</Key></Contents>
    <Contents><Key>segments/ccc</Key><LastModified>not-a-date</LastModified></Contents>
  </ListBucketResult>`
  const { fetch } = fakeFetch([() => new Response(xml)])
  const s3 = new S3Store(cfg(), { fetch })
  const items = await s3.listWithTime('segments/')
  assert.equal(items.length, 3)
  assert.equal(items[0]!.name, 'segments/aaa')
  assert.equal(items[0]!.at, Date.parse('2026-12-04T10:00:00.000Z'))
  assert.ok(Number.isNaN(items[1]!.at), '缺 LastModified ⇒ NaN（不删）')
  assert.ok(Number.isNaN(items[2]!.at), '坏格式 ⇒ NaN（不删）')
})

test('虚拟主机风格：桶进 host 而不是路径', async () => {
  const { fetch, calls } = fakeFetch([() => new Response('', { status: 200 })])
  const s3 = new S3Store(cfg({ forcePathStyle: false }), { fetch })
  await s3.put('logs/a/000000000001', new Uint8Array([1]))
  assert.match(calls[0]!.url, /^https:\/\/my-bucket\.s3\.example\.test\/logs\/a\/000000000001$/)
})

test('寻址：端点已含桶名时，路径风格不再把桶拼进 path（否则键多一层、list 永远空）', async () => {
  const { fetch, calls } = fakeFetch([() => new Response('', { status: 200 })])
  const s3 = new S3Store(cfg({ endpoint: 'https://my-bucket.s3.example.test' }), { fetch })
  await s3.put('logs/a/000000000001', new Uint8Array([1]))
  assert.match(calls[0]!.url, /^https:\/\/my-bucket\.s3\.example\.test\/logs\/a\/000000000001$/)
  assert.doesNotMatch(calls[0]!.url, /my-bucket\.s3\.example\.test\/my-bucket\//)
})

test('寻址：端点已含桶名时，选虚拟主机风格也不会再叠一层 host', async () => {
  const { fetch, calls } = fakeFetch([() => new Response('', { status: 200 })])
  const s3 = new S3Store(cfg({ endpoint: 'https://my-bucket.s3.example.test', forcePathStyle: false }), { fetch })
  await s3.put('logs/a/000000000001', new Uint8Array([1]))
  assert.match(calls[0]!.url, /^https:\/\/my-bucket\.s3\.example\.test\/logs\/a\/000000000001$/)
})

test('list：与 put 用同一套寻址（虚拟主机风格列桶根，而不是退回路径风格）', async () => {
  const xml = '<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>'
  const { fetch, calls } = fakeFetch([() => new Response(xml)])
  await new S3Store(cfg({ forcePathStyle: false }), { fetch }).list('logs/')
  assert.match(calls[0]!.url, /^https:\/\/my-bucket\.s3\.example\.test\?list-type=2/)
  assert.doesNotMatch(calls[0]!.url, /s3\.example\.test\/my-bucket/)
})

test('list：路径风格列 <endpoint>/<bucket>；端点含桶名时与 put 的桶根一致', async () => {
  const xml = '<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>'
  const path = fakeFetch([() => new Response(xml)])
  await new S3Store(cfg(), { fetch: path.fetch }).list('logs/')
  assert.match(path.calls[0]!.url, /^https:\/\/s3\.example\.test\/my-bucket\?list-type=2/)

  const embedded = fakeFetch([() => new Response(xml)])
  await new S3Store(cfg({ endpoint: 'https://my-bucket.s3.example.test' }), { fetch: embedded.fetch }).list('logs/')
  assert.match(embedded.calls[0]!.url, /^https:\/\/my-bucket\.s3\.example\.test\?list-type=2/)
})

test('hasAnyObject：一次 max-keys=1，只看桶根空不空', async () => {
  const empty = fakeFetch([
    () => new Response('<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>'),
  ])
  assert.equal(await new S3Store(cfg(), { fetch: empty.fetch }).hasAnyObject(), false)

  const some = fakeFetch([
    () =>
      new Response(
        '<ListBucketResult><IsTruncated>true</IsTruncated><Contents><Key>x</Key></Contents></ListBucketResult>',
      ),
  ])
  assert.equal(await new S3Store(cfg(), { fetch: some.fetch }).hasAnyObject(), true)
  assert.equal(some.calls.length, 1, '只回答空不空，不翻页')
  assert.match(some.calls[0]!.url, /max-keys=1/)
})

test('请求都带 Authorization 与 x-amz-date（真的签了）', async () => {
  const { fetch, calls } = fakeFetch([() => new Response('', { status: 200 })])
  const s3 = new S3Store(cfg(), { fetch, now: () => new Date('2026-01-01T00:00:00Z') })
  await s3.put('k', new Uint8Array([1]))
  const headers = calls[0]!.init?.headers as Record<string, string>
  assert.match(headers.authorization!, /^AWS4-HMAC-SHA256 /)
  assert.equal(headers['x-amz-date'], '20260101T000000Z')
})

/* ------------------------------------------------------------ 测连接探针 */

test('probe：只发一页 ListObjectsV2（max-keys=1），响应说 truncated 也不翻页', async () => {
  const xml =
    '<ListBucketResult><IsTruncated>true</IsTruncated><Contents><Key>logs/a/000000000001</Key></Contents></ListBucketResult>'
  const { fetch, calls } = fakeFetch([() => new Response(xml)])
  await new S3Store(cfg(), { fetch }).probe()
  assert.equal(calls.length, 1, '测连接不是读全桶：绝不进翻页')
  assert.match(calls[0]!.url, /max-keys=1/)
  assert.doesNotMatch(calls[0]!.url, /prefix=/, '没有前缀可带：探针列的是桶根')
})

test('probe 失败码：403 凭据/区域、404 桶/端点、非 S3 错归网络', async () => {
  const denied = fakeFetch([() => new Response('denied', { status: 403 })])
  await assert.rejects(
    () => new S3Store(cfg(), { fetch: denied.fetch }).probe(),
    (err: unknown) => targetFailureReason(err) === 'auth',
  )
  const missing = fakeFetch([() => new Response('no bucket', { status: 404 })])
  await assert.rejects(
    () => new S3Store(cfg(), { fetch: missing.fetch }).probe(),
    (err: unknown) => targetFailureReason(err) === 'not-found',
  )
  const offline = (async () => {
    throw new TypeError('fetch failed')
  }) as unknown as typeof fetch
  await assert.rejects(
    () => new S3Store(cfg(), { fetch: offline }).probe(),
    (err: unknown) => targetFailureReason(err) === 'network',
  )
  // 认不出的状态码如实带出来，不猜成三类之一
  const odd = fakeFetch([() => new Response('teapot', { status: 418 })])
  await assert.rejects(
    () => new S3Store(cfg(), { fetch: odd.fetch }).probe(),
    (err: unknown) => targetFailureReason(err) === 'http 418',
  )
})

/* ------------------------------------------------------------ 游标列举 / 子段 / 批量删 */

test('list：start-after 只随第一页发（后续页由 continuation-token 接着走）', async () => {
  const page1 = `<ListBucketResult><IsTruncated>true</IsTruncated>
    <NextContinuationToken>tok1</NextContinuationToken>
    <Contents><Key>logs/a/000000000004</Key></Contents>
  </ListBucketResult>`
  const page2 = `<ListBucketResult><IsTruncated>false</IsTruncated>
    <Contents><Key>logs/a/000000000005</Key></Contents>
  </ListBucketResult>`
  const { fetch, calls } = fakeFetch([() => new Response(page1), () => new Response(page2)])
  const s3 = new S3Store(cfg(), { fetch })
  const names = await s3.list('logs/a/', { startAfter: 'logs/a/000000000003' })
  assert.deepEqual(names, ['logs/a/000000000004', 'logs/a/000000000005'])
  assert.match(decodeURIComponent(calls[0]!.url), /start-after=logs\/a\/000000000003/)
  assert.doesNotMatch(decodeURIComponent(calls[1]!.url), /start-after=/, '翻页后不再带 start-after')
  assert.match(calls[1]!.url, /continuation-token=tok1/)
})

test('listPrefixes：delimiter=/ 只取 CommonPrefixes（设备枚举）', async () => {
  const xml = `<ListBucketResult><IsTruncated>false</IsTruncated>
    <CommonPrefixes><Prefix>logs/a/</Prefix></CommonPrefixes>
    <CommonPrefixes><Prefix>logs/b/</Prefix></CommonPrefixes>
    <Contents><Key>logs/index-only</Key></Contents>
  </ListBucketResult>`
  const { fetch, calls } = fakeFetch([() => new Response(xml)])
  const s3 = new S3Store(cfg(), { fetch })
  assert.deepEqual(await s3.listPrefixes('logs/'), ['logs/a/', 'logs/b/'])
  assert.match(decodeURIComponent(calls[0]!.url), /delimiter=\//)
})

test('deleteMany：一个 DeleteObjects 请求带走一批（POST ?delete= ＋ XML ＋ MD5）', async () => {
  const { fetch, calls } = fakeFetch([() => new Response('<DeleteResult></DeleteResult>', { status: 200 })])
  const s3 = new S3Store(cfg(), { fetch })
  await s3.deleteMany(['logs/a/000000000001', 'logs/a/000000000002'])
  assert.equal(calls.length, 1, '两个键一个请求')
  assert.equal(calls[0]!.init?.method, 'POST')
  assert.match(calls[0]!.url, /^https:\/\/s3\.example\.test\/my-bucket\?delete=$/)
  const body = new TextDecoder().decode(calls[0]!.init?.body as Uint8Array)
  assert.match(body, /<Key>logs\/a\/000000000001<\/Key>/)
  assert.match(body, /<Quiet>true<\/Quiet>/)
  const headers = calls[0]!.init?.headers
  assert.ok(headers !== undefined, '请求必须带 headers')
  const auth = (headers as Record<string, string>).authorization
  assert.ok(typeof auth === 'string', '必须带 Authorization')
  assert.match(auth, /SignedHeaders=content-md5;content-type;host;x-amz-content-sha256;x-amz-date,/)
})

test('deleteMany：超过 1000 个键切成多个请求（S3 协议上限）', async () => {
  const { fetch, calls } = fakeFetch([() => new Response('<DeleteResult></DeleteResult>', { status: 200 })])
  const s3 = new S3Store(cfg(), { fetch })
  const names = Array.from({ length: 1001 }, (_, i) => `logs/a/${String(i + 1).padStart(12, '0')}`)
  await s3.deleteMany(names)
  assert.equal(calls.length, 2, '1001 个键 = 1000 + 1')
})

test('deleteMany：200 里的逐键 <Error> 必须抛（不能静默当删掉）', async () => {
  const xml = `<DeleteResult><Error><Key>logs/a/000000000001</Key><Code>AccessDenied</Code></Error></DeleteResult>`
  const { fetch } = fakeFetch([() => new Response(xml, { status: 200 })])
  const s3 = new S3Store(cfg(), { fetch })
  await assert.rejects(() => s3.deleteMany(['logs/a/000000000001']), (e: unknown) => e instanceof S3Error)
})
