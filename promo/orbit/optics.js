const optics=common+`
uniform vec4 shape;
uniform vec4 pose;
uniform vec4 material;
uniform sampler2D image;
uniform sampler2D symbol;
const vec3 ink=vec3(.004,.007,.021);
float box(vec3 p,vec3 s,float r){
 vec3 q=abs(p)-s+r;
 return length(max(q,0.))+min(max(q.x,max(q.y,q.z)),0.)-r;
}
float sd(vec3 x){
 if(material.z>0.){
   vec3 cell=clamp(floor(x/material.z+.5),-1.,1.);
   x-=cell*material.z;
   return box(x,vec3(.324),.056);
 }
 return box(x,vec3(1.,1.,shape.w),.183);
}
vec3 normal(vec3 p){
 vec2 e=vec2(.0015,0.);
 return normalize(vec3(sd(p+e.xyy)-sd(p-e.xyy),sd(p+e.yxy)-sd(p-e.yxy),sd(p+e.yyx)-sd(p-e.yyx)));
}
vec3 studio(vec3 v){
 vec2 s=vec2(atan(v.x,v.z),asin(clamp(v.y,-1.,1.)));
 float x=sin(s.x+pose.w),y=s.y;
 vec3 hue=mix(vec3(.36,.023,.96),vec3(.018,.63,1.),ss(-.55,.61,x));
 vec3 c=ink;
 c+=hue*(.18+.47*sq(sin(x*4.+y*6.)))*ss(-.44,.97,y);
 float strip=abs(y-.76+.38*x);
 c+=vec3(.73,.97,1.2)*ss(.091,.062,strip)*1.66;
 c+=cyan*exp(-strip*8.)*.6;
 strip=abs(y+.54+.305*x);
 c+=mix(vec3(.43,.27,1.),amber,ss(-.9,.23,x))*(ss(.042,.018,strip)*2.51+.5*exp(-strip*7.));
 float edge=abs(x+y*.19-.68);
 c+=vec3(.57,.87,1.)*(ss(.055,.025,edge)*1.71+.08*exp(-edge*9.))*ss(-.81,.13,y);
 c+=vec3(.15,.47,.96)*ss(.23,.065,abs(x-.78))*ss(.36,.02,abs(y+.065));
 c+=amber*exp(-abs(y+.75)*4.)*.08;
 return c;
}
vec3 glass(vec2 p,vec3 bg){
 vec3 ro=vec3(0,0,-4.6),rd=normalize(vec3(p*shape.z,4.6));
 ro.xz=rot(pose.y)*ro.xz;rd.xz=rot(pose.y)*rd.xz;
 ro.yz=rot(pose.x)*ro.yz;rd.yz=rot(pose.x)*rd.yz;
 ro.xy=rot(pose.z)*ro.xy;rd.xy=rot(pose.z)*rd.xy;
 float d=0.;
 for(int i=0;i<66;i++){
   float dist=sd(ro+d*rd);
   if(dist<.00025||d>10.)break;
   d+=dist*.985;
 }
 vec3 hit=ro+rd*d;
 if(d>10.||sd(hit)>.003)return bg;
 vec3 N=normal(hit);
 vec3 reflected=reflect(rd,N);
 vec3 pos=hit;
 float fres=.046+.91*pow(1.-sat(-dot(N,rd)),4.);
 vec3 color=studio(reflected)*fres;
 vec3 ray=refract(rd,N,.689);
 vec3 throughput=vec3(.98,1.,1.)*(1.-fres);
 for(int k=0;k<4;k++){
   float len=.004;
   for(int i=0;i<30;i++){
     float dist=-sd(pos+ray*len);
     if(dist<.00014) break;
     len+=dist;
   }
   pos+=ray*len;
   throughput*=exp(-len*vec3(.57,.292,.094));
   vec3 norm=-normal(pos);
   vec3 outDir=refract(ray,norm,1.45);
   float facing=sat(-dot(norm,ray));
   float f=dot(outDir,outDir)<.3?1.:.055+.85*pow(1.-facing,4.);
   vec3 shade=studio(outDir)*.78;
   shade.r=studio(outDir+norm*.031).r*.89;
   shade.b=studio(outDir-norm*.027).b*.88;
   if(k==0)shade+=bg*.33;
   color+=shade*throughput*(1.-f);
   ray=reflect(ray,norm);
   throughput*=f*.88;
   color+=throughput*vec3(.017,.047,.094);
 }
 vec3 lp=hit;
 float size=1.;
 if(material.z>0.){
   lp-=material.z*clamp(floor(hit/material.z+.5),-1.,1.);
   size=.324;
 }
 vec2 face=abs(N.z)>.6?lp.xy:abs(N.x)>.6?lp.zy:lp.xz;
 vec2 b=abs(face/size);
 float wall=max(b.x,b.y);
 float edge=1.-max(abs(N.x),max(abs(N.y),abs(N.z)));
 vec3 neon=mix(vec3(.31,.11,1.46),vec3(.05,1.,1.3),ss(-.66,.6,hit.x+hit.y));
 color+=neon*(.23+material.x)*pow(edge*3.2,1.5);
 color+=neon*ss(.006,.001,abs(wall-.782))*.55;
 color+=neon*.085*exp(-abs(wall-.79)*32.);
 float caustic=abs(sin(4.*lp.y+cos(lp.x*2.2+pose.w)+.9*lp.z));
 color+=neon*.083*ss(.45,.015,caustic);
 if(material.y>0.&&N.z<-.98){
   vec2 st=hit.xy*.5+.5;
   float mark=texture(symbol,st).a;
   float a=texture(symbol,st+.009*rd.xy).a;
   color=mix(color,vec3(.09,.4,.64),a);
   color=mix(color,vec3(1.53,1.67,1.85),mark*material.y);
 }
 return color;
}
float stripe(float p,float center,float width){
 return 1.-smoothstep(width*.4,width,abs(p-center));
}
vec3 lens(vec2 p,vec3 background) {
 float r=length(p);
 float a=atan(p.y,p.x)+time*.12;
 float b=sin(a*2.+.8);
 vec3 highlight=mix(blue,cyan,.5+.5*b);
 vec3 c=ink;
 c+=vec3(.2,.25,.34)*pow(abs(b),7.)*stripe(r,.817,.31);
 c+=highlight*pow(abs(sin(a)),4.)*sq(sin(r*180.))*.19*ss(.56,.67,r);
 c+=highlight*(.27+.32*sin(a*4.))*(stripe(r,.68,.018)+stripe(r,.944,.009)+stripe(r,1.,.008)+stripe(r,.766,.018));
 c+=vec3(.36,.39,.45)*stripe(r,.88,.076)*pow(max(sin(a*237.),0.),.87)*(.16+.72*sq(b));
 c+=vec3(1.,.39,.11)*stripe(r,.818,.009)*(.46+.47*sin(a*3.));
 c+=vec3(.44,.61,1.)*stripe(r,.72,.035)*ss(.985,.99,cos((a+time*.72)*52.));
 float blade=fract((a+log(max(.01,r))*.73+pose.x)*9./TAU);
 float pupil=material.w/(cos(mod(a+pose.x+PI/9.,TAU/9.)-PI/9.));
 if(r<.614) {
   c=vec3(.055,.086,.151)*(.34+.7*blade)*ss(.12,.62,r);
   c+=vec3(.15,.21,.3)*exp(-blade*80.)*.45;
   c*=ss(pupil-.012,pupil+.002,r);
   c+=highlight*.65*stripe(r,.6,.01);
   vec2 v=p+vec2(sin(pose.y),cos(pose.y))*.215;
   c+=vec3(.09,.32,.43)*pow(max(0.,1.-length(v)*1.73),2.);
   c+=vec3(.27,.063,.46)*ss(.41,.04,length(p+.145));
   c+=vec3(.205,.53,1.)*stripe(length(v),.73,.057)*ss(.32,.65,r);
   c+=vec3(.11,.91,1.)*ss(.13,.01,abs(length(v)-.52))*.48*ss(.25,.58,r);
   c+=vec3(.16,.3,.7)*stripe(r,.495,.018)*ss(-.26,.56,p.y);
   c+=amber*ss(.19,0.,length(v+vec2(.3,.14)))*.62;
   c+=flare(p,.31)*.57;
   c+=vec3(.82,1.,1.3)*pow(ss(.78,.23,length(v*vec2(.85,3.)-vec2(.21,1.19))),3.);
 }
 return mix(c,background,ss(1.005,1.012,r));
}
void main(){
 vec3 c=texture(image,uv).rgb;
 vec2 p=(uv-.5)*vec2(1.7777778,1.)-shape.xy;
 c=material.w>0.?lens(p*shape.z,c):glass(p,c);
 frag=vec4(c,1.);
}`
