import {chromium} from 'playwright-core'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdir,writeFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'

const dir=fileURLToPath(new URL('.',import.meta.url))
const uhd=process.argv.includes('--4k')
const times=process.argv.slice(2).filter(s=>s!=='--4k').map(Number)
const suffix=uhd?'-4K':''
const fps=60
const browser=await chromium.launch({
  executablePath:process.env.QUA_CHROME,
  args:['--enable-gpu','--ignore-gpu-blocklist','--font-render-hinting=none','--force-color-profile=srgb']
})
async function painter(){
  const page=await browser.newPage()
  page.on('pageerror',e=>console.error(e.message))
  page.on('console',m=>{if(m.type()==='error')console.error(m.text())})
  await page.goto(new URL(uhd?'index.html?size=4k':'index.html',import.meta.url).href)
  await page.evaluate(()=>document.fonts.ready)
  return async t=>{
    const str=await page.evaluate(t=>{
      frame(t)
      if(gl.isContextLost()||gl.getError())throw Error('GPU render error at '+t)
      return display.toDataURL('image/jpeg',.974).split(',')[1]
    },t)
    return Buffer.from(str,'base64')
  }
}
try{
  await mkdir(dir+'dist',{recursive:true})
  if(times.length){
    const draw=await painter()
    for(const t of times)await writeFile(dir+'dist/'+t+suffix+'.jpg',await draw(t))
  }else{
    const pages=await Promise.all([painter(),painter(),painter()])
    const enc=uhd?['-c:v','h264_nvenc','-preset','p6','-tune','hq','-rc','vbr','-cq','17','-b:v','0','-maxrate','76M','-bufsize','136M','-g','120']:['-c:v','libx264','-preset','fast','-crf','16','-threads','12']
    const ff=spawn('ffmpeg',['-loglevel','error','-y','-f','image2pipe','-framerate',String(fps),'-vcodec','mjpeg','-i','-',
      '-i','mix.m4a','-map','0:v','-map','1:a','-vf','scale=in_range=full:out_range=tv:out_color_matrix=bt709,format=yuv420p',
      ...enc,'-colorspace','bt709','-color_primaries','bt709','-color_trc','bt709',
      '-c:a','copy','-movflags','faststart','-metadata','title=相 Qua · 流星雨','-t','60','dist/Qua-Meteor'+suffix+'.mp4'],
      {cwd:dir,stdio:['pipe','inherit','inherit']})
    const done=once(ff,'close')
    const start=Date.now()
    for(let i=0;i<fps*60;i+=pages.length){
      const frames=await Promise.all(pages.map((draw,j)=>draw((i+j)/fps)))
      for(const data of frames)if(!ff.stdin.write(data))await once(ff.stdin,'drain')
      if(i%120===0)console.log(i/60,'s',Math.round((Date.now()-start)/100)/10,'elapsed')
    }
    ff.stdin.end()
    if((await done)[0]!==0)throw Error('Encoder stopped')
  }
}finally{await browser.close()}
