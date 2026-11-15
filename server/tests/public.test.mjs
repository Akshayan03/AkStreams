import test from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns';
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parsePPV, parseCrackNBA, parseCrackFeeds, catalogMatches, canonicalTeam, directoryEvent, getPublicCatalog, findPublic, setPublicFetcher } from '../providers/public.mjs';
import { clearCache } from '../lib/cache.mjs';
import { publicEmbedUrl, publicCatalogUrl, PUBLIC_FRAME_SANDBOX, PUBLIC_FRAME_ORIGINS, PPV_EMBED_BLOCK_REASON } from '../../shared/public-embed.mjs';
import { CSP, createApp } from '../app.mjs';
import { setScoreboardFetcher } from '../providers/schedule.mjs';
const fixture=JSON.parse(readFileSync(new URL('./fixtures/public-ppv.json',import.meta.url)));
const html=readFileSync(new URL('./fixtures/public-crack.html',import.meta.url),'utf8');
const event={id:'basketball|2026-11-05|fixture-1',home:'Phoenix Suns',away:'Orlando Magic',sport:'basketball',league:'NBA',kickoff:'2026-11-06T02:00Z',status:'scheduled'};
const entries=parsePPV(fixture);

test('public PPV parser keeps per-game alternates and excludes channels, highlights, wrong-game and unsafe frames',()=>{
  assert.equal(entries.length,2); assert.equal(entries[0].feeds.length,2);
  assert.equal(entries[0].feeds[1].label,'SD fixture');
  assert.equal(entries[1].sport,'soccer');
  const dup=structuredClone(fixture);dup.streams[0].streams.push(dup.streams[0].streams[0]);
  assert.equal(parsePPV(dup).length,2);
});
test('both teams, sport, competition and date/time required; abbreviations and accents normalize safely',()=>{
  assert.ok(catalogMatches(event,entries[0]));
  assert.ok(catalogMatches({...event,home:'PHX',away:'ORL'},entries[0]));
  assert.equal(canonicalTeam('Atlético Madrid'),canonicalTeam('Atletico Madrid'));
  for(const patch of [{away:'Miami Heat'},{sport:'soccer'},{league:'WNBA'},{kickoff:'2026-11-07T02:00Z'},{kickoff:'2026-11-06T03:00Z'},{kickoff:'invalid'},{home:'Phoenix Suns Women'},{home:'Phoenix Suns U21'},{home:'Phoenix'}])
    assert.equal(catalogMatches({...event,...patch},entries[0]),false,JSON.stringify(patch));
  assert.notEqual(canonicalTeam('Manchester City'),canonicalTeam('Manchester United'));
  assert.notEqual(canonicalTeam('LA Clippers'),canonicalTeam('LA Lakers'));
  assert.ok(catalogMatches({sport:'soccer',league:'La Liga',home:'Atletico Madrid',away:'Barcelona',kickoff:entries[1].kickoff},entries[1]));
});
test('unknown JSON/HTML schemas and invalid group shapes fail explicitly',()=>{
  for(const data of [{},{success:true,streams:{}},{success:true,streams:[{category:'Basketball',streams:{}}]}]) assert.throws(()=>parsePPV(data),/schema changed/);
  assert.throws(()=>parseCrackNBA('<h1>Access denied</h1>'),/schema changed/);
});
test('CrackStreams parser deduplicates exact dated game pages and refuses sidebar/stale game links',()=>{
  const list=parseCrackNBA(html);assert.equal(list.length,1);assert.ok(catalogMatches(event,list[0]));
  const page='<h1>Orlando Magic vs Phoenix Suns live stream</h1><time datetime="2026-11-06T02:00:00Z"></time><section class="cz-streams"><a class="cz-linkrow" href="https://foxiy.st/event/fixture/main/1">One</a><a href="https://ad.example">Ad</a><a class="cz-linkrow" href="javascript:alert(1)">Danger</a></section>';
  assert.equal(parseCrackFeeds(page,list[0]).length,1);
  assert.equal(parseCrackFeeds(page,list[0])[0].kind,'external');
  assert.throws(()=>parseCrackFeeds(page.replace('2026-11-06','2026-11-07'),list[0]),/identity\/date/);
  assert.throws(()=>parseCrackFeeds(page.replace('Suns live stream','Suns Women live stream'),list[0]),/identity\/date/);
});
test('frame allowlist and CSP forbid wildcard origins, credentials, queries, traversal and popup/navigation/download grants',()=>{
  assert.ok(publicCatalogUrl(entries[0].feeds[0].url));
  assert.equal(publicEmbedUrl(entries[0].feeds[0].url),null,'known sandbox-refusing provider cannot be framed');
  for(const url of ['javascript:alert(1)','https://taifood-blog.asia.evil.test/embed/a','https://user@taifood-blog.asia/embed/a','http://taifood-blog.asia/embed/a','https://taifood-blog.asia:444/embed/a','https://taifood-blog.asia/embed/a?url=http://127.0.0.1','https://taifood-blog.asia/embed/a#x','https://taifood-blog.asia/embed/%2e%2e/private','https://127.0.0.1/embed/a','https://evil.test/embed/a']) { assert.equal(publicCatalogUrl(url),null,url);assert.equal(publicEmbedUrl(url),null,url); }
  assert.doesNotMatch(PUBLIC_FRAME_SANDBOX,/allow-popups|allow-top-navigation|allow-downloads|allow-forms/);
  const frames=CSP.split('; ').find(s=>s.startsWith('frame-src'));
  assert.equal(frames,'frame-src https://www.youtube-nocookie.com https://www.youtube.com');
  assert.match(CSP,/script-src 'self'/);
});
test('catalog windows never fabricate live games or scores',()=>{
  for(const now of [Date.parse(entries[0].kickoff)-1,Date.parse(entries[0].kickoff)+1,Date.parse(entries[0].endsAt)+1]){
    const e=directoryEvent(entries[0],now);assert.notEqual(e.status,'live');assert.equal(e.homeScore,null);assert.equal(e.catalog,'PPV');assert.match(e.clock,/unverified/);
  }
});
let mode='ok',calls=0;
function fixtures() {
  clearCache();process.env.PUBLIC_FEEDS='true';mode='ok';calls=0;
  setPublicFetcher(async url=>{calls++; if(mode==='offline')throw new Error('fixture offline');
    return {ok:true,status:200,json:()=>mode==='schema'?{}:fixture,text:()=>url.includes('/game/')?'<h1>Orlando Magic vs Phoenix Suns live stream</h1><time datetime="2026-11-06T02:00:00Z"></time><section class="cz-streams"></section>':html};});
}
test('unavailable catalogs and changed schemas back off/coalesce without returning invented sources',async()=>{
  fixtures();mode='offline';const [a,b]=await Promise.all([getPublicCatalog(),getPublicCatalog()]);
  assert.equal(calls,1);assert.match(a.errors[0],/fixture offline/);assert.deepEqual(a.entries,[]);assert.deepEqual(a,b);
  mode='ok';assert.equal((await getPublicCatalog()).entries.length,0,'refresh cannot hammer unavailable upstream');
  clearCache();mode='schema';assert.match((await getPublicCatalog()).errors[0],/schema changed/);
});
test('fresh resolution adopts replaced feeds and drops removed URLs; availability is never claimed live',async()=>{
  fixtures();
  const lookup=dns.promises.lookup;dns.promises.lookup=async()=>[{address:'8.8.8.8',family:4}];
  try {
    const first=await findPublic(event);assert.equal(first.sources.length,2);assert.ok(first.sources.every(s=>s.liveStatus!=='live'));
    assert.equal(first.sources[0].provenance,'public-catalog');
    assert.match(first.detail,/All matched links are external-only; no compatible in-app public player/);
    assert.ok(first.sources.every(s=>s.kind==='external'&&s.status==='external-only'&&s.availability==='external-only'&&s.inAppBlockedReason===PPV_EMBED_BLOCK_REASON));
    const changed=structuredClone(fixture);changed.streams[0].streams[0].iframe='https://taifood-blog.asia/embed/replaced';changed.streams[0].streams[0].substreams=[];
    clearCache();setPublicFetcher(async url=>({ok:true,status:200,json:()=>changed,text:()=>url.includes('/game/')?'<h1>Orlando Magic vs Phoenix Suns live stream</h1><time datetime="2026-11-06T02:00:00Z"></time><section class="cz-streams"></section>':html}));
    const second=await findPublic(event);assert.equal(second.sources.length,1);assert.equal(second.sources[0].id,first.sources[0].id);assert.match(second.sources[0].url,/replaced/);
  }finally{dns.promises.lookup=lookup;}
});
test('public DNS failure refuses browser feed URLs',async()=>{
  fixtures();const lookup=dns.promises.lookup;dns.promises.lookup=async()=>[{address:'127.0.0.1',family:4}];
  try{const r=await findPublic(event);assert.equal(r.sources.length,0);assert.match(r.detail,/DNS validation/);}finally{dns.promises.lookup=lookup;}
});
test('HTTP board includes missing catalog games with provenance, validates exact IDs, merges matching ESPN games',async()=>{
  fixtures();setScoreboardFetcher(async()=>({events:[]}));
  const dist=mkdtempSync(path.join(os.tmpdir(),'akstreams-public-test-'));writeFileSync(path.join(dist,'index.html'),'fixture');
  const server=createApp({port:0,distDir:dist});await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const base=`http://127.0.0.1:${server.address().port}`;
  try {
    const board=await (await fetch(`${base}/api/events?date=2026-11-05&sport=basketball&tz=America/Toronto`)).json();
    assert.equal(board.events.length,1);assert.equal(board.events[0].catalog,'PPV');
    const id=board.events[0].id;const exact=await (await fetch(`${base}/api/events/${encodeURIComponent(id)}`)).json();assert.equal(exact.event.id,id);
    assert.equal((await fetch(`${base}/api/events/${encodeURIComponent(id.replace('2026-11-06','2026-11-07'))}`)).status,404);
    clearCache();setScoreboardFetcher(async url=>url.includes('/nba/')?{events:[{id:'espn-fixture',date:event.kickoff,competitions:[{competitors:[{homeAway:'home',team:{displayName:event.home}},{homeAway:'away',team:{displayName:event.away}}]}]}]}:{events:[]});
    const merged=await (await fetch(`${base}/api/events?date=2026-11-05&sport=basketball&tz=America/Toronto`)).json();
    assert.equal(merged.events.length,1);assert.equal(merged.events[0].catalog,undefined);
  }finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
});

test('known PPV sandbox refusal keeps catalog alternates external-only, never a supported player',()=>{
  assert.deepEqual(PUBLIC_FRAME_ORIGINS,[]);
  for(const entry of entries)for(const feed of entry.feeds){
    assert.equal(feed.kind,'external');assert.equal(feed.inAppBlockedReason,PPV_EMBED_BLOCK_REASON);
    assert.equal(publicEmbedUrl(feed.url),null);assert.ok(publicCatalogUrl(feed.url));
  }
});
test('removed PPV frame origin cannot be restored by query tricks or nested blocked wrapper',()=>{
  for(const url of ['https://taifood-blog.asia/embed/nba/game','https://rockyembed.st/source/fetch.php?full=31744',
    'https://strmfree.st/embed/basketball/game1080p','https://taifood-blog.asia/embed/nba/game?nosandbox=1']) {
    assert.equal(publicEmbedUrl(url),null);assert.ok(!CSP.split('; ').find(s=>s.startsWith('frame-src')).includes(new URL(url).origin));
  }
});
