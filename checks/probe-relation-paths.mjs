/** Qua Dev: isolated, real desktop click-through. Build renderer (test) and electron first. */
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { setPriority, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'

const root = resolve(fileURLToPath(new URL('../', import.meta.url)))
const temp = mkdtempSync(join(tmpdir(), 'qua-relation-ui-'))
const profile = join(temp, 'profile'), library = join(temp, 'library')
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
delete env.KB_DEV_SERVER_URL
const errors = []
let app, page
try { setPriority(19) } catch { /* Windows may restrict adjusting other processes. */ }
async function boot() {
  app = await _electron.launch({ args: [root, '--user-data-dir='+profile, '--qua-data-dir='+library, '--disable-gpu', '--disable-background-networking'], env })
  page = await app.firstWindow()
  const info = await app.evaluate(({app}) => ({profile:app.getPath('userData'),lib:process.argv.find((arg)=>arg.startsWith('--qua-data-dir=')),pids:app.getAppMetrics().map((p)=>p.pid)}))
  assert.equal(resolve(info.profile),profile); assert.equal(info.lib,'--qua-data-dir='+library)
  for (const pid of info.pids) try { setPriority(pid,19) } catch { /* process already gone */ }
  page.on('pageerror',(e)=>errors.push(e.message))
  await page.waitForFunction(()=>Boolean(window.__qua),undefined,{timeout:30000})
  await page.evaluate(()=>window.__qua.quiet(true))
  page.setDefaultTimeout(10000)
}
async function showQuery(id) {
  await page.evaluate((id)=>window.__qua.invoke('core.block/focus-block',{blockId:id}),id)
  const pane=page.locator('.queryview[data-view-owner="b:'+id+'"]').first()
  await pane.waitFor()
  const tree=pane.locator(':scope > .queryview-tree')
  if (!(await tree.isVisible())) await pane.locator('.queryview-filter').click()
  return {pane,tree,route:tree.locator('[data-qt="refkind"]').first()}
}
const dataRows = (id) => '.queryview[data-view-owner="b:'+id+'"] .tv-row[data-block-id]'
async function expectRows(query, ids, label) {
  try {
    await page.waitForFunction(({sel,ids})=>JSON.stringify([...document.querySelectorAll(sel)].map((row)=>row.dataset.blockId).sort())===JSON.stringify([...ids].sort()),{sel:dataRows(query),ids},{timeout:12000})
  } catch(err) {
    console.error(label,await page.locator(dataRows(query)).evaluateAll(rows=>rows.map(r=>[r.dataset.blockId,r.textContent])))
    console.error('query UI:',(await page.locator('.queryview').first().textContent()).slice(0,600))
    throw err
  }
  console.log('PASS',label,ids.length)
}
try {
  await boot()
  const x=await page.evaluate(()=>{
    const q=window.__qua; q.invoke('core.page/create',{name:'QA 关系路径'})
    const parent=q.snapshot().activeId, ed=q.__editor, stamp=Date.now()
    const mk=(text,props={},runs=[])=>({id:crypto.randomUUID().replace(/-/g,''),content:[{t:'text',v:text},...runs],props,children:[],created:stamp,modified:stamp})
    const ref=(b,anchor)=>({t:'ref',to:b.id,id:crypto.randomUUID().replace(/-/g,''),...(anchor?{anchor}:{})})
    const anime=mk('番剧',{_lists:['tag'],_aliases:['QA番剧']})
    const watch=mk('看番记录',{_lists:['tag'],_aliases:['QA看番记录']})
    const a=mk('作品甲',{_aliases:['QA甲','QA甲别名'],_tags:[anime.id]}), b=mk('作品乙',{_aliases:['QA乙']},[ref(anime)])
    const chapter=mk('分镜'),grand=mk('镜头笔记')
    const one=mk('第1条看番日志',{_tags:[watch.id]},[ref(a,'QA甲别名'),ref(a)])
    const two=mk('第2条看番日志',{_tags:[watch.id]},[ref(b)]), both=mk('两部都看',{_tags:[watch.id]},[ref(a),ref(b)])
    const noTag=mk('有引用但不是看番日志',{},[ref(a)]), unrelated=mk('也叫QA甲但没有引用',{_tags:[watch.id]})
    const detail=mk('看完以后的详细正文')
    ed.write(tx=>{
      for(const it of [anime,watch,a,b,one,two,both,noTag,unrelated]) tx.insert(it,parent,Number.MAX_SAFE_INTEGER)
      tx.insert(chapter,a.id,0); tx.insert(grand,chapter.id,0); tx.insert(detail,one.id,0)
    })
    ed.renderAll()
    q.invoke('core.query/create',{name:'QA关系路径测试',spec:{where:{ref:anime.id}},parentId:parent})
    const query=q.allBlocks().find(row=>row.text==='QA关系路径测试').id
    q.invoke('core.block/focus-block',{blockId:query})
    q.invoke('core.view/add',{owner:{kind:'block',blockId:query},kind:'table'})
    return Object.fromEntries(Object.entries({query,parent,anime,watch,a,b,chapter,grand,one,two,both,noTag,unrelated,detail}).map(([k,v])=>[k,typeof v==='string'?v:v.id]))
  })
  let ui=await showQuery(x.query)
  assert.equal(await ui.route.inputValue(),'')
  assert.equal(await ui.route.locator('optgroup option').count(),7)
  await expectRows(x.query,[x.b],'existing direct reference stays one')
  await ui.route.selectOption('secondBacklinks')
  await expectRows(x.query,[x.two,x.both],'backlinks of backlinks')
  await ui.route.selectOption('memberBacklinks')
  await expectRows(x.query,[x.one,x.both,x.noTag],'backlinks to tagged members')
  await ui.route.selectOption('relatedBacklinks')
  await expectRows(x.query,[x.one,x.two,x.both,x.noTag],'backlinks to tagged/referencing topics')
  await ui.tree.locator('[data-qt="add"]').click()
  await page.locator('.layer-input').last().fill('QA看番记录')
  await page.locator('.layer-item[data-id="dir/0-tags:'+x.watch+'"]').last().click()
  await expectRows(x.query,[x.one,x.two,x.both],'combine watch tag; duplicate and lookalike excluded')
  if(process.env.QUA_RELATION_SHOT) await ui.pane.screenshot({path:process.env.QUA_RELATION_SHOT})
  await app.close(); app=undefined
  await boot()
  ui=await showQuery(x.query)
  assert.equal(await ui.route.inputValue(),'relatedBacklinks')
  await expectRows(x.query,[x.one,x.two,x.both],'close and reopen: saved options + results')
  await page.evaluate(({a,query})=>window.__qua.invoke('core.query/set-spec',{blockId:query,spec:{where:{ref:a}}}),x)
  ui=await showQuery(x.query)
  await ui.route.selectOption('children')
  await expectRows(x.query,[x.chapter],'direct children')
  await ui.route.selectOption('descendants')
  await expectRows(x.query,[x.chapter,x.grand],'recursive body')
  await ui.route.selectOption('backlinkContents')
  await expectRows(x.query,[x.detail],'body under backlink')
  await ui.route.selectOption('descendantBacklinks')
  await expectRows(x.query,[],'no invented refs to descendants')
  // The same controls must work on the actual panel, not just in a saved query.
  await page.evaluate(id=>window.__qua.invoke('core.block/focus-block',{blockId:id}),x.anime)
  const mount=page.locator('#editor .mount').first()
  await mount.locator('.mount-tabwrap[data-tab="refs"] .mount-tab').click()
  await mount.locator('.mount-derived-lens').click()
  const mt=mount.locator(':scope > .queryview-tree')
  await mt.locator('[data-qt="refkind"]').first().selectOption('relatedBacklinks')
  const panelRows='#editor .mount .mount-editor > .sec > .blk[data-depth="0"]'
  async function panelCount(ids,label) {
    try { await page.waitForFunction(({s,ids})=>JSON.stringify([...document.querySelectorAll(s)].map(el=>el.dataset.blockId).sort())===JSON.stringify([...ids].sort()),{s:panelRows,ids},{timeout:12000}) }
    catch(err) {
      console.error(label,await mount.locator('.mount-body').allTextContents(),await page.locator(panelRows).evaluateAll(els=>els.map(el=>el.dataset.blockId)))
      throw err
    }
    console.log('PASS panel',label,ids.length)
  }
  await panelCount([x.one,x.two,x.both,x.noTag],'two-hop from current tag without a second dialog')
  await mt.locator('[data-qt="add"]').click()
  await page.locator('.layer-input').last().fill('QA看番记录')
  await page.locator('.layer-item[data-id="dir/0-tags:'+x.watch+'"]').last().click()
  await panelCount([x.one,x.two,x.both],'and endpoint watch tag in the backlinks tab')
  if(process.env.QUA_RELATION_PANEL_SHOT) await mount.screenshot({path:process.env.QUA_RELATION_PANEL_SHOT})
  assert.deepEqual(errors,[])
  console.log('PASS seven path controls, endpoint rows, saved query, no page errors')
} finally { if(app) await app.close() }
