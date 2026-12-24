import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { existsSync } from 'node:fs';
const CHROME = [process.env.CHROME,'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/Applications/Chromium.app/Contents/MacOS/Chromium','/usr/bin/google-chrome','/usr/bin/chromium'].filter(Boolean).find(c=>existsSync(c));
if(!CHROME){console.error('找不到 Chrome/Chromium（CHROME= 可指定）');process.exit(1);}
const url=process.argv[2], out=process.argv[3];
mkdirSync(out,{recursive:true});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const profile=mkdtempSync(join(tmpdir(),'lv-')); const port=9600+Math.floor(Math.random()*90);
const proc=spawn(CHROME,['--headless=new','--disable-gpu-sandbox','--hide-scrollbars','--no-first-run',`--user-data-dir=${profile}`,`--remote-debugging-port=${port}`,'about:blank'],{stdio:'ignore'});
let t=null; for(let i=0;i<100;i++){await sleep(200);try{const l=await(await fetch(`http://127.0.0.1:${port}/json/list`)).json();t=l.find(x=>x.type==='page');if(t)break;}catch{}}
const sock=new WebSocket(t.webSocketDebuggerUrl); let id=0; const pend=new Map();
await new Promise(r=>sock.addEventListener('open',r));
sock.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id&&pend.has(m.id)){pend.get(m.id)(m);pend.delete(m.id);}});
const send=(method,params={})=>new Promise(res=>{const i=++id;pend.set(i,res);sock.send(JSON.stringify({id:i,method,params}));});
const ev=async x=>(await send('Runtime.evaluate',{expression:x,returnByValue:true})).result?.result?.value;
await send('Page.enable');await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride',{width:720,height:1280,deviceScaleFactor:2,mobile:true});
await send('Page.navigate',{url}); await sleep(12000);
console.log('state',JSON.stringify(await ev(`(()=>{const ch=window.cutHalf;return{scene:ch.renderer.scene,level:ch.session?.levelConfig?.id,shape:ch.session?.levelConfig?.shape}})()`)));
const s=await send('Page.captureScreenshot',{format:'png'});
writeFileSync(join(out,'lv.png'),Buffer.from(s.result.data,'base64'));
console.log('saved');sock.close();proc.kill();process.exit(0);
