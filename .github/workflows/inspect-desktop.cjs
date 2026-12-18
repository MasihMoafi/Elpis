const {fixture}=require('./parity-fixture.cts')
const {routes,PROJECTS}=require('./codebase-report-fixture.cts')
const {FACE_DATA_URL}=require('../bridge/matilda-face.cts')
const shot=async(name,el)=>console.log('STILL_'+name+' '+(await el.screenshot({type:'jpeg',quality:74})).toString('base64'))
async function inspect(){
 let listed=false;
 const run={id:'review-guide',name:'Review the guide',status:'succeeded',rootThreadId:'chat-b',mother:{assignedThreadId:'chat-c'},tasks:[
 {id:'draft',title:'Write the guide',status:'succeeded',kind:'implement',assignedThreadId:'chat-d'},
 {id:'check',title:'Check the guide',status:'succeeded',kind:'verify',assignedThreadId:'chat-e',dependsOn:['draft']}]}
 const f=await fixture({width:1280,height:800,browserArgs:['--auto-accept-this-tab-capture','--enable-usermedia-screen-capturing','--allow-http-screen-capture'],routes:{
 ...routes(PROJECTS,'/work/demo'),'/api/workflows/history':()=>({data:listed?[run]:[]}),'/api/workflows':()=>({data:[run]}),
 '/api/codebase/ledger':()=>({name:'demo',tasks:[{id:'one',title:'Review the guide',status:'Open',priority:0,area:'Documentation',note:'',needs:[]}]})
 }})
 const {page:p}=f
 const button=(name,root=p)=>root.getByRole('button',{name,exact:true})
 const tab=name=>p.getByRole('radio',{name,exact:true})
 try{
  await f.open('chat-a')
  await button('Observability').click()
  console.log('TABS',await p.getByRole('radio').allInnerTexts())
  await tab('Codebase').click()
  const frame=p.frameLocator('iframe[title="Codebase"]')
  await frame.getByRole('main',{name:'Code',exact:true}).waitFor()
  await frame.getByText('620',{exact:true}).first().waitFor()
  console.log('REPORT',await frame.getByRole('navigation').innerText())
  await shot('code',p.locator('.observability'))
  await button('Back to chat').click()
  listed=true
  await button('Workflows').click()
  const canvas=p.getByRole('region',{name:'Workflows',exact:true})
  await button('Board tools',canvas).click()
  await button('History',canvas).click()
  await button('Open workflow').click()
  await p.getByText('Saved workflow',{exact:true}).waitFor()
  await p.waitForTimeout(600)
  await shot('workflow',p)
  console.log('BOARD',await canvas.getByRole('button').evaluateAll(bs=>bs.map(b=>b.ariaLabel||b.innerText).slice(0,22)))
 }catch(e){await shot('failed',p);throw e}finally{await f.close()}
}
async function pin(){
 const f=await fixture({width:1100,height:830,routes:{
 '/api/love-spot/companion':()=>({pinned:true,face:FACE_DATA_URL,threadId:'chat-a',favorite:null,music:null,reason:''}),
 '/api/love-spot/talk':()=>({entries:[{turnId:'one',item:{type:'userMessage',id:'question',content:[{type:'text',text:'How did the review go?'}]}}],busy:true})
 }})
 try{await f.open('chat-a');const p=f.page
 await p.getByRole('region',{name:'Pinned Matilda'}).getByRole('button',{name:'Chat with Matilda',exact:true}).click()
 await p.locator('.matilda-mini-status').waitFor()
 await p.waitForTimeout(420)
 await shot('pin',p.locator('.matilda-mini-popup'))
 console.log('GAP',await p.evaluate(()=>{const status=document.querySelector('.matilda-mini-status');return (status.querySelector('svg')||status).getBoundingClientRect().top-document.querySelector('.matilda-mini-messages [data-slot="bubble-content"]').getBoundingClientRect().bottom}))
 }finally{await f.close()}
}
pin().then(inspect).catch(e=>{console.error(e);process.exitCode=1})
