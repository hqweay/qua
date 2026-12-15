/**
 * 输入记号的判据：**哪一行字算一枚 markdown 记号**。
 *
 * 这组测试守的是两半：**该吃**（`>`／`》`／`＞`、` ```js `）与**不该吃**
 * （散文里的 `>`、行内反引号、围栏后面跟字）。误吃比不吃贵得多——不吃只是多按一次
 * 菜单，误吃是把用户的正文变成一个他没想到的形状。
 *
 * 各记号的**边界不同**（空格／Enter／逐字第三笔）不在这个文件里：判据只回答
 * 「这行是不是记号」，「什么时候问」是编辑层的事。这里只钉形状。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { dividerMarkerOf, fenceMarkerOf, headingMarkerOf, immediateDividerMarkerOf, listMarkerOf, quoteMarkerOf } from '../src/core/markdown/input-rule.ts'

test('标题记号：1–6 个井号才算；井号数只表示用户以为的级别', () => {
  assert.deepEqual(headingMarkerOf('#'), { hashes: 1 })
  assert.deepEqual(headingMarkerOf('######'), { hashes: 6 })
  assert.deepEqual(headingMarkerOf(' ### '), { hashes: 3 }, '记号外面可以有空白')
  assert.equal(headingMarkerOf('#######'), null, '七级不存在')
  assert.equal(headingMarkerOf('# 标题'), null, '井号后面还有字 ⇒ 不是一枚记号')
  assert.equal(headingMarkerOf('##x'), null)
})

test('列表记号：任意数字+./) 是编号（起始数照写）；-／*／+ 是项目符号', () => {
  assert.deepEqual(listMarkerOf('1.'), { style: 'ol', start: 1 })
  assert.deepEqual(listMarkerOf('1)'), { style: 'ol', start: 1 })
  assert.deepEqual(listMarkerOf('2.'), { style: 'ol', start: 2 }, '与粘贴从首项取起始数同一份判据；_start 只被段首项读')
  assert.deepEqual(listMarkerOf('-'), { style: 'ul' })
  assert.deepEqual(listMarkerOf('*'), { style: 'ul' })
  assert.deepEqual(listMarkerOf('+'), { style: 'ul' })
  assert.equal(listMarkerOf('- 项'), null)
  assert.equal(listMarkerOf('a'), null)
})

test('列表记号：全角与混写是同一记号（中文输入法打不出半角时不另立形状）', () => {
  assert.deepEqual(listMarkerOf('７．'), { style: 'ol', start: 7 }, '全角数字+全角点')
  assert.deepEqual(listMarkerOf('１２）'), { style: 'ol', start: 12 }, '全角括号')
  assert.deepEqual(listMarkerOf('1、'), { style: 'ol', start: 1 }, '顿号与点同一记号')
  assert.deepEqual(listMarkerOf('１2.'), { style: 'ol', start: 12 }, '半/全角数字混写')
  assert.deepEqual(listMarkerOf('１。'), { style: 'ol', start: 1 }, '中文输入法打 . 键出的句号同形')
  assert.deepEqual(listMarkerOf('７。'), { style: 'ol', start: 7 })
  assert.deepEqual(listMarkerOf(' １． '), { style: 'ol', start: 1 }, '记号外空白（含全角空格）照旧')
  assert.equal(listMarkerOf('１２３４５６７８９０．'), null, '超过 9 位不是标记（CommonMark 上限）')
  assert.equal(listMarkerOf('３．５'), null, '小数不是标记')
})

test('引述记号：三种写法都算（中文标点态打不出半角 `>`）', () => {
  assert.equal(quoteMarkerOf('>'), true)
  assert.equal(quoteMarkerOf('》'), true, '拼音态 shift+. 出书名号')
  assert.equal(quoteMarkerOf('＞'), true, '全角态出全角大于号')
})

test('引述记号：记号外面可以有空白（半角/全角空格都算）', () => {
  assert.equal(quoteMarkerOf(' > '), true)
  assert.equal(quoteMarkerOf('\u3000>\u3000'), true, '全角空格')
  assert.equal(quoteMarkerOf('\t>\n'), true, '换行与制表符也是空白')
})

test('引述记号：记号后面还有字 ⇒ 不是（那是已经写好的一条引述正文）', () => {
  assert.equal(quoteMarkerOf('> 引用一段话'), false)
  assert.equal(quoteMarkerOf('>>'), false, '连续两个 `>` 不是一枚记号')
  assert.equal(quoteMarkerOf('> #标签'), false)
})

test('引述记号：别的字符不算记号', () => {
  assert.equal(quoteMarkerOf(''), false)
  assert.equal(quoteMarkerOf(' '), false)
  assert.equal(quoteMarkerOf('-'), false, '列表记号不在这一刀的判据里')
  assert.equal(quoteMarkerOf('→'), false, '箭头不是大于号')
  assert.equal(quoteMarkerOf('"'), false)
})

test('围栏记号：整行只有围栏（长短都可）', () => {
  assert.deepEqual(fenceMarkerOf('```'), { mark: '```' })
  assert.deepEqual(fenceMarkerOf('````'), { mark: '````' })
  assert.deepEqual(fenceMarkerOf('~~~'), { mark: '~~~' })
  assert.deepEqual(fenceMarkerOf('  ```  '), { mark: '```' }, '前后空白不算内容')
})

test('围栏记号：带语言（别名与特殊字符照收，归一在写侧）', () => {
  assert.deepEqual(fenceMarkerOf('```js'), { mark: '```', lang: 'js' })
  assert.deepEqual(fenceMarkerOf('```JavaScript'), { mark: '```', lang: 'JavaScript' })
  assert.deepEqual(fenceMarkerOf('```c++'), { mark: '```', lang: 'c++' }, '`+` 在语言字符集里')
  assert.deepEqual(fenceMarkerOf('```c#'), { mark: '```', lang: 'c#' }, '`#` 在语言字符集里')
  assert.deepEqual(fenceMarkerOf('```asp.net'), { mark: '```', lang: 'asp.net' }, '`.` 在语言字符集里')
  assert.deepEqual(fenceMarkerOf('```objective-c'), { mark: '```', lang: 'objective-c' })
})

test('围栏记号：围栏后面还跟着别的东西 ⇒ 不是（行内代码段与围栏的分界是占满整行）', () => {
  assert.equal(fenceMarkerOf('```js 例子'), null, '围栏后面跟字 ⇒ 行内代码，不是围栏')
  assert.equal(fenceMarkerOf('例子 ```'), null)
  assert.equal(fenceMarkerOf('a ``` js'), null)
})

test('围栏记号：不足三个、混用两种标记都不算', () => {
  assert.equal(fenceMarkerOf('``'), null)
  assert.equal(fenceMarkerOf('`'), null, '单反引号是行内代码的另一半')
  assert.equal(fenceMarkerOf('`` `'), null)
  assert.equal(fenceMarkerOf('``` ~~~'), null, '一行里两种标记不是一段围栏')
})

test('围栏记号：语言字符集之外的符号不算语言（整行就不成立）', () => {
  assert.equal(fenceMarkerOf('```js;'), null)
  assert.equal(fenceMarkerOf('```js 1'), null, '空格之后还有东西 ⇒ 不是围栏行')
})

test('分割线记号：整行三个及以上同一种连字符（与粘贴解析的 hr 同一组）', () => {
  assert.equal(dividerMarkerOf('---'), true)
  assert.equal(dividerMarkerOf('----'), true, '更长的连写也还是分割线')
  assert.equal(dividerMarkerOf('***'), true, '`***` 整行是 thematic break，不是强调')
  assert.equal(dividerMarkerOf('___'), true)
  assert.equal(dividerMarkerOf('  ---  '), true, '记号外面可以有空白')
  assert.equal(dividerMarkerOf('\u3000---\u3000'), true, '全角空白也是空白')
})

test('分割线立即记号：逐字第三笔恰好三枚同种字符才算（问的是预期文本）', () => {
  assert.equal(immediateDividerMarkerOf('---'), true, '第三笔落下去的预期文本')
  assert.equal(immediateDividerMarkerOf('***'), true)
  assert.equal(immediateDividerMarkerOf('___'), true)
  assert.equal(immediateDividerMarkerOf('  ---'), true, '记号外面可以有空白')
  assert.equal(immediateDividerMarkerOf('--'), false, '第二笔还不是')
  assert.equal(immediateDividerMarkerOf('----'), false, '第四笔走 Enter 兜底的 ≥3，不归逐字这条')
  assert.equal(immediateDividerMarkerOf('--*'), false, '必须是同一种字符')
  assert.equal(immediateDividerMarkerOf('a--'), false, '前面有正文不是记号')
  assert.equal(immediateDividerMarkerOf('---x'), false, '后面跟字不是记号')
})

test('分割线记号：混字符、不足三个、后面跟字都不算', () => {
  assert.equal(dividerMarkerOf('--'), false)
  assert.equal(dividerMarkerOf('-*-'), false, '必须是同一种字符')
  assert.equal(dividerMarkerOf('--- 一句话'), false, '散文里的连字符不是分割线')
  assert.equal(dividerMarkerOf('a ---'), false)
  assert.equal(dividerMarkerOf('—'), false, '破折号不是连字符')
  assert.equal(dividerMarkerOf(''), false)
})
