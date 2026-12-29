import json,subprocess as sp,sys,time,os,tempfile,threading,pathlib
exe=pathlib.Path(__file__).resolve().parent/'runtime'/'SoundCore.exe'
clients=[]
class Client:
 def __init__(self,name):
  self.p=sp.Popen([exe,'--simulate'],creationflags=sp.CREATE_NO_WINDOW,env=dict(os.environ,LOCALAPPDATA=os.path.join(temp,str(len(clients)))),stdin=sp.PIPE,stdout=sp.PIPE,text=True,encoding='utf8')
  clients.append(self)
  self.name=name; self.events=[]
  threading.Thread(target=self.read,daemon=True).start()
  self.send('add',file=str(pathlib.Path(sys.argv[1]).resolve()),name='qa')
  self.profile=self.wait('servers')['current']
 def read(self):
  for line in self.p.stdout:
   d=json.loads(line)
   if d['t'] not in ['devices','level','servers','usage','state','peer','joined','controls','hello']:
    print(self.name,d['t'],*[d.get(k,'') for k in ['status','codec','fps','msg','count','name']],flush=True)
   self.events.append(d)
 def wait(self,t,**kw):
  for _ in range(220):
   for i,x in enumerate(self.events):
    if x['t']==t and all(x.get(k)==v for k,v in kw.items()):
     return self.events.pop(i)
   time.sleep(.05)
  raise RuntimeError(self.name+' expected '+t)
 def send(self,t,**kw):
  self.p.stdin.write(json.dumps(dict(t=t,**kw))+'\n');self.p.stdin.flush()
 def join(self,codec):
  self.send('join',name=self.name,id=self.profile,ch=4,quality='720',encoder=codec)
  self.id=self.wait('hello')['id']
  members=self.wait('joined')['members']
  if not group and any(m['ch']==4 and m['name']!='QA_A' for m in members): raise RuntimeError('occupied')
  self.wait('connection',status='connected')
group=os.environ.get('SOUNDISLE_GROUP')=='1'
if group:
 if json.loads(pathlib.Path(sys.argv[1]).read_text('utf8'))['Host']!='127.0.0.1:17839':raise RuntimeError('loopback only')
 with tempfile.TemporaryDirectory() as temp:
  try:
   for i in range(20):Client('QA_'+str(i)).join('auto')
   for c in clients[:3]:c.send('mic')
   for c in clients:
    for i in range(2 if c in clients[:3] else 3):c.wait('gotAudio')
   print('20 online, 3 talkers, 57 voice decoders verified',flush=True)
   for c in clients[:2]:c.send('share',quality='1080')
   time.sleep(1)
   for i,c in enumerate(clients[2:7]):c.send('watch',id=clients[i%2].id)
   for c in clients[:2]:c.wait('encoder')
   for c in clients[2:7]:c.wait('received')
   time.sleep(5)
   for c in clients[2:7]:
    frames=[int(e['count']) for e in c.events if e['t']=='decoded']
    rates=[e['fps'] for e in c.events if e['t']=='received']
    print('viewer check',c.name,max(frames,default=0),rates,flush=True)
    assert max(frames,default=0)>130
   assert not any(any(e['t']=='offline' for e in c.events) for c in clients)
  finally:
   for c in clients:
    if c.p.poll()==None:c.p.stdin.close()
   for c in clients:
    try:c.p.wait(4)
    except sp.TimeoutExpired:c.p.kill()
 sys.exit(0)
with tempfile.TemporaryDirectory() as temp:
 try:
  for codec in (sys.argv[2:] or ['auto','vp8']):
   a,b=Client('QA_A'),Client('QA_B')
   a.join(codec);b.join(codec)
   a.send('mic');b.wait('gotAudio');a.send('mic')
   a.send('share',quality='1080')
   time.sleep(1.5); assert not any(e['t']=='encoder' for e in a.events)
   for i in range(2):
    b.events.clear();a.events.clear()
    b.send('watch',id=a.id)
    a.wait('encoder');b.wait('received')
    for k in range(20):
     if int(b.wait('decoded')['count'])>205:break
    else:raise RuntimeError('decode stalled')
    b.send('watch',id='')
    time.sleep(2)
   if 'SOUNDISLE_QA' in os.environ:a.send('move',ch=3);a.wait('transport',ch=3)
   for c in [a,b]:c.p.stdin.close();c.p.wait(5)
 finally:
  for c in clients:
   if c.p.poll() is None:
    c.p.stdin.close()
    try:c.p.wait(4)
    except sp.TimeoutExpired:c.p.kill()