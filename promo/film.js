const change = 15.03
const note = t => t < change ? '周六，去湖边看日出' : '周日，去湖边看日出'
const cues = [
  [3.65,5.99,'先记在今天的日记里'],
  [6.23,8.04,'做行程单的时候'],[8.15,10.71,'直接引用这一行就好'],
  [13.9,15.72,'那就改到周日吧'],[16,17.96,'你看，只改了一处'],
  [18,19.45,'两边就同步了'],[19.93,22.24,'再列个出门清单'],
  [22.45,23.62,'切换一下'],[23.67,26.29,'大纲就变成了思维导图']
]
function caption(t) {
  for(const [a,b,str] of cues) {
    const v=step(t,a,a+.16)*(1-step(t,b-.14,b))
    layer(v,()=>label(str,960,977+8*(1-v),41,ink,500,sans,'center'))
  }
}
function backdrop(t) {
  rect(0,0,W,H,gradient(220,0,1640,1080,'#faf2e3','#eff0e5','#cfdfd4'))
  glow(1420+Math.cos(t*.3)*154,152,902,'#fff9efed')
  glow(180,880,830,'#b4d2c985')
  layer(.26,()=>{
    for(let i=0;i<9;i++) {
      c.beginPath()
      c.ellipse(2280,1030,1080+i*47,419+i*47,-.38,0,tau)
      c.strokeStyle='#fffffa'
      c.lineWidth=2
      c.stroke()
    }
  })
}
function pointer(x,y,t,click,angle=0) {
  const pressure=1-.17*Math.max(0,1-Math.abs(t-click)*7)
  at(x,y,pressure,()=>{
    shadow(.23,()=>path('M0 0L13 55L23 39L37 61L47 54L32 33L53 31Z',ink,'#fff',3.8))
  },angle)
}
function calendar(x,y) {
  at(x,y,1,()=>{
    rect(-24,-21,48,45,null,8,moss,4)
    line(-12,-27,-12,-15,moss,4)
    line(12,-27,12,-15,moss,4)
    line(-24,-7,24,-7,moss,4)
    for(const x of [-11,0,11]) dot(x,6,2.6,moss)
  })
}
function pageIcon(x,y) {
  at(x,y,1,()=>{
    path('M-19 -24H5L20 -9V21Q20 25 15 25H-16Q-20 25 -20 21Z M5 -23V-9H19 M-9 3H9M-9 13H3',null,moss,4)
  })
}
function route(t) {
  rect(-400,-285,800,174,'#d2e1cc')
  path('M-420 -227Q-220 -165 -160 -222T126 -225T461 -249L440 -94H-430Z','#b9d6b7')
  path('M-445 -196Q-174 -235 -39 -147C64 -95 207 -208 415 -201V-96H-452Z','#8fbc9f')
  path('M-130 -301 C-105 -264 42 -279 -19 -228 S-124 -158 -11 -104H170C-98 -152 30 -159 69 -211S12 -276 24 -305Z','#77afa9','#e7ead6',4)
  const contour='M-418 -143 Q-210 -174 -206 -275T-26 -368M138 -123Q112 -166 157 -170T242 -282T450 -279'
  for(let i=0;i<6;i++)at(i*12,-i*2,1,()=>path(contour,null,'#fff8df65',1.5))
  for(const [x,y,s] of [[-282,-221,.88],[-250,-222,.6],[-132,-144,.6],[93,-249,.78],[122,-245,.55],[316,-151,.78],[344,-159,.53]]) {
    at(x,y,s,()=>path('M-17 0L-8 -15H-14L-5 -28H-10L0 -48L12 -27H6L15 -15H9L18 0Z','#487c66'))
  }
  const trail='M-330 -145C-203 -129 -259 -252 -108 -233S73 -89 256 -193'
  path(trail,null,'#fffbe4',11)
  layer(1,()=>{
    c.setLineDash([10,12])
    c.lineDashOffset=-t*14
    path(trail,null,'#bc5533',5)
  })
  dot(-330,-145,12,paper)
  dot(-330,-145,8,warm)
  at(256,-190+Math.cos(t*3)*3,.9,()=>{
    path('M0 0C-7 -13 -32 -32 -32 -53 A32 32 0 0 1 32 -53C32 -32 8 -13 0 0','#da5e36',paper,4)
    dot(0,-53,11,paper)
  })
}
function bullet(x,y,mirror=false,color=moss) {
  dot(x,y,6,color)
  if (mirror) layer(1,()=>{
    c.setLineDash([4.4,5.9])
    ring(x,y,15,color,3)
  })
}
function caret(x,y,t) {
  if (Math.sin(t*8)>-.7) line(x,y-24,x,y+25,moss,3.7)
}
function activeLine(t,right) {
  const y=68, x=-293
  const inserted=arrive(t,9.39,9.84)
  const lit=step(t,7.6,8.22)*(1-step(t,10.63,11.08))+step(t,15,15.58)*(1-step(t,18.8,19.5))
  const date=t>=change
  const sel=step(t,14.17,14.44)*(1-step(t,14.99,15.12))
  const size=50
  if(right&&!inserted) {
    bullet(-335,y,false,mute)
    const input=t<7.6?'':t<7.92?'@':'@日出'
    label(input,x,y,size,moss)
    caret(x+c.measureText(input).width+5,y,t)
    return
  }
  layer(right?inserted:1,()=>at(0,right?18*(1-inserted):0,1,()=>{
    layer(lit,()=>rect(-370,y-44,740,91,'#e5f1e7',16))
    bullet(-335,y,right)
    const count=right?9:[4.02,4.18,4.35,4.49,4.65,4.78,4.95,5.16,5.31].filter(v=>t>=v).length
    const str=note(t).slice(0,count)
    if(!right)layer(sel,()=>rect(x-4,y-31,108,66,'#b1dbef',5))
    if(date) {
      const v=arrive(t,change,change+.32)
      rect(x-6,y-33,112,69,'#ffdfbb',10)
      at(x+50,y,1+.08*Math.sin(v*pi),()=>label(str.slice(0,2),0,0,size,'#a0401f',650,sans,'center'))
      label(str.slice(2),x+size*2,y,size,ink,550)
    }else label(str,x,y,size,ink,550)
    if(!right&&t<6.26)caret(x+size*count+2,y,t)
    if(!right&&t>change&&t<16.04)caret(x+size*2+4,y,t)
  }))
}
function paperPage(t,x,y,s,right) {
  at(x,y,s,()=>{
    panel(-400,-285,800,570)
    if(right)layer(1,()=>{
      rect(-400,-285,800,174,'#0000',[32,32,0,0])
      c.clip()
      route(t)
    })
    if(right)pageIcon(-319,-46)
    else calendar(-319,-46)
    label(right?'行程单':'今日日记',-268,-49,51,ink,670)
    for(const i of [0,1,2])dot(302+i*18,-47,4.5,'#94a39c')
    line(-348,8,348,8,'#dde5df',2)
    bullet(-335,166,false,'#8a9b94')
    label(right?'出门清单':'查一下日出时间',-293,165,42,mute,450)
    activeLine(t,right)
    if(!right)return
    const popup=arrive(t,7.66,8.07)*(1-step(t,9.38,9.58))
    layer(popup,()=>at(0,12*(1-popup),1,()=>{
      shadow(.59,()=>rect(-320,118,659,157,'#fffffd',18,'#e0e7dd',2))
      label('引用块',-285,155,27,mute)
      rect(-306,182,630,78,'#e1eee5',11)
      bullet(-274,220)
      label(note(t),-240,219,35,ink,520)
      path('M284 206v16h-26m9 -9l-10 9l10 10',null,moss,3)
    }))
    const a=step(t,8.31,8.63)*(1-step(t,9.48,9.83))
    const move=arrive(t,8.35,9.35)
    layer(a,()=>pointer(309-221*move,305-76*move,t,9.395))
  })
}
function linked(t,y) {
  const a=arrive(t,9.44,10.08)
  layer(a,()=>{
    const bx=960, by=y+68
    line(bx-55,by,bx+55,by,'#649081',3.5)
    dot(bx-55,by,6,moss)
    dot(bx+55,by,6,moss)
    at(bx,by,a,()=>{
      dot(0,0,36,moss)
      path('M-6 -2L-12 -2A8.5 8.5 0 0 0 -12 15H-3Q4 15 4 8 M6 2L12 2A8.5 8.5 0 0 0 12 -15H3Q-4 -15 -4 -8M-8 8L8 -8',null,paper,3.5)
    })
    for(const beat of [15.04,16.83]){
      const p=span(t,beat,beat+.74)
      layer(Math.sin(p*pi),()=>ring(bx,by,36+p*29,moss,3))
    }
  })
}

function stillLife(t) {
  const deep='#173b36', pine='#386e62', pale='#e8d6a8'
  dot(0,0,248,'#f3eddb')
  dot(88,-105,97,gradient(0,-210,0,-6,'#f77946','#ffc981'))
  for(let i=0;i<6;i++)oval(114+32*Math.cos(i),-110+i*11,54+i*5,1.7,'#fcf2cd9c')
  for(const side of [-1,1])layer(1,()=>{
    c.scale(side,1)
    at(173,114,1,()=>{
      path('M0 40Q8 -102 77 -184',null,pine,4)
      for(let i=0;i<5;i++){
        at(9+i*i*2,-i*34,1-i*.045,()=>{
          path('M0 0Q12 -42 77 -53Q50 -2 0 0',i%2?pine:'#72937c')
          path('M0 0Q-45 -21 -21 -72Q6 -51 0 0',i%2?'#759d80':'#54866b')
        })
      }
    },.09*Math.sin(t*1.5+side))
  })
  oval(0,164,264,22,'#bcc2a4')
  oval(24,156,218,14,'#7e957f')
  at(-127,-23,1,()=>{
    rect(-47,-114,94,280,pine,24)
    rect(-47,-114,94,65,deep,15)
    rect(-35,-39,68,6,pale,3)
    rect(-31,-19,12,149,'#639381',6)
    line(31,-36,31,114,'#275448',10)
    rect(-41,-51,82,6,'#d59f61',2)
  })
  at(119,6,1,()=>{
    path('M-37 -45 L-77 137 M-3 -36L0 148M17 -43L68 134',null,deep,16)
    path('M-12 -48L-9 -110H32M-34 -49H16',null,'#586661',18)
    rect(-30,-106,43,47,deep,4)
    for(const x of [-50,-30,-10])line(x,-36,x+11,-36,pale,5)
  })
  at(10,58+Math.sin(t*2.2)*3,1,()=>{
    path('M-139 16C-256 33 -243 -57 -201 -35C-181 -28 -157 16 -197 54C-281 140 -98 121 -46 63',null,'#b45031',12)
    rect(-124,-91,46,37,deep,6)
    rect(-35,-102,112,59,deep,10)
    rect(-152,-73,304,177,deep,21)
    rect(-152,-70,304,55,'#d6ba83',[18,18,0,0])
    rect(-129,-52,29,18,deep,3)
    rect(77,-53,51,22,paper,3)
    dot(-106,14,9,warm)
    dot(13,12,98,pale)
    dot(13,12,90,deep)
    ring(13,12,74,'#709587',4)
    dot(13,12,63,'#101e20')
    ring(13,12,50,pine,3)
    dot(13,12,39,'#26565a')
    dot(13,12,25,'#14262d')
    dot(-5,-8,12,'#f1e6bf')
    dot(11,-17,5,paper)
    for(let i=0;i<5;i++)line(-129+i*8,49,-129+i*8,78,pine,3)
  },-.08)
}
const packing=[
  {name:'摄影',items:['相机','三脚架']},
  {name:'随身',items:['外套','保温杯']}
]
function toggleMap(v) {
  rect(-277,-45,554,90,'#e9efea',20)
  shadow(.22,()=>rect(-268+v*260,-37,228+v*31,74,'#fffef9',15))
  const color=v>.5?mute:moss
  for(let i=-1;i<=1;i++) {
    line(-199,12*i,-169,12*i,color,3)
    dot(-210,12*i,2.6,color)
  }
  label('大纲',-148,-2,34,color,600)
  const other=v>.5?moss:mute
  path('M29 0H43V-14H55M43 0V14H55',null,other,3)
  dot(25,0,5,other)
  dot(59,-14,5,other)
  dot(59,14,5,other)
  label('思维导图',82,-2,34,other,600)
}
function checklist(t) {
  const enter=ease(t,19.39,20.19)
  const v=ease(t,22.86,24.04)
  at(0,(1-enter)*991,1,()=>{
    const h=arrive(t,19.66,20.32)
    layer(h,()=>label('出门清单',268,184+(1-h)*20,76,ink,650,serif))
    at(1415,182,1,()=>toggleMap(step(t,22.87,23.22)))
    panel(222,270,1476,614,35)
    layer(v,()=>{
      rect(224,272,1472,610,'#e6f0ea',34)
      for(let x=259;x<1680;x+=37)
        for(let y=300;y<870;y+=37) dot(x,y,1.8,'#365d5229')
    })
    const fade=arrive(t,19.86,20.78)*(1-step(t,22.82,23.41))
    layer(fade,()=>at(1301+120*(1-fade),566,.95*fade,()=>stillLife(t),.12*(fade-1)))
    const root=[lerp(756,960,v),lerp(490,575,v)]
    const tree=packing.map(({name,items},i)=>{
      const side=i===0?1:-1
      const xx=lerp(382,960-344*side,v), yy=lerp(370+i*262,575,i?v:step(v,.46,1))
      return {name,x:xx,y:yy,side,kids:items.map((name,j)=>({
        name,x:lerp(494,960-590*side,v),y:lerp(450+i*262+j*76,454+j*242,!i&&j?step(v,.16,1):v)
      }))}
    })
    layer(step(t,23.46,23.89),()=>{
      for (const group of tree) {
        line(root[0],root[1],group.x,group.y,'#83a795',4)
        for (const leaf of group.kids) {
          const mid=(group.x+leaf.x)/2
          path('M'+group.x+' '+group.y+' C'+mid+' '+group.y+' '+mid+' '+leaf.y+' '+leaf.x+' '+leaf.y,null,'#83a795',4)
        }
      }
    })
    const panelV=step(t,23.51,23.95)
    for(const [i,group] of tree.entries()) {
      const a=arrive(t,19.86+i*.67,20.29+i*.67)
      const {x,y,kids}=group
      layer(a,()=>{
        layer(1-step(v,0,.27),()=>{
          line(x-11,y+41,x-11,y+165,'#d4ded4',3)
          path('M'+(x-21)+' '+(y-4)+'l10 10l10 -10',null,moss,4)
        })
        layer(panelV,()=>rect(x-93,y-45,186,90,'#c8dfd2',16,'#b3cebc',2))
        label(group.name,x+77*(1-v),y+18*(1-a)-1,46,ink,610,sans,'center')
      })
      for (const [j,leaf] of kids.entries()) {
        const start=20.1+i*.67+j*.23
        const b=arrive(t,start,start+.41)
        layer(b,()=>{
          layer(panelV,()=>rect(leaf.x-112,leaf.y-47,224,94,paper,15,'#d6e4db',2))
          layer(1-step(v,0,.27),()=>bullet(leaf.x-13,leaf.y,false,moss))
          label(leaf.name,leaf.x+(24+leaf.name.length*20)*(1-v),leaf.y+16*(1-b)-1,40,ink,500,sans,'center')
        })
      }
    }
    layer(step(t,23.56,23.98),()=>{
      rect(root[0]-141,root[1]-59,282,118,moss,19)
      label('出门清单',root[0],root[1]-3,48,paper,600,sans,'center')
    })
    const a=arrive(t,22.01,22.81)
    layer(a*(1-step(t,22.95,23.34)),()=>pointer(1707-142*a,372-160*a,t,22.855))
  })
}
function shower(t,amount) {
  layer(amount,()=>{
    c.save()
    c.globalCompositeOperation='color'
    rect(0,0,W,H,'#446371')
    c.restore()
    rect(0,0,W,H,gradient(0,0,0,H,'#183348c9','#425a68ad','#1b3c4a66'))
    const rand=rng(382)
    for(let i=0;i<990;i++){
      const z=rand(), h=12+z*42, v=(t-10)*(650+z*900)
      const x=(2550+rand()*2300-v*.19)%2300-140, y=(rand()*1200+v)%1200-80
      line(x,y,x-h*.19,y+h,i%4?'#e6f8ff29':'#e6f8ff55',.7+z)
    }
    for(let i=0;i<120;i++){
      const p=(rand()+t*1.55)%1
      layer(1-p,()=>{
        c.beginPath()
        c.ellipse(rand()*1920,740+rand()*340,4+39*p,1+6*p,0,0,tau)
        c.strokeStyle='#e3f8ffd4'
        c.lineWidth=1.8-p
        c.stroke()
      })
    }
  })
}
function lyric(str,x,y,t,start,gap,size,color=ink) {
  Array.from(str).forEach((char,i)=>{
    const a=arrive(t,start+i*gap,start+i*gap+.46)
    layer(a,()=>label(char,x+i*(size+4),y+26*(1-a),size,color,610,serif))
  })
}
function banner(t,x,y,s) {
  const storm=step(t,10.91,11.69)*(1-step(t,13.24,14.1))
  const full=1-ease(t,3.01,4.11)+ease(t,10.82,11.72)*(1-ease(t,13.31,14.09))
  const w=lerp(800*s,W,full), h=lerp(174*s,H,full)
  const u=lerp(x,960,full), v=lerp(y-198*s,540,full)
  layer(1,()=>{
    rect(u-w/2,v-h/2,w,h,'#e5e6d2',[32*s*(1-full),32*s*(1-full),0,0])
    c.clip()
    const k=w/W
    at(u-w/2,v-lerp(596,540,full)*k,k,()=>{
      lake(t<6?t*.88:5.28+.055*(t-6),1-full,storm)
      shower(t,storm)
      layer(1-step(t,2.94,3.54),()=>{
        lyric('周六，',189,230,t,.23,.14,112)
        lyric('去湖边看日出。',183,390,t,1.22,.18,116)
      })
      layer(1-step(t,13.21,13.51),()=>{
        lyric('可周六',183,225,t,11.32,.12,115,paper)
        lyric('要下雨啊。',182,392,t,12.23,.129,120,paper)
      })
    })
  })
}
function notes(t) {
  const split=ease(t,5.9,6.98)
  const x=lerp(960,499,split), y=lerp(530,569,split)
  const s=lerp(1.33,1,split)
  const second=ease(t,6.06,7.05)
  const exit=ease(t,19.32,20.14)
  at(0,-exit*1060,1,()=>{
    layer(1-exit,()=>{
      const heading=arrive(t,6.61,7.32)
      layer(heading,()=>{
        const next=step(t,11.76,12.3)
        layer(1-next,()=>label('一行笔记，两处用。',960,174+(1-heading)*28,75,ink,650,serif,'center'))
        layer(next,()=>{
          const result=arrive(t,15.57,16.34)
          layer(1-result,()=>label('改到周日。',960,174-result*35,75,ink,650,serif,'center'))
          layer(result,()=>label('一处修改，处处同步。',960,174+30*(1-result),75,ink,650,serif,'center'))
        })
      })
      paperPage(t,x,y,s,false)
      layer(second,()=>paperPage(t,1421+440*(1-second),y,1,true))
      linked(t,y)
      banner(t,x,y,s)
      const point=step(t,13.92,14.24)*(1-step(t,14.55,14.97))
      const drag=arrive(t,14.15,14.55)
      layer(point,()=>pointer(x-292+100*drag+55*(1-point),y+86+65*(1-point),t,14.17))
    })
  })
}
function closing(t) {
  const p=ease(t,26.02,26.96)
  if(!p)return
  layer(1,()=>{
    const x=lerp(960,1375,p),y=lerp(538,398,p)
    c.beginPath()
    c.arc(x,y,p*1680,0,tau)
    c.clip()
    lake(1.3+(t-26)*.96)
    const a=arrive(t,26.59,27.21)
    layer(a,()=>logo(212,163+30*(1-a),182))
    const b=arrive(t,26.85,27.63)
    layer(b,()=>label('你的本地大纲笔记',211,412+18*(1-b),72,ink,640,serif))
    const d=arrive(t,27.31,27.88)
    layer(d,()=>{
      line(218,496,287,496,warm,4)
      label('qua.leay.net',311,493,43,ink,500,book)
    })
  })
}
function frame(t) {
  c.lineCap=c.lineJoin='round'
  backdrop(t)
  if(t<20.2)notes(t)
  if(t>19.39&&t<27)checklist(t)
  layer(1-step(t,26.1,26.52),()=>{
    logo(78,58,60)
    layer(step(t,11.29,11.68)*(1-step(t,13.38,13.69)),()=>label('Qua',150.6,89.8,49.2,paper,500,book))
  })
  caption(t)
  closing(t)
  grain(t<3.5||t>26.5 ? .83 : .56)
}
