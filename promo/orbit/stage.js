const display=document.getElementById('screen')
const dpi=new URLSearchParams(location.search).get('size')==='4k'?2:1
if(dpi===2){display.width*=2;display.height*=2}
const gl=display.getContext('webgl2',{preserveDrawingBuffer:true,antialias:false,alpha:false})
if(!gl||!gl.getExtension('EXT_color_buffer_float'))throw Error('WebGL 2 with floating point color is required')
const W=1920,H=1080
const fullVS=`#version 300 es
out vec2 uv;
void main(){
 uv=vec2(gl_VertexID==1?2.:0.,gl_VertexID==2?2.:0.);
 gl_Position=vec4(2.*uv-1.,0.,1.);
}`
const cardVS=`#version 300 es
out vec2 uv;
uniform vec4 rect;
uniform vec4 turn;
void main(){
 uv=vec2(gl_VertexID==1||gl_VertexID==3?1.:0.,gl_VertexID>1?1.:0.);
 vec3 p=vec3((uv-.5)*rect.zw,0.);
 vec3 a=cos(turn.xyz),b=sin(turn.xyz);
 p.yz=mat2(a.x,b.x,-b.x,a.x)*p.yz;
 p.xz=mat2(a.y,b.y,-b.y,a.y)*p.xz;
 p.xy=mat2(a.z,b.z,-b.z,a.z)*p.xy;
 float d=1.+p.z/turn.w;
 gl_Position=vec4((p.xy+rect.xy*d)/vec2(960.,540.),0.,d);
}`
const plinth=common+`
uniform vec4 style;
uniform vec4 rect;
uniform sampler2D image;
void main(){
 vec4 tex=texture(image,uv);
 if(style.y>0.){
   vec2 p=abs((uv-.5)*rect.zw)-.5*rect.zw+style.y;
   float r=length(max(p,0.))+min(0.,max(p.x,p.y))-style.y;
   float shine=ss(.1,0.,abs(uv.x-.24*uv.y-style.z));
   float rim=ss(-3.,0.,r);
   tex.rgb+=vec3(.26,.57,.82)*(.5+shine*2.)*rim+shine*.068;
   tex.a*=ss(0.,-1.56,r);
 }
 frag=vec4(tex.rgb*style.w,min(tex.a,1.)*style.x);
}`
const colorPass=common+`
uniform sampler2D image;
uniform vec4 grade;
uniform vec4 glow;
vec3 sampleAt(vec2 q,float s){return textureLod(image,q,s).rgb;}
void main(){
 vec2 st=uv-.5;
 vec2 q=st*(1.+grade.w*dot(st,st))+.5;
 vec2 shift=st*(.0005+.002*dot(st,st)+grade.x);
 vec3 a=sampleAt(q,0.);
 a.r=sampleAt(q-shift,0.).r;
 a.b=sampleAt(q+shift,0.).b;
 vec3 b=vec3(0.);
 for(int i=2;i<9;i++){
   float mip=float(i)+log2(res.y/1080.);
   vec2 d=vec2(exp2(mip)*.54)/res;
   vec3 s=(sampleAt(q+d,mip)+sampleAt(q-d,mip)+sampleAt(q+vec2(d.x,-d.y),mip)+sampleAt(q+vec2(-d.x,d.y),mip))*.25;
   b+=s*ss(.042,.56,max(s.r,max(s.g,s.b)))*.132;
 }
 a+=b*grade.y;
 vec2 f=(q-.5)*vec2(1.77778,1.)-glow.xy;
 a+=glow.z*(flare(f,1.)+vec3(.05,.33,.78)*exp(-abs(f.y)*160.-abs(f.x)*3.8));
 a+=glow.w*vec3(.74,.9,1.);
 a*=grade.z*(1.-dot(st,st)*.47);
 a=max(vec3(0.),a-.003);
 a=a/(1.+max(a-.76,0.));
 a=pow(a,vec3(.824,.83,.84));
 float grain=hash(gl_FragCoord.xy+fract(time)*91.)-.5;
 frag=vec4(a+grain*(.025*1080./res.y),1.);
}`
const starVS=`#version 300 es
precision highp float;
uniform float time;
uniform vec4 speed;
uniform vec2 res;
out vec3 tint;
float rnd(float k){return fract(sin(k*127.135)*3892.431);}
void main(){
 float k=float(gl_VertexID)+5.;
 float z=fract(rnd(k)-speed.y);
 float a=rnd(3.*k)*6.28318+speed.z*(.35+z);
 float r=.045+1.34*rnd(k*4.);
 vec3 pos=vec3(cos(a)*r,sin(a)*r,z);
 pos.y*=mix(1.,.31,speed.w);
 pos.y+=speed.w*(pos.x*.24+.066*sin(k*127.));
 float depth=.05+pos.z*3.1;
 gl_Position=vec4(pos.xy*vec2(.5625,1.),0.,depth);
 float twinkle=.66+.34*sin(time*2.+k);
 gl_PointSize=res.y/1080.*clamp((.85+2.*rnd(k*6.))/depth,1.,9.);
 tint=mix(vec3(.25,.69,1.42),vec3(1.,.53,.19),smoothstep(.79,.96,rnd(k*7.)))*twinkle*speed.x*smoothstep(.0,.18,z)*smoothstep(1.,.8,z);
}`
const starFS=`#version 300 es
precision highp float;
in vec3 tint;
out vec4 frag;
void main(){
 float d=distance(gl_PointCoord,vec2(.5));
 frag=vec4(tint*exp(-d*d*23.),1.);
}`
function program(v,f){
  const p=gl.createProgram()
  for(const [kind,src] of [[gl.VERTEX_SHADER,v],[gl.FRAGMENT_SHADER,f]]){
    const sh=gl.createShader(kind)
    gl.shaderSource(sh,src)
    gl.compileShader(sh)
    if(!gl.getShaderParameter(sh,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(sh))
    gl.attachShader(p,sh)
  }
  gl.linkProgram(p)
  if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(p))
  return p
}
function tex(w,h,bytes=null,fp=false,tile=false) {
  const obj=gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D,obj)
  for(const axis of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T])gl.texParameteri(gl.TEXTURE_2D,axis,tile?gl.REPEAT:gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR)
  gl.texImage2D(gl.TEXTURE_2D,0,fp?gl.RGBA16F:gl.RGBA8,w,h,0,gl.RGBA,fp?gl.HALF_FLOAT:gl.UNSIGNED_BYTE,bytes)
  return obj
}
function target(w=display.width,h=display.height){
  const fb=gl.createFramebuffer(),texture=tex(w,h,null,true)
  gl.bindFramebuffer(gl.FRAMEBUFFER,fb)
  gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,texture,0)
  if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw Error('Invalid render target')
  return {fb,texture,w,h}
}
function rng(seed){
  return ()=>{seed=(Math.imul(1664525,seed)+1013904223)>>>0;return seed/4294967296}
}
const rand=rng(3912)
const noiseTex=tex(256,256,Uint8Array.from({length:256*256*4},()=>rand()*256),false,true)
const env=program(fullVS,universe), crystal=program(fullVS,optics), surface=program(cardVS,plinth)
const finish=program(fullVS,colorPass), particles=program(starVS,starFS)
const world=target(),model=target()
let dst,clock
function begin(p,out,u={},textures={}){
  gl.bindFramebuffer(gl.FRAMEBUFFER,out?.fb??null)
  gl.viewport(0,0,out?.w??display.width,out?.h??display.height)
  gl.useProgram(p)
  for(const [key,val] of Object.entries({time:clock,res:[display.width,display.height],...u})){
    const loc=gl.getUniformLocation(p,key)
    if(typeof val==='number')gl.uniform1f(loc,val)
    else gl['uniform'+val.length+'fv'](loc,val)
  }
  let index=0
  for(const [key,val] of Object.entries(textures)){
    gl.activeTexture(gl.TEXTURE0+index)
    gl.bindTexture(gl.TEXTURE_2D,val)
    gl.uniform1i(gl.getUniformLocation(p,key),index++)
  }
}
function backdrop({sky=[.15,0,.36,.55],orbit=[0,0,.34,0],travel=[-1,0,0,0],weather=[1,0,0,0],light=[0,1,0,1]}={},out=world){
  begin(env,out,{sky,orbit,travel,weather,light},{noiseTex})
  gl.drawArrays(gl.TRIANGLES,0,3)
  dst=out
}
function optic(shape,pose,material){
  begin(crystal,model,{shape,pose,material},{noiseTex,image:world.texture,symbol:seal})
  gl.drawArrays(gl.TRIANGLES,0,3)
  dst=model
}
function dust(strength,z,yaw,tilt=0,count=5200){
  begin(particles,dst,{speed:[strength,z,yaw,tilt]})
  gl.enable(gl.BLEND)
  gl.blendFunc(gl.ONE,gl.ONE)
  gl.drawArrays(gl.POINTS,0,count)
  gl.disable(gl.BLEND)
}
function plate(img,x,y,w,h,{alpha=1,rx=0,ry=0,rz=0,f=1500,round=0,sweep=-2,gain=1}={}){
  if(alpha<=0||w<=0||h<=0)return
  begin(surface,dst,{rect:[x-960,540-y,w,h],turn:[rx,ry,rz,f],style:[alpha,round,sweep,gain]},{image:img})
  gl.enable(gl.BLEND)
  gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA)
  gl.drawArrays(gl.TRIANGLE_STRIP,0,4)
  gl.disable(gl.BLEND)
}
function post({shift=0,bloom=.62,exposure=1,warp=0,glow=[0,0,0,0]}={}){
  begin(finish,null,{grade:[shift,bloom,exposure,warp],glow},{image:dst.texture})
  gl.generateMipmap(gl.TEXTURE_2D)
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR)
  gl.drawArrays(gl.TRIANGLES,0,3)
}
