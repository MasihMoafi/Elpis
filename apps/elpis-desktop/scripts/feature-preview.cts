const { chromium }=require('playwright-core');
const assert=require('node:assert/strict');
async function check(){
 const browser=await chromium.launch({executablePath:'/usr/bin/google-chrome'});
 try{
  for(const width of [1440,390]){
   const page=await browser.newPage({viewport:{width,height:1120},reducedMotion:'reduce'});
   await page.goto('https://github.com/MasihMoafi/Elpis/blob/90e79c8d29d5e02c8600fdcada052a0266ecbf5c/readme.md#sibling-messages',{waitUntil:'load'});
   const article=page.locator('article').filter({hasText:'Two agents exchanged 12 messages'}).first();
   await article.waitFor({timeout:15000});
   const photo=article.getByRole('img',{name:/Nietzsche sent five messages/}).first();
   const heading=article.getByRole('heading',{name:'Sibling messages',exact:true});
   const secondary=article.getByRole('link',{name:/See how Erdos and Lagrange/});
   await heading.waitFor();
   await photo.waitFor({state:'visible'});
   await photo.evaluate(el=>el.scrollIntoView({block:'center'}));
   const info=await photo.evaluate(async el=>{await el.decode();return [el.naturalWidth,el.naturalHeight,el.getBoundingClientRect().width];});
   console.log(width,info);assert.ok(info[0]>1300&&info[2]>210&&info[2]<width);
   await page.evaluate(()=>document.fonts.ready);
   const area=await heading.boundingBox(),end=await secondary.boundingBox();
   const [x,y]=await page.evaluate(()=>[scrollX,scrollY]);
   await page.screenshot({path:'preview/readme-'+width+'.png',clip:{x:area.x+x,y:area.y+y,width:area.width,height:end.y+end.height-area.y+14}});
   assert.equal(await article.getByRole('link',{name:/Watch the Map/}).count(),1);
   console.log(width,info,'Map link preserved');
   if(width===1440){
     await secondary.click();
     await page.waitForURL(/sibling-contrast\.png/);
     console.log('Contrast picture opened',await page.url());
   }
   await page.close();
  }
 }finally{await browser.close()}
}
check().catch(error=>{console.error(error);process.exitCode=1});
