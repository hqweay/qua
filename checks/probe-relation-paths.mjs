/** Qua Dev: isolated, real desktop click-through. Build renderer (test) and electron first. */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { setPriority, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'
import { evaluate as evaluateTagPath } from '../docs/relation-filter/model.ts'
import { sample, sampleIndex, tagId } from '../docs/relation-filter/sample.ts'
import { TAG_PATHS } from '../src/core/query/tag-paths.ts'
import { walkForest } from '../src/core/model/walk.ts'
import { relationLabel, relationOptions, tagPathOrder } from '../src/ui/query/relation-menu.ts'

const root = resolve(fileURLToPath(new URL('../', import.meta.url)))
const TAG_PATH_KEYS = Object.keys(TAG_PATHS)
const TAG_PATH_SET = new Set(TAG_PATH_KEYS)
const newId = () => crypto.randomUUID().replaceAll('-', '')
const ids = new Map([...sampleIndex.blocks.keys()].map(id => [id, newId()]))
const mapped = value => typeof value === 'string' ? ids.get(value) ?? value : Array.isArray(value) ? value.map(mapped) : value
const tagSample = []
walkForest(sample, (block, {parent,index}) => {
  const props = Object.fromEntries(Object.entries(block.props ?? {}).map(([key,value]) =>
    [mapped(key), key === '_aliases' || key === '_lists' ? value : mapped(value)]))
  const content = block.content.map(r => r.t === 'ref' ? {...r, id:newId(), to:mapped(r.to)} : r)
  tagSample.push({block:{...block, id:ids.get(block.id), props, content, children:[]}, parent:parent ? ids.get(parent.id) : null, index})
})
const sampleTagId = ids.get(tagId)
const sourceIdOf = id => [...ids].find(([,mapped])=>mapped===id)?.[0]
const expectedPathAt = (target,path) => {
  const source=sourceIdOf(target)
  if(!source) throw new Error(`Missing source tag for ${target}`)
  return evaluateTagPath(sampleIndex,source,TAG_PATH_KEYS.indexOf(path)+1).map(hit=>ids.get(hit.id))
}
const expectedTagPath = path => expectedPathAt(sampleTagId,path)
const unionPathsAt = (target,paths) => [...new Set(paths.flatMap(path=>expectedPathAt(target,path)))].sort()
const shotsDir = process.env.QUA_RELATION_SHOTS ? resolve(root,process.env.QUA_RELATION_SHOTS) : null
if(shotsDir) mkdirSync(shotsDir,{recursive:true})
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
async function createQuery(name, parent, spec={where:{any:[]}}) {
  return page.evaluate(({ name, parent, spec }) => {
    const q = window.__qua
    q.invoke('core.query/create', { name, spec, parentId: parent })
    const query = q.allBlocks().find(block => block.text === name)
    if (!query) throw new Error(`Could not create ${name}`)
    q.invoke('core.block/focus-block', { blockId: query.id })
    q.invoke('core.view/add', { owner: { kind: 'block', blockId: query.id }, kind: 'table' })
    return query.id
  }, { name, parent, spec })
}
const routeValue = (route) => route.evaluate(el => el.value)
async function routeItem(route, id) {
  await route.click()
  const input = page.locator('.layer-input').last()
  await input.waitFor()
  if (id !== 'all' && id !== 'tagged') await input.fill(relationLabel(id))
  const item = page.locator('.layer-item[data-id="' + id + '"]').last()
  await item.waitFor()
  return { input, item }
}
async function chooseRoute(route, id) {
  const { item } = await routeItem(route, id)
  await item.click()
  assert.equal(await routeValue(route), id)
}
async function openPathForm(route) {
  await route.click()
  const action=page.locator('.layer-item[data-id="multiPaths"]').last()
  await action.waitFor()
  await action.click()
  const form=page.locator('.layer-form').last()
  await form.waitFor()
  const picker=form.locator('[data-qt="path-picker"]')
  const checks=picker.locator('input[type="checkbox"][value]')
  try { await checks.first().waitFor() }
  catch(err) {
    console.error('MULTI_FORM_DIAGNOSTIC',JSON.stringify(await page.evaluate(pageErrors=>({
      errors:pageErrors,
      routeValues:[...document.querySelectorAll('.queryview-tree [data-qt="refkind"]')].map(el=>el.value),
      layers:[...document.querySelectorAll('.layer')].map(el=>({className:el.className,visible:!!el.getClientRects().length,
        rect:(()=>{const r=el.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}})(),text:el.innerText.slice(0,180)})),
      forms:[...document.querySelectorAll('.layer-form')].map(el=>({visible:!!el.getClientRects().length,
        rect:(()=>{const r=el.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}})(),
        pickerCount:el.querySelectorAll('[data-qt="path-picker"]').length,
        checks:[...el.querySelectorAll('[data-qt="path-picker"] input[type="checkbox"]')].slice(0,3).map(input=>({value:input.value,checked:input.checked,
          width:input.getBoundingClientRect().width,height:input.getBoundingClientRect().height,display:getComputedStyle(input).display,visibility:getComputedStyle(input).visibility}))})),
    }),errors.slice(-5))))
    if(shotsDir) await form.screenshot({path:join(shotsDir,'multi-path-form-diagnostic.png')}).catch(()=>undefined)
    throw err
  }
  assert.equal(await checks.count(),TAG_PATH_KEYS.length,'multi-path form exposes all 17 paths')
  assert.deepEqual(await checks.evaluateAll(inputs=>inputs.map(input=>input.value)),tagPathOrder,'multi-path form follows the existing selector order')
  return {form,picker,checks,checkAll:picker.locator('input[data-qt="check-all"]'),done:picker.locator('button[data-qt="check-done"]'),cancel:picker.locator('button[data-qt="check-cancel"]')}
}
async function setPathChecks(form,paths) {
  const selected=new Set(paths)
  for(const input of await form.checks.all()) {
    const path=await input.getAttribute('value')
    if(path && selected.has(path)) await input.check()
    else await input.uncheck()
  }
}
const pathCheckbox=(form,path)=>form.picker.locator('input[type="checkbox"][value="'+path+'"]')
async function savedSpec(query) {
  return page.evaluate(id=>{
    const raw=window.__qua.allBlocks().find(block=>block.id===id)?.props?._query
    return typeof raw==='string'?JSON.parse(raw):raw
  },query)
}
function pathSelection(node) {
  if(!node || typeof node!=='object') return null
  if('not' in node) {
    const nested=pathSelection(node.not)
    return nested&&{...nested,negated:!nested.negated}
  }
  if('ref' in node && typeof node.ref==='object' && node.ref.path && TAG_PATH_SET.has(node.ref.path)) {
    return {target:node.ref.to,paths:[node.ref.path],negated:false}
  }
  if('any' in node && node.any.length>1 && node.any.every(item=>'ref' in item && typeof item.ref==='object' && item.ref.path && TAG_PATH_SET.has(item.ref.path))) {
    const targets=[...new Set(node.any.map(item=>item.ref.to))]
    if(targets.length===1) return {target:targets[0],paths:node.any.map(item=>item.ref.path),negated:false}
  }
  if('all' in node) {
    for(const child of node.all) {
      const found=pathSelection(child)
      if(found) return found
    }
  }
  return null
}
function groupFor(options, childId) {
  for (const option of options) {
    if (option.children?.some(child => child.id === childId || groupFor([child], childId))) return option.id
  }
  return undefined
}
async function addOption(tree, query, id, shot) {
  await tree.locator('[data-qt="add"]').click()
  const input=page.locator('.layer-input').last()
  await input.waitFor()
  await input.fill(query)
  const option=page.locator('.layer-item[data-id="'+id+'"]').last()
  await option.waitFor()
  if(shotsDir && shot) await page.locator('.layer').last().screenshot({path:join(shotsDir,shot)})
  await option.click()
}
const dataRows = (id) => '.queryview[data-view-owner="b:'+id+'"] .tv-row[data-block-id]'
async function expectRows(query, ids, label) {
  try {
    await page.waitForFunction(({sel,ids})=>JSON.stringify([...document.querySelectorAll(sel)].map((row)=>row.dataset.blockId).sort())===JSON.stringify([...ids].sort()),{sel:dataRows(query),ids},{timeout:12000})
  } catch(err) {
    console.error(label,await page.locator(dataRows(query)).evaluateAll(rows=>rows.map(r=>[r.dataset.blockId,r.textContent])))
    console.error('query UI:',(await page.locator('.queryview').first().textContent()).slice(0,600),errors)
    throw err
  }
  const layout=await page.locator(dataRows(query)).evaluateAll(rows=>rows.flatMap(row=>{
    const title=row.querySelector('.tv-title-text')
    if(!title) return []
    const titleBox=title.getBoundingClientRect(), rowBox=row.getBoundingClientRect()
    return [{titleHeight:titleBox.height,rowHeight:rowBox.height}]
  }))
  for(const item of layout) assert.ok(item.titleHeight<=item.rowHeight+1,`${label}: title fits its laid-out row (${item.titleHeight} <= ${item.rowHeight})`)
  console.log('PASS',label,ids.length)
  return page.locator(dataRows(query)).evaluateAll(rows=>rows.map(row=>({
    id:row.dataset.blockId, title:row.querySelector('.tv-title-inner').innerText.trim(),
    hasAtom:Boolean(row.querySelector('.tv-title-text .atom-label')),
  })))
}
try {
  await boot()
  await page.evaluate(()=>{
    window.__relationInputKeys=[]
    const record=phase=>event=>{
      const target=event.target instanceof Element?event.target:null
      if(!target?.closest('.queryview-tree') || !['Enter','Tab'].includes(event.key)) return
      window.__relationInputKeys.push({phase,key:event.key,type:target.type,defaultPrevented:event.defaultPrevented})
    }
    document.addEventListener('keydown',record('capture'),true)
    document.addEventListener('keydown',record('bubble-after-app'))
  })
  const x=await page.evaluate(()=>{
    const q=window.__qua; q.invoke('core.page/create',{name:'QA 关系路径'})
    const parent=q.snapshot().activeId, ed=q.__editor, stamp=Date.now()
    const mk=(text,props={},runs=[])=>({id:crypto.randomUUID().replace(/-/g,''),content:[{t:'text',v:text},...runs],props,children:[],created:stamp,modified:stamp})
    const ref=(b,anchor)=>({t:'ref',to:b.id,id:crypto.randomUUID().replace(/-/g,''),...(anchor?{anchor}:{})})
    const anime=mk('番剧',{_lists:['tag'],_aliases:['QA番剧']})
    const childTag=mk('QA番剧子标签',{_lists:['tag'],_belongsTo:[anime.id]})
    const watch=mk('看番记录',{_lists:['tag'],_aliases:['QA看番记录']})
    const childMember=mk('QA子标签记录',{_tags:[childTag.id]})
    const a=mk('作品甲',{_aliases:['QA甲','QA甲别名'],_tags:[anime.id]}), b=mk('作品乙',{_aliases:['QA乙']},[ref(anime)])
    const animePage=mk('QA番剧页',{_lists:['page'],_tags:[anime.id]})
    const pageNote=mk('QA页内笔记'),pageGrand=mk('QA缩进笔记',{_tags:[watch.id]})
    const chapter=mk('分镜'),grand=mk('镜头笔记')
    const one=mk('第1条看番日志',{_tags:[watch.id]},[ref(a,'QA甲别名'),ref(a)])
    const two=mk('第2条看番日志',{_tags:[watch.id]},[ref(b)]), both=mk('两部都看',{_tags:[watch.id]},[ref(a),ref(b)])
    const noTag=mk('有引用但不是看番日志',{},[ref(a)]), unrelated=mk('也叫QA甲但没有引用',{_tags:[watch.id]})
    const detail=mk('看完以后的详细正文')
    ed.write(tx=>{
      for(const it of [anime,childTag,watch,animePage,a,b,one,two,both,noTag,unrelated,childMember]) tx.insert(it,parent,Number.MAX_SAFE_INTEGER)
      tx.insert(pageNote,animePage.id,0); tx.insert(pageGrand,pageNote.id,0)
      tx.insert(chapter,a.id,0); tx.insert(grand,chapter.id,0)
      tx.insert(detail,one.id,0)
    })
    ed.renderAll()
    q.invoke('core.query/create',{name:'QA关系路径测试',spec:{where:{ref:anime.id}},parentId:parent})
    const query=q.allBlocks().find(row=>row.text==='QA关系路径测试').id
    q.invoke('core.block/focus-block',{blockId:query})
    q.invoke('core.view/add',{owner:{kind:'block',blockId:query},kind:'table'})
    return Object.fromEntries(Object.entries({query,parent,anime,childTag,watch,childMember,animePage,pageNote,pageGrand,a,b,chapter,grand,one,two,both,noTag,unrelated,detail}).map(([k,v])=>[k,typeof v==='string'?v:v.id]))
  })
  const emptyQuery=await createQuery('QA 空条件起步',x.parent)
  let emptyUi=await showQuery(emptyQuery)
  await addOption(emptyUi.tree,'QA番剧','dir/0-tags:'+x.anime,'add-search-tag.png')
  emptyUi=await showQuery(emptyQuery)
  await expectRows(emptyQuery,[x.animePage,x.a],'empty query: selecting the ordinary tag starts with tagged content')
  assert.equal(await routeValue(emptyUi.route),'tagged')
  await emptyUi.route.click()
  const directMenu=page.locator('.layer').last()
  const directCurrent=directMenu.locator('.layer-item[data-id="tagged"]')
  await directCurrent.waitFor()
  assert.equal(await directCurrent.getAttribute('aria-current'),'true','direct tag condition is marked current')
  await page.keyboard.press('Escape')
  await emptyUi.tree.locator('.qt-word[data-qt="desc"]').click()
  await expectRows(emptyQuery,[x.animePage,x.a,x.childMember],'enabling child tags adds their members')
  await emptyUi.route.click()
  const descMenu=page.locator('.layer').last()
  const directOption=descMenu.locator('.layer-item[data-id="tagged"]')
  await directOption.waitFor()
  assert.notEqual(await directOption.getAttribute('aria-current'),'true','direct-tag option is not marked current while child tags are included')
  await page.keyboard.press('Escape')
  await expectRows(emptyQuery,[x.animePage,x.a,x.childMember],'canceling the range menu preserves the child-tag condition')
  await chooseRoute(emptyUi.route,'tagged')
  await expectRows(emptyQuery,[x.animePage,x.a],'choosing direct tag scope narrows the result')
  const scopeMenu=await routeItem(emptyUi.route,'pageDescendants')
  if(shotsDir) await page.locator('.layer').last().screenshot({path:join(shotsDir,'relation-options-tag.png')})
  await scopeMenu.item.click()
  await expectRows(emptyQuery,[x.pageNote,x.pageGrand],'tag scope: all notes in tagged pages')
  await chooseRoute(emptyUi.route,'pageChildren')
  await expectRows(emptyQuery,[x.pageNote],'tag scope: first-level notes in tagged pages')
  await chooseRoute(emptyUi.route,'tagged')
  await expectRows(emptyQuery,[x.animePage,x.a],'tag scope: return to direct tag condition')
  await emptyUi.route.click()
  const menuLayer=page.locator('.layer').last()
  const aliasGroupId=groupFor(relationOptions('tag'),'aliasProperties')
  assert.ok(aliasGroupId,'alias-properties path has a menu group')
  const aliasGroup=menuLayer.locator('.layer-item[data-id="'+aliasGroupId+'"]')
  await aliasGroup.waitFor()
  await aliasGroup.click()
  const aliasChild=page.locator('.layer-item[data-id="aliasProperties"]').last()
  await aliasChild.waitFor()
  if(shotsDir) await page.locator('.layer').last().screenshot({path:join(shotsDir,'relation-group-child.png')})
  await aliasChild.click()
  await expectRows(emptyQuery,[],'open a grouped path and choose a nested option')
  await chooseRoute(emptyUi.route,'tagged')
  await routeItem(emptyUi.route,'secondBacklinks')
  if(shotsDir) await page.locator('.layer').last().screenshot({path:join(shotsDir,'relation-keyword-hints.png')})
  await page.keyboard.press('Escape')
  assert.equal(await routeValue(emptyUi.route),'tagged','canceling a keyword search keeps the tag condition')
  const keyword=await routeItem(emptyUi.route,'secondBacklinks')
  await keyword.item.focus()
  await keyword.item.press('Enter')
  assert.equal(await routeValue(emptyUi.route),'secondBacklinks','keyboard selection commits the searched path')
  await expectRows(emptyQuery,[x.two,x.both],'keyboard selected one-step-away path from the tagged target')
  const quickQuery=await createQuery('QA 标签名快捷路径',x.parent)
  const quickUi=await showQuery(quickQuery)
  await addOption(quickUi.tree,'QA番剧','notes:'+x.anime,'add-search-quick-notes.png')
  await expectRows(quickQuery,[x.pageNote,x.pageGrand],'exact tag-name shortcut selects all notes in tagged pages')
  await addOption(quickUi.tree,'QA看番记录','dir/0-tags:'+x.watch)
  await expectRows(quickQuery,[x.pageGrand],'adding a second condition narrows the page-notes query')
  const combinedSpec=await page.evaluate(id=>{
    const raw=window.__qua.allBlocks().find(block=>block.id===id)?.props?._query
    return typeof raw==='string'?JSON.parse(raw):raw
  },quickQuery)
  assert.equal(combinedSpec?.where?.all?.length,2,'the added tag is persisted as conjunction with the page path')
  const dateQuery=await createQuery('QA 日期输入键位',x.parent,{where:{all:[{role:'journal'},{prop:{id:'_date',eq:'2026-12-10'}}]}})
  const dateUi=await showQuery(dateQuery)
  const dateInput=dateUi.tree.locator('input[type="date"]').first()
  await dateInput.waitFor()
  async function inputState() {
    return page.evaluate(({parent,query})=>{
      const q=window.__qua, p=q.__editor.store.find(parent)
      const raw=q.allBlocks().find(block=>block.id===query)?.props?._query
      const spec=typeof raw==='string'?JSON.parse(raw):raw
      const input=document.querySelector(`.queryview[data-view-owner="b:${query}"] .queryview-tree input[type="date"]`)
      const active=document.activeElement
      return {blocks:q.allBlocks().length,parentChildren:p?.children.map(child=>child.id) ?? [],spec,
        active:{tag:active?.tagName,type:active?.type,className:active?.className,isDateInput:active===input}}
    },{parent:x.parent,query:dateQuery})
  }
  const dateBefore=await inputState()
  assert.ok(dateBefore.parentChildren.includes(dateQuery),'the input query is present under its intended parent')
  for(const key of ['Enter','Tab']) {
    await dateInput.focus()
    const before=await inputState()
    const eventStart=await page.evaluate(()=>window.__relationInputKeys.length)
    await dateInput.press(key)
    const after=await inputState()
    const events=await page.evaluate(start=>window.__relationInputKeys.slice(start),eventStart)
    assert.deepEqual(after.parentChildren,before.parentChildren,`${key} in date input does not add or move blocks`)
    assert.equal(events.find(event=>event.phase==='bubble-after-app')?.defaultPrevented,false,`${key} in date input reaches native handling`)
    assert.equal(after.blocks,before.blocks,`${key} in date input keeps the model block count`)
    console.log('PASS native date input '+key,JSON.stringify({blocks:after.blocks,children:after.parentChildren.length,prevented:false,activeAfter:after.active.tag+':'+after.active.type}))
  }
  const refQuery=await createQuery('QA 原引用入口',x.parent)
  await showQuery(quickQuery)
  await expectRows(quickQuery,[x.pageGrand],'condition composition survives switching to another query')
  const refUi=await showQuery(refQuery)
  await addOption(refUi.tree,'引用','axis:relation:ref','add-search-reference.png')
  const refTarget=refUi.tree.locator('[data-qt="ref"]').first()
  await refTarget.click()
  const refPicker=page.locator('.layer').last()
  await refPicker.locator('.layer-input').waitFor()
  await refPicker.locator('.layer-input').fill('QA番剧')
  const pickedTag=refPicker.locator('.layer-item[data-id="ref/'+x.anime+'"]').last()
  await pickedTag.waitFor()
  await pickedTag.click()
  const refRoute=refUi.tree.locator('[data-qt="refkind"]').first()
  assert.equal(await routeValue(refRoute),'','new ref starts at all references')
  const blockCount=await page.evaluate(()=>window.__qua.allBlocks().length)
  await refRoute.focus()
  await refRoute.press('Enter')
  await page.locator('.layer-input').last().waitFor()
  assert.ok(await page.locator('.layer-item').count()>0,'range opens after selecting an existing tag target')
  if(shotsDir) await page.locator('.layer').last().screenshot({path:join(shotsDir,'relation-ref-target-range.png')})
  await page.keyboard.press('Escape')
  assert.equal(await refRoute.evaluate(el=>el===document.activeElement),true,'Escape returns focus to the range button')
  await page.keyboard.press('Tab')
  assert.equal(await refRoute.evaluate(el=>el===document.activeElement),false,'Tab moves focus past the range button')
  assert.equal(await page.evaluate(()=>window.__qua.allBlocks().length),blockCount,'keyboard menu navigation does not split or add blocks')
  let ui=await showQuery(x.query)
  assert.equal(await routeValue(ui.route),'')
  await ui.tree.locator('[data-qt="ref"]').first().click()
  const initialTargetMenu=page.locator('.layer').last()
  await initialTargetMenu.locator('.layer-input').waitFor()
  await initialTargetMenu.locator('.layer-input').fill('QA番剧')
  await initialTargetMenu.locator('.layer-item[data-id="ref/'+x.anime+'"]').last().click()
  await ui.route.click()
  await page.locator('.layer-input').last().waitFor()
  const pathMenuRows=await page.locator('.layer-item').evaluateAll(items=>items.map(item=>({id:item.dataset.id,label:item.innerText})))
  assert.ok(pathMenuRows.some(item=>item.id==='pageDescendants'))
  if(shotsDir) await page.locator('.layer').last().screenshot({path:join(shotsDir,'relation-options-tag.png')})
  await page.keyboard.press('Escape')
  assert.equal(await routeValue(ui.route),'','cancel keeps the current all-references state')
  await expectRows(x.query,[x.b],'existing direct reference stays one')
  await chooseRoute(ui.route,'secondBacklinks')
  await expectRows(x.query,[x.two,x.both],'backlinks of backlinks')
  await chooseRoute(ui.route,'memberBacklinks')
  await expectRows(x.query,[x.one,x.both,x.noTag],'backlinks to tagged members')
  await chooseRoute(ui.route,'relatedBacklinks')
  await expectRows(x.query,[x.one,x.two,x.both,x.noTag],'backlinks to tagged/referencing topics')
  await ui.tree.locator('[data-qt="add"]').click()
  await page.locator('.layer-input').last().fill('QA看番记录')
  await page.locator('.layer-item[data-id="dir/0-tags:'+x.watch+'"]').last().click()
  await expectRows(x.query,[x.one,x.two,x.both],'combine watch tag; duplicate and lookalike excluded')
  if(process.env.QUA_RELATION_SHOT) await ui.pane.screenshot({path:process.env.QUA_RELATION_SHOT})
  const taggedQuery=await page.evaluate(({tagId,forest,parent})=>{
    const q=window.__qua, ed=q.__editor
    ed.write(tx=>{
      for (const entry of forest) tx.insert(entry.block, entry.parent, entry.index)
    })
    ed.renderAll()
    q.invoke('core.query/create',{name:'QA 17 标签路径',spec:{where:{ref:tagId}},parentId:parent})
    const query=q.allBlocks().find(row=>row.text==='QA 17 标签路径').id
    q.invoke('core.block/focus-block',{blockId:query})
    q.invoke('core.view/add',{owner:{kind:'block',blockId:query},kind:'table'})
    return query
  },{tagId:sampleTagId,forest:tagSample,parent:x.parent})
  let tagUi=await showQuery(taggedQuery)
  assert.equal(await routeValue(tagUi.route),'')
  const pathEvidence=[]
  for(const [index,path] of TAG_PATH_KEYS.entries()) {
    await chooseRoute(tagUi.route,path)
    assert.equal(await routeValue(tagUi.route),path,`path ${index+1} echoes the selected key`)
    const expected=expectedTagPath(path)
    const rows=await expectRows(taggedQuery,expected,`${String(index+1).padStart(2,'0')} ${path}`)
    assert.ok(rows.every(row=>row.title),`missing displayed title for ${path}`)
    if(index===6 || index===15) assert.ok(rows.some(row=>row.hasAtom),`path ${index+1} includes an atom-label title sample`)
    const label = await tagUi.route.innerText()
    pathEvidence.push({number:index+1,path,label,count:rows.length,hitIds:rows.map(row=>row.id),titles:rows.map(row=>row.title)})
    if(shotsDir) await tagUi.pane.screenshot({path:join(shotsDir,`${String(index+1).padStart(2,'0')}-${path}.png`)})
  }
  const target=tagUi.tree.locator('[data-qt="ref"]').first()
  const selectedTarget=await target.textContent()
  const selectedPath=await routeValue(tagUi.route)
  await target.click()
  const targetMenu=page.locator('.layer').last()
  await targetMenu.waitFor()
  await page.keyboard.press('Escape')
  assert.equal(await routeValue(tagUi.route),selectedPath,'canceling the picker keeps the selected path')
  assert.equal(await tagUi.tree.locator('[data-qt="ref"]').first().textContent(),selectedTarget,'canceling the picker keeps the target')
  await chooseRoute(tagUi.route,'inline')
  assert.equal(await routeValue(tagUi.route),'inline','switching to a regular reference kind clears only the path')
  const targetLabel=await tagUi.tree.locator('[data-qt="ref"]').first().textContent()
  assert.equal(targetLabel,selectedTarget,'switching kind keeps the same target label')
  const savedTarget=await page.evaluate(id=>{
    const raw=window.__qua.allBlocks().find(block=>block.id===id)?.props?._query
    const spec=typeof raw==='string'?JSON.parse(raw):raw
    return spec?.where?.ref?.to
  },taggedQuery)
  assert.equal(savedTarget,sampleTagId,'switching kind keeps the stored target ID')
  await chooseRoute(tagUi.route,'recursiveBlockBacklinks')
  await chooseRoute(tagUi.route,'aliasBacklinkProperties')
  await expectRows(taggedQuery,expectedTagPath('aliasBacklinkProperties'),'rapid path switch keeps only the final condition')
  await chooseRoute(tagUi.route,TAG_PATH_KEYS.at(-1))
  await expectRows(taggedQuery,expectedTagPath(TAG_PATH_KEYS.at(-1)),'switching back restores the selected tag path')

  const multiEvidence=[]
  async function choosePathAction(route,id) {
    await route.click()
    const action=page.locator('.layer-item[data-id="'+id+'"]').last()
    await action.waitFor()
    await action.click()
  }
  async function checkPathState(paths,target=sampleTagId,label='multi path selection') {
    const spec=await savedSpec(taggedQuery)
    const selection=pathSelection(spec.where)
    assert.ok(selection,`${label}: path selection is readable from saved query`)
    assert.equal(selection.target,target,`${label}: stored target ID`)
    assert.deepEqual([...selection.paths].sort(),[...paths].sort(),`${label}: stored path ID set`)
    const expected=unionPathsAt(target,paths)
    await expectRows(taggedQuery,expected,label)
    const hitIds=await page.locator(dataRows(taggedQuery)).evaluateAll(rows=>rows.map(row=>row.dataset.blockId))
    assert.equal(new Set(hitIds).size,hitIds.length,`${label}: rows are deduplicated across paths`)
    multiEvidence.push({label,target,paths,count:hitIds.length,hitIds,where:spec.where})
    return spec
  }
  async function finishPathForm(form) { await form.done.click() }

  const firstPath=tagPathOrder[0]
  const sampleRantTagId=ids.get('tag-rant')
  let form=await openPathForm(tagUi.route)
  await setPathChecks(form,[firstPath])
  if(shotsDir) await form.form.screenshot({path:join(shotsDir,'multi-paths-one-form.png')})
  await finishPathForm(form)
  assert.equal(await routeValue(tagUi.route),firstPath,'one selected path keeps the original route value')
  await checkPathState([firstPath],sampleTagId,'multi path single selection equals the existing one-path result')

  const targetButton=tagUi.tree.locator('[data-qt="ref"]').first()
  await targetButton.click()
  const replacement=page.locator('.layer-item[data-id="qtag/'+sampleRantTagId+'"]').last()
  await replacement.waitFor()
  await replacement.click()
  assert.equal(await routeValue(tagUi.route),firstPath,'changing the tag retains the original single-path value')
  await checkPathState([firstPath],sampleRantTagId,'replacing the starting tag preserves selected path IDs')
  await tagUi.tree.locator('[data-qt="ref"]').first().click()
  const restoreTarget=page.locator('.layer-item[data-id="qtag/'+sampleTagId+'"]').last()
  await restoreTarget.waitFor()
  await restoreTarget.click()
  await checkPathState([firstPath],sampleTagId,'restoring the starting tag preserves the path')

  const beforeEscape=await savedSpec(taggedQuery)
  const beforeEscapeRows=expectedPathAt(sampleTagId,firstPath)
  const originalViewport=await page.evaluate(()=>({width:innerWidth,height:innerHeight}))
  await page.getByRole('button',{name:'隐藏左槽'}).click()
  await page.getByRole('button',{name:'隐藏右槽'}).click()
  await page.setViewportSize({width:480,height:720})
  form=await openPathForm(tagUi.route)
  const search=form.picker.locator('input[data-qt="check-search"]')
  const clear=form.picker.locator('button[data-qt="check-clear"]')
  assert.equal(await form.checks.count(),17,'search keeps every path checkbox in the DOM')
  await search.fill('属性')
  const matchingPaths=tagPathOrder.filter(path=>relationLabel(path).includes('属性'))
  assert.ok(matchingPaths.includes('tagProperty'),'the localized search sample includes tagProperty')
  for(const path of matchingPaths) assert.equal(await pathCheckbox(form,path).isVisible(),true,`search shows matching path ${path}`)
  assert.equal(await pathCheckbox(form,firstPath).isVisible(),false,'search hides a nonmatching path without removing it')
  assert.equal(await form.checks.count(),17,'filtered checkboxes remain addressable')
  await pathCheckbox(form,'tagProperty').check()
  await search.fill('')
  assert.equal(await search.inputValue(),'','clear resets the multi-path search')
  assert.equal(await pathCheckbox(form,firstPath).isChecked(),true,'clearing search preserves the prior check')
  assert.equal(await pathCheckbox(form,'tagProperty').isChecked(),true,'clearing search preserves the new check')
  assert.equal(await form.checks.count(),17,'clearing search keeps all 17 checkbox nodes')
  await clear.click()
  assert.equal(await form.checks.evaluateAll(inputs=>inputs.filter(input=>input.checked).length),0,'clear button removes all draft checks')
  assert.equal(await form.done.isDisabled(),true,'clear button makes the empty draft unsubmitable')
  const secondPath=tagPathOrder[1]
  const secondCheck=pathCheckbox(form,secondPath)
  await secondCheck.waitFor({state:'visible'})
  await secondCheck.focus()
  await secondCheck.press('Space')
  assert.equal(await secondCheck.isChecked(),true,'Space toggles a native path checkbox')
  const formRect=await form.form.evaluate(el=>({left:el.getBoundingClientRect().left,right:el.getBoundingClientRect().right,width:innerWidth}))
  assert.ok(formRect.left>=-1 && formRect.right<=formRect.width+1,'multi-path form fits the narrow viewport')
  if(shotsDir) await form.form.screenshot({path:join(shotsDir,'multi-paths-keyboard-narrow.png')})
  await page.keyboard.press('Escape')
  await form.form.waitFor({state:'detached'})
  const parentMenu=page.locator('.layer').last()
  assert.ok(await parentMenu.isVisible(),'Escape from the form returns to its parent menu')
  await page.keyboard.press('Escape')
  await parentMenu.waitFor({state:'detached'})
  assert.equal(await routeValue(tagUi.route),firstPath,'Escape keeps the applied single-path selector')
  assert.deepEqual(await savedSpec(taggedQuery),beforeEscape,'Escape discards uncommitted path checkbox changes')
  await expectRows(taggedQuery,beforeEscapeRows,'Escape keeps the previous single-path results')
  form=await openPathForm(tagUi.route)
  assert.equal(await pathCheckbox(form,firstPath).isChecked(),true,'reopening after Esc restores the applied single path')
  assert.equal(await pathCheckbox(form,'tagProperty').isChecked(),false,'reopening after Esc discards the search-form draft')
  assert.equal(await pathCheckbox(form,secondPath).isChecked(),false,'reopening after Esc discards the keyboard checkbox draft')
  await form.cancel.click()
  await page.keyboard.press('Escape')
  assert.deepEqual(await savedSpec(taggedQuery),beforeEscape,'Cancel then Escape leaves the single-path condition unchanged')
  await page.setViewportSize(originalViewport)
  await page.getByRole('button',{name:'显示左槽'}).click()
  await page.getByRole('button',{name:'显示右槽'}).click()

  const tenPaths=tagPathOrder.slice(0,10)
  form=await openPathForm(tagUi.route)
  await setPathChecks(form,tenPaths)
  await form.checks.first().scrollIntoViewIfNeeded()
  if(shotsDir) await form.form.screenshot({path:join(shotsDir,'multi-paths-ten-form.png')})
  await finishPathForm(form)
  assert.equal(await routeValue(tagUi.route),'multiPaths','ten selected paths remain a multi-range condition')
  const tenSpec=await checkPathState(tenPaths,sampleTagId,'first ten path union matches the deduplicated single-path union')
  assert.ok(Array.isArray(tenSpec.where.any),'ten paths serialize as one OR group')
  const filter=tagUi.pane.locator('.queryview-filter')
  await filter.click()
  await tagUi.tree.waitFor({state:'hidden'})
  await filter.click()
  await tagUi.tree.waitFor({state:'visible'})
  assert.equal(await tagUi.tree.locator('.qt-row').count(),1,'reopened ten-path condition renders as one row')
  if(shotsDir) await tagUi.pane.screenshot({path:join(shotsDir,'multi-paths-ten-applied.png')})

  await tagUi.tree.locator('[data-qt="ref"]').first().click()
  const tenTarget=page.locator('.layer-item[data-id="qtag/'+sampleRantTagId+'"]').last()
  await tenTarget.waitFor()
  await tenTarget.click()
  assert.equal(await routeValue(tagUi.route),'multiPaths','ten path selection stays multi when replacing its tag')
  await checkPathState(tenPaths,sampleRantTagId,'changing the tag preserves the ten selected path IDs')
  await tagUi.tree.locator('[data-qt="ref"]').first().click()
  const tenTargetRestore=page.locator('.layer-item[data-id="qtag/'+sampleTagId+'"]').last()
  await tenTargetRestore.waitFor()
  await tenTargetRestore.click()
  await checkPathState(tenPaths,sampleTagId,'restoring the tag preserves the ten-path result union')

  form=await openPathForm(tagUi.route)
  assert.equal(await form.checks.evaluateAll(inputs=>inputs.filter(input=>input.checked).length),10,'reopened ten-path form restores all ten checks')
  const cancelPath=tagPathOrder[10]
  await pathCheckbox(form,cancelPath).check()
  await form.cancel.click()
  await page.keyboard.press('Escape')
  assert.deepEqual(await savedSpec(taggedQuery),tenSpec,'Cancel discards additional path selections')
  await checkPathState(tenPaths,sampleTagId,'Cancel keeps the ten-path result union')

  await choosePathAction(tagUi.route,'allPaths')
  assert.equal(await routeValue(tagUi.route),'allPaths','All applies the whole tag-path set')
  const allPaths=tagPathOrder
  const allSpec=await checkPathState(allPaths,sampleTagId,'all paths equals the deduplicated union of all 17 results')
  assert.equal(pathSelection(allSpec.where)?.paths.length,17,'All stores all 17 paths')
  if(shotsDir) await tagUi.pane.screenshot({path:join(shotsDir,'multi-paths-all-applied.png')})

  form=await openPathForm(tagUi.route)
  assert.equal(await form.picker.locator('input[type="checkbox"][value]').evaluateAll(inputs=>inputs.filter(input=>input.checked).length),17,'reopened all-path form derives checked state from the condition')
  await form.checkAll.click()
  assert.equal(await form.picker.locator('input[type="checkbox"][value]').evaluateAll(inputs=>inputs.filter(input=>input.checked).length),0,'check all toggles the full selection off')
  assert.equal(await form.done.isDisabled(),true,'empty selection cannot be submitted')
  await form.checkAll.click()
  assert.equal(await form.picker.locator('input[type="checkbox"][value]').evaluateAll(inputs=>inputs.filter(input=>input.checked).length),17,'check all restores every path')
  await finishPathForm(form)
  assert.equal(await routeValue(tagUi.route),'allPaths','17 selected paths keep the All entry')
  const restoredAll=await checkPathState(allPaths,sampleTagId,'check-all restores all 17 path results')

  const exclude=tagUi.tree.locator('.qt-row [data-qt="not"]').first()
  await exclude.click()
  const excludedSpec=await savedSpec(taggedQuery)
  const excluded=pathSelection(excludedSpec.where)
  assert.equal(excluded?.negated,true,'exclude applies to the complete any group')
  assert.deepEqual(excluded?.paths,allPaths,'exclude keeps the selected path set intact')
  assert.equal(await routeValue(tagUi.route),'allPaths','exclude remains attached to the selected whole group')
  await tagUi.tree.locator('.qt-row [data-qt="not"]').first().click()
  assert.deepEqual(await savedSpec(taggedQuery),restoredAll,'turning exclusion off restores the positive OR group')

  await tagUi.tree.locator('[data-qt="add"]').click()
  await page.locator('.layer-input').last().fill('看番记录')
  const sampleWatchTagId=ids.get('tag-watch')
  await page.locator('.layer-item[data-id="dir/0-tags:'+sampleWatchTagId+'"]').last().click()
  const andSpec=await savedSpec(taggedQuery)
  assert.equal(andSpec.where.all?.length,2,'the watch-tag condition is ANDed outside the path OR group')
  const andSelection=pathSelection(andSpec.where)
  assert.equal(andSelection?.target,sampleTagId)
  assert.deepEqual(andSelection?.paths,allPaths)
  const allHits=new Set(unionPathsAt(sampleTagId,allPaths))
  const expectedAnd=['record-watch-galaxy','record-watch-moon'].map(id=>ids.get(id)).filter(id=>allHits.has(id)).sort()
  assert.deepEqual(expectedAnd,['record-watch-galaxy','record-watch-moon'].map(id=>ids.get(id)).sort(),'sample tag-watch and sampleTagId retain both watch records')
  await expectRows(taggedQuery,expectedAnd,'all-path OR combined with watch-tag AND')
  const andHitIds=await page.locator(dataRows(taggedQuery)).evaluateAll(rows=>rows.map(row=>row.dataset.blockId))
  multiEvidence.push({label:'all-path OR combined with watch-tag AND',target:sampleTagId,paths:allPaths,count:andHitIds.length,hitIds:andHitIds,where:andSpec.where})
  if(shotsDir) {
    await tagUi.pane.screenshot({path:join(shotsDir,'multi-paths-watch-and.png')})
    writeFileSync(join(shotsDir,'relation-paths-multi.json'),JSON.stringify(multiEvidence,null,2)+'\n')
  }

  if(shotsDir) writeFileSync(join(shotsDir,'relation-paths-17.json'),JSON.stringify(pathEvidence,null,2)+'\n')
  await app.close(); app=undefined
  await boot()
  ui=await showQuery(x.query)
  assert.equal(await routeValue(ui.route),'relatedBacklinks')
  await expectRows(x.query,[x.one,x.two,x.both],'close and reopen: saved options + results')
  tagUi=await showQuery(taggedQuery)
  assert.equal(await routeValue(tagUi.route),'allPaths','close and reopen: All entry survives')
  assert.equal(await tagUi.tree.locator('.qt-row').count(),2,'reopened query has one range row and one watch-tag row')
  const reopened=await savedSpec(taggedQuery)
  const reopenedSelection=pathSelection(reopened.where)
  assert.equal(reopenedSelection?.target,sampleTagId,'close and reopen: multi-range target survives')
  assert.deepEqual([...reopenedSelection?.paths ?? []].sort(),[...tagPathOrder].sort(),'close and reopen: all selected paths survive')
  const reopenedForm=await openPathForm(tagUi.route)
  assert.equal(await reopenedForm.checks.evaluateAll(inputs=>inputs.filter(input=>input.checked).length),17,'close and reopen: all path checkboxes derive from stored query')
  await reopenedForm.cancel.click()
  await page.keyboard.press('Escape')
  await expectRows(taggedQuery,expectedAnd,'close and reopen: outer watch-tag AND result survives')
  await page.evaluate(({a,query})=>window.__qua.invoke('core.query/set-spec',{blockId:query,spec:{where:{ref:a}}}),x)
  ui=await showQuery(x.query)
  await expectRows(x.query,[x.one,x.both,x.noTag],'switch target to QA甲 before choosing a child relation')
  await chooseRoute(ui.route,'children')
  await expectRows(x.query,[x.chapter],'direct children')
  await chooseRoute(ui.route,'descendants')
  await expectRows(x.query,[x.chapter,x.grand],'recursive body')
  await chooseRoute(ui.route,'backlinkContents')
  await expectRows(x.query,[x.detail],'body under backlink')
  await chooseRoute(ui.route,'descendantBacklinks')
  await expectRows(x.query,[],'no invented refs to descendants')
  // The same controls must work on the actual panel, not just in a saved query.
  await page.evaluate(id=>window.__qua.invoke('core.block/focus-block',{blockId:id}),x.anime)
  const mount=page.locator('#editor .mount').first()
  await mount.locator('.mount-tabwrap[data-tab="refs"] .mount-tab').click()
  await mount.locator('.mount-derived-lens').click()
  const mt=mount.locator(':scope > .queryview-tree')
  await chooseRoute(mt.locator('[data-qt="refkind"]').first(),'tagBacklinks')
  const panelRows='#editor .mount .mount-editor > .sec > .blk[data-depth="0"]'
  async function panelCount(ids,label) {
    try { await page.waitForFunction(({s,ids})=>JSON.stringify([...document.querySelectorAll(s)].map(el=>el.dataset.blockId).sort())===JSON.stringify([...ids].sort()),{s:panelRows,ids},{timeout:12000}) }
    catch(err) {
      console.error(label,await mount.locator('.mount-body').allTextContents(),await page.locator(panelRows).evaluateAll(els=>els.map(el=>el.dataset.blockId)))
      throw err
    }
    console.log('PASS panel',label,ids.length)
  }
  await panelCount([x.b],'tag backlinks on a derived panel')
  await chooseRoute(mt.locator('[data-qt="refkind"]').first(),'relatedBacklinks')
  await panelCount([x.one,x.two,x.both,x.noTag],'two-hop from current tag without a second dialog')
  await mt.locator('[data-qt="add"]').click()
  await page.locator('.layer-input').last().fill('QA看番记录')
  await page.locator('.layer-item[data-id="dir/0-tags:'+x.watch+'"]').last().click()
  await panelCount([x.one,x.two,x.both],'and endpoint watch tag in the backlinks tab')
  if(process.env.QUA_RELATION_PANEL_SHOT) await mount.screenshot({path:process.env.QUA_RELATION_PANEL_SHOT})
  assert.deepEqual(errors,[])
  console.log('PASS seven legacy + 17 tag paths, path target/cancel/clear, rows, save/reopen, no page errors')
} finally { if(app) await app.close() }
