const canvas = document.querySelector('canvas')
const c = canvas.getContext('2d', {alpha:false})
const W = 1920, H = 1080, pi = Math.PI, tau = pi*2
const sans = '"Noto Sans SC","Microsoft YaHei","PingFang SC",sans-serif'
const serif = '"Noto Serif SC","Songti SC","SimSun",serif'
const book = 'Georgia,serif'
const ink = '#152e2d', moss = '#296457', mute = '#57716b', warm = '#d85d39', paper = '#fffdf5'
const clamp = x => Math.max(0,Math.min(1,x))
const lerp = (a,b,u) => a+(b-a)*u
const span = (t,a,b) => clamp((t-a)/(b-a))
const smooth = x => x*x*(3-2*x)
const step = (t,a,b) => smooth(span(t,a,b))
function ease(t,a,b) {
  const v=span(t,a,b)
  return v<.5 ? 8*v**4 : 1-8*(1-v)**4
}
const arrive = (t,a,b) => 1-(1-span(t,a,b))**3
function rng(seed) {
  return () => {seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296}
}
function layer(alpha,draw) {
  if (alpha<=0) return
  c.save()
  c.globalAlpha *= clamp(alpha)
  draw()
  c.restore()
}
function at(x,y,s,draw,angle=0) {
  c.save()
  c.translate(x,y)
  if (angle) c.rotate(angle)
  c.scale(s,s)
  draw()
  c.restore()
}
function gradient(x,y,X,Y,...colors) {
  const grad=c.createLinearGradient(x,y,X,Y)
  colors.forEach((color,i)=>grad.addColorStop(i/(colors.length-1),color))
  return grad
}
function glow(x,y,r,color) {
  const g=c.createRadialGradient(x,y,0,x,y,r)
  g.addColorStop(0,color)
  g.addColorStop(1,color.slice(0,7)+'00')
  rect(x-r,y-r,r*2,r*2,g)
}
function rect(x,y,w,h,color,r=0,border=null,weight=1) {
  c.beginPath()
  c.roundRect(x,y,w,h,r)
  if (color) {c.fillStyle=color;c.fill()}
  if (border) {c.strokeStyle=border;c.lineWidth=weight;c.stroke()}
}
function oval(x,y,rx,ry,color,rot=0) {
  c.beginPath()
  c.ellipse(x,y,rx,ry,rot,0,tau)
  c.fillStyle=color
  c.fill()
}
function dot(x,y,r,color) {oval(x,y,r,r,color)}
function path(d,fill,stroke,width=2) {
  const p=typeof d==='string'?new Path2D(d):d
  if (fill) {c.fillStyle=fill;c.fill(p)}
  if (stroke) {c.lineWidth=width;c.strokeStyle=stroke;c.stroke(p)}
}
function line(x,y,u,v,color,width=2) {
  c.beginPath()
  c.moveTo(x,y)
  c.lineTo(u,v)
  c.strokeStyle=color
  c.lineWidth=width
  c.stroke()
}
function ring(x,y,r,color,w=2) {
  c.beginPath()
  c.arc(x,y,r,0,tau)
  c.strokeStyle=color
  c.lineWidth=w
  c.stroke()
}
function label(str,x,y,size,color=ink,weight=500,face=sans,align='left') {
  c.font=weight+' '+CSS.px(size).toString()+' '+face
  c.fillStyle=color
  c.textAlign=align
  c.textBaseline='middle'
  c.fillText(str,x,y)
}
function logo(x,y,size,word=true) {
  at(x,y,size/100,()=>{
    rect(0,0,100,100,'#211e19',22)
    rect(2,2,96,96,null,20,'#f2ede32e',.55)
    label('相',50,49,57,'#f2ede3',500,serif,'center')
    if (word) label('Qua',121,53,82,ink,500,book)
  })
}
function shadow(strength,draw) {
  c.save()
  c.shadowColor='rgba(19,49,43,'+(.18*strength)+')'
  c.shadowBlur=55*strength
  c.shadowOffsetY=20*strength
  draw()
  c.restore()
}
function panel(x,y,w,h,r=32) {
  shadow(1,()=>rect(x,y,w,h,paper,r))
  rect(x,y,w,h,gradient(x,y,x+w,y+h,'#fffffc','#fffef9','#f9fbf6'),r,'#fff',2)
}
const texture=(()=>{
  const field=document.createElement('canvas')
  field.width=field.height=512
  const ctx=field.getContext('2d'), buf=ctx.createImageData(512,512),rand=rng(81)
  for (let i=0;i<buf.data.length;i+=4) {
    const v=rand()+rand()-1
    buf.data[i]=buf.data[i+1]=buf.data[i+2]=v>0?255:0
    buf.data[i+3]=Math.abs(v)*19
  }
  ctx.putImageData(buf,0,0)
  return c.createPattern(field,'repeat')
})()
function grain(alpha=1) {
  layer(alpha,()=>{c.fillStyle=texture;c.fillRect(0,0,W,H)})
}
