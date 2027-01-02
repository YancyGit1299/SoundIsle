using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Text;
using System.Web.Script.Serialization;

// rc.18: local chat history cache. Text, image references and message metadata
// are stored only on this client under %LOCALAPPDATA%\SoundIsle\chat. The
// server remains stateless and keeps no chat history. One JSONL file per
// server/room key, capped at MaxStored entries.
class ChatHistoryEntry {
 public string Who="", Text="", Image="";
 public bool Own;
 public long WhenUtcMs;
}

class ChatHistoryStats {
 public int Entries; public int Files; public long Bytes;
}

static class ChatHistoryStore {
 public const int MaxStored=300;
 static readonly UTF8Encoding Utf8=new UTF8Encoding(false);
 static readonly JavaScriptSerializer Json=new JavaScriptSerializer();

 public static string CacheDir {
  get {
   string env=Environment.GetEnvironmentVariable("SOUNDISLE_CHAT_CACHE_DIR");
   if(string.IsNullOrEmpty(env)) env=Environment.GetEnvironmentVariable("SOUNDSILE_CHAT_CACHE_DIR");
   if(string.IsNullOrEmpty(env)) env=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"SoundIsle","chat");
   return env;
  }
 }

 public static string KeyFor(string serverId){
  string s=(serverId??"").Trim();
  if(s.Length==0||s.Equals("preview",StringComparison.OrdinalIgnoreCase))s="default";
  var sb=new StringBuilder();
  foreach(char c in s){
   if((c>='a'&&c<='z')||(c>='A'&&c<='Z')||(c>='0'&&c<='9')||c=='_'||c=='-')sb.Append(c);else sb.Append('_');
  }
  string r=sb.ToString();
  if(r.Length>80)r=r.Substring(0,80);
  return r.Length==0?"default":r;
 }

 public static string FileFor(string key){return Path.Combine(CacheDir,KeyFor(key)+".jsonl");}

 public static List<ChatHistoryEntry> Load(string key,int maxEntries){
  var list=new List<ChatHistoryEntry>();
  string path=FileFor(key);
  try{
   if(!File.Exists(path))return list;
   string[] lines=File.ReadAllLines(path,Utf8);
   int start=maxEntries>0?Math.Max(0,lines.Length-maxEntries):0;
   for(int i=start;i<lines.Length;i++){
    string ln=lines[i];if(ln==null||ln.Trim().Length==0)continue;
    try{
     var d=Json.Deserialize<Dictionary<string,object>>(ln);
     if(d==null)continue;
     var e=new ChatHistoryEntry();
     e.Who=d.ContainsKey("who")&&d["who"]!=null?Convert.ToString(d["who"],CultureInfo.InvariantCulture):"";
     e.Own=d.ContainsKey("own")&&d["own"]!=null&&Convert.ToBoolean(d["own"],CultureInfo.InvariantCulture);
     e.Text=d.ContainsKey("text")&&d["text"]!=null?Convert.ToString(d["text"],CultureInfo.InvariantCulture):"";
     e.Image=d.ContainsKey("image")&&d["image"]!=null?Convert.ToString(d["image"],CultureInfo.InvariantCulture):"";
     e.WhenUtcMs=0;if(d.ContainsKey("t")&&d["t"]!=null)try{e.WhenUtcMs=Convert.ToInt64(d["t"],CultureInfo.InvariantCulture);}catch{}
     if(e.Who.Length>80)e.Who=e.Who.Substring(0,80);
     if(e.Text.Length>600)e.Text=e.Text.Substring(0,600);
     if(e.Image.Length>1000)e.Image=e.Image.Substring(0,1000);
     list.Add(e);
    }catch{}
   }
  }catch{}
  return list;
 }

 public static void Append(string key,ChatHistoryEntry e){
  if(e==null)return;
  try{
   Directory.CreateDirectory(CacheDir);
   string path=FileFor(key);
   var lines=new List<string>();
   if(File.Exists(path))lines.AddRange(File.ReadAllLines(path,Utf8));
   var d=new Dictionary<string,object>();
   d["who"]=e.Who??"";
   d["own"]=e.Own;
   d["text"]=e.Text??"";
   d["image"]=e.Image??"";
   d["t"]=e.WhenUtcMs;
   lines.Add(Json.Serialize(d));
   int start=Math.Max(0,lines.Count-MaxStored);
   string tmp=path+".tmp-"+Guid.NewGuid().ToString("N").Substring(0,8);
   using(var w=new StreamWriter(tmp,false,Utf8)){for(int i=start;i<lines.Count;i++)w.WriteLine(lines[i]);}
   try{if(File.Exists(path))File.Replace(tmp,path,null);else File.Move(tmp,path);}
   catch{try{File.Copy(tmp,path,true);File.Delete(tmp);}catch{}}
  }catch{}
 }

 public static void ClearAll(){
  try{
   string dir=CacheDir;if(!Directory.Exists(dir))return;
   foreach(string f in Directory.GetFiles(dir)){
    string name=Path.GetFileName(f);
    if(name.EndsWith(".jsonl",StringComparison.OrdinalIgnoreCase)||name.IndexOf(".jsonl.tmp-",StringComparison.OrdinalIgnoreCase)>=0){
     try{File.Delete(f);}catch{}
    }
   }
  }catch{}
 }

 public static ChatHistoryStats GetStats(){
  var st=new ChatHistoryStats();
  try{
   string dir=CacheDir;if(!Directory.Exists(dir))return st;
   foreach(string f in Directory.GetFiles(dir,"*.jsonl")){
    st.Files++;
    try{
     st.Bytes+=new FileInfo(f).Length;
     foreach(string ln in File.ReadAllLines(f,Utf8))if(ln!=null&&ln.Trim().Length>0)st.Entries++;
    }catch{}
   }
  }catch{}
  return st;
 }

 public static long NowMs(){return (long)(DateTime.UtcNow-new DateTime(1970,1,1,0,0,0,DateTimeKind.Utc)).TotalMilliseconds;}
 public static DateTime FromMs(long ms){try{return new DateTime(1970,1,1,0,0,0,DateTimeKind.Utc).AddMilliseconds(ms).ToLocalTime();}catch{return DateTime.Now;}}
}
