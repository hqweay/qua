/**
 * **在播放页里做的事**：读字幕、开关弹幕。
 *
 * 只读视频自带的字幕（人工上传的、平台自动生成的）；没有就是没有，不做语音识别。
 * 在播放页自己的环境里请求，用的就是那份登录状态，应用拿不到也不需要账号信息。
 */
import type { SubtitleLine, VideoLink } from '../../core/infra/video-link.ts'
import PLAYER_CSS from '../../styles/video-guest.css?raw'
import type { VideoGuest } from './media-engine.ts'

export interface SubtitleResult {
  lines: SubtitleLine[]
  /** 有字幕但平台要登录才给 */
  needLogin: boolean
}

export const MEDIA = `(document.querySelector('#bilibili-player .bpx-player-video-wrap video, #movie_player video.html5-main-video')
  || document.querySelector('#bilibili-player video, #bilibili-player bwp-video, #movie_player video'))`

export async function mountSitePlayer(guest: VideoGuest, danmaku: boolean): Promise<void> {
  await guest.insertCSS(PLAYER_CSS)
  guest.style.removeProperty('opacity')
  await guest.executeJavaScript(`(()=>{
    const start = () => {
      const media = ${MEDIA};
      if (!media) return false;
      for(let el=media.closest('#bilibili-player, #movie_player')?.parentElement;el && el!==document.body;el=el.parentElement){
        for(const [name,value] of Object.entries({transform:'none',contain:'none',overflow:'visible','clip-path':'none'}))
          el.style.setProperty(name,value,'important');
      }
      if (media.paused && typeof media.play==='function') media.play()?.catch(()=>{});
      return true;
    };
    if (!start()) {
      const observer = new MutationObserver(()=>{ if(start()) observer.disconnect() });
      observer.observe(document.body,{childList:true,subtree:true});
    }
  })()`, true)
  await setDanmaku(guest, danmaku)
}

const NONE: SubtitleResult = { lines: [], needLogin: false }

/** 中文优先，人工的优先于自动生成的 */
const RANK = `const rank=(lan,auto)=>(/zh/i.test(lan)?0:/en/i.test(lan)?2:4)+(auto?1:0);`

const bilibili = (v: VideoLink): string => `(async()=>{${RANK}
  const o={credentials:'include'},q=${JSON.stringify(/^av/i.test(v.id) ? `aid=${v.id.slice(2)}` : `bvid=${v.id}`)};
  const view=(await (await fetch('https://api.bilibili.com/x/web-interface/view?'+q,o)).json()).data;
  const cid=(view.pages.find(p=>p.page===${v.page})||view.pages[0]).cid;
  const d=(await (await fetch('https://api.bilibili.com/x/player/wbi/v2?'+q+'&cid='+cid,o)).json()).data;
  const subs=((d.subtitle&&d.subtitle.subtitles)||[]).filter(s=>s.subtitle_url);
  if(!subs.length)return{lines:[],needLogin:!!d.need_login_subtitle};
  subs.sort((a,b)=>rank(a.lan,/^ai-/.test(a.lan))-rank(b.lan,/^ai-/.test(b.lan)));
  const body=(await (await fetch(subs[0].subtitle_url.replace(/^(https?:)?\\/\\//,'https://'))).json()).body;
  return{lines:body.map(x=>({at:x.from,text:x.content})),needLogin:false}})()`

/**
 * YouTube 的字幕地址要带播放器现算的凭据，自己拼的拿不到内容。
 * 让播放器把字幕打开一下，再读它刚请求过的那个地址，读完关回去。
 */
const youtube = `(async()=>{${RANK}
  const wait=n=>new Promise(r=>setTimeout(r,n));let p;
  for(let i=0;i<40;i++){p=document.querySelector('#movie_player');if(p&&p.getPlayerState&&p.getPlayerState()===1)break;await wait(500)}
  const r=p&&p.getPlayerResponse&&p.getPlayerResponse();
  const tracks=((((r||{}).captions||{}).playerCaptionsTracklistRenderer||{}).captionTracks||[]).slice();
  if(!tracks.length)return{lines:[],needLogin:false};
  tracks.sort((a,b)=>rank(a.languageCode,a.kind==='asr')-rank(b.languageCode,b.kind==='asr'));
  const best=tracks[0],was=p.getOption('captions','track');
  const find=()=>performance.getEntriesByType('resource').map(e=>e.name).filter(u=>u.includes('/api/timedtext')&&new URL(u).searchParams.get('lang')===best.languageCode&&(new URL(u).searchParams.get('kind')||'')===(best.kind||'')).pop();
  p.loadModule('captions');let url=find();
  for(let i=0;i<20&&!url;i++){p.setOption('captions','track',{languageCode:best.languageCode,kind:best.kind});await wait(400);url=find()}
  if(!was||!was.languageCode)p.unloadModule('captions');
  if(!url)return{lines:[],needLogin:false};
  const u=new URL(url);u.searchParams.set('fmt','json3');
  const j=await (await fetch(u)).json();
  return{lines:(j.events||[]).filter(e=>e.segs).map(e=>({at:e.tStartMs/1000,text:e.segs.map(s=>s.utf8).join('').replace(/\\s+/g,' ').trim()})).filter(l=>l.text),needLogin:false}})()`

export async function readSubtitles(guest: VideoGuest, link: VideoLink): Promise<SubtitleResult> {
  const raw = await guest.executeJavaScript(link.site === 'bilibili' ? bilibili(link) : youtube, true).catch(() => null)
  if (raw === null || typeof raw !== 'object') return NONE
  const r = raw as { lines?: unknown; needLogin?: unknown }
  // 对面是别人的网页：形状逐条验过才用
  const lines = (Array.isArray(r.lines) ? r.lines : []).flatMap((l: { at?: unknown; text?: unknown } | null) =>
    typeof l?.at === 'number' && Number.isFinite(l.at) && typeof l.text === 'string' && l.text !== '' ? [{ at: l.at, text: l.text }] : [],
  )
  return { lines, needLogin: r.needLogin === true }
}

export async function setDanmaku(guest: VideoGuest, on: boolean): Promise<void> {
  await guest.executeJavaScript(`(()=>{
    if(location.hostname!=='www.bilibili.com')return;
    window.__quaDanmakuObserver?.disconnect();
    const apply=()=>{
      const input=document.querySelector('#bilibili-player .bui-danmaku-switch-input, #bilibili-player .bpx-player-dm-switch input[type=checkbox]');
      if(!input)return false;
      if(input.checked!==${on})input.click();
      return true;
    };
    if(!apply()){
      const observer=new MutationObserver(()=>{if(apply())observer.disconnect()});
      window.__quaDanmakuObserver=observer;
      observer.observe(document.body,{childList:true,subtree:true});
    }
  })()`, true).catch(() => undefined)
}
