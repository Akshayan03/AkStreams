// Finite, parent-run production-browser check. No scheduling, waits for game start, media
// downloads, accounts, cookies from other apps, CAPTCHA interaction or security-disable flags.
import { chromium } from '@playwright/test';
import { createApp } from '../server/app.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// This check never calls the keyed YouTube provider, even if the parent shell has a key.
process.env.YOUTUBE_API_KEY='';
const args=Object.fromEntries(process.argv.slice(2).map(s=>{const i=s.indexOf('=');return [s.slice(2,i),s.slice(i+1)];}));
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const from=Date.parse(args.from),until=Date.parse(args.until),now=Date.now();
if(!/^(basketball|soccer)\|\d{4}-\d{2}-\d{2}\|[-\w]{1,40}$/.test(args.event||'')||!Number.isFinite(from)||!Number.isFinite(until)||until<=from||until-from>30*60_000||!args.artifacts) {
  console.error('Required: --event=sport|date|id --from=ISO --until=ISO (<=30 minute window) --artifacts=/absolute/scratch/path');process.exit(2);
}
if(now<from||now>until){console.log(`Outside requested check window ${args.from} through ${args.until}; no browser or waiting loop started.`);process.exit(2);}
const dir=path.resolve(args.artifacts);await mkdir(dir,{recursive:true});
const report={checkedAt:new Date().toISOString(),eventId:args.event,window:{from:args.from,until:args.until},audibleAudioVerified:false,accepted:false,
  acceptance:'Parent must inspect successive screenshots for actual action, correct teams/game and live/replay status. Iframe/network success alone is not acceptance.',attempts:[],errors:[]};
const server=createApp({port:0,distDir:path.join(root,'web/dist')});let browser;
try {
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const base=`http://127.0.0.1:${server.address().port}`;
  const response=await fetch(`${base}/api/events/${encodeURIComponent(args.event)}/sources?refresh=1`);
  if(!response.ok)throw new Error(`Source lookup HTTP ${response.status}`);
  const resolution=await response.json();report.event=resolution.event;report.providerResults=resolution.providerResults;
  const sources=resolution.sources.filter(s=>s.provenance==='public-catalog'&&['embed','hls'].includes(s.kind)&&s.availability!=='upcoming').slice(0,3);
  report.listedSources=resolution.sources.filter(s=>s.provenance==='public-catalog');
  report.inAppBlockers=report.listedSources.filter(s=>s.inAppBlockedReason).map(s=>({sourceId:s.id,reason:s.inAppBlockedReason}));
  if(!sources.length)throw new Error('No compatible in-app public game feeds. Current listings are external-only/blocked or upcoming; see inAppBlockers and provider results. No browser was launched.');
  browser=await chromium.launch({channel:'chrome',headless:true,chromiumSandbox:true,
    ignoreDefaultArgs:['--disable-popup-blocking','--unsafely-disable-devtools-self-xss-warnings'],args:['--disable-audio-output']});
  const context=await browser.newContext({viewport:{width:1440,height:1000},timezoneId:'America/Toronto'});
  const page=await context.newPage();await page.goto(`${base}/?event=${encodeURIComponent(args.event)}`,{timeout:30_000});
  const sample=async()=>{
    const frames=[];
    for(const frame of page.frames()){
      const video=await frame.locator('video').evaluateAll(elements=>elements.map(v=>({currentTime:v.currentTime,paused:v.paused,readyState:v.readyState,width:v.videoWidth,height:v.videoHeight,totalFrames:v.getVideoPlaybackQuality().totalVideoFrames}))).catch(()=>[]);
      if(video.length)frames.push({url:frame.url(),video});
    }return frames;
  };
  for(const source of sources){
    if(Date.now()>until)break;
    const attempt={sourceId:source.id,url:source.url,at:new Date().toISOString(),network:[],errors:[]};report.attempts.push(attempt);
    const onResponse=r=>{if(/m3u8|\.ts(?:\?|$)|\.m4s(?:\?|$)/i.test(r.url()))attempt.network.push({url:r.url().split('?')[0],status:r.status()});};
    page.on('response',onResponse);
    await page.locator('.source-item').filter({hasText:source.title}).click({timeout:20_000});
    await page.waitForTimeout(12_000);
    // Interact only with a native media element, never a challenge/ad or provider controls.
    for(const frame of page.frames()) {
      const text=await frame.locator('body').innerText({timeout:1000}).catch(()=>'');
      if(/captcha|verify.{0,20}human|access denied|ad functionality blocked|remove sandbox|sign in to watch/i.test(text)){attempt.errors.push(`Provider restriction at ${new URL(frame.url()).hostname}: ${text.slice(0,350)}`);continue;}
      await frame.locator('video').evaluateAll(vs=>Promise.all(vs.map(v=>v.play().catch(()=>{})))).catch(()=>{});
    }
    attempt.before=await sample();await page.screenshot({path:path.join(dir,`${report.attempts.length}-before.png`)});
    await page.waitForTimeout(4000);attempt.after=await sample();await page.screenshot({path:path.join(dir,`${report.attempts.length}-after.png`)});
    attempt.videoProgressObserved=attempt.before.some(b=>attempt.after.some(a=>a.url===b.url&&a.video.some((v,i)=>v.width>0&&!v.paused&&v.currentTime-(b.video[i]?.currentTime??Infinity)>2&&v.totalFrames>(b.video[i]?.totalFrames??Infinity))));
    attempt.network=attempt.network.slice(0,50);page.off('response',onResponse);
    if(attempt.videoProgressObserved)break;
  }
} catch(error){report.errors.push(error.message);} finally {
  await browser?.close();server.closeAllConnections();if(server.listening)await new Promise(r=>server.close(r));
  await writeFile(path.join(dir,'report.json'),JSON.stringify(report,null,2));
}
console.log(JSON.stringify({report:path.join(dir,'report.json'),videoProgressObserved:report.attempts.some(a=>a.videoProgressObserved),accepted:false,errors:report.errors}));
process.exitCode=report.attempts.some(a=>a.videoProgressObserved)?0:1;
