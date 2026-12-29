import { rebuild } from '../../src/core/infra/index-port.ts'
import { mkBlock } from '../../src/core/model/model.ts'
import { textRuns, type Run } from '../../src/core/model/runs.ts'

export const tagId = 'tag-anime'

const ref = (id: string, to: string, anchor?: string, flavor?: 'tag' | 'obj'): Run => ({
  id, t: 'ref', to, ...(anchor ? { anchor } : {}), ...(flavor ? { flavor } : {}),
})

function block(id: string, text: string, props: Record<string, unknown> = {}, refs: Run[] = []) {
  const result = mkBlock([...textRuns(text), ...refs], { props })
  result.id = id
  return result
}

const anime = block(tagId, '番剧', { _aliases: ['番剧'], _lists: ['tag'] })
const watch = block('tag-watch', '看番记录', { _aliases: ['看番记录'], _lists: ['tag'], _belongsTo: [tagId] })
const rant = block('tag-rant', '吐槽记录', { _aliases: ['吐槽记录'], _lists: ['tag'], _belongsTo: [tagId] })
const deepTag = block('tag-watch-deep', '重看记录', { _aliases: ['重看记录'], _lists: ['tag'], _belongsTo: [watch.id] })
const comfort = block('tag-comfort', '治愈系', { _aliases: ['治愈系'], _lists: ['tag'] })
const night = block('tag-night', '深夜档', { _aliases: ['深夜档'], _lists: ['tag'] })
const guide = block('page-guide', '地球与月球的营业时间相差一场梦。', {
  _aliases: ['月面生活指南'], _lists: ['page'],
})
const propRef = block('field-ref', '关联', { _kind: 'ref' })
const source = block('field-source', '出处', { _kind: 'ref' })

const moon = block('page-moon', '《月球便利店》：凌晨三点，月亮来退一瓶过期潮汐。', {
  _aliases: ['月球便利店'], _lists: ['page'], _tags: [tagId, comfort.id],
}, [ref('run-moon-out-guide', guide.id), ref('run-moon-out-block', 'child-moon-kiosk')])
const station = block('page-station', '《雨停在第七站》：全车人都在等雨下班。', {
  _aliases: ['雨停在第七站'], _lists: ['page'], _tags: [tagId],
}, [ref('run-station-out-tag', night.id, '深夜档', 'tag'), ref('run-station-out-block', 'child-platform')])
const galaxy = block('page-galaxy', '《银河末班车》：司机和一只宇宙鼠争论末班的定义。', {
  _aliases: ['银河末班车'], _lists: ['page'], _tags: [tagId, night.id],
}, [ref('run-galaxy-out-block', 'child-galaxy-rat')])

const weekly = block('page-weekly', '周报：本周三部番剧都没有准时收工。', {
  _aliases: ['周报'], _lists: ['page'], [propRef.id]: moon.id,
})
const moonKiosk = block('child-moon-kiosk', '冰柜里有一颗正在打哈欠的地球。')
const moonRules = block('child-moon-rules', '营业规则：不接受来自明天的硬币。')
moon.children.push(moonKiosk, moonRules)
const stationPlatform = block('child-platform', '第七站只有一张椅子，椅子有自己的车票。')
const stationAnnouncer = block('child-station-announcer', '广播：下一站是刚才那一站。', { _aliases: ['站台广播员'] })
station.children.push(stationPlatform, stationAnnouncer)
const galaxyDriver = block('child-galaxy-driver', '司机把方向盘调成了礼貌模式。')
const galaxyRat = block('child-galaxy-rat', '宇宙鼠拿着一张没有背面的地图。', { _aliases: ['宇宙鼠'] })
galaxy.children.push(galaxyDriver, galaxyRat)
const animeNote = block('child-anime-note', '售票台贴着一张字条：请给星期二留座。', { _aliases: ['普通块'] })
anime.children.push(animeNote)

const watchRecord = block('record-watch-moon', '第 03 话 · 店员把月亮装进了可回收纸袋。', {
  _tags: [watch.id],
}, [ref('run-record-kiosk-a', moonKiosk.id), ref('run-record-kiosk-b', moonKiosk.id)])
const rantRecord = block('record-rant-station', '第 05 话 · 报站器把“到站”念成了“到胃”。', {
  _tags: [rant.id],
}, [ref('run-rant-platform', stationPlatform.id)])
const watchRecordTwo = block('record-watch-galaxy', '第 08 话 · 宇宙鼠把时刻表叠成了纸船。', {
  _tags: [watch.id],
}, [ref('run-watch-deep-tag', deepTag.id, '重看记录', 'tag')])
const rantRecordTwo = block('record-rant-moon', '第 04 话 · 收银机给月球开了张迟到证明。', {
  _tags: [rant.id],
}, [ref('run-rant-tag', rant.id, '吐槽记录', 'tag')])
moon.children.unshift(watchRecord)
station.children.unshift(rantRecord)
galaxyDriver.children.push(watchRecordTwo)
moonKiosk.children.push(rantRecordTwo)

const parentShelf = block('parent-tag-shelf', '标签引用都放在这层书架里。', {}, [
  ref('run-inline-tag', tagId, '番剧', 'tag'), ref('run-watch-subtag', watch.id),
])
parentShelf.children.push(block('note-weekend', '周末补番清单又长出了一页。', {}, [ref('run-plain-tag', tagId)]))
const deepSource = block('note-deep-tag', '重看记录也有自己的页边注。', {}, [ref('run-deep-subtag', deepTag.id)])
const propTag = block('note-property-tag', '库存账本上多了一栏“番剧”。', { [propRef.id]: tagId })
const propAnimeNote = block('note-property-anime-note', '今晚满月，按补番约定再看一集。', { [propRef.id]: animeNote.id })
const propWeekly = block('note-property-weekly', '摘记 · 这周最想重看的，是月亮来退货那一集。', { [source.id]: weekly.id })
const propNamedChild = block('note-property-named-child', '报站员把这句话记进了自己的袖口。', { [propRef.id]: stationAnnouncer.id })
const independentBacklink = block('note-independent-backlink', '冰柜的嗡鸣从另一间屋子传来。', {}, [ref('run-independent-kiosk', moonKiosk.id)])

const chainNamedA = block('chain-named-a', '一张月球明信片说，月面便利店通宵营业。', {}, [ref('run-chain-a', moon.id)])
const chainNamedB = block('chain-named-b', '邮差把这张明信片转交给总站。', {}, [ref('run-chain-b', chainNamedA.id)])
const chainNamedC = block('chain-named-c', '总站又把邮差的回执寄回了月球。', {}, [ref('run-chain-c', chainNamedB.id)])
const chainBlockA = block('chain-block-a', '冰柜里传来一声很小的“叮”。', {}, [ref('run-chain-block-a', moonKiosk.id)])
const chainBlockB = block('chain-block-b', '隔壁房间也听见了那声“叮”。', {}, [ref('run-chain-block-b', chainBlockA.id)])
const chainBlockC = block('chain-block-c', '楼上的人给隔壁房间回了个“咚”。', {}, [ref('run-chain-block-c', chainBlockB.id)])
const duplicateCycle = block('note-cycle', '收银机把一张字条复印了两份。', {}, [
  ref('run-cycle-kiosk-1', moonKiosk.id), ref('run-cycle-kiosk-2', moonKiosk.id), ref('run-cycle-self', 'note-cycle'),
])

export const sample = [
  anime, watch, rant, deepTag, comfort, night, guide, propRef, source,
  moon, station, galaxy, weekly,
  parentShelf, deepSource, propTag, propAnimeNote, propWeekly, propNamedChild,
  independentBacklink, chainNamedA, chainNamedB, chainNamedC,
  chainBlockA, chainBlockB, chainBlockC, duplicateCycle,
]

export const sampleIndex = rebuild(sample)
