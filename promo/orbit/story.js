const subtitle=[
  [5.26,6.31,'对我来说'],[6.45,8.94,'是从日记里的一行字开始的'],
  [9.52,11.75,'周六，晚上九点'],[11.87,13.74,'出发去看流星雨'],
  [14.24,16.97,'在相里，写过的这一行'],[17.05,19.18,'换个地方也能用'],
  [20.15,21.95,'云要到半夜才散'],[22,23.93,'那就晚两小时出发'],
  [24.1,25.63,'我只改了日记'],[25.7,27.96,'计划里的时间也跟着变了'],
  [29.52,31.6,'再想想，要带点什么？'],[31.85,34.84,'相机、三脚架，还有热咖啡'],
  [35.18,36.98,'切到思维导图'],[37.11,38.99,'看看还漏了什么'],
  [39.96,41.54,'再翻翻画廊'],[41.66,44.34,'选一个看星星的好地方'],
  [46.37,47.3,'快看'],[47.97,48.99,'来了']
]
function caption(t){
  for(const [a,b,str] of subtitle){
    const u=between(t,a,b,.14)
    group(u,()=>{
      c.shadowColor='#000';c.shadowBlur=14;c.shadowOffsetY=2
      text(str,960,982+8*(1-u),39,white,530,'center',hans,2.5)
    })
  }
}
function kicker(s,x,y,color=ice){
  box(x,y-3,44,5,2,color)
  text(s,x+62,y,23,color,550,'left',mono,4)
}
function big(str,x,y,size,a,color=white,tracking=0,delay=.055){
  Array.from(str).forEach((char,i)=>{
    const u=out(a,delay*i,delay*i+.49)
    group(u,()=>{
      const left=x+i*(size+tracking)
      c.beginPath();c.rect(left-8,y-size*.68,size+11,size*1.31);c.clip()
      text(char,left,y+size*(1-u),size,color,820)
    })
  })
}
function trackingRing(x,y,r,t,alpha,tilt=0){
  group(alpha,()=>pen(x,y,1,tilt,()=>{
    arc(0,0,r,'#bad6ff70',1)
    for(let i=0;i<120;i++){
      const a=i*tau/120+.086*t
      const l=i%10?i%5?7:14:29
      line(Math.cos(a)*(r+3),Math.sin(a)*(r+3),Math.cos(a)*(r+l),Math.sin(a)*(r+l),i%10?'#bddcff9c':ice,i%5?1.1:2.2)
    }
    for(const a of [t*.29,t*.29+Math.PI]){
      arc(0,0,r-9,ice,2.1,a,a+.17)
      dot(Math.cos(a)*r,Math.sin(a)*r,5,white)
    }
  }))
}
function wideStreaks(t,v){
  group(v,()=>{
    const rand=rng(45)
    for(let i=0;i<240;i++){
      const a=rand()*tau,rad=140+((rand()+t*.68)%1)**2*1560
      const len=(.08+rand()**2*.67)*rad
      const x=960+Math.cos(a)*rad,y=540+Math.sin(a)*rad
      const X=x+Math.cos(a)*len,Y=y+Math.sin(a)*len
      line(x,y,X,Y,grad(x,y,X,Y,'#436bff00',i%9?'#87d9ff80':'#ffc586d0'),1+rand()*2.1)
    }
  })
}
function intro(t){
  const dive=ease(t,3.38,4.36)
  const expand=ease(t,8.33,9.34)
  const reveal=ease(t,5.6,6.57)
  if(t<4.255){
    const r=(.419-.082*out(t,0,3.9))*(1+dive*2.3)
    const x=.281*(1-dive)
    backdrop({sky:[.2,-.025,.57+.059*t,.74],orbit:[x,.014,r,1],light:[0,1,0,1],weather:[1-.03*t,0,.012,0]})
    dust(.55,.008*t+.3*dive,.044*t,.71,3500)
    orbitals(t,x,0,.89,1.05*dive,.27,dive)
    overlay(()=>{
      group(1-smooth(t,3.44,3.92),()=>{
        kicker('QUA   /   METEOR',146,308)
        big('一场流星雨',139,460,133,t-.41,white,-4)
        big('从哪儿开始？',139,630,110,t-2.28,grad(120,580,830,630,ice,'#899aff'),-2)
      })
      trackingRing(960+x*1080,525,1080*r+60,t,.43*(1-dive))
      wideStreaks(t,dive)
    })
    post({bloom:.69,shift:dive*.035,exposure:1.03,glow:[.03,.04,0,pulse(t,4.246,.114)*1.6]})
    return
  }
  const fall=out(t,4.21,5.81)
  const p=.256*reveal-.25*expand
  backdrop({sky:[.27,.1,.71,.117],weather:[.94-.22*expand,.06,-.11,0],light:[0,1,0,.65]})
  dust(.84,.51*fall+t*.024+.46*expand,.47*t,.6)
  orbitals(t,p,.035,.91,.69+.33*expand,-.31,expand)
  optic([p,.035,(.71+2.83*fall+.49*reveal)*(1-.89*expand),.82],[(1-fall)*1.68+.448-.086*(t-5),-1.8+1.18*fall+(t-5)*.105+1.65*expand,.25-.08*(t-5),.61*t],[.73,1,0,0])
  overlay(()=>{
    group(between(t,5.87,8.75,.32),()=>{
      kicker('QUA   /   JOURNAL',157,310)
      big('一行字',137,531,203,t-6.07,white,-8,.11)
      group(out(t,6.67,7.48),()=>dot(762,604,21,ice))
      line(150,733,150+628*out(t,6.02,7.56),733,'#bccce755',1.6)
      text('01',150,788,32,ice,500,'left',mono)
      text('日记',226,784,33,white,520,'left',hans,7)
    })
    wideStreaks(t,Math.max(expand,1-fall))
    caption(t)
  })
  post({bloom:.59,shift:.016*(expand+1-fall),glow:[p,.035,0,pulse(t,4.226,.094)*1.6+pulse(t,9.32,.093)*1.63]})
}
const hour=t=>t<23.93?'21:00':'23:00'
const entry='出发去看流星雨'
const station=bitmap(1240,636)
function noteTexture(t,plan=false){
  return station(()=>{
    box(0,0,1240,636,44,grad(0,0,1240,636,'#182b49f7','#091020fa','#0a1024fe'))
    halo(plan?1118:213,0,640,plan?'#8853ee3d':'#189be443')
    box(2,2,1236,632,43,null,plan?'#a690e983':'#8ae8ff7c',3)
    const color=plan?'#bbadff':ice
    pen(110,110,1,0,()=>{
      if(plan){
        path('M-37 -31Q-37 -38 -30 -38H13L36 -15V31Q36 38 28 38H-30Q-37 38 -37 31Z M13 -36V-14H35M-17 -1H16M-17 16H8',color,5)
      }else{
        box(-38,-32,76,68,12,null,color,5)
        path('M-19 -43V-23M19 -43V-23M-36 -9H36',color,5)
        dot(-16,9,5,color);dot(0,9,5,color);dot(16,9,5,color)
      }
    })
    text(plan?'拍摄计划':'今日日记',187,103,67,white,670)
    for(let i=0;i<3;i++)dot(1080+i*28,110,6,gray)
    line(76,196,1164,196,'#bbd5ff32')
    const on=plan?out(t,17.52,18.09):1
    const changed=t>=23.93
    const type=plan?1:seg(t,9.54,12.9)
    const fill=plan?'#8f7dff1c':'#42dffc19'
    box(52,249,1136,143,25,fill,plan?'#9989ff2a':'#74e6ff29',2)
    dot(116,320,10,color)
    if(plan&&on)group(on,()=>{c.setLineDash([7,9]);arc(116,320,26,color,4)})
    group(on,()=>{
      const weekday=type<.027?'':type<.08?'周':'周六'
      text(weekday,172,316,64,white,600)
      const timeStr=hour(t).slice(0,Math.max(0,Math.floor((type-.18)*22)))
      const lineStr=entry.slice(0,Math.max(0,Math.floor((type-.58)*18)))
      if(changed)box(333,264,225,112,14,'#71f1ff')
      text(timeStr,347,322,66,changed?'#071326':color,600,'left',mono)
      text(lineStr,601,316,64,white,600)
      if(!plan&&t<13.78&&Math.cos(t*10)>-.61){
        const z=type<.18?172+64*weekday.length:type<.6?347+40*timeStr.length:601+64*lineStr.length
        line(z+6,280,z+6,359,ice,5)
      }
    })
    if(plan&&on<1)group(1-on,()=>{
      const q=t<15.51?'':t<15.76?'@':t<15.96?'@流':'@流星'
      text(q,172,312,63,ice,580)
      line(179+c.measureText(q).width,280,179+c.measureText(q).width,356,color,4)
    })
    dot(116,498,9,gray)
    text(plan?'设备清单':'查一下云量',172,490,56,gray,480)
    if(plan)group(between(t,15.78,17.66,.24),()=>{
      box(151,396,1010,186,22,'#131e37','#a2affb85',2)
      text('引用块',194,445,34,'#b9ccf2',550)
      box(163,477,986,91,16,'#283a5e')
      text('周六  21:00   出发去看流星雨',195,518,47,white,540)
      path('M1086 501V529H1043M1056 514L1042 529L1056 544',ice,4)
    })
  })
}
function link(t,p){
  const x=860,y=564
  group(p,()=>{
    for(let i=0;i<12;i++){
      const h=(26+i*4)*Math.sin(4*t+i*.51)
      path('M'+x+' '+y+'c70 '+h+' 130 '+(-h)+' 200 0',i%3?'#79cfff61':'#bc85ffc2',2.25)
    }
    const u=((t+.49)*1.34)%1
    halo(x+u*200,y,75,'#46d0ffab')
    dot(x+u*200,y,5,white)
    for(let i=0;i<2;i++){
      halo(x+i*200,y,68,'#66cdff76')
      dot(x+i*200,y,8,white)
    }
  })
}
function journal(t){
  const mirror=t>23.9
  const arrive=ease(t,9.29,10.32)
  const split=ease(t,13.42,14.88)
  const leave=ease(t,19.46,20.19)*(mirror?0:1)
  const snap=mirror?1-out(t,23.88,24.89):0
  const push=ease(t,27.09,27.89)
  const joined=out(t,17.45,18.28)
  const growth=1+.36*(1-arrive)+.98*snap+push*.47
  const z=(1.07-.434*split)*growth
  const y=549+15*split
  const x=960-486*split
  backdrop({sky:[.18,.08,-.82,.229],weather:[1,t*.021,0,.04],light:[0,.66,0,.7]})
  dust(.75,t*.024,.12*t,.77,4100)
  orbitals(t,0,-.03,1.21,.21+.51*leave,-.36,leave)
  const rx=.031*Math.sin(t*.79)
  const ry=(1-split)*(.48*(1-arrive)-.18+.038*(t-10))+.21*split-.155*joined
  const xp=x-(snap+push)*480-leave*1110
  const yp=y-48*(1-arrive)+40*push
  plate(noteTexture(t),xp,yp,1240*z,636*z,{round:42*z,rx,ry:ry-.7*leave,rz:(1-split)*(.043-.12*(1-arrive))-.28*push,sweep:seg(t,9.26,10.74)*2-.5})
  if(split>0){
    const r=ease(t,13.73,15.15)
    const scale=.636*growth
    plate(noteTexture(t,true),1446+(1-r)*1198+snap*480+leave*1150+push*480,yp,1240*scale,636*scale,{alpha:r,round:42*scale,ry:-.5*(1-r)-ry+.7*leave,rx:-rx,rz:-.085*(1-r)+.23*push,sweep:seg(t,13.96,15.66)*2-.5})
  }
  overlay(()=>{
    group(smooth(t,9.94,10.47)*(1-smooth(t,27.18,27.59)),()=>{
      brand(73,62,.93)
      text(split<.5?'01   /   日记':'02   /   镜像',1840,94,27,gray,550,'right',hans,4)
    })
    group(between(t,14.37,19.87,.43),()=>{
      text('同一行笔记，两个位置。',960,227,75,white,700,'center',hans,1)
      link(t,joined)
    })
    if(mirror)group(between(t,24.11,27.53,.35),()=>{
      link(t,1)
      text('一处修改，处处同步。',960,227,82,white,720,'center')
    })
    caption(t)
    wideStreaks(t,push)
  })
  post({bloom:.29,shift:.008*(leave+snap+push),glow:[0,-.02,1.09*pulse(t,17.69,.12),1.63*pulse(t,9.32,.093)+.89*pulse(t,23.93,.098)+.56*pulse(t,27.83,.113)]})
}
function late(t){
  const u=seg(t,20,24)
  const flip=seg(t,22.84,23.93)
  backdrop({sky:[-.23,.11,.34+u*.45,.43],travel:[2,u,3*u,-.13+.13*u],weather:[1.14-u*.22,0,.1,0],light:[0,.54,1,.54]})
  dust(.48,.08*t,0)
  overlay(()=>{
    const v=between(t,19.86,24.06,.31)
    group(v,()=>{
      pen(960,518,1.2-.21*out(t,19.81,20.75)+.31*ease(t,23.58,24),0,()=>{
        text('周六    /    出发时间',0,-247,41,ice,550,'center',hans,7)
        text('2',-420,0,337,white,600,'center',mono)
        text(':00',214,0,337,white,600,'center',mono)
        group(1,()=>{
          c.beginPath();c.rect(-338,-152,223,304);c.clip()
          for(let j=0;j<3;j++){
            const d=(j-2*(flip*flip*(3-2*flip)))*315
            text(String(j+1),-219,d,337,flip>0?ice:white,600,'center',mono)
          }
        })
        for(let k=-25;k<=25;k++){
          const w=k%5?12:28
          line(k*20,209,k*20,209+w,k===0?ice:'#c3d4ff7b',k%5?2:4)
        }
        const pos=(flip-.5)*995
        halo(pos,223,101,'#77b2ff88')
        line(pos,196,pos,259,ice,7)
      })
    })
    caption(t)
  })
  post({exposure:.97,bloom:.35,glow:[0,0,0,.89*pulse(t,23.93,.098)]})
}
function explode(t){
  const r=out(t,27.74,28.94)
  const v=ease(t,29.13,30.03)
  const k=seg(t,27.76,30.1)
  backdrop({sky:[0,.07,-.42,.193],weather:[1-.36*k,0,0,.16],light:[0,.82,0,.64]})
  dust(1.14,.95*k,k*2,.5,7700)
  orbitals(t,0,0,1.17,1.02,-.5+k*.88,v)
  optic([0,0,(1+3.8*r)*(1-.91*v),1],[.75+.61*k,k*2.75,.69*k,k*2],[.82,0,.662+.39*r+v*.52,0])
  overlay(()=>{wideStreaks(t,.64*(1-r)+v);caption(t)})
  post({bloom:.52,shift:.014*(v+1-r),glow:[.04,.07,.24,.56*pulse(t,27.83,.113)+1.38*pulse(t,30,.08)]})
}
const gear=[['摄影','相机','三脚架'],['补给','热咖啡','保温杯']]
function miniIcon(kind,x,y,hue){
  pen(x,y,.98,0,()=>{
    if(kind===0){
      path('M-27 -16H-13L-8 -22H9L15 -16H27V20H-27Z',hue,3.7)
      arc(0,1,10.5,hue,3.5)
    }else if(kind===1)path('M-9 -12V-22H9V-11H-9L16 -19M0 -10V22M0 -10L-19 23M0 -10L19 23',hue,3.7)
    else if(kind===2)path('M-21 -4H14V10Q14 22 -3 22Q-21 22 -21 10ZM14 -1Q32 -1 24 9Q22 14 14 13M-13 -14L-15 -23M-4 -14L-6 -23M5 -14L3 -23',hue,3.8)
    else{box(-14,-24,28,48,7,null,hue,3.7);line(-14,-11,14,-11,hue,3.7)}
  })
}
function gearNodes(t){
  const a=ease(t,34.62,36.29)
  const fade=1-smooth(t,38.72,39.48)
  const center=960
  const root=[mix(375,center,smooth(a,.0,.86)),mix(238,543,smooth(a,.35,1))]
  const all=[]
  for(let i=0;i<2;i++){
    const side=i?1:-1
    const bx=mix(353,center+side*390,i?a:smooth(a,0,.53))
    const by=mix(378+i*273,543,i?a:smooth(a,.48,.93))
    const children=[]
    for(let j=0;j<2;j++){
      const id=i*2+j
      const name=gear[i][1+j]
      children.push({x:mix(482,center+side*716,i?a:smooth(a,.0,.55)),y:mix(461+i*273+j*84,410+j*267,i?a:smooth(a,.36,.95)),id,name})
    }
    all.push({x:bx,y:by,children,tone:i?'#bdadff':ice,name:gear[i][0]})
  }
  const flow=smooth(t,35.37,36.13)
  function edge(x,y,X,Y,color){
    const curve=(x+X)/2
    const d='M'+x+' '+y+' C'+curve+' '+y+' '+curve+' '+Y+' '+X+' '+Y
    path(d,color+'48',8)
    path(d,color+'c8',2)
    group(1,()=>{
      c.setLineDash([39,550])
      c.lineDashOffset=-(t-35.5)*277
      path(d,white,4)
    })
  }
  group(fade*smooth(t,30.16,30.64),()=>{
    group(1-smooth(t,34.77,35.38),()=>{
      box(184,112,46,5,2,ice)
      text('03   /   大纲',258,113,29,ice,550,'left',hans,4)
      line(185,311,810,311,'#a7b9db42',2)
    })
    group(flow,()=>{
      brand(73,62,.93)
      text('03   /   思维导图',1840,94,27,gray,550,'right',hans,4)
      for(const g of all){
        edge(...root,g.x,g.y,g.tone)
        for(const child of g.children)edge(g.x,g.y,child.x,child.y,g.tone)
      }
    })
    const t0=out(t,30.04,30.82)
    group(t0,()=>pen(root[0]-80*(1-t0),root[1],1,0,()=>{
      group(flow,()=>{
        halo(0,0,254,'#427ef255')
        box(-170,-66,340,132,33,grad(-175,0,170,0,'#5ce4ff','#8eafff'),white,2)
      })
      text('拍摄清单',0,0,96-40*a,flow>.56?black:white,770,'center')
    }))
    for(let i=0;i<2;i++){
      const g=all[i],color=g.tone
      const reveal=out(t,30.86+1.33*i,31.52+1.33*i)
      group(reveal,()=>{
        group(1-smooth(t,34.85,35.34),()=>{
          line(g.x-98,g.y+46,g.x-98,g.y+171,'#466182',2)
          pen(g.x-98,g.y,1,0,()=>path('M-12 -6L0 6L12 -6',color,4))
        })
        group(flow,()=>{
          box(g.x-112,g.y-53,224,106,26,'#0e1930',color+'c0',2)
          halo(g.x,g.y,134,color+'1a')
        })
        text(g.name,g.x,g.y-2+22*(1-reveal),52,color,650,'center')
      })
      for(const leaf of g.children){
        const begin=[31.68,32.42,33.1,33.65][leaf.id]
        const b=out(t,begin,begin+.567)
        const {x,y}=leaf
        const glow=pulse(t,begin+.24,.16)
        group(b,()=>pen(x+61*(1-b),y,.89+b*.11,0,()=>{
          group(flow,()=>box(-149,-51,298,102,20,grad(-100,-40,100,40,'#202d4d','#0a1529'),color+'60',2))
          group(glow*.5,()=>halo(-95,0,142,color+'8f'))
          miniIcon(leaf.id,-96,0,color)
          text(leaf.name,-36,-2,43,white,530)
        }))
      }
    }
  })
}
function packing(t){
  const open=out(t,30,31.31)
  const morph=ease(t,34.65,36.27)
  const zoom=ease(t,38.59,39.57)
  const twist=ease(t,31.72,32.51)+ease(t,32.94,33.62)
  backdrop({sky:[.19,-.03,-.77,.23],weather:[1,t*.017,-.13,.07],light:[0,.56,0,.88]})
  dust(.62,t*.05-.11*morph+zoom,.11*t,.75,6500)
  const size=(.623+1.421*open+.088*twist)*(.999-.56*morph-.287*zoom)
  orbitals(t,0,0,1.027,.45*morph+.68*zoom,.11,zoom)
  if(morph<1)optic([.372*open*(1-morph),.021,size,1],[.12*t+twist*.84+morph*2.21,.8*(t-30),0,0],[0,0,0,.14+.056*twist+.21*morph])
  if(morph>0&&morph<1)plate(world.texture,960,540,W,H,{alpha:smooth(t,35.16,36.13)})
  if(morph>0){
    overlay(()=>{
      group(smooth(t,35.08,36.01),()=>{
        box(0,0,W,H,0,'#05091aba')
        halo(950,551,791,'#112a755c')
        for(let j=0;j<4;j++){
          trackingRing(960,546,226+j*137+18*Math.sin(t+j),t*(j%2?1:-1),.1)
        }
      })
    })
  }
  overlay(()=>{
    group(1-zoom,()=>gearNodes(t))
    wideStreaks(t,zoom*.91)
    caption(t)
  })
  post({bloom:.375,shift:.009*(1-open+zoom),glow:[.37,.02,.14*pulse(t,31.98,.124),1.38*pulse(t,30,.08)+.38*pulse(t,35.4,.095)]})
}
const places=['云顶','落霞岭','星河谷','松风坡','北峰']
const posters=[]
const matte=bitmap(720,960)
function galleryImage(i){
  if(posters[i])return posters[i]
  const tile=target(1280*dpi,720*dpi)
  const prev=clock
  clock=45
  const skyData=[
    [-.31,0,.66,1.27],[.13,.14,-.72,.82],[0,.05,.78,.48],[0,.46,-.31,1.21],[-.17,.16,.46,.96]
  ]
  const id=[3,1,2,4,0][i]
  backdrop({sky:skyData[i],travel:[id,0,0,0],weather:[1,0,.065,i===4?.62:.08],light:[0,1,0,1.14]},tile)
  clock=prev
  posters[i]=tile.texture
  return tile.texture
}
function sceneTiles(t){
  const entry=out(t,39.24,40.23)
  const swipe=1+ease(t,40.37,41.42)+ease(t,41.47,42.46)+ease(t,42.55,43.58)
  const focus=ease(t,43.87,45.02)
  
  for(let i=0;i<5;i++)galleryImage(i)
  backdrop({sky:[0,0,.71,.186],weather:[.9,t*.036,.11,0],light:[0,1,0,.72]})
  dust(.76,t*.065,t*.04,.19)
  overlay(()=>{
    group(between(t,39.35,44.61,.34),()=>{
      brand(73,62,.92)
      text('04   /   画廊',1840,94,27,gray,550,'right',hans,4)
    })
  })
  const stack=places.map((name,i)=>({name,i,d:i-swipe})).sort((a,b)=>Math.abs(b.d)-Math.abs(a.d))
  for(const {i,name,d} of stack){
    const dist=Math.abs(d)
    if(dist>2.13)continue
    const side=clip(dist)
    const selected=i===4
    const x=960+d*(890-.73*side*135)+700*(1-entry)
    const y=540+side*19+(1-entry)*334
    const w=mix(988-255*side,1920,focus)
    const h=mix(567-102*side,1080,focus)
    const ry=d*-.48+1.22*(1-entry)
    const rz=side*.046*Math.sign(d)
    const rx=-.04*(1-focus)
    const alpha=entry*(selected?1:1-focus)
    const gain=1-side*.51
    const round=36*(1-focus)
    plate(posters[i],x,y,w,h,{round,rx,ry,rz,alpha,gain,sweep:-1})
    if(focus<1){
      const labelTex=matte(()=>{
        box(0,0,720,960,33,grad(0,572,0,960,'#00071400','#000512e0'),side>.1?'#b7cfed5a':'#ccf5ffce',4)
        c.scale(1,1.58)
        text('0'+(i+1),46,60,28,white,600,'left',mono,3)
        text(name,49,525,50,white,700)
        path('M620 545L660 505M625 505H660V540','#d4f6ff',4.3)
      })
      plate(labelTex,x,y,w,h,{round,rx,ry,rz,alpha:alpha*(1-focus),gain,sweep:2-side*3})
    }
  }
  overlay(()=>{
    group(entry*(1-focus),()=>{
      for(let i=0;i<5;i++){
        const u=clip(1-Math.abs(i-swipe))
        box(832+i*55,900,38,6,3,'#394860')
        group(u,()=>box(832+i*55,900,38,6,3,ice))
      }
    })
    caption(t)
  })
  post({bloom:.43,shift:.005*(1-entry),glow:[0,0,0,.35*pulse(t,39.396,.115)]})
}
function crag(seed,h=170){
  const rngLocal=rng(seed)
  const p=new Path2D()
  p.moveTo(-360,1368)
  const knots=[[-316,388],[-162,204],[-160,96],[-142,62],[-126,21],[-123,14],[-100,11],[-74,8],[-12,2],[51,3],[141,33],[161,67],[247,75],[289,105],[471,150],[596,235],[612,263],[891,342],[1128,400]]
  function rocky(a,b,u,v,s){
    if(s<1||Math.hypot(a-u,b-v)<5){p.lineTo(u,v);return}
    const x=(a+u)*.5+(rngLocal()-.5)*s*.53
    const y=(b+v)*.5+(rngLocal()-.5)*s
    rocky(a,b,x,y,s*.61)
    rocky(x,y,u,v,s*.61)
  }
  for(let j=1;j<knots.length;j++){
    const [x,y]=knots[j-1],[u,v]=knots[j]
    rocky(x,y,u,v,Math.min(h*.41,Math.hypot(x-u,y-v)*.4))
  }
  p.lineTo(1330,1030)
  p.closePath()
  return p
}
const rock=crag(4495)
function tripod(t){
  const obsidian='#01040b'
  const rim='#73d7ff85'
  pen(-56,-6,1,0,()=>{
    path('M-10 -88L-43 21M-5 -90L12 16M-7 -88L-6 12',obsidian,4)
    path('M-11 -88L-42 19',rim,1.1)
    box(-15,-100,16,19,3,obsidian)
    line(-15,-95,13,-84,obsidian,3)
    pen(-6,-102,1,.34,()=>{
      box(-9,-12,19,15,2,obsidian)
      box(-7,-16,8,5,1,obsidian)
      box(-30,-10,23,12,2,obsidian)
      box(-34,-12,8,16,1,obsidian)
      line(-33,-12,-10,-12,rim,1)
      dot(7,-7,1.7,'#ff7557')
    })
    const a=pulse(t,49.24,.09)
    group(a,()=>halo(-35,-119,62,'#bceaffee'))
  })
  path('M-9 -68Q-12 -55 -11 -43L-15 -27L-14 -11L-24 -7L-25 -1H-6L0 -26L7 -47L13 -28L18 -7L15 0H33L31 -6L26 -10L24 -31L21 -68Z',obsidian,1,obsidian)
  path('M-4 -118Q-11 -95 -15 -70L-11 -56L22 -59L25 -86L21 -112L13 -121Z',obsidian,1,obsidian)
  const sway=Math.sin(t*1.3)*.015
  pen(1,-111,1,sway,()=>{
    path('M-6 1Q-24 -5 -17 -14L-14 -21Q-15 -29 -7 -34Q7 -40 12 -29L15 -15L22 -8L14 3Z',obsidian,1,obsidian)
    path('M-16 -14L-18 -20L-13 -21Q-15 -29 -7 -34Q7 -40 12 -29',rim,1.45)
    path('M-8 0Q-22 -4 -22 10L-26 27L-19 41L-12 42L-9 24L-2 10Z',obsidian,1.7,obsidian)
    path('M-10 -1Q-23 -4 -23 13L-26 26L-19 41',rim,1.16)
    path('M11 6Q22 8 19 31L27 36L33 10Q32 -3 19 -6Z','#040915',3,obsidian)
    line(16,5,23,32,'#1c3454',1.5)
    const y=-14+3.8*Math.sin(t*4.4)
    path('M-11 -10 C7 -7 13 -16 26 -11Q41 '+y+' 60 '+(y-8)+'L58 '+y+' Q48 '+(y+5)+' 39 '+(y+3)+'T-10 -5Z',null,0,'#da4a22')
  })
}
function summit(t,z){
  const fx=out(t,45.04,48.95)
  if(!fx)return
  const x=1392+710*(1-fx)-z*74
  const y=789+387*(1-fx)+49*z
  pen(x,y,.91+z*.21,0,()=>{
    halo(-51,-61,271,'#1c7db838')
    path(rock,'#7bbcff73',3,grad(0,0,100,211,'#081529','#020613','#00030c'))
    group(1,()=>{
      c.clip(rock)
      const ran=rng(45)
      for(let i=0;i<680;i++){
        const u=ran()*1300-335,v=ran()*411
        const l=ran()*66,w=ran()*21
        path('M'+u+' '+v+'l'+(-l)+' '+l*1.4+'l'+w+' '+(-l*.42)+'Z',null,0,i%4?'#01030c99':'#2360b11d')
      }
    })
    tripod(t)
  })
}
function skyShow(t){
  const forward=seg(t,45,55)
  const pan=smooth(t,45,51.8)
  const start=smooth(t,45,46.04)
  const cross=ease(t,54.58,55.19)
  const rise=out(t,45.08,48.22)
  const reveal=smooth(t,47.95,49.11)
  const cam=forward*.93
  const fire=smooth(t,48.1,50.24)
  backdrop({
    sky:[-.17-.084*pan,.16-.063*rise,.46+.34*pan,.96+.11*pan],
    travel:[0,2.67*rise,pan*2.6,-.061*pan],
    weather:[1-.103*cam-.43*cross,.07*pan,.065+.106*pan,.62*(1-start)+1.43*reveal],
    light:[fire,1,0,1.14]
  })
  dust(.46+.92*cross,.12*cam+.7*cross,.2*cam,.09,3700)
  overlay(()=>{
    summit(t,cam)
    group(between(t,51.53,54.78,.39),()=>{
      box(0,0,W,H,0,grad(0,300,1402,300,'#01081efd','#040723b8','#03083500'))
      big('从一行字',144,435,100,t-51.52,white,1,.107)
      big('到一场流星雨',133,611,136,t-52.89,grad(143,608,986,604,ice,white),-2,.067)
    })
    wideStreaks(t,cross)
    caption(t)
  })
  post({bloom:.47,exposure:1.06,shift:cross*.024,glow:[.312,-.113,pulse(t,49.22,.092)*.32,pulse(t,55.04,.11)*1.68]})
}
function revealBrand(t){
  const land=out(t,55,56.64)
  const slide=ease(t,55.86,56.91)
  const x=-.262*slide
  const breath=Math.sin(seg(t,56.77,60)*Math.PI)
  backdrop({sky:[-.11,0,.81,.07],weather:[1,.04*t,.11,0],light:[0,.64,0,.34]})
  dust(.72-.34*slide,land*.29+.03*t,.31*t,.86,5300)
  orbitals(t,x,.1*slide,1.15,.28+.61*(1-slide),-.31)
  optic([x,.102*slide,1.4+land*3.27+slide*4.08-.14*breath,1-.76*land],[1.03*(1-land)+.017*breath,-1.73*(1-land)+.029*breath,.43*(1-land),1.12+(t-55)*.17],[.52,1,0,0])
  overlay(()=>{
    const a=out(t,56.58,57.42)
    group(a,()=>{
      c.beginPath()
      c.rect(796,246,840,370)
      c.clip()
      text('Qua',853+94*(1-a),438,265,white,630,'left','Georgia,serif',-12)
    })
    const b=out(t,56.82,57.74)
    group(b,()=>text('你的本地大纲笔记',960,695+42*(1-b),64,white,560,'center',hans,6))
    const d=out(t,57.19,58)
    group(d,()=>{
      line(633,808,750,808,'#75dfff80',2)
      text('qua.leay.net',960,803,40,ice,550,'center',mono,4)
      line(1170,808,1287,808,'#75dfff80',2)
    })
  })
  post({bloom:.33,shift:.011*(1-land),glow:[x,.05,.09*breath,1.68*pulse(t,55.04,.11)]})
}
function end(t){
  if(t<55.04)skyShow(t)
  else revealBrand(t)
}
function frame(t){
  clock=t
  if(t<9.32)intro(t)
  else if(t<19.98)journal(t)
  else if(t<23.93)late(t)
  else if(t<27.8)journal(t)
  else if(t<30)explode(t)
  else if(t<39.37)packing(t)
  else if(t<45)sceneTiles(t)
  else end(t)
}
