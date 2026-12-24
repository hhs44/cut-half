import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { existsSync } from 'node:fs';
const CHROME = [process.env.CHROME,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/Applications/Chromium.app/Contents/MacOS/Chromium','/usr/bin/google-chrome','/usr/bin/chromium'].filter(Boolean).find(c=>existsSync(c));
if(!CHROME){console.error('找不到 Chrome/Chromium（CHROME= 可指定）');process.exit(1);}
const url=process.argv[2]; const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const profile=mkdtempSync(join(tmpdir(),'mc-')); const port=9700+Math.floor(Math.random()*80);
const proc=spawn(CHROME,['--headless=new','--disable-gpu-sandbox','--hide-scrollbars','--no-first-run',`--user-data-dir=${profile}`,`--remote-debugging-port=${port}`,'about:blank'],{stdio:'ignore'});
let t=null;for(let i=0;i<100;i++){await sleep(200);try{const l=await(await fetch(`http://127.0.0.1:${port}/json/list`)).json();t=l.find(x=>x.type==='page');if(t)break;}catch{}}
const sock=new WebSocket(t.webSocketDebuggerUrl);let id=0;const pend=new Map();
await new Promise(r=>sock.addEventListener('open',r));
sock.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id&&pend.has(m.id)){pend.get(m.id)(m);pend.delete(m.id);}});
const send=(m2,p={})=>new Promise(res=>{const i=++id;pend.set(i,res);sock.send(JSON.stringify({id:i,method:m2,params:p}));});
const ev=async x=>(await send('Runtime.evaluate',{expression:x,returnByValue:true})).result?.result?.value;
await send('Page.enable');await send('Runtime.enable');
await send('Page.navigate',{url}); await sleep(9000);
for (const lv of ['mvp-rect-01','ch1-04-square','ch3-06-rotate-gourd','ch1-05-circle','ch2-03-heart']){
  await ev(`cutHalf.renderer.startLevelForTest(${JSON.stringify(lv)})`); await sleep(2500);
  const r=await ev(`JSON.stringify({lv:${JSON.stringify(lv)},modes:cutHalf.renderer.objectTextureModes,keys:Object.keys(cutHalf.renderer.objectTextureKeys||{}),status:cutHalf.renderer.textureStatus})`);
  console.log(r);
}
sock.close();proc.kill();process.exit(0);
