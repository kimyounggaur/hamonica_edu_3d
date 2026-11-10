// Procedural teaching portrait. Coordinates are relative to the mouthpiece contact.
// Material kinds: 1 skin, 2 vermilion, 3 hair, 4 eyes. No external assets required.
const PI = Math.PI;
const TAU = 2 * PI;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const add = (a, b) => a.map((v, i) => v + b[i]);
const sub = (a, b) => a.map((v, i) => v - b[i]);
const scale = (a, s) => a.map(v => v * s);
const cross = ([a,b,c], [x,y,z]) => [b*z-c*y,c*x-a*z,a*y-b*x];
const unit = a => scale(a, 1 / (Math.hypot(...a) || 1));
const g = (x,y,cx,cy,sx,sy) => Math.exp(-(((x-cx)/sx)**2 + ((y-cy)/sy)**2));
const smooth = v => { const t = clamp(v,0,1); return t*t*(3-2*t); };
const material = (hex, kind) => ({color:[16,8,0].map(s => ((hex >> s)&255)/255), metal:0, kind});
const styles = {
  skin:material(0xd5a48a,1), ear:material(0xca947d,1), lid:material(0xc5907a,1),
  crease:material(0xa16c59,1), nostril:material(0x69443a,1),
  hair:material(0x2d2724,3), strands:material(0x362d27,3), brow:material(0x44342d,3),
  white:material(0xd9cec0,4), iris:material(0x493626,4), irisRing:material(0x30291f,4),
  pupil:material(0x15191a,4), tear:material(0xac7770,2),
  upper:material(0xac6663,2), lower:material(0xc17b73,2), wet:material(0xc8867c,2),
};
function triangle(mesh,a,b,c,na,nb,nc) { for (const [p,n] of [[a,na],[b,nb],[c,nc]]) mesh.push(...p,...n); }
function surface(mesh, cols, rows, point, flip=false) {
  const delta = .00008;
  const normal = (u,v) => {
    const du=sub(point(u+delta,v),point(u-delta,v));
    const dv=sub(point(u,clamp(v+delta,.000001,.999999)),point(u,clamp(v-delta,.000001,.999999)));
    const n=cross(du,dv);
    // Closed corners of an almond and clipped iris poles have zero parametric area.
    return Math.hypot(...n)<1e-12 ? [0,0,-1] : scale(unit(n),flip?-1:1);
  };
  const points=[]; const normals=[];
  for(let y=0;y<=rows;y++) {
    points[y]=[]; normals[y]=[];
    for(let x=0;x<=cols;x++) { const u=x/cols,v=clamp(y/rows,.00001,.99999); points[y][x]=point(u,v); normals[y][x]=normal(u,v); }
  }
  for(let y=0;y<rows;y++) for(let x=0;x<cols;x++) {
    const corners=[[x,y],[x+1,y],[x+1,y+1],[x,y+1]];
    for(const ids of (flip?[[0,2,1],[0,3,2]]:[[0,1,2],[0,2,3]])) {
      const p=ids.map(i=>points[corners[i][1]][corners[i][0]]),n=ids.map(i=>normals[corners[i][1]][corners[i][0]]);
      triangle(mesh,...p,...n);
    }
  }
}
function tube(mesh, sample, radius, segments=30,sides=7) {
  const point = (u,v) => {
    const center=sample(u),tangent=unit(sub(sample(u+.0001),sample(u-.0001)));
    let n=unit(cross(tangent,[0,0,1]));
    if(Math.hypot(...n)<.1) n=unit(cross(tangent,[0,1,0]));
    const b=unit(cross(n,tangent)),r=typeof radius==='function'?radius(u):radius;
    return add(center,scale(add(scale(n,Math.cos(v*TAU)),scale(b,Math.sin(v*TAU))),r));
  };
  surface(mesh,segments,sides,point);
}
const CY=1.14, RY=1.99;
const width = y => 1.41*(1-.14*g(0,y,0,-.49,1,.59)+.055*g(0,y,0,.95,1,.48)+.045*g(0,y,0,2.03,1,.58));
function relief(x,y,base,front) {
  const a=Math.abs(x);
  const nose=.30*g(x,y,0,1.22,.19,.51)+.48*g(x,y,0,.88,.205,.205)+.19*g(a,y,.23,.79,.12,.13);
  const eye=.135*g(a,y,.57,1.47,.38,.205);
  const brow=.083*g(a,y,.56,1.72,.40,.17);
  const cheek=.18*g(a,y,.88,1.07,.41,.34)+.10*g(a,y,.73,.57,.42,.40);
  const muzzle=.34*g(x,y,0,.22,.61,.46)+.27*g(a,y,.38,-.14,.31,.39);
  const philtrum=.035*g(x,y,0,.57,.08,.16);
  const chin=.56*g(x,y,0,-.54,.60,.34);
  const fold=.035*g(a,y,.55,.41,.055,.30)+.032*g(x,y,0,-.43,.37,.085);
  const z=base-(nose-eye+brow+cheek+muzzle-philtrum+chin-fold)*front;
  // The mouth region remains on the player's side of the contact plane.
  const clearance=.095+.07*smooth(a/.60);
  return z+Math.max(0,clearance-z)*(1-smooth((y-.57)/.20));
}
export function faceZ(x,y) {
  const v=1-((y-CY)/RY)**2;
  const c=Math.sqrt(Math.max(.001,v-(x/width(y))**2));
  return relief(x,y,1.45-1.18*c,c*c/Math.max(.001,v));
}
function headPoint(u,v) {
  const yaw=u*TAU,lat=(v-.5)*PI,c=Math.cos(lat),y=CY+RY*Math.sin(lat);
  const x=width(y)*c*Math.sin(yaw);
  return [x,y,relief(x,y,1.45+1.18*c*Math.cos(yaw),Math.max(0,-Math.cos(yaw))**2)];
}
function ellipse(mesh,cx,cy,rx,ry,zAt) {
  surface(mesh,48,8,(u,v)=>{
    const t=TAU*u,r=v;
    const x=cx+rx*r*Math.cos(t),y=cy+ry*r*Math.sin(t);
    return [x,y,zAt(x,y,r)];
  });
}
function hairPoint(u,v) {
  const yaw=u*TAU,front=(1-Math.cos(yaw))/2;
  const hairline=.64+1.86*front+.075*Math.sin(yaw*3+.7)*front**5;
  const lat0=Math.asin(clamp((hairline-CY)/RY,-1,1));
  const lat=lat0+(PI/2-lat0)*v;
  const h=headPoint(u,lat/PI+.5);
  const direction=unit([h[0],h[1]-CY,h[2]-1.45]);
  // A swept frontal wave and an off-centre part break the spherical silhouette.
  const wave=.085+.10*Math.sin(PI*v)+.13*g(h[0],h[1],-.48,2.66,.70,.49)*front**3;
  const part=.032*g(h[0],h[1],.35,2.88,.065,.59)*front;
  return add(h,scale(direction,wave-part));
}
function eyePoint(side,u,v) {
  const x=side*(.26+.62*u);
  const center=1.46+.025*u;
  const bow=Math.max(0,Math.sin(PI*u))**.83;
  const y=center+bow*(-.064+.168*v);
  return [x,y,faceZ(x,y)-.012-.023*bow*Math.sin(PI*v)];
}
function eyeZ(x,y,side) {
  const u=(side*x-.26)/.62,center=1.46+.025*u;
  const bow=Math.max(.0001,Math.sin(PI*clamp(u,0,1)))**.83;
  const v=clamp(((y-center)/bow+.064)/.168,0,1);
  return eyePoint(side,u,v)[2]-.006;
}
export function details() {
  const head=[],ears=[],folds=[],lids=[],nostrils=[],hair=[],strands=[],brows=[],whites=[],irises=[],rings=[],pupils=[],tears=[];
  surface(head,128,96,headPoint);
  surface(hair,96,36,hairPoint);
  // Fine, individually tapered locks follow the cap instead of floating above it.
  for(let i=0;i<96;i++) {
    const u=i/96,start=.015+.68*((i*.61803398875)%1);
    tube(strands,t=>{
      const v=start+t*(.20+.16*((i*.381966)%1));
      const p=hairPoint(u+.052*Math.sin(PI*v)*(1-v),v);
      const n=unit([p[0],p[1]-CY,p[2]-1.45]);
      return add(p,scale(n,.004));
    },t=>.001+.0028*Math.sin(PI*clamp(t,0,1)),20,5);
  }
  for(const side of [-1,1]) {
    const ear=(u,v)=>{
      const theta=u*TAU,lat=(v-.5)*PI,c=Math.cos(lat),y=.98+.39*Math.sin(lat),z=1.47+.205*c*Math.cos(theta);
      const outward=Math.max(0,side*Math.sin(theta));
      const depression=.06*g(y,z,1.05,1.42,.19,.11)*outward**2;
      return [side*1.37+.19*c*Math.sin(theta)-side*depression,y,z];
    };
    surface(ears,40,30,ear);
    const earSurface=(y,z,lift)=>{
      const d=.19*Math.sqrt(Math.max(.01,1-((y-.98)/.39)**2-((z-1.47)/.205)**2));
      return [side*(1.37+d+lift-.04*g(y,z,1.05,1.42,.19,.11)),y,z];
    };
    tube(lids,u=>{const t=(.03+.88*u)*TAU;return earSurface(.98+.325*Math.cos(t),1.47+.157*Math.sin(t),.012);},.018,42);
    tube(folds,u=>earSurface(.86+.38*u,1.46+.05*Math.sin(PI*u),.006),.009,24);
    tube(lids,u=>earSurface(.87+.36*u,1.41+.07*Math.sin(PI*u),.011),.012,24);
    surface(whites,44,14,(u,v)=>eyePoint(side,u,v),side===1);
    const cx=side*.56,cy=1.475;
    // The iris is clipped to the almond opening, so it cannot protrude through a lid.
    const irisDisc=(mesh,r,lift)=>surface(mesh,64,10,(u,v)=>{
      const t=u*TAU,x=cx+r*v*Math.cos(t),rawY=cy+r*v*Math.sin(t);
      const q=clamp((side*x-.26)/.62,.001,.999),bow=Math.sin(PI*q)**.83,mid=1.46+.025*q;
      const y=clamp(rawY,mid-.064*bow+.002,mid+.104*bow-.002);
      return [x,y,eyeZ(x,y,side)-lift];
    });
    irisDisc(rings,.099,.002);
    irisDisc(irises,.084,.004);
    irisDisc(pupils,.037,.006);
    for(const edge of [0,1]) {
      tube(lids,u=>{const p=eyePoint(side,u,edge);p[2]-=.006;return p;},u=>.004+.012*Math.sin(PI*clamp(u,0,1)),40);
    }
    tube(folds,u=>{
      const x=side*(.29+.56*u),y=1.53+.104*Math.sin(PI*u)+.019*u;
      return [x,y,faceZ(x,y)-.005];
    },u=>.0035+.003*Math.sin(PI*clamp(u,0,1)),30);
    ellipse(tears,side*.274,1.465,.016,.022,(x,y)=>faceZ(x,y)-.028);
    // Brows consist of a tapered volume and finer strokes with a natural growth direction.
    const brow=u=>{const x=side*(.25+.67*u),y=1.72+.105*Math.sin(PI*u)+.015*u;return [x,y,faceZ(x,y)-.017];};
    tube(brows,brow,u=>.009+.026*Math.sin(PI*clamp(u,0,1))**.7,40,8);
    for(let i=0;i<36;i++) {
      const u=(i+.5)/36;
      tube(brows,t=>{
        const p=brow(u+(t-.5)*.018);
        p[1]+=(t-.35)*(.042*(1-u)+.012);p[2]-=.006;
        return p;
      },.0023,4,4);
    }
    ellipse(nostrils,side*.198,.735,.074,.033,(x,y,r)=>faceZ(x,y)-.009-.006*(1-r));
    tube(folds,u=>{
      const x=side*(.28+.12*u),y=.79-.12*u;
      return [x,y,faceZ(x,y)-.006];
    },.005,18);
  }
  // All portrait parts share the face opacity; lips are returned independently below.
  return [[head,styles.skin],[ears,styles.ear],[lids,styles.lid],[folds,styles.crease],
    [nostrils,styles.nostril],[whites,styles.white,1,false],[rings,styles.irisRing,1,false],
    [irises,styles.iris,1,false],[pupils,styles.pupil,1,false],[tears,styles.tear,1,false],
    [hair,styles.hair],[strands,styles.strands],[brows,styles.brow]];
}
export function lipMeshes(height) {
  const upper=[],lower=[],wet=[];
  const innerW=.30,outerW=.54,innerH=height*.24;
  const upperH=Math.min(height*.48,.56),lowerH=Math.min(height*.42,.45);
  function contour(u,outer) {
    const t=u*TAU,sin=Math.sin(t),cos=Math.cos(t),x=cos*(outer?outerW:innerW);
    const cupid=outer&&sin>0?1-.15*Math.exp(-((cos/.22)**2))+.065*Math.exp(-(((Math.abs(cos)-.35)/.19)**2)):1;
    const y=outer?sin*cupid*(sin>0?upperH:lowerH)+.025*cos**4:sin*innerH;
    const z=outer?Math.max(.065,faceZ(x,y)-.012):.036+.035*cos*cos;
    return [x,y,z];
  }
  const patch=(u,v)=>{
    const a=contour(u,false),b=contour(u,true),t=v*v*(3-2*v);
    const p=a.map((n,i)=>n*(1-t)+b[i]*t);
    const round=Math.sin(PI*v),lobe=Math.abs(Math.sin(TAU*u))**.65;
    // The roll is rounded in profile. Micro-ridges are actual geometry and taper at the borders.
    const ridge=.0018*Math.sin(u*TAU*42+v*.6)*round*round;
    p[2]=Math.max(.026,Math.min(faceZ(p[0],p[1])-.025,
      p[2]-(u<.5?.028:.037)*lobe*round+ridge));
    return p;
  };
  surface(upper,96,24,(u,v)=>patch(u/2,v));
  surface(lower,96,24,(u,v)=>patch((1+u)/2,v));
  tube(wet,u=>contour(u,false),.006,112,7);
  return [[upper,styles.upper,1,false],[lower,styles.lower,1,false],[wet,styles.wet,1,false]];
}
