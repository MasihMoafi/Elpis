const { chromium }=require('playwright-core');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const sha='4ac2dfeeec100126597372ccc50366a0cad98da0';
const evidence='preview/';
const headingOrder=['Demo','Quick start','The problem','How it works','Current state','What sets it apart','Evidence','Next','More projects'];
async function target(browser,which,width,mode){
 const project=which==='rustidian'?'rustidian':'Elpis';
 const file=which==='rustidian'?'README.md':'readme.md';
 const ref=which==='rustidian'||which==='existing'?'main':sha;
 const page=await browser.newPage({viewport:{width,height:width===390?844:1000},colorScheme:mode,reducedMotion:'no-preference'});
 page.setDefaultTimeout(12500);
 const base=evidence+which+'-'+width+'-'+mode;
 try{
  await page.goto('https://github.com/MasihMoafi/'+project+'/blob/'+ref+'/'+file,{waitUntil:'load',timeout:45000});
  const article=page.locator('article.markdown-body').first();
  await article.waitFor();
  await page.evaluate(()=>document.fonts.ready);
  await page.waitForFunction(()=>document.querySelector('article img')?.naturalWidth>0,null,{timeout:16000});
  const top=article.locator('div[align="center"]').first();
  const header=which==='existing'?article:top;
  if(which!=='existing')await top.waitFor();
  const images=await header.locator('img').all();
  for(const image of images.slice(0,4))await image.evaluate(img=>img.decode()).catch(()=>{});
  const rect=await header.boundingBox();
  if(rect&&rect.height<1290)await header.screenshot({path:base+'.png'});
  else await page.screenshot({path:base+'.png'});
  console.log(which,width,mode,'Rendered dimensions',await header.evaluate(el=>[Math.round(el.getBoundingClientRect().width),Math.round(el.getBoundingClientRect().height),...Array.from(el.querySelectorAll('img')).filter(i=>i.getBoundingClientRect().width>0).slice(0,4).map(i=>[i.alt.slice(0,17),i.naturalWidth,Math.round(i.getBoundingClientRect().width),Math.round(i.getBoundingClientRect().height)])]));
  if(which!=='candidate')return;
  const tour=top.locator('img[src*="map-tour.webp"]').first();
  await tour.evaluate(img=>img.decode());
  const before=await tour.screenshot();
  await page.waitForTimeout(1750);
  const after=await tour.screenshot();
  console.log('Animation moving',!before.equals(after)); assert.ok(!before.equals(after));
  assert.equal(await article.getByRole('heading',{name:'Map at scale',exact:true}).count(),0);
  assert.equal(await article.locator('img[src*="map-overview.png"]').count(),0);
  const headings=await article.locator('h2').allTextContents();
  console.log('Guide order',headings);
  assert.deepEqual(headings.map(s=>s.trim()),headingOrder);
  assert.ok(await article.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'Article overflows sideways');
  assert.ok(await top.evaluate(el=>[...el.querySelectorAll('img')].every(img=>img.naturalWidth>0&&img.clientWidth<=el.clientWidth+1)));
  const broken=await article.evaluate(el=>{
    const anchors=new Set([...el.querySelectorAll('a[id], h1[id], h2[id], h3[id], h4[id]')].map(e=>e.id.replace(/^user-content-/,'')));
    return [...el.querySelectorAll('a[href^="#"]')].filter(a=>a.textContent.trim()&&!anchors.has(a.hash.slice(1))).map(a=>a.hash)
  });
  console.log('Visible anchors to inspect',JSON.stringify(broken));
  const split=await top.evaluate(el=>[...el.querySelectorAll('a')].filter(a=>a.textContent.trim()).filter(a=>{const range=document.createRange();range.selectNodeContents(a);return new Set([...range.getClientRects()].map(b=>Math.round(b.y))).size>1}).map(a=>a.textContent));
  console.log('Labels broken across lines',JSON.stringify(split));
  const thumb=top.locator('img[src*="map-team.png"]').first();
  assert.ok(await thumb.evaluate(img=>img.naturalWidth===1080&&img.naturalHeight===2410));
  assert.deepEqual(split,[]);
  assert.deepEqual(broken,[]);
  for(const asset of ['elpis-demo.gif','workflows-team.gif']){
    const matches=article.locator('img[src*="'+asset+'"]');
    const onPage=await matches.evaluateAll(nodes=>nodes.filter(el=>el.getBoundingClientRect().width>0).map(el=>{const r=el.getBoundingClientRect();return [el.alt.slice(0,20),Math.round(r.x),Math.round(r.y),Math.round(r.width),Math.round(r.height), Math.round(getComputedStyle(el).opacity*100)]}));
    console.log(asset,'image boxes',JSON.stringify(onPage));
    const painted=onPage.filter(e=>e[5]>0);
    assert.equal(new Set(painted.map(a=>a.slice(1,5).join(','))).size,1);
    const figure=matches.first().locator('xpath=ancestor::p[1]');
    await figure.scrollIntoViewIfNeeded();
    await matches.first().evaluate(img=>img.decode());
    if(width===1440 && mode==='light')await figure.screenshot({path:evidence+asset.slice(0,-4)+'.png'});
  }
  if(width===390)return;
  if(mode==='light'){
   const disclosures=article.getByText('Other ways to install',{exact:true});
   await disclosures.click();
   await article.getByText('Ubuntu 24.04 or Debian 13 and later',{exact:true}).waitFor();
   await disclosures.click();
   const media=article.locator('img[src*="team-map.gif"]').first();
   await media.scrollIntoViewIfNeeded();
   await media.evaluate(img=>img.decode());
   await media.screenshot({path:evidence+'messages.png'});
   const disclosures2=article.locator('summary').filter({hasText:'How two agents caught'});
   await disclosures2.click();
   const pair=article.locator('img[src*="sibling-review.png"]').first();
   await pair.scrollIntoViewIfNeeded();
   await pair.evaluate(img=>img.decode());
   await pair.screenshot({path:evidence+'review.png'});
   const links=await article.evaluate(el=>[...el.querySelectorAll('a[href^="#"]')].filter(a=>a.textContent.trim()).map(a=>a.hash));
   console.log('Jump links',links.join(' '));
   const quick=top.getByRole('link',{name:'Quick start',exact:true});
   await quick.click();
   await page.waitForURL(/#quick-start/);
   console.log('Install details, message demo, reports and Quick start verified');
  }
 }catch(error){
   console.log('REVIEW ERROR',which,width,mode,String(error).slice(0,330));
   await page.screenshot({path:base+'-error.png'}).catch(()=>{});
   process.exitCode=1
 }finally{await page.close()}
}
(async()=>{
 const browser=await chromium.launch({executablePath:'/usr/bin/google-chrome'});
 try{
  await Promise.all([target(browser,'candidate',1440,'light'),target(browser,'candidate',390,'light')]);
  await Promise.all([target(browser,'candidate',1440,'dark')]);

 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
