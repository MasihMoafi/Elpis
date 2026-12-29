const { chromium }=require('playwright-core');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const sha='92c54900ce8e61dad3d425b81aa6113f01bdf2dc';
const evidence='preview/';
const headingOrder=['Demo','Quick start','The problem','How it works','Current state','What sets it apart','Evidence','Next','More projects'];
async function target(browser,which,width,mode){
 const project=which==='rustidian'?'rustidian':'Elpis';
 const file=which==='rustidian'?'README.md':'readme.md';
 const ref=which==='rustidian'||which==='existing'?'main':sha;
 const page=await browser.newPage({viewport:{width,height:width<600?760:900},colorScheme:mode,reducedMotion:width===360?'reduce':'no-preference'});
 page.setDefaultTimeout(12500);
 const base=evidence+which+'-'+width+'-'+mode;
 try{
  await page.goto('https://github.com/MasihMoafi/'+project+'/tree/'+ref+'#readme',{waitUntil:'load',timeout:45000});
  const article=page.locator('article.markdown-body').first();
  await article.waitFor();
  await page.evaluate(()=>document.fonts.ready);
  await page.waitForFunction(()=>document.querySelector('article img')?.naturalWidth>0,null,{timeout:16000});
  const top=article.locator('div[align="center"]').first();
  const header=which==='existing'?article:top;
  if(which!=='existing')await top.waitFor();
  await top.evaluate(e=>e.scrollIntoView({block:'center'}));
  const images=await header.locator('img').all();
  for(const image of images.slice(0,4))await image.evaluate(img=>img.decode()).catch(()=>{});
  const rect=await header.boundingBox();
  await page.waitForTimeout(width===1440&&mode==="dark"?2450:900);
  if(rect&&rect.height<1290)await header.screenshot({path:base+'.png'});
  else await page.screenshot({path:base+'.png'});
  console.log(which,width,mode,'Rendered dimensions',await header.evaluate(el=>[Math.round(el.getBoundingClientRect().width),Math.round(el.getBoundingClientRect().height),...Array.from(el.querySelectorAll('img')).filter(i=>i.getBoundingClientRect().width>0).slice(0,4).map(i=>[i.alt.slice(0,17),i.naturalWidth,Math.round(i.getBoundingClientRect().width),Math.round(i.getBoundingClientRect().height)])]));
  if(which!=='candidate')return;
  if(width===1440&&mode==='light')await page.screenshot({path:evidence+'repository.png'});
  const exchange=top.locator('img[src*="team-map.gif"]').first();
  await exchange.evaluate(img=>img.decode());
  const source=await exchange.evaluate(el=>[el.currentSrc.split('/').pop().slice(0,60),el.naturalWidth,el.clientWidth]);
  console.log('Playing at',width,mode,source);
  const before=await exchange.screenshot();
  await page.waitForTimeout(1760);
  const after=await exchange.screenshot();
  console.log('Animation moving',!before.equals(after));
  if(width!==360)assert.ok(!before.equals(after));
  if(width===360)console.log('Reduced frame',before.equals(after),source[0]);
  assert.equal(await article.locator('img[src*="team-map.gif"]:visible').count(),1);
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

  const transcript=article.locator('p').filter({hasText:'Did both examples pass?'}).first();
  await transcript.waitFor();
  await transcript.scrollIntoViewIfNeeded();
  assert.ok((await transcript.innerText()).replace(/\s+/g,' ').includes('The first passed. The second needs sample.csv.'));
  await transcript.screenshot({path:base+'-text.png'});
  await top.getByRole('link',{name:'Map',exact:true}).click();
  await page.waitForURL(/#map/);
  await article.getByText('Click the line between two agents',{exact:false}).first().waitFor();
  console.log('Map link verified',width,mode);
  const thumb=article.locator('img[src*="map-team.png"]').first();
  await thumb.evaluate(img=>img.decode());
  assert.ok(await thumb.evaluate(img=>img.naturalWidth===1440&&img.naturalHeight===2274));
  assert.deepEqual(split,[]);
  assert.deepEqual(broken,[]);
  for(const asset of ['elpis-demo.gif','workflows-team.gif']){
    const matches=article.locator('img[src*="'+asset+'"]');
    const onPage=await matches.evaluateAll(nodes=>nodes.filter(el=>el.getBoundingClientRect().width>0).map(el=>{const r=el.getBoundingClientRect();return [el.alt.slice(0,20),Math.round(r.x),Math.round(r.y),Math.round(r.width),Math.round(r.height), Math.round(getComputedStyle(el).opacity*100)]}));
    console.log(asset,'image boxes',JSON.stringify(onPage));
    const painted=width===360?onPage:onPage.filter(e=>e[5]>0);
    assert.equal(new Set(painted.map(a=>a.slice(1,5).join(','))).size,1);
    const figure=matches.first().locator('xpath=ancestor::p[1]');
    await figure.scrollIntoViewIfNeeded();
    await matches.first().evaluate(img=>img.decode());
    if(width===360){
      await figure.screenshot({path:evidence+'reduced-'+asset.slice(0,-4)+'.png'});
      const wrappers=await figure.evaluate(el=>[...el.querySelectorAll('button,canvas,[role="button"],img')].map(n=>[n.nodeName,n.getAttribute("aria-label"),n.clientWidth,n.clientHeight,getComputedStyle(n).opacity]));
      console.log('Reduced player',JSON.stringify(wrappers).slice(0,300));
      assert.ok((await figure.boundingBox()).height>125);
    }
    if(width===1440 && mode==='light')await figure.screenshot({path:evidence+asset.slice(0,-4)+'.png'});
  }
  const tour=article.locator('img[src*="map-tour.webp"]').first();
  await tour.scrollIntoViewIfNeeded();
  await tour.evaluate(img=>img.decode());
  const still=await tour.evaluate(img=>img.currentSrc.includes('map-tour-poster.png'));
  assert.equal(still,width===360);
  const panorama=await thumb.boundingBox(),motion=await tour.boundingBox();

  console.log("Tour dimensions",width,await tour.boundingBox(),await thumb.boundingBox());
  await tour.locator('xpath=ancestor::div[@align="center"][1]').screenshot({path:base+'-tour.png'});
  assert.ok(Math.abs(panorama.y-motion.y)<8 && Math.abs(panorama.height-motion.height)<8,'Map figures should share a row and height');
  if(width===1440&&mode==='light'){
    const frame=await tour.screenshot();
    await page.waitForTimeout(900);
    assert.ok(!frame.equals(await tour.screenshot()));
  }
  if(width===360)assert.ok(before.equals(after)&&source[0].includes('map-reply.png'));
  if(width<600)return;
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
  await Promise.all([target(browser,'candidate',1440,'dark'),target(browser,'candidate',360,'light')]);

 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
