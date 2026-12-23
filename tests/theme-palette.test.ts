/** 自制主题的配色：两种颜色推出整套，且任何底色上字都读得清；CSS 能原样读回编辑器。 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { contrastOf, derivePalette, isHexColor, paletteCss, splitPaletteCss, THEME_COLOR_TOKENS, themeColorsIn } from '../src/core/theme/palette.ts'
import { themeCssIssues } from '../src/core/theme/css.ts'

const SEEDS = ['#ffffff', '#f6f0e3', '#ff0000', '#00ff00', '#0000ff', '#808080', '#000000', '#ffe600', '#14202f']

test('随便选什么底色和强调色，正文与强调色都达到对比下限', () => {
  for (const variant of ['light', 'dark'] as const) {
    for (const bg of SEEDS) for (const ac of SEEDS) {
      const p = derivePalette(variant, bg, ac)
      for (const k of THEME_COLOR_TOKENS) assert.ok(isHexColor(p[k]), `${variant} ${bg} ${ac} ${k}=${p[k]}`)
      const on = p['--ui-surface']
      assert.ok(contrastOf(p['--ui-text'], on) >= 8.9, `${variant} ${bg} 正文 ${contrastOf(p['--ui-text'], on)}`)
      assert.ok(contrastOf(p['--ui-text-tertiary'], on) >= 4.4, `${variant} ${bg} 三级字`)
      assert.ok(contrastOf(p['--ui-accent'], on) >= 4.4, `${variant} ${bg} ${ac} 强调色`)
    }
  }
})

test('合理的底色原样保留，不被推导改掉', () => {
  assert.equal(derivePalette('light', '#f6f0e3', '#8f5418')['--ui-surface'], '#f6f0e3')
  assert.equal(derivePalette('light', '#f6f0e3', '#8f5418')['--ui-accent'], '#8f5418')
  assert.equal(derivePalette('dark', '#0e1622', '#6ea8fe')['--ui-surface'], '#0e1622')
})

test('写出去再读回来：颜色一致，自己写的样式单独留着', () => {
  const p = derivePalette('light', '#eef4fb', '#2861b0')
  const css = paletteCss('light', p, '.dock { border-radius: 0 }')
  assert.deepEqual(themeCssIssues(css), [])
  assert.deepEqual(splitPaletteCss(css), { palette: p, extra: '.dock { border-radius: 0 }' })
  assert.deepEqual(splitPaletteCss(paletteCss('light', p)), { palette: p, extra: '' })
})

test('手写的主题不当成编辑器产物，但缩略图读得到颜色', () => {
  const css = ':root { --ui-surface: #fffaf0; /* --ui-text: red; */ --ui-accent: hsl(28 70% 40%) }'
  assert.equal(splitPaletteCss(css).palette, null)
  assert.deepEqual(themeColorsIn(css), { '--ui-surface': '#fffaf0', '--ui-accent': 'hsl(28 70% 40%)' })
})
