const waterline = 723
function hillside(seed,points,fuzz,trees) {
  const random=rng(seed)
  const knots=Array.from({length:560},()=>random()-.5)
  const noise=x=>lerp(knots[Math.floor(x)],knots[Math.ceil(x)],smooth(x%1))
  const shape=new Path2D()
  let k=0
  for(let x=-120;x<=2040;x+=2){
    while(x>points[k+1][0]) k++
    const [a,b]=points[k], [u,v]=points[k+1], f=(x+120)
    const y=lerp(b,v,smooth((x-a)/(u-a)))+fuzz*(noise(f/135)*1.3+noise(f/42)*.55+noise(f/13)*.26+noise(f/4)*.17+random()*.11)
    shape.lineTo(x,y)
    if(trees&&random()<.27){
      const h=(random()**2*.8+.2)*trees
      for(let b=0;b<=6;b++){
        const d=(6-b)*h*.027
        shape.lineTo(x-d,y-b*h/7)
        shape.lineTo(x-d*.4,y-(b+.15)*h/7)
      }
      shape.lineTo(x,y-h)
      for(let b=6;b>=0;b--){
        const d=(6-b)*h*.028
        shape.lineTo(x+d*.3,y-(b+.28)*h/7)
        shape.lineTo(x+d,y-b*h/7)
      }
    }
  }
  shape.lineTo(2040,waterline+1)
  shape.lineTo(-120,waterline+1)
  shape.closePath()
  return shape
}
const ridges=[
  [hillside(331,[[-120,522],[165,570],[460,562],[740,597],[1080,475],[1185,512],[1360,555],[1630,438],[1820,490],[2040,401]],38,0),'#c0baa3','#fae1bc',398],
  [hillside(530,[[-120,510],[140,525],[440,621],[697,600],[860,647],[1060,610],[1240,635],[1490,544],[1770,404],[2040,284]],27,8),'#81a09b','#e1d6b6',334],
  [hillside(503,[[-120,327],[160,527],[339,554],[552,646],[742,651],[993,577],[1158,649],[1310,659],[1530,607],[1690,548],[2040,442]],29,17),'#598683','#bdd0b7',465],
  [hillside(269,[[-120,432],[160,607],[342,629],[595,682],[755,690],[940,714],[1110,743],[1300,731],[1598,581],[1720,561],[2040,345]],21,33),'#245960','#92b1a4',496],
  [hillside(660,[[-120,566],[125,634],[258,664],[360,713],[590,757],[1000,790],[1430,780],[1580,715],[1730,649],[1897,592],[2040,556]],16,52),'#174147','#517f76',610]
]
function reedBank(seed,x,y,scale,wind,t){
  const rand=rng(seed)
  at(x,y,scale,()=>{
    for(let i=0;i<52;i++){
      const ax=rand()*235, by=rand()*49, h=rand()*215+73
      const dx=(rand()-.4)*142+Math.sin(t*1.4+ax*.02)*h*.045+wind
      const color=['#133735','#1b4845','#2e5851','#143632'][i%4]
      const tipx=ax+dx, tipy=by-h
      path('M'+ax+' '+by+'q'+(dx*.08)+' '+(-h*.72)+' '+dx+' '+(-h)+'q'+(-dx*.8+9)+' '+(h*.44)+' '+(-dx+5)+' '+h,color)
      if(rand()<.36) oval(tipx,tipy,3+rand()*4,14+rand()*15,'#304a3e',Math.atan2(dx,h*.44))
    }
  })
}
function bird(x,y,s,t) {
  const flap=7*Math.sin(t)
  at(x,y,s,()=>{
    path('M-22 '+(flap-6)+' Q-11 '+(flap-8)+' 0 0 Q9 '+(flap-11)+' 23 '+(flap-7)+' Q10 '+(flap-6)+' 1 4 L-3 3 Q-10 '+(flap-4)+' -22 '+(flap-6), '#273f40')
  },-.1)
}
function skiff(t,crop) {
  const x=970+27*t,y=838-65*crop+Math.sin(t*2.25)*1.7
  at(x,y,1,()=>{
    const boat='#173b39'
    for(let i=0;i<10;i++) oval(-12+8*Math.sin(t*3+i),i*4.7+17,(95-8*i)*(.7+.28*Math.sin(t+i)),1.55,'#11373160')
    for(let i=0;i<7;i++) oval(-119-i*29,4+i*1.7,46-i*4,1.5,'#fff9dd94')
    path('M-112 -12 Q-32 2 116 -16 Q96 4 69 9 L-80 9 Q-100 4 -112 -12',boat)
    path('M-78 -8 Q-74 -36 -58 -36 L-21 -36 Q-7 -34 -4 -6Z','#193b38')
    path('M-79 -8Q-74 -37 -58 -37L-21 -37Q-32 -34 -36 -7Z','#ad7547')
    for(let i=0;i<5;i++)path('M'+(-75+i*8)+' -9q3 -24 15 -28',null,'#e7b673',1.4)
    at(34,-11,1,()=>{
      path('M-12 5L-8 -29Q0 -35 6 -30L10 5Z','#ac4c29')
      dot(-1,-36,6,boat)
      path('M-15 -37L-1 -46L13 -37Z',boat)
      line(2,-25,16,-20,boat,4)
      at(16,-20,1,()=>line(-47,56,21,-25,boat,2.6),Math.cos(t*2.1)*.26)
    },.12*Math.sin(t*2.1))
    line(-108,-11,103,-13,'#704c33',2)
  },Math.sin(t*2)*.012)
}
function lake(t,crop=0,rain=0) {
  const rand=rng(1025)
  const sx=1375, sy=438-19*t+crop*119
  rect(0,0,W,H,gradient(0,0,0,720,'#e2ede3','#fff1d6','#ffc28c'))
  glow(sx,sy,684,'#ffbb6ab9')
  glow(sx,sy,388,'#fff2bfeb')
  for(let i=0;i<57;i++){
    const x=rand()*2100-100+Math.sin(i*.5+t*.4)*22
    const y=64+rand()*514
    oval(x,y,rand()*300+37,rand()**3*9+1,'#fffae928',-.02)
  }
  layer(1-rain,()=>dot(sx,sy,151-crop*26,gradient(sx,sy-151,sx,sy+151,'#ed6436','#ff8d4a','#ffc074')))
  for(let i=0;i<18;i++)oval(sx-286+rand()*615+t*8,sy+rand()*135,rand()*165,rand()*2.7,'#fff6df55',-.015)
  layer(1,()=>{
    rect(0,0,W,waterline,'#0000')
    c.clip()
    ridges.forEach(([shape,a,b,top],i)=>{
      at((t-2)*(i-1)*4,0,1,()=>path(shape,gradient(0,top,0,waterline,a,b)))
      if(i<4)for(let j=0;j<14;j++){
        const x=rand()*2040-88+32*Math.cos(.35*t+i)
        oval(x,697-rand()*94,rand()*238+80,rand()*6+.3,'#fff6d927',.008)
      }
    })
  })
  ;[[0,0,.99],[65,-42,.7],[-62,-19,.68],[126,-32,.49],[-129,-52,.48]].forEach(([x,y,s],i)=>{
    bird(935+x+49*t,244+y-14*t+9*Math.sin(i+t),s,t*4.5+i*1.3)
  })
  rect(0,waterline,W,H-waterline,gradient(0,waterline,0,H,'#e5dabb','#91bcaf','#417c79'))
  layer(1,()=>{
    rect(0,waterline,W,H-waterline,'#0000')
    c.clip()
    c.translate(0,waterline*1.76)
    c.scale(1,-.76)
    layer(.33,()=>ridges.slice(2).forEach(([p,a],i)=>at((t-2)*(i+1)*4,0,1,()=>path(p,a))))
  })
  layer(1,()=>{
    rect(0,waterline,W,H-waterline,'#0000')
    c.clip()
    glow(sx,waterline,466,'#ffde9fe8')
    for(let j=0;j<1400;j++){
      const z=rand(), y=waterline+z*365, x=rand()*2000-40
      const wave=t*(1+rand()*1.6)+x*.04+y
      const len=(2+rand()*45)*(1+z)
      oval(x+Math.sin(wave)*9,y+z*Math.sin(wave)*2,len*(.85+.25*Math.cos(wave)),.45+rand()*1.35,z>.3&&j%3===0?'#0e514929':'#fff6d94a')
    }
    for(let j=0;j<365;j++){
      const z=rand()**1.7
      const x=sx+(rand()+rand()-1)*(108+z*185)
      const phase=x+t*(2+rand())
      const wave=.52+.48*Math.sin(phase)
      oval(x+wave*17,waterline+z*364+wave*3,1+wave*rand()*(44+z*22),.5+wave*(1+z*1.7),j%4?'#fff5ccbb':'#ffbb68bd')
    }
  })
  skiff(t,crop)
  reedBank(33,-77-t*7,1091,1.17,-37,t)
  reedBank(32,112-t*10,1118,.79,-13,t)
  reedBank(107,1793+t*14,1108,1.26,3,t)
  reedBank(18,1667+t*11,1110,.77,4,t)
}
