const streams=program(`#version 300 es
precision highp float;
out vec3 tint;
uniform float time;
uniform vec4 stream;
uniform vec2 res;
uniform vec4 pivot;
float rand(uint k){
 k=(k^(k>>16u))*0x7feb352du;k=(k^(k>>15u))*0x846ca68bu;k=k^(k>>16u);
 return float(k)*2.3283064365e-10;
}
mat2 r(float a){return mat2(cos(a),sin(a),-sin(a),cos(a));}
void main(){
 uint id=uint(gl_VertexID)*13u;
 float phase=rand(id),r2=rand(id+2u),r3=rand(id+4u),r4=rand(id+5u),r5=rand(id+6u);
 float life=fract(phase-stream.z);
 float a=phase*6.283185+stream.w*.4+time*.31;
 float k=floor(r2*4.);
 float band=k*.07;
 float wide=(.025+.047*r3*r3)*(.26+pow(r4,3.)*5.);
 float rad=(.46+band+wide*1.78)*stream.y;
 float height=(rand(id+9u)-.5)*wide+sin(2.0*a+time*.44+k*.3)*.028;
 vec3 pos=vec3(cos(a)*rad,height,sin(a)*rad);
 pos.yz=r(.23+.138*sin(stream.w*.71)+band*.21)*pos.yz;
 pos.xy=r(pivot.z+.16*sin(stream.w+k*.38))*pos.xy;
 float size=1.27+1.96*pow(r3,7.);
 float z=1.+pos.z*.43;
 float b=.026+.34*pow(r3,4.)+.4*pow(r4,39.);
 if(pivot.w>0.){
   float th=6.283185*r5+k*1.57+time*1.33;
   float p=.07+r2*.68;
   vec3 tunnel=vec3(p*cos(th),p*sin(th),2.2*life);
   pos=mix(pos,tunnel,pivot.w);
   z=mix(z,.025+tunnel.z*1.25,pivot.w);
   b*=mix(1.,smoothstep(.0,.13,life)*smoothstep(1.,.57,life),pivot.w);
 }
 gl_Position=vec4((pos.xy+pivot.xy*z)*vec2(1.125,2.),0.,z);
 gl_PointSize=res.y/1080.*clamp(size/z,1.,6.);
 tint=mix(vec3(.12,.47,1.45),vec3(.67,.25,1.42),r3)*b;
 tint=mix(tint,vec3(1.,.52,.22)*b,step(.92,r5));
 tint*=2.35*stream.x*(.5+.5*pow(abs(sin(a*4.+time+r3*2.)),6.));
}`,starFS)
function orbitals(t,x,y,r,alpha,angle,tunnel=0){
  if(alpha<=0)return
  begin(streams,dst,{stream:[alpha,r,t*.84,t*1.4],pivot:[x,y,angle,tunnel]})
  gl.enable(gl.BLEND)
  gl.blendFunc(gl.ONE,gl.ONE)
  gl.drawArrays(gl.POINTS,0,42000)
  gl.disable(gl.BLEND)
}
