using System;
using System.IO;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Text;
using System.Linq;
using System.Collections.Generic;
using System.Threading;
using System.Windows.Forms;
using System.Web.Script.Serialization;
using System.Runtime.InteropServices;
using Obj=System.Collections.Generic.Dictionary<string,object>;

class Choice:ComboBox{
 protected override void WndProc(ref Message m){
  base.WndProc(ref m);
  if((m.Msg==15||((m.Msg==792||m.Msg==791)&&m.WParam!=IntPtr.Zero))&&IsHandleCreated&&!IsDisposed){
   using(Graphics g=m.Msg==15?CreateGraphics():Graphics.FromHdc(m.WParam)){
    var rect=ClientRectangle;var c=Color.FromArgb(43,52,69);
    using(var brush=new SolidBrush(c))g.FillRectangle(brush,rect);
    rect.Inflate(-7,0);rect.Width-=20;
    TextRenderer.DrawText(g,Text,Font,rect,Enabled?Color.White:Color.Silver,TextFormatFlags.NoPrefix|TextFormatFlags.VerticalCenter|TextFormatFlags.EndEllipsis);
    int x=Width-15,y=Height/2;
    using(var pen=new Pen(Color.Silver,1.5f))g.DrawLines(pen,new Point[]{new Point(x-4,y-2),new Point(x,y+2),new Point(x+4,y-2)});
    if(Focused)g.DrawRectangle(Pens.Aquamarine,0,0,Width-1,Height-1);
   }
  }
 }
}
class ActionButton:Button{
 protected override void OnPaint(PaintEventArgs e){
 if(Enabled){base.OnPaint(e);return;}
 e.Graphics.Clear(Color.FromArgb(37,44,60));
 TextRenderer.DrawText(e.Graphics,Text,Font,ClientRectangle,Color.FromArgb(137,154,181),TextFormatFlags.HorizontalCenter|TextFormatFlags.VerticalCenter);
 }
}
class Island : Form {
 static Color ink=Color.FromArgb(17,21,30), pane=Color.FromArgb(26,32,44), chip=Color.FromArgb(43,52,69), text=Color.FromArgb(235,241,248), sub=Color.FromArgb(162,178,201), mint=Color.FromArgb(108,234,191), purple=Color.FromArgb(192,178,255), rose=Color.FromArgb(255,143,151);
 JavaScriptSerializer json=new JavaScriptSerializer();
 Process core;StreamWriter writer;bool closing,online,busy,hosting,sharing,hearing,live,testing;
 string own="",watched="",current="",nickname="",snapshot="";
 string encName="",encSource="";
 bool encFallback,shareSound,soundSupported;
 int shareViewers=-1,capFps=-1,encFps=-1,sentFps=-1,recvFps=-1;
 Dictionary<string,Obj> peers=new Dictionary<string,Obj>();
 Dictionary<string,int> peerVolume=new Dictionary<string,int>();
 Dictionary<string,int> soundVolume=new Dictionary<string,int>();
 Dictionary<string,bool> soundMuted=new Dictionary<string,bool>();
 List<Obj> servers=new List<Obj>();
 string[] rooms={"第一小队","第二小队","第三小队","第四小队","第五小队"};
 Button[] squad=new Button[5];int ch;
 Button join,rename,mic,listen,share,watch,monitor,send,manage,import,update,leave,imageButton,peopleTab,chatTab;
 UpdateManifest pendingUpdate;bool updateBusy;
  ComboBox profiles,quality,encoder,input,output;
  object[] inputKeys=new object[0],outputKeys=new object[0];
  string pendingInKey="",pendingOutKey="";
  CheckBox ptt,agc;NumericUpDown gain,gate;
 Label emptyList,emptyChat,status,header,summary,hint,stat,rxstat,codec,tag,volume,stageTitle,stageSub,cacheInfo;
 TextBox name,line;FlowLayoutPanel chatList;ListBox roster;Panel main,settings,bar,side,peoplePage,chatPage;
 ProgressBar level;
 ImageAssembler imgAssembler=new ImageAssembler();
 bool chatShown,chatUnread,imgBusy;
 string[] modes={"720","1080","72090","90","30"},engines={"auto","amf","nvenc","qsv","x264","vp8"};
 static string S(Obj o,string k){return o!=null&&o.ContainsKey(k)?Convert.ToString(o[k]):"";}
 static bool B(Obj o,string k){return S(o,k)=="True";}
 static bool Has(Obj o,string k){return o!=null&&o.ContainsKey(k);}
 static int I(Obj o,string k){int a;int.TryParse(S(o,k),out a);return a;}
 static object[] A(Obj o,string k){return o.ContainsKey(k)?((System.Collections.IEnumerable)o[k]).Cast<object>().ToArray():new object[0];}
 static Font F(float size,bool bold=false){return new Font("Microsoft YaHei UI",size,bold?FontStyle.Bold:FontStyle.Regular,GraphicsUnit.Pixel);}
 T Place<T>(Control p,T c,int x,int y,int w,int h)where T:Control{c.SetBounds(x,y,w,h);p.Controls.Add(c);return c;}
 Panel Box(Control p,int x,int y,int w,int h,Color c){return Place(p,new Panel{BackColor=c},x,y,w,h);}
 Label L(Control p,string s,int x,int y,int w,int h,Color c,float size=14,bool bold=false){
  return Place(p,new Label{Text=s,Font=F(size,bold),ForeColor=c,TextAlign=ContentAlignment.MiddleLeft,AutoEllipsis=true,UseMnemonic=false},x,y,w,h);}
 Button Btn(Control p,string s,int x,int y,int w,int h,Action fn){
  var b=Place(p,new ActionButton{Text=s,BackColor=chip,ForeColor=text,FlatStyle=FlatStyle.Flat,Cursor=Cursors.Hand,UseMnemonic=false,Font=F(14,true)},x,y,w,h);
  b.FlatAppearance.BorderSize=0;b.Click+=delegate{fn();};return b;}
 void Accent(Button b,Color c){b.BackColor=c;b.ForeColor=c.GetBrightness()>.5?ink:text;}
 ComboBox Pick(Control p,int x,int y,int w,params string[] choices){
  var b=Place(p,new Choice{DropDownStyle=ComboBoxStyle.DropDownList,FlatStyle=FlatStyle.Standard,BackColor=chip,ForeColor=text,Font=F(15)},x,y,w,32);
  b.Items.AddRange(choices);if(choices.Length>0)b.SelectedIndex=0;return b;}
 TextBox Edit(Control p,int x,int y,int w,int n){
  return Place(p,new TextBox{Font=F(16),BackColor=chip,ForeColor=text,BorderStyle=BorderStyle.FixedSingle,MaxLength=n},x,y,w,32);}
 NumericUpDown Num(Control p,int x,int y,int lo,int hi,int v){
  return Place(p,new NumericUpDown{Minimum=lo,Maximum=hi,Value=v,BackColor=chip,ForeColor=text,Font=F(16)},x,y,102,30);}
 string Prompt(string caption,string val){
  using(var d=new Form{Text=caption,ClientSize=new Size(350,132),StartPosition=FormStartPosition.CenterParent,BackColor=pane,MaximizeBox=false,MinimizeBox=false,FormBorderStyle=FormBorderStyle.FixedDialog}){
   var t=Edit(d,20,21,310,24);t.Text=val;t.SelectAll();
   d.AcceptButton=Btn(d,"保存",226,72,104,36,delegate{d.DialogResult=DialogResult.OK;});
   Btn(d,"取消",112,72,104,36,d.Close);
   return d.ShowDialog(this)==DialogResult.OK?t.Text.Trim():"";
  }
 }
 void Tell(string s){hint.ForeColor=rose;hint.Text=s;}
 void RefreshShareStats(){
  if(!sharing){stat.Text="未共享";stat.ForeColor=mint;}
  else if(encName==""){stat.ForeColor=sub;stat.Text=shareViewers==0?"无人观看，采集已暂停":shareViewers>0?"正在启动编码器…":"等待观众加入";}
  else{
   var parts=new List<string>();parts.Add(encName.ToUpperInvariant()+(encFallback?"（回退）":""));
   if(encSource=="screen")parts.Add("整屏");else if(encSource.StartsWith("window:",StringComparison.Ordinal))parts.Add("窗口");
   bool rate=false;
   if(capFps>=0){parts.Add("采集 "+capFps);rate=true;}
   if(encFps>=0){parts.Add("编码 "+encFps);rate=true;}
   stat.Text=string.Join(" · ",parts.ToArray())+(rate?" fps":"");stat.ForeColor=encFallback?rose:mint;
  }
  if(watched!="")rxstat.Text=(sharing?"发送 "+(sentFps>=0?sentFps.ToString():"—")+" fps · ":"")+"接收 "+(recvFps>=0?recvFps.ToString():"—")+" fps"+(sharing&&shareSound?" · 系统声音":"");
  else if(sharing)rxstat.Text="发送 "+(sentFps>=0?sentFps.ToString():"—")+" fps"+(shareSound?" · 系统声音":"");
  else rxstat.Text="未观看";
 }
 void Post(object o){
  try{if(writer!=null)writer.WriteLine(json.Serialize(o));}
  catch(IOException){Tell("连接组件已退出，请重启音岛");}
 }
  void Apply(){Post(new{t="settings",volume=(int)gain.Value,gate=(int)gate.Value,input=input.SelectedIndex-1,output=output.SelectedIndex-1,agc=agc.Checked,value=ptt.Checked});}
  void RememberInputIntent(){pendingInKey=DeviceRouting.IntentKey(inputKeys,input.SelectedIndex);}
  void RememberOutputIntent(){pendingOutKey=DeviceRouting.IntentKey(outputKeys,output.SelectedIndex);}
 string Quality(){return modes[quality.SelectedIndex];}
 void ToggleJoin(){
  if(online||busy){Post(new{t="leave"});return;}
  if(current==""||current=="preview"){Tell("请先导入 .team 小队文件");return;}
  nickname=name.Text.Trim();if(nickname==""){Tell("请填写昵称");name.Focus();return;}
  busy=true;UpdateUI();Apply();status.Text="正在连接…";
  Post(new{t="join",id=current,name=nickname,ch=ch,encoder=engines[encoder.SelectedIndex],quality=Quality()});
 }
 void SelectRoom(int i){
  if(busy||i==ch)return;
  if(online)Post(new{t="move",ch=i});
  else{ch=i;UpdateUI();}
 }
 [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc cb,IntPtr extra);
 [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")] static extern int GetWindowText(IntPtr h,StringBuilder text,int count);
 [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr h);
 delegate bool EnumWindowsProc(IntPtr h,IntPtr extra);
 List<string> WindowTitles(){
  var a=new List<string>();
  EnumWindows(delegate(IntPtr h,IntPtr x){
   if(!IsWindowVisible(h))return true;int n=GetWindowTextLength(h);if(n<2)return true;
   var b=new StringBuilder(n+1);GetWindowText(h,b,b.Capacity);var t=b.ToString().Trim();
   if(t!=""&&!t.Equals("Program Manager",StringComparison.OrdinalIgnoreCase)&&!a.Contains(t))a.Add(t);
   return true;
  },IntPtr.Zero);return a;
 }
 void Share(){
  if(sharing){Post(new{t="share",quality=Quality(),source="screen",sound=false});return;}
  using(var d=new Form{Text="共享屏幕",ClientSize=new Size(480,270),StartPosition=FormStartPosition.CenterParent,BackColor=pane,MaximizeBox=false,MinimizeBox=false,FormBorderStyle=FormBorderStyle.FixedDialog}){
   L(d,"选择共享来源",24,19,420,28,text,18,true);
   var src=Pick(d,24,56,432);src.Items.Add("整个屏幕");
   var titles=WindowTitles();foreach(var title in titles)src.Items.Add("窗口  /  "+title);src.SelectedIndex=0;
   var sound=Place(d,new CheckBox{Text=soundSupported?"共享系统声音（Win11：可排除音岛自身播放）":"共享系统声音（当前环境不支持）",Enabled=soundSupported,ForeColor=text,Font=F(14)},24,105,430,32);
   L(d,"有人观看时才开始采集。窗口共享只发送所选窗口。",24,143,430,30,sub,13);
   L(d,soundSupported?"Win11 可排除音岛自身播放；Win10 暂不支持无回声系统声音。":"当前环境不支持无回声系统声音，画面共享仍可使用。",24,168,430,28,sub,13);
   Btn(d,"取消",180,213,120,36,d.Close);
   Btn(d,"开始共享",312,213,144,36,delegate{d.DialogResult=DialogResult.OK;});
   if(d.ShowDialog(this)!=DialogResult.OK)return;
   string source=src.SelectedIndex==0?"screen":"window:"+titles[src.SelectedIndex-1];
   Post(new{t="share",quality=Quality(),source=source,sound=sound.Checked});
  }
 }
 void Import(){
  using(var f=new OpenFileDialog{Filter="音岛小队配置|*.team",Title="导入小队"}){
   if(f.ShowDialog(this)==DialogResult.OK)Post(new{t="add",file=f.FileName});
  }
 }
 void Manage(){
  var m=new ContextMenuStrip();
  m.Items.Add("修改本地名称",null,delegate{var v=Prompt("修改本地名称",profiles.Text);if(v!="")Post(new{t="renameServer",id=current,name=v});});
  foreach(var s in servers.Where(o=>S(o,"id")!=current&&S(o,"host")!="")){
   var id=S(s,"id");var title=S(s,"name");
   m.Items.Add("移除  "+title,null,delegate{if(MessageBox.Show(this,"从本机移除 "+title+"？","服务器",MessageBoxButtons.YesNo)==DialogResult.Yes)Post(new{t="remove",id=id});});
  }
  m.Show(manage,0,manage.Height);
 }
 void Chat(string who,string s){AddMessage(who,s,null,false);}
 void SendChat(){
  var s=line.Text.Trim();if(!online||s=="")return;
  Post(new{t="chat",text=s});AddMessage(nickname,s,null,true);line.Clear();
 }
 void DropChatControl(Control c){
  foreach(Control ch in c.Controls){var pic=ch as PictureBox;if(pic!=null&&pic.Image!=null){try{pic.Image.Dispose();}catch{}pic.Image=null;}DropChatControl(ch);}
  c.Dispose();
 }
 void ClearChat(){
  chatUnread=false;UpdateChatTab();
  if(chatList==null)return;
  while(chatList.Controls.Count>0){var c=chatList.Controls[0];chatList.Controls.RemoveAt(0);DropChatControl(c);}
  if(emptyChat!=null)emptyChat.Visible=true;
 }
 void UpdateChatTab(){if(chatTab!=null)chatTab.Text=chatUnread?"聊天  •":"聊天";}
 void ShowSide(bool chat){
  chatShown=chat;
  if(peoplePage!=null)peoplePage.Visible=!chat;
  if(chatPage!=null)chatPage.Visible=chat;
  if(peopleTab!=null){peopleTab.BackColor=!chat?Color.FromArgb(43,71,74):pane;peopleTab.ForeColor=!chat?mint:sub;}
  if(chatTab!=null){chatTab.BackColor=chat?Color.FromArgb(43,71,74):pane;chatTab.ForeColor=chat?mint:sub;}
  if(chat){chatUnread=false;try{chatList.Focus();}catch{}if(emptyChat!=null){emptyChat.Visible=chatList.Controls.Count==0;if(emptyChat.Visible)emptyChat.BringToFront();}}
  UpdateChatTab();
 }
 void AddMessage(string who,string body,string imagePath,bool own){
  if(chatList==null)return;
  chatUnread=chatUnread||(!chatShown&&!own);UpdateChatTab();
  while(chatList.Controls.Count>=200){var old=chatList.Controls[0];chatList.Controls.RemoveAt(0);DropChatControl(old);}
  const int bw=250;int inner=bw-20;
  var bubble=new Panel{Width=bw,BackColor=own?Color.FromArgb(28,49,48):Color.FromArgb(31,38,52),Margin=new Padding(0,0,0,8)};
  var head=new Label{Text=who+"   "+DateTime.Now.ToString("HH:mm")+(own?"   ·   我":""),Font=F(12,true),ForeColor=own?mint:purple,AutoSize=false,Location=new Point(10,6),Size=new Size(inner,20),UseMnemonic=false};
  bubble.Controls.Add(head);int y=30;
  if(body!=null){
   int th=TextRenderer.MeasureText(body,F(14),new Size(inner,0),TextFormatFlags.WordBreak).Height;
   var lbl=new Label{Text=body,Font=F(14),ForeColor=text,AutoSize=false,Location=new Point(10,y),Size=new Size(inner,th+4),UseMnemonic=false};
   bubble.Controls.Add(lbl);y+=th+10;
  }
  if(imagePath!=null){
   Image full=null;try{full=ImageChat.LoadCopy(imagePath);}catch{}
   if(full!=null){
    int ow=full.Width,oh=full.Height;double scale=Math.Min(230.0/ow,176.0/oh);if(scale>1.0)scale=1.0;
    int iw=Math.Max(1,(int)Math.Round(ow*scale)),ih=Math.Max(1,(int)Math.Round(oh*scale));
    var thumb=new Bitmap(iw,ih);
    using(var g=Graphics.FromImage(thumb)){g.InterpolationMode=InterpolationMode.HighQualityBicubic;g.DrawImage(full,0,0,iw,ih);}
    full.Dispose();
    var pic=new PictureBox{Image=thumb,SizeMode=PictureBoxSizeMode.Zoom,Size=new Size(iw,ih),Location=new Point(10,y),Cursor=Cursors.Hand,BackColor=ink};
    string p=imagePath;pic.Click+=delegate{ShowImage(p);};
    bubble.Controls.Add(pic);y+=ih+4;
    var tip=new Label{Text="点击查看大图 · "+ow+"×"+oh,Font=F(11),ForeColor=sub,AutoSize=false,Location=new Point(10,y),Size=new Size(inner,18),UseMnemonic=false};
    bubble.Controls.Add(tip);y+=22;
   }else{
    var bad=new Label{Text="[图片无法显示]",Font=F(13),ForeColor=rose,AutoSize=false,Location=new Point(10,y),Size=new Size(inner,24),UseMnemonic=false};
    bubble.Controls.Add(bad);y+=28;
   }
  }
  bubble.Height=y+2;
  chatList.Controls.Add(bubble);
  emptyChat.Visible=false;
  try{chatList.ScrollControlIntoView(bubble);}catch{}
 }
 string FormatBytes(long b){
  if(b>=1048576)return (b/1048576.0).ToString("0.0")+" MB";
  if(b>=1024)return (b/1024.0).ToString("0")+" KB";
  return b+" B";
 }
 void RefreshImageCacheInfo(){
  if(cacheInfo==null)return;
  try{var st=ImageChat.GetStats();cacheInfo.Text="已缓存 "+st.Count+" 张 · "+FormatBytes(st.Bytes)+"（上限 200 MB）";cacheInfo.ForeColor=sub;}
  catch(Exception ex){cacheInfo.Text="图片缓存不可用："+ex.Message;cacheInfo.ForeColor=rose;}
 }
 void OpenImageCacheDir(){
  try{string d=ImageChat.CacheDirectory;Directory.CreateDirectory(d);Process.Start("explorer.exe",d);}
  catch(Exception ex){Tell("无法打开图片缓存目录："+ex.Message);}
 }
 void ClearImageCache(){
  if(MessageBox.Show(this,"清空本机图片缓存？\n已显示的消息缩略图会保留，但清空后无法再打开这些原图。","图片缓存",MessageBoxButtons.YesNo,MessageBoxIcon.Question)!=DialogResult.Yes)return;
  string err=null;
  try{ImageChat.Clear();}catch(Exception ex){err=ex.Message;}
  RefreshImageCacheInfo();
  if(err!=null)Tell("清理图片缓存失败："+err);else{hint.ForeColor=sub;hint.Text="已清空本机图片缓存。";}
 }
 void ShowImage(string path){
  if(string.IsNullOrEmpty(path)||!File.Exists(path)){Tell("图片缓存文件已被清理，无法查看原图");return;}
  Image img=null;try{img=ImageChat.LoadCopy(path);}catch{}
  if(img==null){Tell("无法打开图片缓存文件");return;}
  using(var d=new Form{Text="图片预览",ClientSize=new Size(900,640),StartPosition=FormStartPosition.CenterParent,BackColor=ink,MinimizeBox=false,MaximizeBox=true,ShowInTaskbar=false}){
   var pic=Place(d,new PictureBox{Image=img,SizeMode=PictureBoxSizeMode.Zoom,BackColor=ink},12,12,876,548);
   Btn(d,"用系统查看器打开",12,578,180,38,delegate{try{Process.Start(path);}catch{Tell("无法调用系统图片查看器");}});
   Btn(d,"打开缓存文件夹",202,578,160,38,delegate{try{Process.Start("explorer.exe","/select,\""+path+"\"");}catch{}});
   Btn(d,"关闭",780,578,108,38,d.Close);
   d.FormClosed+=delegate{pic.Image=null;img.Dispose();};
   d.ShowDialog(this);
  }
 }
 void PickImage(){
  if(!online){Tell("加入小队后才能发送图片");return;}
  using(var f=new OpenFileDialog{Filter="图片文件（JPG / PNG / BMP / GIF）|*.jpg;*.jpeg;*.png;*.bmp;*.gif",Title="选择要发送的图片",Multiselect=false}){
   if(f.ShowDialog(this)==DialogResult.OK)SendImageFile(f.FileName);
  }
 }
 void SendImageFile(string path){
  if(!online){Tell("加入小队后才能发送图片");return;}
  if(imgBusy){Tell("上一张图片还在处理，请稍候");return;}
  imgBusy=true;hint.ForeColor=sub;hint.Text="正在压缩图片…";
  ThreadPool.QueueUserWorkItem(delegate(object ignored){
   string err=null,mime=null;int w=0,h=0;byte[] payload=null;
   try{payload=ImageChat.PrepareFile(path,out mime,out w,out h,out err);}catch(Exception ex){err=ex.Message;}
   FinishImagePrepare(payload,mime,w,h,err);
  });
 }
 void SendImageFromImage(Image src){
  if(!online){src.Dispose();Tell("加入小队后才能发送图片");return;}
  if(imgBusy){src.Dispose();Tell("上一张图片还在处理，请稍候");return;}
  imgBusy=true;hint.ForeColor=sub;hint.Text="正在压缩图片…";
  ThreadPool.QueueUserWorkItem(delegate(object ignored){
   string err=null,mime=null;int w=0,h=0;byte[] payload=null;
   try{payload=ImageChat.PrepareImage(src,out mime,out w,out h,out err);}catch(Exception ex){err=ex.Message;}
   try{src.Dispose();}catch{}
   FinishImagePrepare(payload,mime,w,h,err);
  });
 }
 void SendClipboardImage(){
  if(!online){Tell("加入小队后才能发送图片");return;}
  if(!Clipboard.ContainsImage()){Tell("剪贴板里没有图片");return;}
  Image raw=Clipboard.GetImage();if(raw==null){Tell("无法读取剪贴板图片");return;}
  Bitmap copy=null;try{copy=new Bitmap(raw);}catch{}
  raw.Dispose();
  if(copy==null){Tell("无法读取剪贴板图片");return;}
  SendImageFromImage(copy);
 }
 void FinishImagePrepare(byte[] payload,string mime,int w,int h,string err){
  if(payload==null||payload.Length==0){
   try{BeginInvoke((Action)delegate{imgBusy=false;if(!closing)Tell("图片发送失败："+(err??"无法处理该图片"));});}catch{}
   return;
  }
  string mid=ImageChat.NewMid();string cachePath=null;List<Dictionary<string,object>> chunks=null;
  try{cachePath=ImageChat.SaveOutgoing(payload,mime,mid);}catch{}
  try{chunks=ImageChat.BuildChunks(payload,mime,w,h,mid);}catch(Exception ex){err=ex.Message;}
  try{BeginInvoke((Action)delegate{
   imgBusy=false;if(closing)return;
   if(chunks==null){Tell("图片发送失败："+(err??"无法生成发送数据"));return;}
   if(!online){Tell("已离开小队，图片未发送");return;}
   foreach(var c in chunks)Post(c);
   AddMessage(nickname,null,cachePath,true);
   hint.ForeColor=sub;hint.Text="图片已发送（"+FormatBytes(payload.Length)+"）";
   RefreshImageCacheInfo();
  });}catch{}
 }
 void HandleImageEvent(Obj o){
  try{
   var p=new ImagePacket{Src=S(o,"src"),Mid=S(o,"mid"),Mime=S(o,"mime"),W=I(o,"w"),H=I(o,"h"),Seq=I(o,"seq"),Total=I(o,"total"),Data=S(o,"data")};
   AssembledImage img=imgAssembler.Offer(p);
   if(img==null)return;
   string src=img.Src;
   ThreadPool.QueueUserWorkItem(delegate(object ignored){
    string err=null;string path=null;
    try{path=ImageChat.SaveIncoming(img,out err);}catch(Exception ex){err=ex.Message;}
    try{BeginInvoke((Action)delegate{
     if(closing)return;
     if(path==null){Tell("接收图片失败："+(err??"未知错误"));return;}
     string who=peers.ContainsKey(src)?S(peers[src],"name"):"队友";
     AddMessage(who,null,path,false);
     RefreshImageCacheInfo();
    });}catch{}
   });
  }catch(Exception ex){Tell("图片接收失败："+ex.Message);}
 }
 void SeedChatDemo(){
  try{
   AddMessage("队友甲","今晚八点开黑，记得进频道。",null,false);
   AddMessage("玩家","收到，我先共享屏幕。",null,true);
   using(var bmp=new Bitmap(720,405)){
    using(var g=Graphics.FromImage(bmp)){
     using(var br=new LinearGradientBrush(new Rectangle(0,0,720,405),Color.FromArgb(30,60,90),Color.FromArgb(108,234,191),35f))g.FillRectangle(br,0,0,720,405);
     using(var f=new Font("Microsoft YaHei UI",34,FontStyle.Bold,GraphicsUnit.Pixel))g.DrawString("音岛 · 图片消息示例",f,Brushes.White,36,160);
    }
    string mime=null,err=null;int w=0,h=0;
    byte[] payload=ImageChat.PrepareImage(bmp,out mime,out w,out h,out err);
    if(payload!=null){string mid=ImageChat.NewMid();string path=null;try{path=ImageChat.SaveOutgoing(payload,mime,mid);}catch{}AddMessage("玩家",null,path,true);AddMessage("玩家","这张图发送前压缩到最长边 1600 像素；点击缩略图可看大图。",null,true);}
   }
   AddMessage("队友乙","收到，画面很清楚。",null,false);
   RefreshImageCacheInfo();
  }catch{}
 }
 class Row{public string id,label,name;public bool cast;public override string ToString(){return label;}}
 int VolumeOf(string id){int v;return peerVolume.TryGetValue(id,out v)?v:100;}
 int SoundVolumeOf(string id){return VolumeRouting.VolumeOf(soundVolume,id);}
 bool SoundMutedOf(string id){return VolumeRouting.MutedOf(soundMuted,id);}
 void AdjustVolume(){
  var r=roster.SelectedItem as Row;
  if(r==null||r.id==own){Tell("请选择一位队友");return;}
  using(var d=new Form{Text="队友音量  /  "+r.name,ClientSize=new Size(410,178),StartPosition=FormStartPosition.CenterParent,BackColor=pane,MaximizeBox=false,MinimizeBox=false,FormBorderStyle=FormBorderStyle.FixedDialog}){
   var label=L(d,"音量   100%",24,20,350,30,text,17,true);
   var track=Place(d,new TrackBar{Minimum=0,Maximum=200,TickFrequency=25,LargeChange=10,SmallChange=5,Value=VolumeOf(r.id)},24,54,350,36);
   track.ValueChanged+=delegate{label.Text="音量   "+track.Value+"%"+(track.Value==0?"   （已静音）":"");};
   var ok=Btn(d,"保存",230,112,142,36,delegate{d.DialogResult=DialogResult.OK;});
   Btn(d,"取消",72,112,142,36,d.Close);
   if(d.ShowDialog(this)==DialogResult.OK){Post(VolumeRouting.SaveVoice(peerVolume,r.id,track.Value));UpdateUI();}
  }
 }
 void AdjustSound(){
  var r=roster.SelectedItem as Row;
  if(r==null||r.id==own){Tell("请选择一位队友");return;}
  int current=SoundVolumeOf(r.id);bool muted=SoundMutedOf(r.id);
  using(var d=new Form{Text="共享声音  /  "+r.name,ClientSize=new Size(450,232),StartPosition=FormStartPosition.CenterParent,BackColor=pane,MaximizeBox=false,MinimizeBox=false,FormBorderStyle=FormBorderStyle.FixedDialog}){
   var label=L(d,VolumeRouting.SoundDialogLabel(current,muted),24,20,402,30,text,17,true);
   var track=Place(d,new TrackBar{Minimum=0,Maximum=200,TickFrequency=25,LargeChange=10,SmallChange=5,Value=current},24,54,402,36);
   var mute=Place(d,new CheckBox{Text="静音共享声音（保留画面）",Checked=muted,ForeColor=text,Font=F(14)},24,98,402,30);
   track.ValueChanged+=delegate{label.Text=VolumeRouting.SoundDialogLabel(track.Value,mute.Checked);};
   mute.CheckedChanged+=delegate{label.Text=VolumeRouting.SoundDialogLabel(track.Value,mute.Checked);};
   L(d,"只调整该队友的共享声音，不影响语音音量；静音后仍显示画面。",24,136,402,28,sub,13);
   Btn(d,"取消",124,178,120,36,d.Close);
   Btn(d,"保存",266,178,160,36,delegate{d.DialogResult=DialogResult.OK;});
   if(d.ShowDialog(this)==DialogResult.OK){
    // Emit kind:"sound" volume first (the core remembers the level even while
    // muted), then the independent mute overlay. Voice state is untouched.
    foreach(var m in VolumeRouting.SaveSound(soundVolume,soundMuted,r.id,track.Value,mute.Checked))Post(m);
    UpdateUI();
   }
  }
 }
 void Watch(){
  if(watched!=""){Post(new{t="watch",id=""});return;}
  var r=roster.SelectedItem as Row;
  if(r==null||!r.cast){Tell("先在成员列表选择正在共享的队友");return;}
  Post(new{t="watch",id=r.id});
 }
 Button volumeButton;
 Button soundButton;
 void WatchButton(){
  var r=roster.SelectedItem as Row;
  watch.Enabled=online&&(watched!=""||r!=null&&r.cast);
  watch.Text=watched!=""?"停止观看":"观看所选屏幕";
  Accent(watch,watched!=""?rose:watch.Enabled?purple:chip);
  volumeButton.Enabled=online&&r!=null&&r.id!=own;Accent(volumeButton,volumeButton.Enabled?mint:chip);
  soundButton.Enabled=VolumeRouting.CanAdjustSound(online,r!=null,r!=null&&r.id==own,r!=null&&r.cast);
  Accent(soundButton,soundButton.Enabled?mint:chip);
 }
 void UpdateUI(){
  emptyList.Visible=!online;
  if(!online){roster.Visible=false;}else{roster.Visible=true;}
  emptyChat.Visible=chatList.Controls.Count==0;
  if(emptyChat.Visible)emptyChat.BringToFront();
  join.Text=online?"离开小队":busy?"取消连接":"加入小队";Accent(join,online?rose:mint);
  profiles.Enabled=name.Enabled=import.Enabled=manage.Enabled=encoder.Enabled=!online&&!busy;
  rename.Visible=online&&hosting;
  mic.Enabled=listen.Enabled=share.Enabled=line.Enabled=send.Enabled=imageButton.Enabled=online;
  leave.Visible=online;
  stageTitle.Text=!online?"未加入小队":watched!=""?"正在观看共享":sharing?"正在共享屏幕":"语音已连接";
  stageSub.Text=!online?"选择左侧小队并加入，开始语音、共享与图片聊天。":"当前小队："+rooms[ch]+"   ·   切换小队不会断开连接";
  for(int i=0;i<5;i++){
   var n=peers.Values.Count(p=>I(p,"ch")==i)+(online&&i==ch?1:0);
   squad[i].Text="  0"+(i+1)+"    "+rooms[i]+(online?"    ·  "+n:"");
   Accent(squad[i],ch==i?Color.FromArgb(43,71,74):pane);squad[i].ForeColor=ch==i?mint:sub;
  }
  header.Text=rooms[ch];
  var old=roster.SelectedItem as Row;
  roster.BeginUpdate();roster.Items.Clear();
  if(online)roster.Items.Add(new Row{id=own,name=nickname,label=nickname+"   (我)"+(sharing?"    共享中":"")+(live?"    开麦":"    静音")});
  foreach(var p in peers.Values.Where(p=>I(p,"ch")==ch).OrderByDescending(p=>B(p,"screen"))){
   bool cast=B(p,"screen");string id=S(p,"id");
   var row=new Row{id=id,name=S(p,"name"),cast=cast,label=VolumeRouting.RosterLabel(S(p,"name"),VolumeOf(id),cast,B(p,"mic"),B(p,"deaf"),SoundVolumeOf(id),SoundMutedOf(id))};
   roster.Items.Add(row);if((old!=null&&old.id==id)||(cast&&roster.SelectedIndex<0))roster.SelectedItem=row;
  }
  roster.EndUpdate();WatchButton();
  summary.Text=online?roster.Items.Count+" 人在队  ·  "+peers.Values.Count(p=>I(p,"ch")==ch&&B(p,"screen"))+" 路可观看":"加入后显示队友和共享画面";
  mic.Text=live?(ptt.Checked?"关闭按键说话":"关闭麦克风"):"开启麦克风";
  listen.Text=hearing?"关闭声音":"开启声音";share.Text=sharing?"停止共享":"共享屏幕";
  Accent(mic,live?mint:chip);Accent(listen,hearing?chip:rose);Accent(share,sharing?rose:purple);
  monitor.Enabled=!live;monitor.Text=testing?"结束耳返":"测试耳返";
  input.Enabled=!testing;output.Enabled=!testing;
  if(!testing&&!live)level.Value=0;
  RefreshShareStats();
 }
 void Peer(Obj p){if(p!=null&&S(p,"id")!=own)peers[S(p,"id")]=p;}
 void Event(Obj o){
  string t=S(o,"t");
  switch(t){
   case "capabilities":soundSupported=B(o,"systemSound");return;
   case "devices": {
    // Rebuild on hotplug refresh (H6). Preserve the selected device by its
    // stable endpoint key; if that device vanished, fall back to system default.
    // Old cores without keys keep the previous index instead.
    int oldIn=input.SelectedIndex,oldOut=output.SelectedIndex;
    bool hasKeys=Has(o,"inputKeys")&&Has(o,"outputKeys");
    input.Items.Clear();output.Items.Clear();
    input.Items.AddRange(A(o,"inputs"));output.Items.AddRange(A(o,"outputs"));
    object[] newIK=hasKeys?A(o,"inputKeys"):null;
    object[] newOK=hasKeys?A(o,"outputKeys"):null;
    int ni=DeviceRouting.ResolveSelection(inputKeys,oldIn,newIK,input.Items.Count);
    int no=DeviceRouting.ResolveSelection(outputKeys,oldOut,newOK,output.Items.Count);
    inputKeys=newIK??new object[0];outputKeys=newOK??new object[0];
    input.SelectedIndex=ni;output.SelectedIndex=no;Apply();return;
   }
   case "servers":
    profiles.Items.Clear();servers.Clear();current=S(o,"current");
    foreach(Obj s in A(o,"items")){
     servers.Add(s);profiles.Items.Add(S(s,"name"));
     if(S(s,"id")==current){profiles.SelectedIndex=servers.Count-1;tag.Text=S(s,"host")==""?"等待导入配置":(B(s,"owner")?"房主   /   ":"队友   /   ")+S(s,"host").Split(':')[0];}
    }
    if(S(o,"warning")!="")Tell(S(o,"warning"));else if(current!="preview"){hint.ForeColor=sub;hint.Text="选择小队并加入，麦克风和屏幕共享默认关闭。";}break;
   case "hello":own=S(o,"id");break;
   case "joined":
    online=true;busy=false;hosting=B(o,"owner");peers.Clear();imgAssembler.Reset();ClearChat();ShowSide(false);
    VolumeRouting.ClearAll(peerVolume,soundVolume,soundMuted);
    foreach(Obj p in A(o,"members"))Peer(p);
    hint.ForeColor=sub;hint.Text="语音仅限当前小队   ·   文字消息全房间可见";
    goto case "squads";
   case "squads":
    if(A(o,"names").Length==5)rooms=A(o,"names").Select(v=>Convert.ToString(v)).ToArray();break;
   case "state":case "peer":Peer(o["info"] as Obj);break;
   case "left":peers.Remove(S(o,"id"));VolumeRouting.ForgetPeer(peerVolume,soundVolume,soundMuted,S(o,"id"));break;
   case "volume":case "mute": {
    // Core confirmations: {t:"volume",id,kind,volume,value,muted} and
    // {t:"mute",id,kind,muted,volume}. Old cores only sent {t:"volume",id,value},
    // which maps to the voice gain. Only local dictionaries are updated here;
    // nothing is posted back, so these events cannot loop.
    bool hasVolume=Has(o,"volume")||Has(o,"value");
    int value=Has(o,"volume")?I(o,"volume"):I(o,"value");
    VolumeRouting.ApplyEvent(peerVolume,soundVolume,soundMuted,S(o,"id"),S(o,"kind"),hasVolume,value,Has(o,"muted"),B(o,"muted"));
    break;
   }
   case "chat":var src=S(o,"src");Chat(peers.ContainsKey(src)?S(peers[src],"name"):"队友",S(o,"text"));return;
   case "img":HandleImageEvent(o);return;
   case "offline":
    line.Clear();VolumeRouting.ClearAll(peerVolume,soundVolume,soundMuted);
    online=busy=hosting=sharing=live=testing=false;watched="";peers.Clear();status.Text="●  未连接";status.ForeColor=sub;codec.Text="";imgAssembler.Reset();ClearChat();ShowSide(false);break;
   case "transport":
    ch=I(o,"ch");status.Text="●  正在接入";codec.Text=S(o,"codec").EndsWith("H264")?"H.264":"VP8 兼容";break;
   case "connection":
    bool ok=S(o,"status")=="connected";status.Text=ok?"●  已连接":"●  连接中";status.ForeColor=ok?mint:sub;break;
   case "controls":
    live=B(o,"mic");hearing=!B(o,"deaf");testing=B(o,"monitor");watched=S(o,"watch");
    bool statusKnown=Has(o,"micReady")||Has(o,"micWaiting");
    bool micWaiting=statusKnown&&B(o,"micWaiting");
    bool micReady=statusKnown&&B(o,"micReady");
    bool wasSharing=sharing;sharing=B(o,"screen");shareSound=B(o,"sound");
    if(!sharing||!wasSharing){shareViewers=-1;encName="";encSource="";encFallback=false;shareSound=false;capFps=encFps=sentFps=-1;}
    if(watched=="")recvFps=-1;
    volume.Text=testing?(micWaiting?"耳返暂不可用，等待设备…":statusKnown&&!micReady?"正在开启耳返…":"本地耳返中")
      :!live?"麦克风已关闭":micWaiting?"麦克风暂不可用，等待设备…":statusKnown&&!micReady?"正在开启麦克风…":!B(o,"active")?"按住右 Ctrl 说话":"麦克风已开启";break;
   case "notice":Tell(S(o,"msg"));return;
   case "level":level.Value=I(o,"value");return;
   case "usage":
    shareViewers=I(o,"viewers");
    if(shareViewers<1){encName="";encSource="";encFallback=false;shareSound=false;capFps=encFps=sentFps=-1;}
    if(sharing)RefreshShareStats();return;
   case "encoder":
    if(sharing){encName=S(o,"name");encSource=S(o,"source");encFallback=B(o,"fallback");capFps=encFps=sentFps=-1;RefreshShareStats();}
    return;
   case "capture":
    if(sharing){capFps=I(o,"fps");RefreshShareStats();}
    return;
   case "encode":
    if(sharing){encFps=I(o,"fps");RefreshShareStats();}
    return;
   case "sent":
    if(sharing){sentFps=I(o,"fps");if(encName==""){encName=S(o,"name");encSource=S(o,"source");}RefreshShareStats();}
    return;
   case "received":
    if(watched!=""){recvFps=I(o,"fps");RefreshShareStats();}
    return;
  }
  UpdateUI();
 }
 void Start(){
  string root=AppDomain.CurrentDomain.BaseDirectory;
  try{
   core=new Process{StartInfo=new ProcessStartInfo(Path.Combine(root,"SoundCore.exe")){WorkingDirectory=root,UseShellExecute=false,CreateNoWindow=true,RedirectStandardInput=true,RedirectStandardOutput=true,StandardOutputEncoding=new UTF8Encoding(false)}};
   core.OutputDataReceived+=delegate(object s,DataReceivedEventArgs e){
    if(closing)return;
    try{BeginInvoke((Action)delegate{
     if(closing)return;
     if(e.Data==null){Tell("连接组件已停止，请完整解压后重启音岛");join.Enabled=false;return;}
     try{Event(json.Deserialize<Obj>(e.Data));}catch(Exception ex){Tell("状态更新失败  "+ex.Message);}
    });}catch(InvalidOperationException){}
   };
   core.Start();writer=new StreamWriter(core.StandardInput.BaseStream,new UTF8Encoding(false)){AutoFlush=true};
   core.BeginOutputReadLine();Post(new{t="list"});
  }catch(Exception){Tell("未能启动 SoundCore.exe，请完整解压所有文件");join.Enabled=false;}
 }
 string CurrentVersion(){return UpdateClient.ReadCurrentVersion(AppDomain.CurrentDomain.BaseDirectory);}
 void CheckForUpdates(bool manual){
  if(updateBusy||closing)return;
  updateBusy=true;update.Enabled=false;update.Text="检查中…";Accent(update,chip);
  string current=CurrentVersion();
  ThreadPool.QueueUserWorkItem(delegate(object ignored){
   UpdateManifest found=null;string error=null;
   try{found=UpdateClient.CheckForUpdate(current);}catch(Exception ex){error=ex.Message;}
   try{BeginInvoke((Action)delegate{OnUpdateChecked(manual,current,found,error);});}catch{}
  });
 }
 void OnUpdateChecked(bool manual,string current,UpdateManifest found,string error){
  updateBusy=false;
  if(closing)return;
  if(error!=null){
   pendingUpdate=null;update.Enabled=true;update.Text="检查更新";Accent(update,chip);
   if(manual)MessageBox.Show(this,error,"检查更新",MessageBoxButtons.OK,MessageBoxIcon.Warning);
   return;
  }
  if(found!=null&&found.IsNewerThan(current)){
   pendingUpdate=found;update.Enabled=true;update.Text="发现更新";Accent(update,mint);
   hint.ForeColor=sub;hint.Text="发现新版本 "+found.Version+"，点击右上角“发现更新”。";
   if(manual)ConfirmUpdate(found);
  }else{
   pendingUpdate=null;update.Enabled=true;update.Text="检查更新";Accent(update,chip);
   if(manual)MessageBox.Show(this,"当前已是最新版本（"+current+"）。","检查更新",MessageBoxButtons.OK,MessageBoxIcon.Information);
  }
 }
 void UpdateButtonClick(){
  if(updateBusy||closing)return;
  if(pendingUpdate!=null&&pendingUpdate.IsNewerThan(CurrentVersion())){ConfirmUpdate(pendingUpdate);return;}
  CheckForUpdates(true);
 }
 void ConfirmUpdate(UpdateManifest m){
  if(updateBusy||closing)return;
  string current=CurrentVersion();UpdateAsset asset;bool isPatch;
  try{asset=UpdateClient.SelectAsset(m,current,out isPatch);}
  catch(Exception ex){MessageBox.Show(this,ex.Message,"检查更新",MessageBoxButtons.OK,MessageBoxIcon.Warning);return;}
  if(asset==null){pendingUpdate=null;CheckForUpdates(true);return;}
  string notes=(m.Notes??"").Trim();if(notes.Length>1400)notes=notes.Substring(0,1400)+"…";
  string msg="发现新版本 "+m.Version+"（当前 "+current+"）\n\n"+notes+"\n\n"+(isPatch?"将下载增量更新（只替换有变化的文件）。":"将下载完整更新包。")+(online?"\n\n你正在语音小队或共享中，更新会关闭音岛并中断当前通话/共享。":"")+"\n\n现在下载并安装？";
  if(MessageBox.Show(this,msg,"检查更新",MessageBoxButtons.YesNo,MessageBoxIcon.Information)!=DialogResult.Yes)return;
  DownloadAndInstallUpdate(m,current,asset,isPatch);
 }
 void DownloadAndInstallUpdate(UpdateManifest m,string current,UpdateAsset asset,bool isPatch){
  updateBusy=true;update.Enabled=false;update.Text="准备下载…";Accent(update,chip);
  hint.ForeColor=sub;hint.Text="正在准备下载更新…";
  string root=AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
  string updatesDir=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"SoundIsle","updates");
  string suffix=m.Version+"-"+DateTime.UtcNow.ToString("yyyyMMddHHmmss")+"-"+Guid.NewGuid().ToString("N").Substring(0,6);
  string zipPath=Path.Combine(updatesDir,"pending-"+suffix+".zip");
  string metaPath=Path.Combine(updatesDir,"pending-"+suffix+".json");
  string scriptPath=Path.Combine(updatesDir,"Update-SoundIsle-"+suffix+".ps1");
  string logPath=Path.Combine(updatesDir,"update-"+suffix+".log");
  ThreadPool.QueueUserWorkItem(delegate(object ignored){
   string error=null;bool started=false;
   try{
    Directory.CreateDirectory(updatesDir);
    UpdateClient.DownloadVerified(asset,zipPath,delegate(long done,long total){
     int pct=total>0?(int)(done*100/total):-1;
     string t=pct>=0?("下载 "+pct+"%"):"下载中…";
     try{BeginInvoke((Action)delegate{if(closing)return;update.Text=t;hint.ForeColor=sub;hint.Text="正在下载 "+m.Version+" 更新…";});}catch{}
    });
    if(closing)throw new UpdateException("音岛已关闭，更新已取消");
    UpdateClient.WriteApplyMetadata(m,current,isPatch,metaPath);
    string sourceScript=Path.Combine(root,"Update-SoundIsle.ps1");
    if(!File.Exists(sourceScript))throw new UpdateException("安装目录缺少 Update-SoundIsle.ps1，请使用完整包重新安装");
    File.Copy(sourceScript,scriptPath,true);
    try{BeginInvoke((Action)delegate{if(closing)return;update.Text="等待重启…";hint.ForeColor=sub;hint.Text="下载并校验完成，正在重启更新…";});}catch{}
    int coreId=0;try{if(core!=null&&!core.HasExited)coreId=core.Id;}catch{}
    string args="-NoProfile -STA -ExecutionPolicy Bypass -WindowStyle Hidden -File \""+scriptPath+"\" -InstallDir \""+root+"\" -PackageZip \""+zipPath+"\" -FilesJson \""+metaPath+"\" -TargetVersion \""+m.Version+"\" -OldVersion \""+current+"\" -Mode \""+(isPatch?"patch":"full")+"\" -ParentPid "+Process.GetCurrentProcess().Id+" -CorePid "+coreId+" -LogPath \""+logPath+"\"";
    var psi=new ProcessStartInfo{FileName="powershell.exe",Arguments=args,UseShellExecute=false,CreateNoWindow=true,WindowStyle=ProcessWindowStyle.Hidden,WorkingDirectory=updatesDir};
    Process.Start(psi);started=true;
    try{BeginInvoke((Action)delegate{if(!closing){closing=true;Close();}});}catch{}
   }catch(Exception ex){error=ex.Message;}
   if(!started){
    try{BeginInvoke((Action)delegate{if(closing)return;updateBusy=false;update.Enabled=true;update.Text="发现更新";Accent(update,mint);hint.ForeColor=rose;hint.Text="更新失败："+error;MessageBox.Show(this,"更新失败：\n"+error,"检查更新",MessageBoxButtons.OK,MessageBoxIcon.Error);});}catch{}
   }
  });
 }
 void ShowSettings(bool yes){
  if(!yes&&testing)Post(new{t="monitor"});
  main.Visible=!yes;side.Visible=!yes;settings.Visible=yes;
  if(yes)RefreshImageCacheInfo();else Apply();
 }
 void BuildSettings(){
  var p=settings;
  L(p,"设置",26,18,120,40,text,23,true);
  L(p,"版本 "+CurrentVersion(),140,24,300,30,sub,13);
  Btn(p,"重试设备",650,20,130,36,delegate{
   // If the previously selected explicit device is back in the refreshed list,
   // select it first so the retry targets it instead of the fallback default.
   int pi=DeviceRouting.RetryTarget(inputKeys,pendingInKey);if(pi>0)input.SelectedIndex=pi;
   int po=DeviceRouting.RetryTarget(outputKeys,pendingOutKey);if(po>0)output.SelectedIndex=po;
   Apply();Post(new{t="retryRoute"});
  });
  Btn(p,"完成",790,20,112,36,delegate{ShowSettings(false);});
  L(p,"麦克风",26,78,300,25,sub);L(p,"扬声器",26,158,300,25,sub);
  input=Pick(p,26,108,440);output=Pick(p,26,188,440);
  L(p,"麦克风增益  %",26,238,170,25,sub);gain=Num(p,26,268,0,400,100);
  L(p,"静音门限  dB",150,238,160,25,sub);gate=Num(p,150,268,-65,0,-48);
  L(p,"门限越高越能过滤小声响，拉到最左关闭",268,264,210,34,sub,12);
  agc=Place(p,new CheckBox{Text="自动增益 AGC（实验，默认关）",ForeColor=text,Font=F(13)},26,312,440,26);
  ptt=Place(p,new CheckBox{Text="按住右 Ctrl 说话",ForeColor=text,Font=F(15)},26,346,440,32);
  monitor=Btn(p,"测试耳返",26,388,124,36,delegate{Apply();Post(new{t="monitor"});});
  level=Place(p,new ProgressBar{Maximum=100},164,399,204,13);
  volume=L(p,"麦克风已关闭",26,428,440,30,mint);
  L(p,"戴好耳机后再测试。耳返仅在本机播放，关闭麦克风后可用。设备未自动切回时点“重试设备”。",26,464,460,44,sub,12);
  L(p,"最高 400%；内置压缩/限幅、回声消除/降噪；AGC 默认关，可能抬高底噪。",26,512,460,44,sub,12);
  Box(p,512,78,384,1,chip);
  L(p,"共享编码器   ·   退出通话后可切换",512,88,384,26,sub,13);
  encoder=Pick(p,512,118,384,"自动选择（优先硬件编码）","AMD AMF 优先","NVIDIA NVENC 优先","Intel Quick Sync 优先","H.264 软件编码","VP8 兼容模式");
  L(p,"自动模式按硬件优先级回退；显式编码器发生回退时会在共享状态提示。旧服务器可能使用 VP8。",512,158,384,48,sub,12);
  Box(p,512,214,384,1,chip);
  L(p,"图片聊天",512,228,384,30,text,16,true);
  cacheInfo=L(p,"",512,264,384,26,sub,13);
  Btn(p,"打开缓存目录",512,300,184,36,OpenImageCacheDir);
  Btn(p,"清空图片缓存",706,300,190,36,ClearImageCache);
  L(p,"图片只保存在本机（上限 200 MB，超限自动清理最旧）。服务器只做即时内存转发，不落盘、不保存图片历史。",512,348,384,66,sub,12);
  Box(p,512,422,384,1,chip);
  L(p,"快捷操作",512,436,384,28,text,15,true);
  L(p,"· 聊天输入框支持 Ctrl+V 直接粘贴剪贴板图片。",512,470,384,24,sub,12);
  L(p,"· 点击聊天中的图片缩略图可查看大图或打开缓存目录。",512,496,384,24,sub,12);
  L(p,"· 单张图片发送前自动压缩到最长边 1600 像素、最大 2 MB。",512,522,384,24,sub,12);
  L(p,"· 关闭设置即返回房间；离开小队不会删除本机图片缓存。",512,548,384,24,sub,12);
  agc.CheckedChanged+=delegate{Apply();UpdateUI();};ptt.CheckedChanged+=delegate{Apply();UpdateUI();};gain.ValueChanged+=delegate{Apply();};gate.ValueChanged+=delegate{Apply();};
  output.SelectionChangeCommitted+=delegate{RememberOutputIntent();Apply();};input.SelectionChangeCommitted+=delegate{RememberInputIntent();Apply();};
 }
 Island(string snap){
  snapshot=snap;AutoScaleMode=AutoScaleMode.None;BackColor=ink;ForeColor=text;Font=F(14);DoubleBuffered=true;
  Text="音岛   /   SoundIsle     ·     Windows 原生版";StartPosition=FormStartPosition.CenterScreen;ClientSize=new Size(1202,800);
  FormBorderStyle=FormBorderStyle.FixedSingle;MaximizeBox=false;Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
  var mark=Box(this,18,14,40,38,ink);
  mark.Paint+=delegate(object s,PaintEventArgs e){var g=e.Graphics;g.SmoothingMode=SmoothingMode.AntiAlias;
   using(var pen=new Pen(mint,4){StartCap=LineCap.Round,EndCap=LineCap.Round}){
    int[] heights={7,17,30,13,22,8};for(int i=0;i<6;i++)g.DrawLine(pen,3+6*i,19-heights[i]/2,3+6*i,19+heights[i]/2);
   }};
  L(this,"音岛",68,10,68,42,text,24,true);L(this,"SOUNDISLE    /    PC",140,16,240,34,sub,13,true);
  status=L(this,"●  未连接",752,14,120,40,sub,15,true);
  Btn(this,"设置",884,15,126,38,delegate{ShowSettings(!settings.Visible);});
  update=Btn(this,"检查更新",1020,15,164,38,UpdateButtonClick);
  Box(this,0,64,1202,1,chip);
  var left=Box(this,18,72,232,618,pane);
  L(left,"我的服务器",16,10,100,30,sub,13,true);
  import=Btn(left,"导入",114,10,48,28,Import);manage=Btn(left,"管理",166,10,48,28,Manage);
  profiles=Pick(left,16,48,200);profiles.SelectionChangeCommitted+=delegate{Post(new{t="select",id=S(servers[profiles.SelectedIndex],"id")});};
  tag=L(left,"",16,82,200,26,mint,13);
  Box(left,16,116,200,1,chip);
  L(left,"昵称",16,128,44,30,sub);name=Edit(left,62,130,154,14);name.Text="玩家";
  name.KeyDown+=delegate(object s,KeyEventArgs e){if(e.KeyCode==Keys.Enter){e.SuppressKeyPress=true;ToggleJoin();}};
  Box(left,16,174,200,1,chip);
  L(left,"语音小队",16,184,200,26,sub,13,true);
  for(int i=0;i<5;i++){int j=i;squad[i]=Btn(left,"",10,216+i*44,212,38,delegate{SelectRoom(j);});squad[i].TextAlign=ContentAlignment.MiddleLeft;}
  L(left,"切换小队不会打断当前连接；语音只在本小队内互通。",14,448,204,40,sub,12);
  join=Btn(left,"加入小队",12,562,208,40,ToggleJoin);
  main=Box(this,262,72,610,618,pane);settings=Box(this,262,72,922,618,pane);settings.Visible=false;
  header=L(main,"",22,16,440,40,text,24,true);summary=L(main,"",22,58,560,26,sub);
  rename=Btn(main,"修改队名",484,20,104,36,delegate{var v=Prompt("小队名称（最多 12 个字）",rooms[ch]);if(v!="")Post(new{t="rename",ch=ch,text=v});});
  var stage=Box(main,18,96,574,344,ink);
  stageTitle=L(stage,"未加入小队",24,24,526,42,text,23,true);
  stageSub=L(stage,"选择左侧小队并加入，开始语音、共享与图片聊天。",24,70,526,26,sub,13);
  Box(stage,24,112,526,1,chip);
  stat=L(stage,"",24,130,526,28,mint,15,true);rxstat=L(stage,"",24,160,526,26,sub,14);
  Box(stage,24,202,526,1,chip);
  L(stage,"观看或共享时，画面在独立窗口播放；这里显示当前状态。",24,214,526,26,sub,12);
  codec=L(stage,"",24,294,526,28,purple,14,true);
  var tips=Box(main,18,452,574,148,ink);
  L(tips,"快捷提示",20,14,300,28,text,15,true);
  L(tips,"· 在右侧「小队」选择正在共享的队友，再点「观看所选屏幕」。",20,50,536,24,sub,12);
  L(tips,"· 聊天支持发送图片（JPG / PNG），单张压缩后不超过 2 MB。",20,78,536,24,sub,12);
  L(tips,"· 麦克风与屏幕共享默认关闭；切换小队不会掉线。",20,106,536,24,sub,12);
  side=Box(this,884,72,300,618,pane);
  peopleTab=Btn(side,"小队",8,8,140,36,delegate{ShowSide(false);});
  chatTab=Btn(side,"聊天",152,8,140,36,delegate{ShowSide(true);});
  Box(side,10,48,280,1,chip);
  peoplePage=Box(side,0,52,298,564,pane);
  chatPage=Box(side,0,52,298,564,pane);
  roster=Place(peoplePage,new ListBox{BackColor=ink,ForeColor=text,BorderStyle=BorderStyle.None,IntegralHeight=false,DrawMode=DrawMode.OwnerDrawFixed,ItemHeight=37,Font=F(14)},10,6,278,406);
  roster.DrawItem+=delegate(object s,DrawItemEventArgs e){
   if(e.Index<0)return;var row=(Row)roster.Items[e.Index];
   using(var b=new SolidBrush((e.State&DrawItemState.Selected)!=0?chip:ink))e.Graphics.FillRectangle(b,e.Bounds);
   var rect=e.Bounds;rect.Inflate(-9,0);TextRenderer.DrawText(e.Graphics,row.label,roster.Font,rect,row.cast?purple:text,TextFormatFlags.EndEllipsis|TextFormatFlags.VerticalCenter|TextFormatFlags.NoPrefix);
  };
  roster.SelectedIndexChanged+=delegate{WatchButton();};
  roster.MouseUp+=delegate(object sender,MouseEventArgs e){if(e.Button==MouseButtons.Right){int i=roster.IndexFromPoint(e.Location);if(i>=0){roster.SelectedIndex=i;AdjustVolume();}}};
  watch=Btn(peoplePage,"观看所选屏幕",10,420,278,38,Watch);
  volumeButton=Btn(peoplePage,"成员音量",10,466,134,38,AdjustVolume);
  soundButton=Btn(peoplePage,"共享声音",154,466,134,38,AdjustSound);
  emptyList=L(peoplePage,"还未加入语音小队",10,6,278,406,sub,15);emptyList.BackColor=ink;emptyList.TextAlign=ContentAlignment.MiddleCenter;emptyList.BringToFront();
  chatList=Place(chatPage,new FlowLayoutPanel{BackColor=ink,AutoScroll=true,FlowDirection=FlowDirection.TopDown,WrapContents=false,Padding=new Padding(8,8,6,8)},4,2,290,486);
  emptyChat=L(chatPage,"和五个小队的朋友聊聊吧",10,20,278,440,sub,15);emptyChat.BackColor=ink;emptyChat.TextAlign=ContentAlignment.MiddleCenter;emptyChat.BringToFront();
  line=Edit(chatPage,8,496,178,300);
  imageButton=Btn(chatPage,"图片",192,493,50,38,PickImage);
  send=Btn(chatPage,"发送",246,493,44,38,SendChat);
  line.KeyDown+=delegate(object s,KeyEventArgs e){
   if(e.Control&&e.KeyCode==Keys.V){try{if(Clipboard.ContainsImage()){e.SuppressKeyPress=true;SendClipboardImage();return;}}catch{}}
   if(e.KeyCode==Keys.Enter){e.SuppressKeyPress=true;SendChat();}
  };
  BuildSettings();
  bar=Box(this,18,700,1166,62,pane);
  mic=Btn(bar,"",14,11,150,40,delegate{Apply();Post(new{t="mic"});});
  listen=Btn(bar,"",174,11,112,40,delegate{Post(new{t="deaf"});});
  share=Btn(bar,"共享屏幕",296,11,122,40,Share);
  quality=Pick(bar,428,15,178,"720p   /   60 帧","1080p  /   60 帧","720p  /   90 试验","1080p  /   90 试验","720p  /   30 帧");
  quality.SelectionChangeCommitted+=delegate{Post(new{t="quality",quality=Quality()});};
  leave=Btn(bar,"离开小队",1024,11,128,40,delegate{Post(new{t="leave"});});Accent(leave,rose);
  hint=L(this,"选择小队并加入，麦克风和屏幕共享默认关闭。",22,766,920,28,sub,13);
  ShowSide(false);hearing=true;UpdateUI();
  if(snapshot!=""){
   string view=Environment.GetEnvironmentVariable("SOUNDISLE_SNAPSHOT_VIEW");
   if(view=="settings")ShowSettings(true);
   else if(view=="chat"){ShowSide(true);if(Environment.GetEnvironmentVariable("SOUNDISLE_SNAPSHOT_DEMO")=="1")SeedChatDemo();}
  }
  Shown+=delegate{Start();
   var imgTimer=new System.Windows.Forms.Timer{Interval=15000};imgTimer.Tick+=delegate{if(!closing)imgAssembler.Expire(DateTime.UtcNow);};imgTimer.Start();
   if(snapshot==""&&Environment.GetEnvironmentVariable("SOUNDISLE_UPDATE_AUTOCHECK")!="0"){
    var updateTimer=new System.Windows.Forms.Timer{Interval=1500};updateTimer.Tick+=delegate{updateTimer.Stop();updateTimer.Dispose();if(!closing)CheckForUpdates(false);};updateTimer.Start();
   }
   if(snapshot!=""){
    int snapDelay=1050;int.TryParse(Environment.GetEnvironmentVariable("SOUNDISLE_SNAPSHOT_DELAY"),out snapDelay);if(snapDelay<300)snapDelay=300;
    var timer=new System.Windows.Forms.Timer{Interval=snapDelay};timer.Tick+=delegate{timer.Stop();using(var bmp=new Bitmap(Width,Height)){DrawToBitmap(bmp,new Rectangle(0,0,Width,Height));bmp.Save(snapshot);}Close();};timer.Start();
   }};
  FormClosing+=delegate{closing=true;try{if(writer!=null)writer.Close();if(core!=null&&!core.WaitForExit(1800))core.Kill();}catch{}};
 }
 [STAThread]static void Main(string[] args){
  Application.EnableVisualStyles();Application.SetCompatibleTextRenderingDefault(false);
  Application.Run(new Island(args.Length==2&&args[0]=="--snapshot"?args[1]:""));
 }
}
