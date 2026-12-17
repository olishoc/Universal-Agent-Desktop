// Build a portable, self-contained WebGL wallpaper using the shipping shader.
import { build } from "esbuild";
import { writeFile } from "node:fs/promises";
const {
  outputFiles: [bundle],
} = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
import {createErg} from './ui/horizon/erg.js';
import {ergPlayer} from './ui/horizon/ergAudio.js';
import poster from './ui/erg.webp';
document.body.style.backgroundImage='url('+poster+')';
const canvas=document.querySelector('canvas');
let renderer, paused=matchMedia('(prefers-reduced-motion:reduce)').matches;
let t=0,x=0,y=0,u=0,v=0,last=0,dirty=true,raf;
function frame(now){
  if(!renderer)return;
  if(!paused)raf=requestAnimationFrame(frame);
  if(!dirty && now-last<31)return;
  const dt=Math.min(.067,(now-last)*.001);last=now;
  if(!paused){t+=dt;x+=(u-x)*dt*2;y+=(v-y)*dt*2;}
  if(dirty){
    const scale=Math.min(devicePixelRatio,Math.sqrt(4096*2304/(innerWidth*innerHeight)));
    canvas.width=Math.round(innerWidth*scale);canvas.height=Math.round(innerHeight*scale);dirty=false;
  }
  renderer.draw(t,x,y);
}
function refresh(){cancelAnimationFrame(raf);dirty=true;raf=requestAnimationFrame(frame);}
function init(){try{renderer=createErg(canvas);refresh()}catch(e){canvas.style.opacity='0';console.warn(e)}}
canvas.onwebglcontextlost=e=>{e.preventDefault();cancelAnimationFrame(raf);canvas.style.opacity='0';renderer=null;};
canvas.onwebglcontextrestored=init;
window.onresize=refresh;
window.onpointermove=e=>{u=e.clientX/innerWidth*2-1;v=e.clientY/innerHeight*2-1};
let player;
const mix={effects:false,score:false,volume:28};
function sync(){
  if(!mix.effects&&!mix.score){player?.close();player=null;return;}
  player??=ergPlayer();
  player.set({...mix,quiet:paused||document.hidden});
}
document.onvisibilitychange=sync;
window.onkeydown=e=>{
  if(e.repeat)return;
  if(e.code==='Space'){paused=!paused;refresh()}
  if(e.code==='KeyW')mix.effects=!mix.effects;
  if(e.code==='KeyM')mix.score=!mix.score;
  sync();
};
canvas.ondblclick=()=>document.fullscreenElement?document.exitFullscreen():canvas.requestFullscreen();
init();`,
  },
  bundle: true,
  write: false,
  minify: true,
  loader: { ".webp": "dataurl" },
});
await writeFile(
  process.argv[2] || "../Erg.html",
  `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>Erg — The Long Vigil</title><style>body{margin:0;height:100vh;background:#312321 72% center/cover}canvas{width:100%;height:100%;display:block}</style><canvas aria-label="The Long Vigil. W toggles wind. M toggles music. Space pauses motion and audio. Double-click for fullscreen."></canvas><script>${bundle.text}</script>`,
);
