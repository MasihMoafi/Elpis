"""Remote-only packaged startup measurements; no provider credentials or submissions."""
import collections,json,os,statistics,subprocess,tempfile,time
from pathlib import Path
import psutil
assert os.environ.get('GITHUB_ACTIONS')=='true'
w=Path(__file__).parent
tmp=Path(os.environ['RUNNER_TEMP'])
results=tmp/'launch-readings';results.mkdir()
app=tmp/'desktop'; engine=tmp/'engine/package/bin/codex'; helper=w/'isolated-package.sh'
def visible(port,main):
 if not main:return None
 try:
  r=subprocess.run(['node',w/'window.mts',str(port)],timeout=8,capture_output=True,text=True)
  if r.returncode:print('Window probe:',r.stderr[-800:],flush=True);return None
  out=json.loads(r.stdout)
  x=subprocess.run(['xdotool','search','--onlyvisible','--class','[Ee]lpis'],env=main.environ(),capture_output=True,timeout=3,text=True)
  out['windows']=len(x.stdout.splitlines());return out
 except (psutil.Error,OSError,ValueError,subprocess.SubprocessError) as e:print('Observation:',str(e),flush=True);return None
def sample(root):
 current={};main=None;owned=set();seen={}
 for p in psutil.process_iter(['pid','ppid','name','cmdline']):
  try:
   seen[p.pid]=p
   if p.environ().get('HOME')==str(root):owned.add(p.pid)
  except (psutil.Error,OSError):pass
 previous=0
 while previous!=len(owned):
  previous=len(owned);owned.update(pid for pid,p in seen.items() if p.info['ppid'] in owned)
 import re
 for pid in owned:
  p=seen[pid]
  try:
   name=p.info['name'] or '';args=' '.join(p.info['cmdline'] or []);kind=re.search(r'(?:^|\s)--type=(\S+)',args)
   if 'electron' in name.lower() or str(app/'runtime/electron/electron') in args:
    role=kind[1] if kind else 'electron-main'
    if role=='electron-main' and str(app/'app') in args:main=p
   elif name in ('node','codex'):role='node bridge/helpers' if name=='node' else 'engine'
   elif name=='Xvfb':continue
   else:role='other'
   ticks=p.cpu_times();current[(p.pid,p.create_time(),role)]=ticks.user+ticks.system
  except (psutil.Error,OSError):pass
 return current,main
for i,case in enumerate(('blank','restored-index')):
 root=Path(subprocess.check_output(['mktemp','-d','/tmp/e2e-XXXXXXXX'],text=True).strip())
 seed=tmp/('seed-'+case);seed.mkdir();profile=root/'.config/profile';profile.mkdir(parents=True)
 if i:
  subprocess.run(['node','-e',"const ids=require('./tests/seed-chats.cts').seedChats(process.argv[1],Array.from({length:240},(_,i)=>({key:String(i),name:'Example '+i,text:'Synthetic example '+i,minutesAgo:i+1})));require('node:fs').writeFileSync(process.argv[2],JSON.stringify({'elpis-theme':'light','elpis-last-chat':ids['0']}))",str(seed),str(profile/'workspace.json')],check=True)
 port=9556+i
 env=dict(os.environ,ELPIS_E2E_HOME=str(root),ELPIS_ENGINE_BIN=str(engine),ELPIS_DESKTOP_PROFILE=str(profile))
 begin=time.monotonic();last=begin;last_cpu={};rows=[];views={};second=None;sent=False
 first=subprocess.Popen([helper,'start',app,str(port),seed],env=env,stdout=subprocess.DEVNULL)
 try:
  for index in range(91):
   time.sleep(max(0,begin+index-time.monotonic()))
   now=time.monotonic();values,main=sample(root);by=collections.Counter()
   for ident,usage in values.items():by[ident[2]]+=max(0,usage-last_cpu.get(ident,0))
   rows.append({'second':index,'cpu_seconds':dict(by),'span':round(now-last,3)});last=now;last_cpu=values
   if index in (5,15,34,41,60,90):views[str(index)]=visible(port,main)
   if index==35 and not i:
    assert main is not None, 'No main process to receive second launch'
    second=subprocess.Popen([app/'launch','--no-sandbox','--ozone-platform=x11','--password-store=basic','--remote-debugging-port='+str(port)],env=main.environ(),stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    sent=True
  assert first.wait(timeout=2)==0
  final=views['90']
  summaries={}
  for lo,hi in [(1,15),(16,34),(42,60),(61,90)]:
   bucket=rows[lo:hi+1];seconds=sum(x['span'] for x in bucket)
   roles=collections.Counter()
   for row in bucket:roles.update(row['cpu_seconds'])
   summaries[f'{lo}-{hi}']={k:round(100*v/seconds,1) for k,v in sorted(roles.items())}
  data={'case':case,'seeded_chats':240 if i else 0,'window_samples':views,'second_launch_exit':second.poll() if second else None,'average_cpu_percent_by_role':summaries,'samples':rows}
  (results/(case+'.json')).write_text(json.dumps(data))
  print(case,json.dumps({k:v for k,v in data.items() if k!='samples'}),flush=True)
  assert final and final['windows']==1 and any(s['connected'] for s in final['states']), 'Did not reach one connected window'
  if i:assert any(s['rows']>0 for s in final['states']), 'Seeded index not rendered'
  if sent: assert second.poll()==0 and views['34']['windows']==views['41']['windows']==1
 finally:
  subprocess.run([helper,'stop',root],check=False)
  if first.poll() is None:first.kill();first.wait()
  if second and second.poll() is None:second.kill();second.wait()
