const common = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 frag;
uniform float time;
uniform vec2 res;
uniform highp sampler2D noiseTex;
#define PI 3.14159265
#define TAU 6.28318531
float sat(float a){return clamp(a,0.,1.);}
float ss(float a,float b,float x){return smoothstep(0.,1.,sat((x-a)/(b-a)));}
float sq(float x){return x*x;}
mat2 rot(float a){float s=sin(a),c=cos(a);return mat2(c,s,-s,c);}
float hash(vec2 p){
 vec3 v=fract(p.xyx*vec3(.1031,.103,.0973));
 v+=dot(v,v.yzx+33.33);
 return fract((v.x+v.y)*v.z);
}
float n(vec2 p){
 vec2 i=floor(p),f=fract(p);
 return textureLod(noiseTex,(i+f*f*(3.-2.*f)+.5)/256.,0.).r;
}
float cloud(vec2 p){
 float w=.51,z=0.;
 for(int j=0;j<7;j++){z+=w*n(p);p=mat2(1.66,1.26,-1.26,1.66)*p+13.27;w*=.5;}
 return z;
}
vec3 cyan=vec3(.19,.83,1.35);
vec3 blue=vec3(.08,.28,1.);
vec3 amber=vec3(1.,.409,.104);
vec3 flare(vec2 p,float s){
 p/=s;
 float l=length(p);
 float a=.0035/(l+.0025);
 a+=.6*exp(-l*78.);
 float rays=exp(-abs(p.y)*580.-abs(p.x)*7.)+.45*exp(-abs(p.x)*530.-abs(p.y)*24.);
 return a*vec3(.84,.92,1.)+rays*vec3(.5,.73,1.);
}
`

const universe = common+`
uniform vec4 sky;
uniform vec4 orbit;
uniform vec4 travel;
uniform vec4 weather;
uniform vec4 light;
float stars(vec2 p,float density,float seed) {
 vec2 a=p*density+seed;
 vec2 cell=floor(a),f=fract(a)-.5;
 vec4 rand=textureLod(noiseTex,(cell+.5)/256.,0.);
 f+=(rand.xy-.5)*.79;
 float power=pow(rand.z,9.);
 float rad=max(.027,density/1150.)*(.66+.39*rand.w);
 float l=length(f)/rad;
 return power*(.4+.6*sq(cos(time*(.5+rand.w)+rand.y*15.)))*(1.36*exp(-l*l)+.17*exp(-l*.66));
}
vec3 meteor(vec2 p,float progress,float len,vec3 color) {
 float d=clamp(p.x,0.,len);
 float f=1.-d/len;
 float r=length(p-vec2(d,0.));
 float tail=exp(-r/(.00072+d*.005))*1.5+exp(-r/.005)*.33+exp(-r/.015)*.125;
 vec3 rgb=color*sq(f)*tail+flare(p,.19)*2.3*color;
 return rgb*ss(0.,.085,progress)*ss(1.,.58,progress);
}
vec3 night(vec2 p){
 float t=time;
 vec2 axis=rot(sky.z)*(p-sky.xy);
 vec2 q=axis*vec2(2.76,1.59);
 float a=cloud(q+2.1), b=cloud(q*3.6+vec2(2.3,a));
 float dust=cloud(q*11.+b*2.);
 float m=axis.x+(a-.48)*.38+(b-.45)*.087;
 float mag=exp(-abs(m)*5.);
 float core=exp(-abs(m-.018)*19.);
 float ridge=exp(-abs(m+(dust-.5)*.12)*45.);
 float haze=ss(.14,.79,b*.66+a*.34);
 float hole=.97*ss(.34,.65,dust*.59+b*.41);
 vec3 tint=mix(vec3(.24,.28,.86),vec3(.04,.79,1.),a);
 vec3 gal=(tint*.47*mag+mix(vec3(1.,.42,.19),vec3(.52,.7,1.),haze)*core*1.43)*(.16+haze)*(.36+1.07*dust);
 gal*=1.-hole*ridge;
 gal*=.47+cloud(q*38.+a);
 gal+=vec3(.27,.064,.64)*exp(-abs(m+.28)*6.)*b;
 gal+=vec3(.015,.055,.14)*sq(a)*2.;
 vec3 c=vec3(.003,.007,.019)+gal*sky.w;
 float star=stars(p,39.,0.)+stars(p,89.,3.)*.85+stars(p,185.,9.)*.48;
 float pinpoint=stars(p,355.,29.)*.49+stars(p,602.,43.)*.31;
 c+=vec3(.61,.76,1.)*(star*(.59+mag)+pinpoint*(.1+mag*1.68))*light.w;
 for(int i=0;i<14;i++){
   float k=float(i);
   vec2 pos=vec2(hash(vec2(7.,k))*2.-1.,hash(vec2(k,17.))-0.5);
   c+=flare(p-pos,.043+.035*hash(pos))*light.w*(.3+.32*sq(sin(k+t)));
 }
 return c;
}
vec3 eclipse(vec2 p,vec3 c) {
 vec2 z=(p-orbit.xy)/orbit.z;
 float l=length(z), d=l-1.;
 float a=atan(z.y,z.x);
 float r=time*.67+1.32;
 vec2 sun=vec2(cos(r),sin(r));
 float facing=pow(sat(dot(normalize(z),sun)),6.);
 float rays=.5+.78*cloud(normalize(z)*17.+time*.1)+.45*n(normalize(z)*127.);
 vec3 rim=mix(vec3(.07,.27,1.),cyan,ss(-.64,.6,z.y));
 rim=mix(rim,vec3(1.,.49,.22),facing);
 vec3 aura=rim*(.3+1.6*facing)*rays*(exp(-abs(d)*9.)+.24*exp(-abs(d)*2.4)+.75*exp(-abs(d)*52.));
 vec3 plane=vec3(.002,.003,.008)+vec3(.014,.04,.076)*pow(l,5.)*(.5+.5*z.y)*(.3+cloud(z*7.));
 c=mix(plane,c,ss(-.002,.002,d));
 c+=aura*ss(-.024,.002,d);
 c+=rim*(.5+3.*facing)*exp(-abs(d)*190.);
 c+=flare(z-sun,1.12)*vec3(2.,1.51,.98)*3.1;
 c+=vec3(.21,.35,.6)*exp(-abs(z.y-sun.y)*430.-abs(z.x-sun.x)*1.74);
 return c;
}
vec3 landscape(vec2 p,vec3 c) {
 float id=travel.x;
 float cam=travel.y;
 float dir=travel.z;
 float palette=mod(id,3.);
 float warm=ss(.05,.96,palette)*ss(1.84,1.04,palette);
 float pink=ss(1.1,1.96,palette);
 vec3 fog=mix(vec3(.08,.49,.87),vec3(1.,.28,.11),warm);
 fog=mix(fog,vec3(.82,.18,.63),pink);
 float yd=p.y+.205;
 vec2 v=vec2(p.x+.3,yd);
 float arc=n(vec2(v.x*.93+cam*.042,4.1))*.18+.07*sin(v.x*4.+time*.4)+.115;
 float curtain=ss(-.015,.047,yd-arc)*exp(-max(yd-arc,0.)*6.);
 vec3 aurora=mix(vec3(.025,1.,.73),vec3(.4,.18,1.),ss(.0,.24,yd-arc));
 c+=aurora*curtain*ss(1.25,.2,p.x+0.24)*(.1+.46*cloud(vec2(p.x*33.+yd*9.-time*.3,yd*1.15)))*(.62-.52*warm);
 c+=fog*(.081+.86*exp(-abs(yd)*8.))*sq(.7+cloud(v*vec2(2.1,8.))*.54);
 vec2 moon=vec2(.28,.095)+vec2(-.39,.02)*pink-vec2(.4,.02)*warm;
 if(light.z>0.)moon=vec2(.665,.153);
 float dist=length(p-moon);
 float rad=.037+warm*.084+pink*.041;
 c+=fog*.27*exp(-dist*5.);
 c=mix(c,mix(vec3(.75,.94,1.),vec3(1.,.7,.44),warm)*1.68,ss(rad+.001,rad-.001,dist));
 for(int j=0;j<6;j++){
   float i=float(j), depth=(i+1.)/6.;
   float x=(p.x+dir*.028*depth*depth+id*3.82)/(1.+cam*depth*depth*.08);
   vec2 s=vec2(x*3.55,14.+i*7.61);
   float ridge=cloud(s)*.29+.022*n(s*21.)+.007*n(s*87.);
   float y=-.258-depth*.14+ridge+abs(p.x)*.126+depth*.11*sin(5.*x+i*4.)-depth*.075;
   float below= y-p.y;
   vec2 rock=vec2(x+below*.32,p.y*.46);
   float structure=cloud(rock*32.+i);
   float crag=cloud(rock*vec2(16.,4.)+i*13.+structure);
   float rockLight=ss(.38,.86,crag+structure*.15);
   float snow=ss(.102,.005,below+.087*depth-.106*structure)*sq(rockLight);
   vec3 face=mix(vec3(.024,.059,.14),vec3(.003,.006,.021),depth);
   face+=mix(fog,vec3(.7,.85,1.),.52)*snow*.51*(1.-depth*.8);
   face+=fog*ss(.38,.94,structure)*.06;
   float mist=sq(1.-depth)*.47+ss(0.,.22,below)*.13*(1.-depth);
   mist*=.4+cloud(vec2(p.x*2.,p.y*16.71)-time*.08);
   c=mix(c,face+fog*mist,ss(-.0017,.0017,below));
 }
 return c;
}
void main(){
 vec2 p=(uv-.5)*vec2(1.7777778,1.);
 vec2 q=rot(travel.w)*p*weather.x+weather.yz;
 vec3 col=night(q);
 if(orbit.w>0.) col=mix(col,eclipse(p,col),orbit.w);
 if(weather.w>0.) {
   for(int i=0;i<28;i++){
     float k=float(i);
     float u=fract(time*(.33+.19*hash(vec2(15.,k)))+k*.6727);
     vec2 origin=vec2(hash(vec2(k,6.))*2.25-1.17,.22+hash(vec2(4.,k))*.48);
     float ang=.5+hash(vec2(9.,k))*.27+origin.x*.22;
     vec2 d=rot(-ang)*(p-origin);
     d.x+=u*(.23+.68*hash(vec2(k,11.)));
     col+=meteor(d,u,.116+.29*hash(origin),mix(cyan,amber,hash(origin*1.41)))*(.12+hash(origin.yx)*.74)*weather.w;
   }
 }
 if(light.x>0.){
   vec2 v=rot(-.437)*(p-vec2(.8,.43));
   v.x+=light.x*2.16;
   col+=meteor(v,light.x,.78,vec3(.32,.79,1.25))*2.8;
 }
 if(travel.x>=0.)col=landscape(q,col);
 col*=light.y*(1.-dot(p,p)*.5);
 frag=vec4(col,1.);
}`
