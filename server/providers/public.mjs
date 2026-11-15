// Public catalogs are untrusted data. Never evaluate upstream scripts or relay media.
import { cached } from '../lib/cache.mjs';
import { safeFetch, assertPublicHost } from '../lib/net.mjs';
import { normalize, isPublicHttpUrl } from '../lib/match.mjs';
import { publicCatalogUrl, PPV_EMBED_BLOCK_REASON } from '../../shared/public-embed.mjs';

export const PPV_API = 'https://api.ppv.st/api/streams';
export const CRACK_NBA = 'https://crackstreams.gdn/league/nbastreams';
const DISCLAIMER = 'Third-party public catalog; rights and actual broadcast availability are not independently verified.';
let fetchCatalog = safeFetch;
export function setPublicFetcher(fn) { fetchCatalog = fn; }
export const publicEnabled = () => process.env.PUBLIC_FEEDS !== 'false';
export function publicInfo() { return { id:'public',name:'Public game catalogs',enabled:publicEnabled(),kind:'catalog',
  description:'Anonymous PPV basketball/soccer catalog and CrackStreams NBA links. External only: current players refuse safe embedding. No key needed. '+DISCLAIMER,
  issues:publicEnabled()?[PPV_EMBED_BLOCK_REASON]:['Disabled with PUBLIC_FEEDS=false.'] }; }

const nba = ['Atlanta Hawks|ATL','Boston Celtics|BOS','Brooklyn Nets|BKN','Charlotte Hornets|CHA','Chicago Bulls|CHI',
  'Cleveland Cavaliers|CLE','Dallas Mavericks|DAL','Denver Nuggets|DEN','Detroit Pistons|DET','Golden State Warriors|GSW|GS',
  'Houston Rockets|HOU','Indiana Pacers|IND','Los Angeles Clippers|LAC|LA Clippers','Los Angeles Lakers|LAL|LA Lakers',
  'Memphis Grizzlies|MEM','Miami Heat|MIA','Milwaukee Bucks|MIL','Minnesota Timberwolves|MIN','New Orleans Pelicans|NOP|NO',
  'New York Knicks|NYK|NY','Oklahoma City Thunder|OKC','Orlando Magic|ORL','Philadelphia 76ers|PHI',
  'Phoenix Suns|PHX|PHO','Portland Trail Blazers|POR','Sacramento Kings|SAC','San Antonio Spurs|SAS|SA',
  'Toronto Raptors|TOR','Utah Jazz|UTA|UTAH','Washington Wizards|WAS|WSH'];
const aliases = new Map();
for (const row of [...nba,'Manchester United|Man Utd|Man United','Manchester City|Man City',
  'Paris Saint Germain|PSG','Tottenham Hotspur|Tottenham','Wolverhampton Wanderers|Wolves',
  'Internazionale|Inter Milan','Bayer Leverkusen|Bayer 04 Leverkusen','Marseille|Olympique Marseille']) {
  const names=row.split('|').map(normalize); for(const name of names) aliases.set(name,names[0]);
}
export function canonicalTeam(value) {
  const n=normalize(value).replace(/\b(fc|cf|afc|sc)\b/g,'').replace(/\s+/g,' ').trim();
  return aliases.get(n)||n;
}
const leagues = new Map(['NBA|nba','Premier League|english premier league','LaLiga|La Liga','Serie A|italian serie a',
  'Bundesliga|german bundesliga','Ligue 1|french ligue 1','Champions League|uefa champions league',
  'Europa League|uefa europa league','Conference League|uefa conference league'].flatMap(row=>{
    const a=row.split('|').map(normalize);return a.map(n=>[n,a[0]]);
  }));
const canonicalLeague = s => leagues.get(normalize(s))||normalize(s);
export function catalogMatches(event, entry) {
  if(event.sport!==entry.sport || !Number.isFinite(Date.parse(event.kickoff)) || !Number.isFinite(Date.parse(entry.kickoff))) return false;
  if(Math.abs(Date.parse(event.kickoff)-Date.parse(entry.kickoff))>30*60_000) return false;
  if(event.league && entry.league && canonicalLeague(event.league)!==canonicalLeague(entry.league)) return false;
  const a=[canonicalTeam(event.home),canonicalTeam(event.away)].sort();
  const b=[canonicalTeam(entry.home),canonicalTeam(entry.away)].sort();
  return a[0]!==a[1] && a[0]===b[0] && a[1]===b[1];
}
const safeText = v => typeof v==='string'?v.trim().slice(0,180):'';
function teams(name) {
  if(/\b(highlights?|replay|recap|watchalong|radio|simulation)\b/i.test(name)) return null;
  const pair=name.split(/\s+(?:vs\.?|v\.?|at)\s+/i);
  return pair.length===2 && pair.every(t=>t.length>1)?pair:null;
}
export function parsePPV(payload) {
  if(payload?.success!==true || !Array.isArray(payload.streams)) throw new Error('PPV catalog schema changed (expected success + streams groups)');
  const entries=[];
  for(const group of payload.streams.slice(0,60)) {
    const sport=group.category==='Basketball'?'basketball':group.category==='Football'?'soccer':null;
    if(!sport) continue;
    if(!Array.isArray(group.streams)) throw new Error('PPV catalog schema changed (group streams)');
    for(const raw of group.streams.slice(0,500)) {
      const title=safeText(raw.name),pair=teams(title),start=Number(raw.starts_at),end=Number(raw.ends_at);
      if(!pair || raw.always_live || !Number.isSafeInteger(raw.id) || raw.id<=0 || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end<=start || end>4102444800 || start<946684800 || start>4102444800) continue;
      const variants=[raw,...(Array.isArray(raw.substreams)?raw.substreams.slice(0,12):[])];
      const feeds=variants.flatMap(v=>{
        // A substream cannot change the game named by its parent.
        const p=teams(safeText(v.name));
        if(!p || p.map(canonicalTeam).sort().join('|')!==pair.map(canonicalTeam).sort().join('|')) return [];
        const url=publicCatalogUrl(v.iframe);
        if(!url || !Number.isSafeInteger(v.id)) return [];
        return [{id:`ppv:${raw.id}:${v.id}`,url,kind:'external',inAppBlockedReason:PPV_EMBED_BLOCK_REASON,label:safeText(v.source_tag)||'Public feed',language:safeText(v.locale)}];
      });
      entries.push({id:`public-ppv-${raw.id}`,catalog:'PPV',catalogUrl:'https://ppv.st/',sport,league:safeText(raw.tag),
        title,home:/\s+at\s+/i.test(title)?pair[1]:pair[0],away:/\s+at\s+/i.test(title)?pair[0]:pair[1],kickoff:new Date(start*1000).toISOString(),endsAt:new Date(end*1000).toISOString(),feeds:[...new Map(feeds.map(f=>[f.url,f])).values()]});
    }
  }
  return [...new Map(entries.map(e=>[e.id,e])).values()];
}
function unescape(s) { return s.replace(/&amp;/g,'&').replace(/&#0*39;|&apos;/g,"'").replace(/&quot;/g,'"').replace(/&lt;/g,'<').replace(/&gt;/g,'>'); }
export function parseCrackNBA(html) {
  if(!html.includes('cz-fxlist')) throw new Error('CrackStreams NBA catalog schema changed');
  const list=[];
  for(const m of html.matchAll(/<a\b[^>]*class="cz-fx"[^>]*href="([^"]+)"[^>]*title="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
    const pair=teams(unescape(m[2])),stamp=m[3].match(/<time\b[^>]*datetime="([^"]+)"/);
    if(!pair||!stamp||!Number.isFinite(Date.parse(stamp[1]))) continue;
    const u=new URL(unescape(m[1]),CRACK_NBA);
    if(u.origin!=='https://crackstreams.gdn'||!/^\/game\/[a-z0-9-]+$/.test(u.pathname)) continue;
    list.push({id:u.pathname,catalog:'CrackStreams',catalogUrl:u.href,sport:'basketball',league:'NBA',home:pair[0],away:pair[1],title:unescape(m[2]),kickoff:new Date(stamp[1]).toISOString()});
  }
  return [...new Map(list.map(e=>[`${e.id}|${e.kickoff}`,e])).values()];
}
export function parseCrackFeeds(html, entry) {
  // Recheck the game page identity and time; don't accept stale slug pages or sidebar links.
  const title=unescape(html.match(/<h1[^>]*>([^<]+)<\/h1>/)?.[1]||'');
  const stamp=html.match(/<time\b[^>]*datetime="([^"]+)"/)?.[1];
  const pair=teams(title.replace(/\s+live stream$/i,''));
  if(!pair||!catalogMatches({...entry,home:pair[0],away:pair[1],kickoff:stamp},entry)||Date.parse(stamp)!==Date.parse(entry.kickoff)) throw new Error('CrackStreams game page identity/date changed');
  if(!html.includes('cz-streams')) throw new Error('CrackStreams game feed schema changed');
  return [...html.matchAll(/<a\b[^>]*class="cz-linkrow"[^>]*href="([^"]+)"/g)].slice(0,3).flatMap((m,i)=>{
    const url=unescape(m[1]);
    return isPublicHttpUrl(url)&&new URL(url).protocol==='https:'&&!new URL(url).username&&!new URL(url).password?
      [{id:`crack:${entry.id}:${i}`,url,kind:'external',inAppBlockedReason:'External only: linked players refuse third-party framing or have no approved safe embed interface.',label:`Link ${i+1} · external only`}]:[];
  });
}
async function load(url, parse) {
  // Minimum 30 seconds between attempts, including refresh requests and failures.
  return cached(`public:${url}`,r=>r.error?60_000:30_000,async()=>{
    try {
      const r=await fetchCatalog(url,{timeoutMs:6500,maxBytes:1_500_000,maxRedirects:0});
      if(!r.ok) throw new Error(`HTTP ${r.status}`);
      return {entries:parse(r),checkedAt:new Date().toISOString()};
    } catch(e) { return {entries:[],error:`${new URL(url).hostname}: ${e.message}`,checkedAt:new Date().toISOString()}; }
  });
}
export async function getPublicCatalog() {
  if(!publicEnabled()) return {entries:[],errors:[],checkedAt:new Date().toISOString()};
  const result=await load(PPV_API,r=>parsePPV(r.json()));
  return {entries:result.entries,errors:result.error?[result.error]:[],checkedAt:result.checkedAt};
}
export function directoryEvent(entry,now=Date.now()) {
  // Catalog windows are not proof of live games. Never invent scores or live status.
  return {id:`${entry.sport}|${entry.kickoff.slice(0,10)}|${entry.id}`,sport:entry.sport,league:entry.league,
    home:entry.home,away:entry.away,homeShort:entry.home,awayShort:entry.away,homeLogo:'',awayLogo:'',homeScore:null,awayScore:null,
    kickoff:entry.kickoff,status:Date.parse(entry.kickoff)>now?'scheduled':'unverified',clock:'Catalog listing · game status unverified',broadcasters:[],isDemo:false,
    catalog:entry.catalog,catalogUrl:entry.catalogUrl};
}
export async function findPublic(event) {
  if(!publicEnabled()) return {sources:[],status:'not-configured',detail:'Disabled with PUBLIC_FEEDS=false'};
  if(!['basketball','soccer'].includes(event.sport)) return {sources:[],status:'skipped',detail:'Basketball and soccer only'};
  const [ppv,crack]=await Promise.all([getPublicCatalog(),event.sport==='basketball'&&canonicalLeague(event.league)==='nba'?load(CRACK_NBA,r=>parseCrackNBA(r.text())):Promise.resolve({entries:[]})]);
  const errors=[...ppv.errors,...(crack.error?[crack.error]:[])];
  const matched=[...ppv.entries,...crack.entries].filter(e=>catalogMatches(event,e));
  const sources=[];
  for(const entry of matched.slice(0,3)) {
    let feeds=entry.feeds;
    if(!feeds) {
      const detail=await load(entry.catalogUrl,r=>parseCrackFeeds(r.text(),entry));
      if(detail.error) errors.push(detail.error);
      feeds=detail.entries;
    }
    for(const feed of feeds) {
      try { await assertPublicHost(new URL(feed.url).hostname); } catch { errors.push('Feed host failed public DNS validation'); continue; }
      const upcoming=Date.parse(entry.kickoff)>Date.now();
      sources.push({id:feed.id,provider:entry.catalog,origin:new URL(feed.url).hostname,title:`${entry.title} · ${feed.label}${feed.language?` · ${feed.language}`:''}`,
        kind:feed.kind,url:feed.url,inAppBlockedReason:feed.inAppBlockedReason,confidence:98,status:feed.kind==='external'?'external-only':'playable',provenance:'public-catalog',access:'unknown',
        liveStatus:upcoming?'upcoming':'unknown',scheduledStart:entry.kickoff,catalogUrl:entry.catalogUrl,checkedAt:ppv.checkedAt,
        availability:feed.inAppBlockedReason?'external-only':upcoming?'upcoming':event.status==='final'?'ended':'unverified',
        reason:`Both teams, competition and start time matched. ${DISCLAIMER} ${feed.inAppBlockedReason|| (feed.kind==='external'?'External only; this origin refuses framing or is not an approved embed.':upcoming?'Upcoming listing; broadcast not yet verified.':'Listed feed; live/replay and playback unverified.')}`});
    }
  }
  return {sources,status:errors.length?(sources.length?'partial':'error'):'ok',detail:`${matched.length} matched catalog entries. ${sources.length&&sources.every(s=>s.kind==='external')?'All matched links are external-only; no compatible in-app public player. ':''}${DISCLAIMER}${errors.length?' '+errors.join('; '):''}`};
}
