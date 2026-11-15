import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { shot } from './helpers';

// SYNTHETIC browser fixtures. Parent proved PPV refuses the sandbox; these must never frame it.
const event={id:'basketball|2026-11-05|fixture-public',sport:'basketball',league:'NBA',home:'Fixture Suns',away:'Fixture Magic',homeShort:'SUN',awayShort:'MAG',homeLogo:'',awayLogo:'',homeScore:null,awayScore:null,kickoff:'2026-11-06T02:00Z',status:'scheduled',clock:'',broadcasters:[],isDemo:false};
const refusal='PPV refuses safe sandboxed embedding. External only; in-app playback is blocked.';
const feed=(id:string,path:string)=>({id,provider:'PPV',origin:'taifood-blog.asia',title:`Fixture game · ${id}`,kind:'external',url:`https://taifood-blog.asia/embed/${path}`,confidence:98,status:'external-only',provenance:'public-catalog',liveStatus:'unknown',access:'unknown',availability:'external-only',inAppBlockedReason:refusal,reason:'Synthetic catalog fixture; no sports broadcast.',checkedAt:new Date().toISOString(),catalogUrl:'https://ppv.st/'});
async function setup(page:Page,getSources:()=>unknown[]) {
  await page.route(/\/api\/events\?/,r=>r.fulfill({json:{events:[event],partial:false,unavailable:false,errors:[],date:'2026-11-05',timeZone:'America/Toronto',fetchedAt:new Date().toISOString()}}));
  await page.route(/\/api\/events\/[^/?]+$/,r=>r.fulfill({json:{event,fetchedAt:new Date().toISOString()}}));
  await page.route(/\/api\/events\/[^/?]+\/sources/,r=>r.fulfill({json:{event,sources:getSources(),providers:[],providerResults:[],providerErrors:[],searchedAt:new Date().toISOString()}}));
}
const first=()=>feed('public-a','fixture-a');const second=()=>feed('public-b','fixture-b');
const open=async(page:Page)=>{await page.goto('/?date=2026-11-05');await page.getByRole('button',{name:/^Fixture Suns vs/}).click();};

test('blocked public feeds stay external-only across persistence, alternate switch and leave',async({page})=>{
  await setup(page,()=>[first(),second()]);const requests:string[]=[];page.on('request',r=>{if(r.url().includes('taifood-blog.asia'))requests.push(r.url());});
  await open(page);await page.locator('.source-item',{hasText:'public-a'}).click();
  await expect(page.locator('.source-item').first()).toContainText('EXTERNAL ONLY');
  await expect(page.locator('iframe,video')).toHaveCount(0);
  await expect(page.locator('.player-placeholder')).toContainText(refusal);
  await expect(page.locator('.player-badge')).toContainText('EXTERNAL ONLY');
  await expect(page.locator('.player-state')).toHaveText('External source');
  await expect(page.locator('.player-placeholder .primary-button')).toHaveAttribute('href',/fixture-a$/);
  await page.reload();await expect(page.locator('.player-placeholder .primary-button')).toHaveAttribute('href',/fixture-a$/);
  await page.getByRole('button',{name:'Try next source'}).click();
  await expect(page.locator('.player-placeholder .primary-button')).toHaveAttribute('href',/fixture-b$/);
  expect(await page.evaluate(()=>localStorage.getItem('akstreams:selected-feeds'))).not.toContain('https:');
  expect(requests,'external links are never automatically loaded as players').toEqual([]);
  await shot(page,'fixture-public-external-only');
  await page.getByRole('button',{name:'Back to matches'}).click();await expect(page.locator('iframe,video')).toHaveCount(0);
});

test('refresh adopts changed external URL, while a removed public source stops selection',async({page})=>{
  let revision=0;await setup(page,()=>revision===2?[]:[feed('public-a',revision?'refreshed-a':'fixture-a'),second()]);
  await open(page);await page.locator('.source-item',{hasText:'public-a'}).click();
  await expect(page.locator('.player-placeholder .primary-button')).toHaveAttribute('href',/fixture-a$/);
  revision=1;const refresh=page.waitForRequest(r=>r.url().includes('/sources?refresh=1'));
  await page.getByRole('button',{name:'Search providers again'}).click();await refresh;
  await expect(page.locator('.player-placeholder .primary-button')).toHaveAttribute('href',/refreshed-a$/);
  await expect(page.locator('iframe,video')).toHaveCount(0);
  revision=2;await page.getByRole('button',{name:'Search providers again'}).click();
  await expect(page.getByText('No stream selected')).toBeVisible();
});

test('stale payload cannot frame PPV or an unapproved origin even if marked embed',async({page})=>{
  let url='https://taifood-blog.asia/embed/fixture-a';
  await setup(page,()=>[{...first(),kind:'embed',url}]);
  const requests:string[]=[];page.on('request',r=>{if(r.url().includes('taifood-blog.asia'))requests.push(r.url());});
  await open(page);await page.locator('.source-item',{hasText:'public-a'}).click();
  await expect(page.locator('iframe')).toHaveCount(0);await expect(page.getByRole('alert')).toContainText('frame URL is not approved');
  expect(requests).toEqual([]);
  url='https://unapproved.example/embed/fixture';await page.getByRole('button',{name:'Search providers again'}).click();
  await expect(page.getByRole('alert')).toContainText('frame URL is not approved');await expect(page.locator('iframe')).toHaveCount(0);
});
