/**
 * **种子里的样本资产**：一张真的 PNG（96×60）＋ 一张刻意缺失的 hash。
 *
 * 为什么内置真字节而不是程序生成的渐变图：`missing` 是**状态**，不是默认样子。
 * 如果种子里的图全都指向不存在的 hash，默认演示看起来就像「资产库坏了」，
 * 而用户没有任何办法让它们变好——那样连「图能显示」这件事都验不到。
 *
 * 为什么字节放这里、hash 写死：`seedWorkspace()` 是同步的（夹具与单测都要同步造库），
 * 而 hash 要现算才是真的。两边的连接点是 `tests/assets.test.ts` 的一条断言：
 * `sha256Hex(SEED_ASSET_BYTES) === SEED_ASSET_HASH`。写错了那条会红，不会静默变成 missing。
 *
 * ⚠️ 同一份字节可以被多枚 run 引用（不同 `label`）：这正是内容寻址要演示的去重。
 */
import { MAX_IMAGE_BYTES, isAssetHash } from '../infra/assets.ts'

/** 样本 PNG（96×60，纯色块画的「草图」）：base64 而非二进制文件，夹具才能同步 import。 */
const SEED_ASSET_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAGAAAAA8CAIAAAAWtijjAAAAjElEQVR42u3ZMRHAIAxAUeQggqEK0FOx6KDHhoNeBxhC391X8BYSkvoz9FJCAAgQIECAAAEKWb7bxwCtBipXPSBAgAABAvRPIM88IECAAAECBMg2Hy1AgNYBbfxyBQQIkKuGsw8gQIAAARIgg+K2kRIQIECAAEUEEiBAgAABAgQIECABAgQIECBARzYB/ny/5OUmDAQAAAAASUVORK5CYII='

/** 样本字节（`sha256Hex` 的输入；也是入库时被 `put` 的那一份）。 */
export function seedAssetBytes(): Uint8Array {
  const bin = atob(SEED_ASSET_PNG_BASE64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/** 样本字节的 SHA-256（由 `tests/assets.test.ts` 现算核对）。 */
export const SEED_ASSET_HASH = '6743b62328fe8d48b0c214a92a89ebcc6b2426b1e64f1f5916bc056169432d12'

/** 样本的显示尺寸（与 PNG 头一致；run 上的 `w/h` 就是它）。 */
export const SEED_ASSET_W = 96
export const SEED_ASSET_H = 60

/**
 * 刻意缺失的 hash：**库里没有这份字节**。
 *
 * 它必须是合法形状（64 位小写 hex）且不等于样本 hash —— 否则「缺失」会退化成
 * 「形状非法」，而形状校验是另一条断言的事。这里用一个内容上永远不会出现的值。
 */
export const MISSING_ASSET_HASH = '00000000000000000000000000000000000000000000000000000000000000ff'

/** 样本字节没超过入库上限（同一条上限也管粘贴；种子里不该有「只有种子能过」的例外）。 */
export const SEED_ASSET_WITHIN_LIMIT = seedAssetBytes().byteLength <= MAX_IMAGE_BYTES

/** 两个 hash 都得是合法地址（种子造错了会让「缺失」变成「形状坏」）。 */
export const SEED_ASSET_HASHES_VALID = isAssetHash(SEED_ASSET_HASH) && isAssetHash(MISSING_ASSET_HASH)

/* ------------------------------------------------------------ 样本书（EPUB） */

/**
 * **种子里的样本书**：一本真的 EPUB（两章样章，2.6 KB）。
 *
 * 为什么必须是真字节：书卡的「可点进阅读面」与 `{asset:'book'}` 查询都认
 * **资产索引里的 mime**，写一个假 hash 只会得到一张「缺失书卡」——
 * 那不是书的样本，是坏数据的样子。字节与 hash 的连接点同图片那条：
 * `tests/assets.test.ts` 现算核对 `sha256Hex(seedBookBytes()) === SEED_BOOK_HASH`，
 * 写错就红，不会静默变成 missing。
 *
 * 章节正文就是种子叙事里引的那两句（「笔记的价值在连接，不在收藏」），
 * 摘录样本的 `_cite` 位置正好落在第一章第一段——出处 chip 点开就能回跳。
 */
const SEED_BOOK_EPUB_BASE64 =
  'UEsDBBQAAAAAAAAAIQBvYassFAAAABQAAAAIAAAAbWltZXR5cGVhcHBsaWNhdGlvbi9lcHViK3ppcFBLAwQUAAAACAD0GYpdFrWz' +
  '3K4AAAD8AAAAFgAAAE1FVEEtSU5GL2NvbnRhaW5lci54bWxdjsEKwjAQRO/9irBXqdGbhKaCoFcF9QNiutVguhuaVPTvTXso4nFg' +
  '3ryptu/Oixf20TFpWC9XIJAsN47uGq6XQ7mBbV1UlikZR9j/dTNNUcPQk2ITXVRkOowqWcUBqWE7dEhJTTU1j0BdCFH1zKl1HuOY' +
  'frJoB+/LYNJDw3G/O53lCOaZJYcWRIeNM2X6BNRgQvDOmpQPScZbiBmzT3PHRTaCnDTyx1PJ+UNdfAFQSwMEFAAAAAgA9BmKXTLJ' +
  '4ECrAQAAOwMAABEAAABPRUJQUy9jb250ZW50Lm9wZqWTvWrcQBSF+32KYdogjaRAHISkhSQE0qSyG3djzdXuYGk01lztT14gceHG' +
  '2JUbu7YJgRRp/DrxpvMrZHYk7U9IEQioGO6c8525B5SMF1VJZtAYWauUhn5ACai8FlJNUnp0+N57TcfZKNE8P+UTIFatTEqniDpm' +
  'bD6f+1Lowq+bCYuC4IDVuqCkVfKsBU8KUCgLCU1K39T16Yd3dJv00iZlI0KSCpALjrxDxyLf0HXblI4scgYlVJZmWOiHzBmtVeTx' +
  'NoNIsYnJzlruGQDhndhBwvaEWzNKLCH7eXG3Ov+8urlcPVz9+vrt6fv18+OXp9sfq/vb58dzZ+6EG1/J1aS1bWSfpt7bj06xGXWi' +
  '9VJEN7WGBpcpFTlCU5m4sr3aJwiaRUH0ygsjLwwOgyB233HC1jZXChta6SriShZgsIdLhMptq/iMkmkDhTv6iylWJSUVCMk9XGpI' +
  'Kde6lDlHWzlz1y8Wa0n/Mgmmg7A/yXkQDmR7/HfyX0DRFhT9D8iYAWRwWYLvBrsghAWy9ZT1Fe60lhgtFewwLchihwX34vauooHW' +
  'AxLW/wnZ6DdQSwMEFAAAAAgA9BmKXUaCOT4GAQAAYAEAAA8AAABPRUJQUy9uYXYueGh0bWxdkLFOwzAURfd+hfHeOCkDJHpxh8IK' +
  'DCyMbuI0kVzbStymZeIDEAMSExICISaqzgip4mdow2dgJ0thsfXsc3yvDMPFVKA5L6tCyRgHno8Rl4lKCzmJ8cxk/WM8pD04ODkf' +
  'XV5dnKLcTIWd3YasKqsY58boiJC6rr360FPlhARhGJKFY3AHRVzPxn/IItVZyw58/4goXbVkJJjLvc77ozPsYjhLKZjCCE6bx/V2' +
  '8wCkm4C0dz0Yq3RJQbI5chmRWWoeY6MSTEG5pqKgwFBe8izGiR94XS3arFbfHzfN+zP6+Xra3b0BYfZNC/83BvvG560ztpv73cvr' +
  'nkFsEhDbwa5tH3vUfdQvUEsDBBQAAAAIAPQZil1CoGrl9QEAAKsCAAAPAAAAT0VCUFMvYzAxLnhodG1sbVJNbxJBGL7zK9a5l5V4' +
  'ETJsD9WrevDikcK0S9zChp0KeNoU5aN8NbSm9kMLYqPShhpLyxZp+THuO+ye+hd8l21IY0w2mZ1nno/3nXfoYm5Nk96wjJFMp6Ik' +
  'FHxIJJaKpxPJ1GqUrPOVhcdkUQnQB0+eL7189eKppPI1DffeIqE0ZUSJyrkekeVsNhvMPgqmM6tyKBwOyzmPQzxSRIt5bm/VhaVn' +
  'xBOzWEKhPMk1pkxPT23LnJ60JWfyWTSOqezjVEumXksZpkWJwfMaM1TGOJF4XmdRwlmOy3HDIJKaYSt3jKAHyAqVZ/YBupxO5BVq' +
  'sDjH1iSmry9HfHVcjemcZYhC1dB/8hEMUB0Pdpz+z+n+O/v3EMwxHH73Cbfjmm3VcSt2Lp3d5h9zg8r6TIE+MG5DvTOtlKC4Z1tV' +
  '8elY7F5Csyc+nuGpbfVgcgFfB7fjA+gXoFWD8gkm+BK0dy6GKMEEd6M7J4tKHcYmfKu6HyZQGkG5CEPk7MN2z090BkfOAPk39k0V' +
  'tf/g0Ky7P87v4349zvDMmZTulQ/vy/OqPXqxLgrnwmzYV2W4bolOF7n+D6qRCf2afVWFrYZ3RyMvWWxuup0RjJrulzaYLc/EsvDz' +
  'u/fvxi1ci18dcVhBB1He8ro3j6DZnRci300MBzmbICL+m/sLUEsDBBQAAAAIAPQZil1dtp0ItQEAACICAAAPAAAAT0VCUFMvYzAy' +
  'LnhodG1sbVFNTxpBGL7zK6Zzl5H0UsjsetBeaw+99IgwssR12eyOAj1RNBRbRdMGFOMH1Ka1gQiJGLFL5ce48+HJv+AMkJ56mnmf' +
  '9/l45x28UFi3wSbx/GzOMWAsOg8BcVK5dNbJGHCDrs69ggtmBL9YWl589/7ta2DRdVvV+gBK6vgGtCh1Ewjl8/lo/mU052VQLB6P' +
  'o4LmQE1K2Ent9sGaW3wDtZgk0yamWWoTU3S74Z9d0WkB9vcrb19gNMWxnXXWgEdsA/q0aBPfIoRCQIsuMSAlBYpSvg+B5ZHVGSOq' +
  'AWRiNLGP4JVcumhin6Soehog7sZKYqpOWUmXEg+a2Ir9J1+BEeya0zIc7vGjHq8PxEFFHG+LoCrKd0+jXQWGwy/hsMS7bdYL+M69' +
  '6sqbW9V9KJUxcmce3xSFjVpsry12PsnvHd7oKyKrNPl1ndcuxThQZipE/vzIqi12tfU0OhZBU13k+Ezbn7blvQ7UkqOacgiDUnhX' +
  'ZfuNMLhQUfzwlzYc37AfA1FvspNLVjtnJ309Y6P/2KzKcV90JvjVlp6x/FtWSuHws+wNZO/037Botii1v8niFDL96mdQSwMEFAAA' +
  'AAgA9BmKXYjbFABKAAAAVQAAAA8AAABPRUJQUy9zdHlsZS5jc3NLyk+pVKhWSMvPK9FNS8zNzKm0UihOLcpMs1bIycxL1c1IzUzP' +
  'KLFSMNSzsFYoSExJycxLB/JSc60VahUyDGFaizOrUkGKTMASAFBLAQIUAxQAAAAAAAAAIQBvYassFAAAABQAAAAIAAAAAAAAAAAA' +
  'AACAAQAAAABtaW1ldHlwZVBLAQIUAxQAAAAIAPQZil0WtbPcrgAAAPwAAAAWAAAAAAAAAAAAAACAAToAAABNRVRBLUlORi9jb250' +
  'YWluZXIueG1sUEsBAhQDFAAAAAgA9BmKXTLJ4ECrAQAAOwMAABEAAAAAAAAAAAAAAIABHAEAAE9FQlBTL2NvbnRlbnQub3BmUEsB' +
  'AhQDFAAAAAgA9BmKXUaCOT4GAQAAYAEAAA8AAAAAAAAAAAAAAIAB9gIAAE9FQlBTL25hdi54aHRtbFBLAQIUAxQAAAAIAPQZil1C' +
  'oGrl9QEAAKsCAAAPAAAAAAAAAAAAAACAASkEAABPRUJQUy9jMDEueGh0bWxQSwECFAMUAAAACAD0GYpdXbadCLUBAAAiAgAADwAA' +
  'AAAAAAAAAAAAgAFLBgAAT0VCUFMvYzAyLnhodG1sUEsBAhQDFAAAAAgA9BmKXYjbFABKAAAAVQAAAA8AAAAAAAAAAAAAAIABLQgA' +
  'AE9FQlBTL3N0eWxlLmNzc1BLBQYAAAAABwAHAK0BAACkCAAAAAA='

/** 样本书字节（`sha256Hex` 的输入；也是入库时被 `put` 的那一份）。 */
export function seedBookBytes(): Uint8Array {
  const bin = atob(SEED_BOOK_EPUB_BASE64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/** 样本书字节的 SHA-256（由 `tests/assets.test.ts` 现算核对）。 */
export const SEED_BOOK_HASH = '7546063fba9a991b20070faf154955532840921fd93e2ac56d5ddd1bd120420e'

/** 样本书的地址也是合法形状（同图片那条：写错就该红，不是静默 missing）。 */
export const SEED_BOOK_HASH_VALID = isAssetHash(SEED_BOOK_HASH)
