const white='#f6faff',ice='#7ae8ff',orange='#ff925a',gray='#94a7c4',black='#030710'
const hans='"Noto Sans SC","Microsoft YaHei","PingFang SC",sans-serif'
const mono='"Cascadia Mono",Consolas,monospace'
const latin='"Arial",sans-serif'
const serif='"Noto Serif SC","Songti SC","SimSun",serif'
const clip=x=>Math.min(1,Math.max(0,x))
const seg=(t,a,b)=>clip((t-a)/(b-a))
const smooth=(t,a,b)=>{const p=seg(t,a,b);return p*p*(3-2*p)}
const ease=(t,a,b)=>{const p=seg(t,a,b);return p<.5?8*p**4:1-8*(1-p)**4}
const out=(t,a,b)=>1-(1-seg(t,a,b))**4
const between=(t,a,b,fade=.24)=>smooth(t,a,a+fade)*(1-smooth(t,b-fade,b))
const pulse=(t,a,width=.15)=>Math.exp(-(((t-a)/width)**2))
const mix=(a,b,p)=>a+(b-a)*p
const tau=Math.PI*2
let c
function bitmap(w,h) {
  const sheet=document.createElement('canvas')
  sheet.width=w*dpi;sheet.height=h*dpi
  const pen=sheet.getContext('2d')
  pen.scale(dpi,dpi)
  const result=tex(sheet.width,sheet.height)
  return draw=>{
    c=pen
    c.clearRect(0,0,w,h)
    c.save()
    c.lineCap=c.lineJoin='round'
    draw()
    c.restore()
    gl.bindTexture(gl.TEXTURE_2D,result)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true)
    gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,gl.RGBA,gl.UNSIGNED_BYTE,sheet)
    return result
  }
}
function text(s,x,y,size,color=white,weight=600,align='left',font=hans,tracking=0){
  c.font=weight+' '+CSS.px(size).toString()+' '+font
  c.fillStyle=color
  c.textAlign=align
  c.textBaseline='middle'
  c.letterSpacing=CSS.px(tracking).toString()
  c.fillText(s,x,y)
}
function group(alpha,draw){
  if(alpha<=0)return
  c.save()
  c.globalAlpha*=clip(alpha)
  draw()
  c.restore()
}
function pen(x,y,scale,angle,draw){
  c.save()
  c.translate(x,y)
  c.scale(scale,scale)
  c.rotate(angle)
  draw()
  c.restore()
}
function box(x,y,w,h,r,fill,stroke=null,width=2){
  c.beginPath()
  c.roundRect(x,y,w,h,r)
  if(fill){c.fillStyle=fill;c.fill()}
  if(stroke){c.strokeStyle=stroke;c.lineWidth=width;c.stroke()}
}
function path(d,col,w=2,fill=null){
  const p=typeof d==='string'?new Path2D(d):d
  if(fill){c.fillStyle=fill;c.fill(p)}
  if(col){c.strokeStyle=col;c.lineWidth=w;c.stroke(p)}
}
function line(x,y,u,v,col,w=2){
  c.beginPath()
  c.moveTo(x,y)
  c.lineTo(u,v)
  c.lineWidth=w;c.strokeStyle=col;c.stroke()
}
function dot(x,y,r,col){
  c.beginPath();c.arc(x,y,r,0,tau)
  c.fillStyle=col;c.fill()
}
function arc(x,y,r,col,w=1,a=0,b=tau){
  c.beginPath();c.arc(x,y,r,a,b)
  c.strokeStyle=col;c.lineWidth=w;c.stroke()
}
function halo(x,y,r,color){
  const gr=c.createRadialGradient(x,y,0,x,y,r)
  gr.addColorStop(0,color)
  gr.addColorStop(1,color.slice(0,7)+'00')
  box(x-r,y-r,r*2,r*2,0,gr)
}
function grad(x,y,X,Y,...colors){
  const g=c.createLinearGradient(x,y,X,Y)
  colors.forEach((col,i)=>g.addColorStop(i/(colors.length-1),col))
  return g
}
const seal=bitmap(768,768)(()=>text('相',384,370,449,white,550,'center',serif))
const titleMap=bitmap(W,H)
function overlay(draw,options={}){
  plate(titleMap(draw),960,540,W,H,options)
}
function brand(x,y,scale){
  pen(x,y,scale,0,()=>{
    box(0,0,64,64,14,'#070d1c','#c1dfef9a',1.6)
    text('相',32,30,41,white,550,'center',serif)
    text('Qua',81,33,51,white,600,'left','Georgia,serif',-1.7)
  })
}
