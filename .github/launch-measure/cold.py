"""Measure transient duplicate windows during ordinary and overlapping cold starts on CI."""
import collections,json,os,signal,subprocess,tempfile,time
from pathlib import Path
assert os.environ.get('GITHUB_ACTIONS')=='true'
w=Path(__file__).parent;tmp=Path(os.environ['RUNNER_TEMP']);app=tmp/'desktop';out=tmp/'launch-readings';out.mkdir(exist_ok=True)
for idx,(name,delay) in enumerate([('ordinary',None),('simultaneous',0),('during-startup',0.35)]):
 root=Path(subprocess.check_output(['mktemp','-d','/tmp/e2e-XXXXXXXX'],text=True).strip())
 for sub in ('run','elpis','profile'): (root/sub).mkdir(mode=0o700)
 port=9655+idx
 env=dict(PATH=os.environ['PATH'],HOME=str(root),LANG='C.UTF-8',XDG_RUNTIME_DIR=str(root/'run'),ELPIS_HOME=str(root/'elpis'),ELPIS_CONFIG_DIR=str(root/'elpis'),CODEX_HOME=str(root/'elpis'),CODEX_AUTH_HOME=str(root/'elpis'),ELPIS_ENGINE_BIN=str(tmp/'engine/package/bin/codex'),ELPIS_DESKTOP_PROFILE=str(root/'profile'))
 xf=subprocess.Popen(['Xvfb','-displayfd','1','-screen','0','1600x1000x24','-nolisten','tcp'],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,env=env)
 env['DISPLAY']=':'+xf.stdout.readline().strip()
 def start():
  return subprocess.Popen([app/'launch','--no-sandbox','--ozone-platform=x11','--password-store=basic','--remote-debugging-port='+str(port)],cwd=root,env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
 procs=[];windowlog=[];ids=set();times=[];peaks=0
 try:
  begin=time.monotonic();procs.append(start());target=begin;last=begin
  if delay==0:procs.append(start())
  for n in range(221):
   time.sleep(max(0,target-time.monotonic()));now=time.monotonic()
   if delay is not None and len(procs)==1 and now-begin>=delay:procs.append(start())
   x=subprocess.run(['xdotool','search','--onlyvisible','--class','[Ee]lpis'],env=env,capture_output=True,text=True,timeout=2)
   windows=set(x.stdout.splitlines());ids.update(windows);peaks=max(peaks,len(windows));times.append(now-last);last=now
   if not windowlog or windowlog[-1]['windows']!=sorted(windows):windowlog.append({'seconds':round(now-begin,3),'windows':sorted(windows)})
   target+=0.1
  state=subprocess.run(['node',w/'window.mts',str(port)],env=os.environ,capture_output=True,text=True,timeout=8,check=True)
  states=json.loads(state.stdout)['states'];exits=[p.poll() for p in procs]
  measured=dict(case=name,second_launch_delay_s=delay,samples=len(times),max_sampling_interval_s=round(max(times),3),max_mapped_windows=peaks,distinct_windows_seen=len(ids),window_changes=windowlog,launch_exit=exits,connected=any(s['connected'] for s in states))
  (out/(name+'.json')).write_text(json.dumps(measured,indent=2));print(json.dumps(measured),flush=True)
  assert measured['connected'] and peaks==1 and len(ids)==1 and len(windowlog[-1]['windows'])==1 and exits.count(None)==1, 'Duplicate or missing visible window'
  if delay is not None:assert exits.count(0)==1, 'Second launch did not hand off normally'
 finally:
  subprocess.run([w/'isolated-package.sh','stop',root],check=False)
  for p in procs:
   if p.poll() is None:p.kill();p.wait()
  if xf.poll() is None:xf.terminate();xf.wait(timeout=5)
