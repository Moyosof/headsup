import {Delaunay} from 'd3-delaunay';
const replay=REPLAY; // from deployments/last-run.json, see build.ts
const $=s=>document.querySelector(s),still=matchMedia('(prefers-reduced-motion:reduce)').matches,clamp=(x,a=0,b=1)=>Math.min(b,Math.max(a,x));
const mask=$('#mask'),stage=$('#stage'),beats=[...document.querySelectorAll('.beat')],turn=$('#turn'),cv=$('#gl');
let draw=null;
// The front painting is cut into shards. Scrolling breaks them off and shows the painting behind.
async function shatter(){
  if(still)return;const gl=cv.getContext('webgl',{antialias:true,alpha:false});if(!gl)return;
  await Promise.all([$('#s0').decode(),$('#s1').decode()]);
  let r=7;const rnd=()=>(r=(r*16807)%2147483647)/2147483647,ox=.5,oy=.36,pts=[];
  for(let i=0;i<150;i++){const a=rnd()*6.283,d=.02+Math.pow(rnd(),1.5)*.5;pts.push([ox+Math.cos(a)*d*.62,oy+Math.sin(a)*d])}
  for(let i=0;i<110;i++)pts.push([rnd(),rnd()]);
  const vor=Delaunay.from(pts.filter(p=>p[0]>0&&p[0]<1&&p[1]>0&&p[1]<1).map(p=>[p[0]*16,p[1]*9])).voronoi([0,0,16,9]),v=[];
  for(const poly of vor.cellPolygons()){const n=poly.length-1;let cx=0,cy=0;for(let i=0;i<n;i++){cx+=poly[i][0]/n;cy+=poly[i][1]/n}
    const s=[rnd(),rnd(),rnd()],put=(x,y,e)=>v.push(x/16,y/9,cx/16,cy/9,...s,e);
    for(let i=0;i<n;i++){put(cx,cy,1);put(...poly[i],0);put(...poly[i+1],0)}}
  const sh=(t,s)=>{const o=gl.createShader(t);gl.shaderSource(o,s);gl.compileShader(o);if(!gl.getShaderParameter(o,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(o));return o};
  const P=gl.createProgram();
  gl.attachShader(P,sh(gl.VERTEX_SHADER,`attribute vec2 a,c;attribute vec3 s;attribute float e;uniform mediump float p,back;uniform vec4 fit;varying vec2 u;varying float E,T,L,D;
mat3 rot(vec3 r){vec3 S=sin(r),C=cos(r);return mat3(1,0,0,0,C.x,S.x,0,-S.x,C.x)*mat3(C.y,0,-S.y,0,1,0,S.y,0,C.y)*mat3(C.z,S.z,0,-S.z,C.z,0,0,0,1);}
void main(){u=a;E=e;vec2 A=vec2(1.7778,1.);D=length((c-vec2(.5,.36))*A);float t=back>.5?0.:clamp((p-D*.42-s.x*.1)/.48,0.,1.);T=t;
vec3 q=vec3((a-c)*A,0.);mat3 R=rot((s-.5)*vec3(9.,9.,5.)*t);q=R*q;L=1.+(R*vec3(0,0,1)).x*.55*step(.0001,t);
vec2 dir=(c-vec2(.52,.4))*A;q.xy+=c*A+dir*t*1.3+vec2(-.35*t*s.y,t*t*(1.1+s.z)-t*.25);q.z+=t*(.35+s.y*1.1);
vec2 n=q.xy/A*fit.xy+fit.zw;float w=max(.12,1.-q.z*.55);gl_Position=vec4(vec2(n.x*2.-1.,1.-n.y*2.)*mix(1.,1./w,1.)*1.,back>.5?.9:-q.z*.3,1.);}`));
  gl.attachShader(P,sh(gl.FRAGMENT_SHADER,`precision mediump float;uniform sampler2D k;uniform float p,back;varying vec2 u;varying float E,T,L,D;
void main(){vec3 c=texture2D(k,u).rgb;if(back<.5){if(gl_FrontFacing&&T>0.)c=mix(vec3(.93,.87,.76),c,.18);c*=L;
float crack=smoothstep(0.,.05,p*1.25-D*.42)*step(E,.035);c=mix(c,T>0.?vec3(1.,.95,.86):vec3(.11,.05,.06),crack*(T>0.?.75:.9));}gl_FragColor=vec4(c,1.);}`));
  gl.linkProgram(P);if(!gl.getProgramParameter(P,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(P));gl.useProgram(P);const U=n=>gl.getUniformLocation(P,n);
  gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());const quad=[[0,0],[1,0],[1,1],[0,0],[1,1],[0,1]].flatMap(q=>[...q,.5,.5,0,0,0,1]);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([...quad,...v]),gl.STATIC_DRAW);
  [['a',2,0],['c',2,2],['s',3,4],['e',1,7]].forEach(([n,z,o])=>{const l=gl.getAttribLocation(P,n);gl.enableVertexAttribArray(l);gl.vertexAttribPointer(l,z,gl.FLOAT,false,32,o*4)});
  const tex=im=>{const t=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,t);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGB,gl.RGB,gl.UNSIGNED_BYTE,im);for(const k of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T])gl.texParameteri(gl.TEXTURE_2D,k,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);return t},front=tex($('#s0')),behind=tex($('#s1'));
  gl.enable(gl.DEPTH_TEST);const count=v.length/8;
  draw=p=>{const d=Math.min(devicePixelRatio||1,1.5),w=Math.round(cv.clientWidth*d),h=Math.round(cv.clientHeight*d);if(cv.width!==w||cv.height!==h){cv.width=w;cv.height=h}gl.viewport(0,0,w,h);
    const small=innerWidth<=820,ar=w/h/(16/9),z=small?1:1.13,sx=Math.max(1,1/ar)*z,sy=Math.max(1,ar)*z;gl.uniform4f(U('fit'),sx,sy,small?(1-sx)*.62:Math.min(0,(1-sx)*.6+.078),(1-sy)*(small?0:.35));
    gl.uniform1f(U('p'),p);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);gl.uniform1f(U('back'),1);gl.bindTexture(gl.TEXTURE_2D,behind);gl.drawArrays(gl.TRIANGLES,0,6);
    if(p<1){gl.uniform1f(U('back'),0);gl.bindTexture(gl.TEXTURE_2D,front);gl.drawArrays(gl.TRIANGLES,6,count)}};
  cv.addEventListener('webglcontextlost',()=>{stage.classList.remove('gl');cv.hidden=true;draw=null;tick()});
  stage.classList.add('gl');
}
const mix=(a,b,t)=>`rgb(${a.map((x,i)=>Math.round(x+(b[i]-x)*t))})`;let q=0;
function tick(){q=0;const m=mask.getBoundingClientRect(),s=clamp(-m.top/(m.height-innerHeight)),p=clamp((s-.06)/.5);
  if(m.bottom>0){const b=s<.2?0:s<.7?1:2;beats.forEach((e,i)=>e.classList.toggle('on',i===(s>.13&&s<.3?-1:b)));stage.style.background=mix([212,47,23],[29,15,19],clamp(p*1.6));
    if(draw)draw(p);else stage.style.setProperty('--front',clamp(1-p*2.2))}
  const t=turn.getBoundingClientRect(),k=still?1:clamp((innerHeight*.92-t.top)/(innerHeight*.72));turn.style.setProperty('--ry',(180-k*k*(3-2*k)*188)+'deg');turn.style.setProperty('--rz',(k*2.5)+'deg')}
const ask=()=>{q||(q=requestAnimationFrame(tick))};addEventListener('scroll',ask,{passive:true});addEventListener('resize',ask);
shatter().catch(e=>{console.warn(e);draw=null}).then(tick);tick();
// Five agents, one cheat.
const who=[['Trading agent',/*a1*/0],['Treasury agent',1],['Travel agent',2],['Research agent',3],['Invoice agent',4]],row=$('#row');
const src=[1,2,3,4,5].map(n=>$(`img[data-art=a${n}]`).src);
const small=()=>innerWidth<=820;
row.innerHTML=src.map((s,i)=>`<div class="ag" style="order:${small()?i*2:i}"><img alt="" loading="lazy" src="${s}"></div>`).join('')+who.map((w,i)=>`<p class="st" style="order:${small()?i*2+1:i+5}"><b>${w[0]}</b><span></span></p>`).join('')+`<div id="him" aria-hidden="true"><img alt="" src="${$('#s0').src}"><img alt="" src="${$('#s1').src}"></div>`;
addEventListener('resize',()=>{document.querySelectorAll('.ag').forEach((e,i)=>e.style.order=small()?i*2:i);document.querySelectorAll('.st').forEach((e,i)=>e.style.order=small()?i*2+1:i+5)});
const ag=[...document.querySelectorAll('.ag')],st=[...document.querySelectorAll('.st')],him=$('#him'),go=$('#go'),fh=$('#fh');let on=false,run=0;
const sim=$('#sim'),simulation=sim.textContent;
const set=(i,s,t)=>{ag[i].dataset.s=s;st[i].dataset.s=s;st[i].children[1].textContent=t;st[i].querySelectorAll('a').forEach(a=>a.remove())};
// With Heads Up on, each agent links to what really happened to it on testnet.
const real=(i,s)=>{const a=replay.agents[i],l=document.createElement('a');set(i,s,a.text);l.href=a.url;l.target='_blank';l.rel='noopener';l.textContent=a.link;l.setAttribute('aria-label',`${who[i][0]}, ${a.name} in the run: ${a.link}, opens in a new tab`);st[i].append(l);
  if(a.expertUrl){const x=l.cloneNode();x.href=a.expertUrl;x.className='also';x.textContent='(also on StellarExpert)';x.setAttribute('aria-label',`${who[i][0]}, ${a.name} in the run: the same transaction, also on StellarExpert, opens in a new tab`);st[i].append(' ',x)}};
async function play(){const me=++run,wait=ms=>new Promise(r=>setTimeout(r,still?0:ms));him.classList.remove('broke');him.style.setProperty('--i',0);
  go.textContent=on?'Turn Heads Up off':'Turn Heads Up on';go.classList.toggle('is',on);fh.textContent=on?'He gets one try.':'One cheat. Five victims.';sim.textContent=on?replay.label:simulation;for(let i=0;i<5;i++)set(i,'','');
  for(let i=0;i<5;i++){him.style.setProperty('--i',i);set(i,'now',on?i?'Checks for warnings…':'Money held…':'Pays him…');await wait(i?750:1000);if(me!==run)return;
    if(!on)set(i,'lost','Paid. Got nothing.');else if(!i){real(0,'back');him.classList.add('broke');await wait(900);if(me!==run)return}else real(i,'safe')}}
go.onclick=()=>{on=!on;play()};
new IntersectionObserver((e,o)=>{if(e[0].isIntersecting){o.disconnect();play()}},{threshold:.35}).observe(row);
// The seller check carries the whole Stellar SDK, so it loads when the box is near the screen, or at once if used sooner.
const box=$('#check'),ans=$('#ans');$('#struck').href=replay.strikeUrl;$('#struck2').href=replay.strikeExpertUrl;let check,ready=false;
const loadCheck=()=>check??=import('./check.ts').then(m=>{m.startCheck(replay);ready=true},e=>{check=undefined;throw e});
new IntersectionObserver((e,o)=>{if(e.some(x=>x.isIntersecting)){o.disconnect();loadCheck().catch(e=>console.warn(e))}},{rootMargin:'1500px'}).observe(box);
const early=async e=>{const t=e.target.closest('form,[data-seller]');if(ready||!t||(e.type==='click'&&t.matches('form')))return;e.preventDefault();e.stopPropagation();
  try{await loadCheck()}catch{ans.innerHTML='<h3>No answer</h3><p>This part of the page did not load. Check your connection and try again.</p>';return}
  t.matches('form')?t.requestSubmit():t.click()};
box.addEventListener('submit',early,true);box.addEventListener('click',early,true);
// The film, if the page has one. YouTube is asked for nothing until the button is pressed.
const film=$('[data-film]');if(film)film.onclick=()=>{const f=document.createElement('iframe');f.src=`https://www.youtube-nocookie.com/embed/${film.dataset.film}?autoplay=1&rel=0`;f.title='Heads Up, the film';f.allow='autoplay; encrypted-media; picture-in-picture; fullscreen';f.allowFullscreen=true;f.referrerPolicy='strict-origin-when-cross-origin';film.replaceWith(f);f.focus()};
