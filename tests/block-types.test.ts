/**
 * 块类型声明的判据：引文与代码块是同一棵骨架树上的两个新类型，
 * 层级不落在块上——树的深度已经是层级，再存一个 level 就是第二真相。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ASSET_ALIGN_PROP,
  ASSET_PROP,
  ASSET_TYPE,
  ASSET_W_PROP,
  CODE_TEXT_PROP,
  CODE_TYPE,
  DEFAULT_BLOCK_TYPE,
  DIVIDER_TYPE,
  EMBED_TYPE,
  LANG_PROP,
  MATH_TYPE,
  assetAlignOf,
  assetOf,
  assetWidthOf,
  blockLabel,
  codeTextOf,
  hasAuthoredName,
  isMachineAssetName,
  linePlaceholderOf,
  nameFieldOf,
  nameRowHidden,
  QUOTE_TYPE,
  TYPE_DECLS,
  canConvertBlockType,
  canWriteText,
  isDividerBlock,
  isLabelLine,
  mkBlock,
  prop,
  setBlockType,
  typeDeclOf,
  verticalCaretOffset,
} from '../src/core/index.ts'
import { systemPropViolation } from '../src/core/props/system-props.ts'
import { MSG, t, type MsgId } from '../src/core/infra/msg.ts'

test('引文是行容器（抬头只读，正文在子块）；代码块正文可写且能跨行', () => {
  assert.equal(TYPE_DECLS[QUOTE_TYPE]?.children, 'content')
  // 抬头只画变体徽章；正文每行一个子块 ⇒ 可单独引用
  assert.equal(TYPE_DECLS[QUOTE_TYPE]?.text, 'readonly')
  assert.notEqual(TYPE_DECLS[QUOTE_TYPE]?.multiline, true)
  assert.equal(TYPE_DECLS[CODE_TYPE]?.children, 'content')
  assert.equal(TYPE_DECLS[CODE_TYPE]?.text, 'editable')
  assert.equal(TYPE_DECLS[CODE_TYPE]?.multiline, true)

  const b = mkBlock('const x = 1', { props: { _type: CODE_TYPE } })
  assert.equal(typeDeclOf(b).multiline, true)
  assert.equal(canConvertBlockType(b), true)
})

test('分割线：一条线可带一句说明——说明是这一行的正文，不是第二个槽', () => {
  const decl = TYPE_DECLS[DIVIDER_TYPE]
  assert.equal(decl?.children, 'none')
  assert.equal(decl?.text, 'editable', '说明就是这一行的话，走同一条内容写路径')
  assert.equal(decl?.line, 'label', '说明是标签不是段落：不拆、不并、不当替换的落点')
  assert.equal(decl?.deleteOnBackspace, true, '空的分割线仍可被下一块退格删掉（判据还要正文空）')

  const empty = mkBlock('', { props: { _type: DIVIDER_TYPE } })
  assert.equal(canWriteText(empty), true)
  assert.equal(isLabelLine(empty), true)
  assert.equal(linePlaceholderOf(empty, false), t('ui.block.captionAddDivider'), '空态措辞走「说明」这一族')

  const named = mkBlock('第二部分', { props: { _type: DIVIDER_TYPE } })
  assert.equal(blockLabel(named), '第二部分', '说明是呈现名：面包屑/搜索读出它，不是「无标题」')
  assert.equal(linePlaceholderOf(named, false), t('ui.block.captionAddDivider'))
})

test('分割线的纵向落点固定在说明末尾：上下方向与入口同读一格；空说明为 0；普通块不规定落点', () => {
  assert.equal(isDividerBlock(mkBlock('', { props: { _type: DIVIDER_TYPE } })), true)
  assert.equal(isDividerBlock(mkBlock('正文')), false)

  const named = mkBlock('第二部分', { props: { _type: DIVIDER_TYPE } })
  assert.equal(verticalCaretOffset(named), 4, '不传方向：有说明停在说明文本之后')
  assert.equal(verticalCaretOffset(named, { dir: 1 }), 4, '向下进入说明：停在说明文本之后')
  assert.equal(verticalCaretOffset(named, { dir: -1 }), 4, '从下一块向上回到说明：同样停在说明文本末尾，不落行首')
  assert.equal(verticalCaretOffset(mkBlock('', { props: { _type: DIVIDER_TYPE } })), 0, '空说明：0 既是开头也是末尾')
  assert.equal(verticalCaretOffset(mkBlock('', { props: { _type: DIVIDER_TYPE } }), { dir: -1 }), 0, '空说明向上也是 0')
  assert.equal(verticalCaretOffset(mkBlock('', { props: { _type: DIVIDER_TYPE } }), { dir: 1 }), 0, '空说明向下也是 0')

  // 加粗等 mark 会把说明拆成多个 run，纵向落点仍是整段 plain 长度（不在 mark 边界停）
  const marked = mkBlock('', { props: { _type: DIVIDER_TYPE } })
  marked.content = [
    { t: 'text', v: '你' },
    { t: 'text', v: '好', marks: { bold: true } },
    { t: 'text', v: '吗' },
  ]
  assert.equal(verticalCaretOffset(marked), 3)
  assert.equal(verticalCaretOffset(marked, { dir: 1 }), 3)
  assert.equal(verticalCaretOffset(marked, { dir: -1 }), 3, '带 mark 的说明向上也落 plain 末尾')

  // 说明里含原子时按 plain 偏移算（原子占 1 格），与选区/光标坐标系同一口径
  const withAtom = mkBlock('', { props: { _type: DIVIDER_TYPE } })
  withAtom.content = [
    { t: 'text', v: '前' },
    { t: 'ref', id: 'x', label: '引用' },
    { t: 'text', v: '后' },
  ]
  assert.equal(verticalCaretOffset(withAtom), 3)
  assert.equal(verticalCaretOffset(withAtom, { dir: -1 }), 3, '含原子的说明向上也落 plain 末尾')

  assert.equal(verticalCaretOffset(mkBlock('普通正文')), null, '普通块保留原规则（浏览器原生列移动/按方向落首尾）')
  assert.equal(verticalCaretOffset(mkBlock('普通正文'), { dir: -1 }), null, '普通块向上不强制落点')
  assert.equal(verticalCaretOffset(mkBlock('普通正文'), { dir: 1 }), null, '普通块向下不强制落点')
  assert.equal(verticalCaretOffset(mkBlock('const x = 1', { props: { _type: CODE_TYPE } })), null)
})

test('类型声明：untitledKey 要么声明、要么在通用回落名单里表态（新类型不许静默漏）', () => {
  // 通用回落名单：没有稳定类型词可铸造的类型，逐个写理由——
  // outline：名字本就来自作者正文，没有类型信息可传；divider：线本身是这一行，
  // 说明是可选旁注——拿它当「提取出来的地址」是在给一条线起名；
  // embed：呈现名是源块名（派生），铸造它会冻结且撞名；quote：呈现名是变体表词汇（用户可改名表），
  // 冻结进地址同样会过期。名单之外的类型必须声明 untitledKey。
  const generic = new Set([DEFAULT_BLOCK_TYPE, DIVIDER_TYPE, EMBED_TYPE, QUOTE_TYPE])
  for (const decl of Object.values(TYPE_DECLS)) {
    if (generic.has(decl.id)) {
      assert.equal(decl.untitledKey, undefined, `${decl.id} 在通用名单里就不该声明 untitledKey`)
      continue
    }
    assert.ok(
      decl.untitledKey,
      `${decl.id} 必须声明 untitledKey 或进通用回落名单——新类型上线时在这里表态，别静默漏`,
    )
    assert.ok(decl.untitledKey in MSG, `${decl.id} 的 untitledKey 不在字典里：${decl.untitledKey}`)
  }
  // 呈现与铸造共用同一词汇：空标题身体块的呈现兜底就是声明的词条（漂移即红）
  for (const type of [MATH_TYPE, CODE_TYPE, ASSET_TYPE]) {
    const b = mkBlock('', { props: { _type: type } })
    assert.equal(blockLabel(b), t(TYPE_DECLS[type]!.untitledKey as MsgId), `${type} 呈现兜底与声明词条不一致`)
  }
})

test('没有标题类型，也没有层级参数：结构与字号都不住在块里', () => {
  assert.equal(TYPE_DECLS['core/heading'], undefined)
  for (const decl of Object.values(TYPE_DECLS)) {
    assert.ok(!('_level' in decl), '类型声明里不许有层级参数')
  }
  assert.match(systemPropViolation('_level', 2) ?? '', /unregistered/)
})

test('_lang 是登记过的系统属性：空串和空白不算语言', () => {
  assert.equal(systemPropViolation(LANG_PROP, 'ts'), null)
  assert.equal(systemPropViolation(LANG_PROP, 'python'), null)
  assert.match(systemPropViolation(LANG_PROP, '') ?? '', /invalid value/)
  assert.match(systemPropViolation(LANG_PROP, '   ') ?? '', /invalid value/)
})

test('转回别的骨架会清掉语言，撤销仍是一步', () => {
  const b = mkBlock('x', { props: { _type: CODE_TYPE, [LANG_PROP]: 'ts' } })
  assert.equal(setBlockType(b, QUOTE_TYPE), true)
  assert.equal(prop<string>(b, '_type'), QUOTE_TYPE)
  assert.equal(prop<string>(b, LANG_PROP), undefined, '引文不解释语言提示')

  const code = mkBlock('x')
  code.props = { [LANG_PROP]: 'js' }
  assert.equal(setBlockType(code, CODE_TYPE), true)
  assert.equal(prop<string>(code, LANG_PROP), 'js', '进代码块时保留调用方给的语言')

  // 引述类型同理：转回正文后它只是一份没人读的旧解释。
  // 值域开放之后同样成立：自定义类型的 id 也随骨架一起离开
  const quote = mkBlock('', { props: { _type: QUOTE_TYPE, _callout: 'custom-type-id' } })
  assert.equal(setBlockType(quote, 'outline'), true)
  assert.equal(prop<string>(quote, '_callout'), undefined, '正文不解释引述类型')
})

test('换骨架准入：身份与不可写正文不给转换；分割线的说明可写 ⇒ 可转', () => {
  assert.equal(canConvertBlockType(mkBlock('正文')), true)
  assert.equal(canConvertBlockType(mkBlock('', { props: { _lists: ['page'], _aliases: ['页'] } })), false)
  assert.equal(canConvertBlockType(mkBlock('', { props: { _lists: ['tag'], _aliases: ['标签'] } })), false)
  assert.equal(canConvertBlockType(mkBlock('', { props: { _date: '2020-01-01' } })), false)
  assert.equal(canConvertBlockType(mkBlock('第二部分', { props: { _type: 'core/divider' } })), true, '说明是这一行的话，转成正文时跟着过去')
})


test('代码正文住 `_code`（身体），行文本是标题；换回普通骨架时清掉文档', () => {
  const code = mkBlock('两数之和', { props: { _type: CODE_TYPE, [CODE_TEXT_PROP]: 'const x = 1' } })
  assert.equal(codeTextOf(code), 'const x = 1')
  // 名字读的是这一行（标题），不是代码文档
  assert.equal(blockLabel(code), '两数之和')
  assert.equal(systemPropViolation(CODE_TEXT_PROP, 'const x = 1'), null, '字符串都合法（空串也是）')
  assert.equal(systemPropViolation(CODE_TEXT_PROP, 42), 'invalid value for system prop "_code"')
  const plain = { ...code, props: { ...code.props } }
  assert.equal(setBlockType(plain, 'outline'), true)
  assert.equal(prop(plain, CODE_TEXT_PROP), undefined, '换回普通骨架清掉代码文档')
})

test('图片块：身体是资产 hash（`_asset`），行是说明；换走骨架时清掉那个槽', () => {
  const HASH = 'a'.repeat(64)
  const img = mkBlock('一张图', { props: { _type: ASSET_TYPE, [ASSET_PROP]: HASH } })
  assert.equal(assetOf(img), HASH)
  // 名字读的是行上那句说明，不是 hash —— 与代码块同一条（行＝字，身体＝值）
  assert.equal(blockLabel(img), '一张图')
  assert.equal(systemPropViolation(ASSET_PROP, HASH), null)
  assert.equal(systemPropViolation(ASSET_PROP, ''), 'invalid value for system prop "_asset"', '空串不是一份资产')
  assert.equal(systemPropViolation(ASSET_PROP, 42), 'invalid value for system prop "_asset"')
  const plain = { ...img, props: { ...img.props } }
  assert.equal(setBlockType(plain, 'outline'), true)
  assert.equal(prop(plain, ASSET_PROP), undefined, '换回普通骨架清掉资产指针（留着就是没人读的旧解释）')
  // 两侧都没 hash 时读口径是空串，调用点不用各自判 undefined
  assert.equal(assetOf(mkBlock('')), '')
})

test('图片块：宽度是占文本列的比例（缺键＝铺满），对齐缺键＝左；换走骨架两个槽都清', () => {
  const HASH = 'b'.repeat(64)
  const img = mkBlock('图', { props: { _type: ASSET_TYPE, [ASSET_PROP]: HASH } })
  // 缺键：铺满 + 左 —— 读路径给默认值，写路径不落「说了等于没说」的值
  assert.equal(assetWidthOf(img), 1)
  assert.equal(assetAlignOf(img), 'l')
  assert.equal(systemPropViolation(ASSET_W_PROP, 0.5), null)
  assert.equal(systemPropViolation(ASSET_W_PROP, 1), null, '1 ＝ 铺满，合法（只是写侧不落）')
  assert.equal(systemPropViolation(ASSET_W_PROP, 0), 'invalid value for system prop "_w"', '宽度不会是 0')
  assert.equal(systemPropViolation(ASSET_W_PROP, 1.5), 'invalid value for system prop "_w"', '不会超过列宽')
  assert.equal(systemPropViolation(ASSET_W_PROP, Number.NaN), 'invalid value for system prop "_w"')
  assert.equal(systemPropViolation(ASSET_ALIGN_PROP, 'c'), null)
  assert.equal(systemPropViolation(ASSET_ALIGN_PROP, 'x'), 'invalid value for system prop "_align"')
  const narrowed = { ...img, props: { ...img.props, [ASSET_W_PROP]: 0.5, [ASSET_ALIGN_PROP]: 'r' } }
  assert.equal(assetWidthOf(narrowed), 0.5)
  assert.equal(assetAlignOf(narrowed), 'r')
  const back = { ...narrowed, props: { ...narrowed.props } }
  assert.equal(setBlockType(back, 'outline'), true)
  assert.equal(prop(back, ASSET_W_PROP), undefined, '换走骨架：宽度没有读者了')
  assert.equal(prop(back, ASSET_ALIGN_PROP), undefined, '换走骨架：对齐同理')
})
test('空行的默认展示：身体可见＝字段提示，身体不可见＝这一块的脸', () => {
  const code = mkBlock('', { props: { _type: CODE_TYPE, [CODE_TEXT_PROP]: '\n  const x = 1\n' } })
  assert.equal(linePlaceholderOf(code, false), '添加标题')
  assert.equal(linePlaceholderOf(code, true), 'const x = 1')
  const emptyCode = mkBlock('', { props: { _type: CODE_TYPE } })
  assert.equal(linePlaceholderOf(emptyCode, true), '未命名代码')

  const image = mkBlock('', { props: { _type: ASSET_TYPE, [ASSET_PROP]: 'a'.repeat(64) } })
  assert.equal(linePlaceholderOf(image, false), '添加说明')
  assert.equal(linePlaceholderOf(image, true), '未命名图片')

  const query = mkBlock('', { props: { _query: { where: { any: [] } } } })
  assert.equal(linePlaceholderOf(query, false), '添加名称')
  assert.equal(linePlaceholderOf(query, true), '未命名查询')
  const auto = mkBlock('', { props: { _automation: { triggers: [{ kind: 'manual' }] } } })
  assert.equal(linePlaceholderOf(auto, false), '添加名称')
  assert.equal(linePlaceholderOf(auto, true), '未命名自动化')

  // 普通块/页的行是描述：空就是空，不抢一个「添加标题」
  assert.equal(linePlaceholderOf(mkBlock(''), false), null)
})

test('名字行：有作者字才占位；空名字与存量机器名在展开态不占位', () => {
  const HASH = 'c'.repeat(64)
  const image = (text: string) => mkBlock(text, { props: { _type: ASSET_TYPE, [ASSET_PROP]: HASH } })

  const caption = image('一张图')
  assert.equal(nameFieldOf(caption), 'caption')
  assert.equal(hasAuthoredName(caption), true)
  assert.equal(nameRowHidden(caption, false), false, '作者写了说明 ⇒ 常显')
  assert.equal(nameRowHidden(caption, true), false)

  const empty = image('')
  assert.equal(hasAuthoredName(empty), false)
  assert.equal(nameRowHidden(empty, false), true, '展开态空名字不占位')
  assert.equal(nameRowHidden(empty, true), false, '收起态这一行是唯一的脸')

  const machine = image('Screenshot 2026-11-28 at 10.31.05.png')
  assert.equal(isMachineAssetName(machine), true)
  assert.equal(hasAuthoredName(machine), false)
  assert.equal(nameRowHidden(machine, false), true, '存量文件名是机器名，不冒充说明')
  assert.equal(blockLabel(machine), '未命名图片', '机器名不参与呈现名')
  assert.equal(linePlaceholderOf(machine, true), '未命名图片')

  // 一句话里提到文件名不是机器名；判据不误伤作者的字
  assert.equal(isMachineAssetName(image('截图见 screenshot.png 这一张')), false)
  assert.equal(nameRowHidden(image('截图见 screenshot.png 这一张'), false), false)
})

test('名字字段只给有题注的身体块与预置看法容器；身份块永远不藏', () => {
  assert.equal(nameFieldOf(mkBlock('')), null, '无看法挂着的普通容器：子块是结构本身，空名行要留')
  assert.equal(nameFieldOf(mkBlock('', { props: { _lists: ['page'] } })), null)
  assert.equal(nameRowHidden(mkBlock('', { props: { _lists: ['page'] } }), false), false)
  assert.equal(nameFieldOf(mkBlock('', { props: { _type: CODE_TYPE } })), 'title')
  assert.equal(nameFieldOf(mkBlock('', { props: { _query: { where: { any: [] } } } })), 'name')
  assert.equal(nameFieldOf(mkBlock('', { props: { _automation: { triggers: [{ kind: 'manual' }] } } })), 'name')

  const viewProps = { _views: [{ id: 'v1', kind: 'list-table' }], _activeView: 'v1' }
  const table = mkBlock('', { props: viewProps })
  assert.equal(nameFieldOf(table), 'name', '大纲表格容器：content 是表名题注')
  assert.equal(nameRowHidden(table, false), true, '展开态空名不占位（身体从块顶开始）')
  assert.equal(nameRowHidden(table, true), false, '折起态这一行是唯一的脸')
  assert.equal(nameRowHidden(mkBlock('库存总表', { props: viewProps }), false), false, '写了表名 ⇒ 常显')
  assert.equal(linePlaceholderOf(table, false), '添加名称')
  assert.equal(linePlaceholderOf(table, true), '大纲表格', '折起占位是看法种类名，不是泛称')
  assert.equal(blockLabel(table), '大纲表格', '无名引用面以看法种类为脸，不落「无标题」')
  assert.equal(blockLabel(mkBlock('库存总表', { props: viewProps })), '库存总表')

  const page = mkBlock('', { props: { _lists: ['page'], ...viewProps } })
  assert.equal(nameFieldOf(page), null, '页挂着看法也不藏：行的描述归身份面')
  assert.equal(nameRowHidden(page, false), false)
})


test('书名不是图注：书的空名字行仍占位，措辞走书名', () => {
  const HASH = 'e'.repeat(64)
  const book = mkBlock('', { props: { _type: ASSET_TYPE, [ASSET_PROP]: HASH } })
  assert.equal(nameFieldOf(book, 'book'), 'title')
  assert.equal(nameRowHidden(book, false, 'book'), false, '书的名字是脸，空着也要占位')
  assert.equal(linePlaceholderOf(book, false, 'book'), '添加书名')
  assert.equal(linePlaceholderOf(book, true, 'book'), '未命名图书')
  // 同一份块按图看仍是旧政策（说明可空、不占位）
  assert.equal(nameFieldOf(book, 'image'), 'caption')
  assert.equal(nameRowHidden(book, false, 'image'), true)
  assert.equal(linePlaceholderOf(book, false, 'image'), '添加说明')
})
