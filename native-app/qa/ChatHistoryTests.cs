using System;
using System.Collections.Generic;
using System.IO;
using System.Text;

class ChatHistoryTests {
 static int passed=0, failed=0; static List<string> failures=new List<string>();
 static void Check(string name, bool ok, string detail=""){
  if(ok){passed++;Console.WriteLine("PASS "+name);}else{failed++;failures.Add(name+" :: "+detail);Console.WriteLine("FAIL "+name+" :: "+detail);}
 }
 static int Main(string[] args){
  string dir=Path.Combine(Path.GetTempPath(),"soundisle-chat-tests-"+Guid.NewGuid().ToString("N").Substring(0,8));
  Environment.SetEnvironmentVariable("SOUNDISLE_CHAT_CACHE_DIR",dir);
  try{
   Check("cache dir honors SOUNDISLE_CHAT_CACHE_DIR", ChatHistoryStore.CacheDir==dir, ChatHistoryStore.CacheDir);
   Check("key: normal id kept", ChatHistoryStore.KeyFor("8.134.33.90:17839") == "8_134_33_90_17839", ChatHistoryStore.KeyFor("8.134.33.90:17839"));
   Check("key: empty -> default", ChatHistoryStore.KeyFor("")=="default");
   Check("key: preview -> default", ChatHistoryStore.KeyFor("preview")=="default");
   Check("key: traversal chars replaced", ChatHistoryStore.KeyFor("../a\\b c")=="___a_b_c", ChatHistoryStore.KeyFor("../a\\b c"));
   Check("key: bounded to 80", ChatHistoryStore.KeyFor(new string('a',200)).Length==80);
   Check("missing dir load returns empty", ChatHistoryStore.Load("s1",100).Count==0);
   ChatHistoryStats st0=ChatHistoryStore.GetStats();
   Check("missing dir stats zero", st0.Entries==0 && st0.Files==0 && st0.Bytes==0);
   ChatHistoryStore.ClearAll(); Check("clear on missing dir no throw", true);

   string key="server-A";
   long t0=ChatHistoryStore.NowMs();
   ChatHistoryStore.Append(key,new ChatHistoryEntry{Who="玩家",Own=true,Text="你好，世界 🙂",Image="",WhenUtcMs=t0});
   ChatHistoryStore.Append(key,new ChatHistoryEntry{Who="风铃",Own=false,Text="收到！",Image="",WhenUtcMs=t0+1000});
   ChatHistoryStore.Append(key,new ChatHistoryEntry{Who="风铃",Own=false,Text="",Image=Path.Combine(dir,"img-x.jpg"),WhenUtcMs=t0+2000});
   var got=ChatHistoryStore.Load(key,100);
   Check("roundtrip count", got.Count==3, got.Count.ToString());
   Check("roundtrip order/fields", got.Count==3 && got[0].Who=="玩家" && got[0].Own && got[0].Text=="你好，世界 🙂" && !got[1].Own && got[1].Who=="风铃" && got[2].Image.EndsWith("img-x.jpg") && got[2].Text=="");
   Check("timestamps preserved", got.Count==3 && Math.Abs(got[0].WhenUtcMs-t0)<2 && got[1].WhenUtcMs==t0+1000 && got[2].WhenUtcMs==t0+2000);
   Check("other key isolated", ChatHistoryStore.Load("server-B",100).Count==0);
   Check("stats count/bytes", ChatHistoryStore.GetStats().Entries==3 && ChatHistoryStore.GetStats().Files==1 && ChatHistoryStore.GetStats().Bytes>0);
   var last2=ChatHistoryStore.Load(key,2); Check("load last N", last2.Count==2 && last2[0].Who=="风铃" && last2[1].Image.EndsWith("img-x.jpg"));

   // cap at MaxStored=300
   string capKey="cap";
   for(int i=0;i<320;i++)ChatHistoryStore.Append(capKey,new ChatHistoryEntry{Who="u",Own=false,Text="m"+i,WhenUtcMs=t0+i});
   var capped=ChatHistoryStore.Load(capKey,1000);
   Check("cap stores last 300", capped.Count==300, capped.Count.ToString());
   Check("cap keeps newest entries", capped.Count==300 && capped[0].Text=="m20" && capped[299].Text=="m319", capped.Count>0?capped[0].Text:"none");

   // corrupt lines tolerated
   string badKey="bad"; string badFile=ChatHistoryStore.FileFor(badKey);
   ChatHistoryStore.Append(badKey,new ChatHistoryEntry{Who="a",Text="ok1",WhenUtcMs=t0});
   File.AppendAllText(badFile,"not json\r\n\r\n{\"who\":\"b\",\"text\":\"ok2\",\"own\":false,\"image\":\"\",\"t\":123}\r\n",new UTF8Encoding(false));
   var badGot=ChatHistoryStore.Load(badKey,100);
   Check("corrupt lines skipped", badGot.Count==2 && badGot[0].Text=="ok1" && badGot[1].Text=="ok2", "count="+badGot.Count);

   // clear removes only store files, preserves foreign files
   string foreign=Path.Combine(dir,"keep-me.txt"); File.WriteAllText(foreign,"keep");
   string tmpLeft=ChatHistoryStore.FileFor("left")+".tmp-deadbeef"; File.WriteAllText(tmpLeft,"x");
   ChatHistoryStore.ClearAll();
   Check("clear removes jsonl", !File.Exists(ChatHistoryStore.FileFor(key)));
   Check("clear removes our tmp", !File.Exists(tmpLeft));
   Check("clear preserves foreign file", File.Exists(foreign) && File.ReadAllText(foreign)=="keep");
   Check("stats zero after clear", ChatHistoryStore.GetStats().Entries==0 && ChatHistoryStore.GetStats().Files==0);

   // FromMs round trip
   DateTime now=DateTime.Now; long ms=ChatHistoryStore.NowMs(); DateTime back=ChatHistoryStore.FromMs(ms);
   Check("FromMs sane", Math.Abs((back-now).TotalSeconds)<5, back.ToString("o"));
  }catch(Exception ex){failed++;failures.Add("exception :: "+ex);Console.WriteLine("FAIL exception :: "+ex);}
  finally{try{if(Directory.Exists(dir))Directory.Delete(dir,true);}catch{}}
  Console.WriteLine("{\"passed\":"+passed+",\"failed\":"+failed+"}");
  return failed==0?0:1;
 }
}
