const { chromium }=require('playwright-core');
const assert=require('node:assert/strict');
async function check(){
 const browser=await chromium.launch({executablePath:'/usr/bin/google-chrome'});
 try{
  for(const [width,height] of [[1280,860],[390,844]]){
   const page=await browser.newPage({viewport:{width,height},reducedMotion:'reduce'});
   await page.route('**/*',route=>route.request().url().startsWith('http://127.0.0.1:8110/')?route.continue():route.abort());
   await page.goto('http://127.0.0.1:8110/#map-tour');
   const demo=page.locator('#demo');
   await demo.scrollIntoViewIfNeeded();
   await page.screenshot({path:'preview/demo-'+width+'.png'});
   const tour=page.locator('#tour-video video');
   await tour.waitFor({timeout:5000});
   const buttons=await page.locator('.release-choices a').evaluateAll(all=>all.map(el=>el.getBoundingClientRect().height));
   console.log('Recording button heights',width,buttons);
   assert.equal(new Set(buttons).size,1);
   const requests=[];
   page.on('request',req=>{if(['fetch','xhr'].includes(req.resourceType()))requests.push(req.resourceType())});
   for(const [id,title] of [['plan-video','Edit a plan'],['map-video','Find a chat'],['tour-video','Map tour']]){
     await demo.getByRole('link',{name:new RegExp(title)}).click({timeout:5000});
     const video=page.locator('#'+id+' video');
     await video.waitFor({timeout:5000});
     assert.equal(await demo.locator('video:visible').count(),1);
     assert.equal(requests.length,0);
     await video.evaluate(el=>el.play());
     await page.waitForFunction(()=>[...document.querySelectorAll('#demo video')].filter(el=>!el.paused&&el.currentTime>.18).length===1,null,{timeout:5500});
     assert.equal(await video.evaluate(el=>!el.paused && el.videoWidth>0),true);
     console.log(width,title,await video.evaluate(el=>[el.videoWidth,el.videoHeight,el.duration]));
   }
   await page.waitForFunction(()=>document.querySelector('#tour-video video').currentTime>=5.6,null,{timeout:10000});
   const paused=await tour.evaluate(el=>{el.pause();return el.currentTime});
   console.log('Paused',width,paused);
   await page.waitForFunction(()=>!document.querySelector('#tour-video video').seeking);
   const theme=page.locator('[data-brand-theme]').first();
   await page.mouse.move(15,100);
   const mode=()=>tour.evaluate(el=>getComputedStyle(el).filter);
   await page.waitForTimeout(500);
   assert.match(await mode(),/invert/);
   await demo.scrollIntoViewIfNeeded();
   await page.screenshot({path:'preview/playing-'+width+'.png'});
   await theme.click({timeout:4000});
   await demo.scrollIntoViewIfNeeded();
   await page.waitForTimeout(400);
   assert.equal(await mode(),'none');
   await page.screenshot({path:'preview/light-'+width+'.png'});
   await theme.press('Enter');
   await page.waitForTimeout(400);
   assert.match(await mode(),/invert/);
   assert.equal(await tour.evaluate(el=>el.currentTime),paused);
   console.log('Switching network requests',width,requests);
   assert.ok(await demo.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
   await page.close();
  }
  const guide=await browser.newPage({viewport:{width:1460,height:950},reducedMotion:'reduce'});
  await guide.goto('https://github.com/MasihMoafi/Elpis/blob/3f248baf05af02191e4b7abed6101d3ff71a9253/readme.md#map',{waitUntil:'domcontentloaded'});
  const article=guide.locator('article').filter({hasText:'Click the line between two agents'}).first();
  await article.waitFor({timeout:15000});
  const table=article.locator('table').filter({hasText:'Watch the Map'});
  await table.scrollIntoViewIfNeeded();
  await table.evaluate(async el=>{
    await Promise.all([...el.querySelectorAll('img')].filter(e=>e.getBoundingClientRect().width>0).map(e=>e.decode()));
  });
  assert.equal(await table.evaluate(el=>[...el.querySelectorAll('img')].filter(e=>e.getBoundingClientRect().width>0&&e.naturalWidth).length),2);
  assert.equal(await article.getByRole('heading',{name:'Map at scale'}).count(),0);
  await table.screenshot({path:'preview/readme.png'});
  const previous=article.getByText('Earlier walkthroughs, screenshots and longer videos',{exact:true});
  await previous.click();
  await article.getByRole('heading',{name:'Trace the release checklist'}).waitFor();
  await previous.click();
  await article.getByRole('heading',{name:'Trace the release checklist'}).waitFor({state:'hidden'});
  console.log('README images and older demos verified');
 }finally{await browser.close()}
}
check().catch(err=>{console.error(err);process.exitCode=1});
