// Arkestra mark: the Tenark Csúcs arch (stone, edge light, pink glow) holding a
// 325-facet trillion-cut violet crystal. Owner-approved direction B (2026-12-11).
// Writes the SVG sources; render.sh turns them into PNGs, pack.py into every asset.
import { writeFileSync } from 'node:fs';

const STONE=[["0","#FFE9EF"],[".12","#FFBFCF"],[".36","#E7E2EA"],[".6","#B7BECA"],["1","#6F7888"]];
const LILAC=[["0","#F3EFFF"],[".14","#D6CCFF"],[".42","#AE9FFF"],[".7","#8473EE"],["1","#4B4399"]];
let uid=0;
const stops=s=>s.map(([o,c])=>`<stop offset="${o}" stop-color="${c}"/>`).join("");
const lg=(id,y1,y2,s)=>`<linearGradient id="${id}" x1="0" y1="${y1}" x2="0" y2="${y2}" gradientUnits="userSpaceOnUse">${stops(s)}</linearGradient>`;
const rg=(id,cx,cy,r,c,o)=>`<radialGradient id="${id}" cx="${cx}" cy="${cy}" r="${r}" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="${c}" stop-opacity="${o}"/><stop offset="1" stop-color="${c}" stop-opacity="0"/></radialGradient>`;
const BG=id=>`<linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1D2646"/><stop offset="1" stop-color="#0A0E1E"/></linearGradient>`;


/* nagy felbontású trillion csiszolás: gyűrűk a háromszög kerületén, eltolt csúcsokkal háromszögelve */
function triP(T,t,u,g){ const e=Math.floor(u*3)%3, f=u*3-Math.floor(u*3), A=T.at(e), B=T.at((e+1)%3);
  const x=A[0]+(B[0]-A[0])*f, y=A[1]+(B[1]-A[1])*f; return [g[0]+(x-g[0])*t, g[1]+(y-g[1])*t]; }
function hash(i){ const x=Math.sin(i*12.9898+78.233)*43758.5453; return x-Math.floor(x); }
function shade(v){ /* 0..1 fényerő → ibolya árnyalat */
  const st=[[0,[52,44,120]],[.35,[110,96,226]],[.62,[176,164,255]],[.85,[228,222,255]],[1,[255,255,255]]];
  v=Math.max(0,Math.min(1,v)); for(let i=1;i<st.length;i++){ if(v<=st.at(i)[0]){ const [a,ca]=st.at(i-1),[b,cb]=st.at(i),k=(v-a)/(b-a); return `rgb(${ca.map((c,j)=>Math.round(c+(cb.at(j)-c)*k)).join(",")})`; } } return "#fff"; }
function brilliant(T,{small=false}={}){
  const g=[(T[0][0]+T[1][0]+T[2][0])/3,(T[0][1]+T[1][1]+T[2][1])/3+4];
  const n=small?6:36, rings=small?[1,.5]:[1,.86,.73,.6,.47];
  const L=[-.45,-.89], H=T[1][1]-T[0][1]; let out="", k=0;
  const P=q=>q[0].toFixed(2)+" "+q[1].toFixed(2);
  const face=(pts,tilt,bias)=>{ const cx=(pts[0][0]+pts[1][0]+pts[2][0])/3, cy=(pts[0][1]+pts[1][1]+pts[2][1])/3;
    let dx=cx-g[0], dy=cy-g[1]; const d=Math.hypot(dx,dy)||1; dx/=d; dy/=d;
    const lit=.48+.34*(dx*L[0]+dy*L[1])*tilt+.2*(1-(cy-T[0][1])/H)+bias+(hash(k++)-.5)*.08;
    out+=`<polygon points="${pts.map(P).join(" ")}" fill="${shade(lit)}" stroke="${shade(lit)}" stroke-width=".25"/>`; };
  const ring=t=>Array.from({length:n},(_,i)=>triP(T,t,i/n,g));
  for(let r=0;r<rings.length-1;r++){ const A=ring(rings.at(r)), B=ring(rings.at(r+1)), tilt=1-r*.16;
    for(let i=0;i<n;i++){ const j=(i+1)%n, a0=A.at(i), a1=A.at(j), b0=B.at(i), b1=B.at(j), even=(i+r)%2===0;
      if(even){ face([a0,a1,b1],tilt,.09); face([a0,b1,b0],tilt,-.06); } else { face([a0,a1,b0],tilt,-.06); face([a1,b1,b0],tilt,.09); } } }
  const C=ring(rings.at(-1)), c=[g[0],g[1]+1];
  for(let i=0;i<n;i++){ const a0=C.at(i), a1=C.at((i+1)%n); const my=(a0[1]+a1[1])/2;
    const lit=.86-.16*(my-g[1])/22+((i%2)?.05:-.03)+(hash(500+i)-.5)*.06;
    out+=`<polygon points="${[a0,a1,c].map(P).join(" ")}" fill="${shade(lit)}" stroke="${shade(lit)}" stroke-width=".25"/>`; }
  const seams=small?"":`<polygon points="${T.map(q=>q.join(" ")).join(" ")}" fill="none" stroke="#fff" stroke-opacity=".6" stroke-width=".8" stroke-linejoin="round"/>`;
  return out+seams;
}
function markB(p,small){
  const P="M120 40 L204 192 H168 L120 104 L72 192 H36 Z";
  const T=[[120,122],[156,188],[84,188]];
  const d=`${lg(p+"s",40,192,STONE)}${rg(p+"g",120,44,50,"#FF9DB4",.4)}${rg(p+"v",120,160,62,"#A99BFF",.6)}<clipPath id="${p}c"><path d="${P}"/></clipPath>`;
  const g=`${small?"":`<circle cx="120" cy="44" r="50" fill="url(#${p}g)"/><circle cx="120" cy="160" r="62" fill="url(#${p}v)"/>`}
  <path d="${P}" fill="url(#${p}s)"/>
  ${small?"":`<path clip-path="url(#${p}c)" fill="none" stroke="#fff" stroke-opacity=".85" stroke-width="2.4" d="M36 192 L120 40 L204 192"/>`}
  <g shape-rendering="geometricPrecision" stroke-linejoin="round">${brilliant(T,{small})}</g>`;
  return {d,g,t:small?"translate(-14 -16) scale(1.12)":"translate(24 18) scale(.8)"};
}
const MARKS={B:markB};
/* full: teljes ikon (háttérrel); scale: maszkolható biztonsági zónához kicsinyítés */
function icon(dir,{small=false,scale=1}={}){
  const p="i"+(uid++), m=MARKS[dir](p,small);
  const s=scale===1?"":`translate(120 120) scale(${scale}) translate(-120 -120)`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240"><defs>${BG(p+"bg")}${m.d}</defs><rect width="240" height="240" fill="url(#${p}bg)"/><g transform="${s}"><g transform="${m.t}">${m.g}</g></g></svg>`;
}

const full = icon('B'), small = icon('B', { small: true }), maskable = icon('B', { scale: .84 });
// Desktop plate: the full icon inside a rounded square with the macOS margin (824 of 1024).
const plate = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024"><defs><clipPath id="plate"><rect x="100" y="100" width="824" height="824" rx="185"/></clipPath></defs><g clip-path="url(#plate)"><svg x="100" y="100" width="824" height="824" viewBox="0 0 240 240">${full.replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '')}</svg></g></svg>`;
writeFileSync('full.svg', full);
writeFileSync('small.svg', small);
writeFileSync('maskable.svg', maskable);
writeFileSync('k.svg', plate);
console.log('ok');
