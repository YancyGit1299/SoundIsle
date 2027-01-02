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

static class UiRound{
 public static GraphicsPath Rect(Rectangle r,int radius){
  var p=new GraphicsPath();int d=Math.Max(0,Math.Min(radius*2,Math.Min(r.Width,r.Height)));
  if(d<=0){p.AddRectangle(r);return p;}
  p.AddArc(r.X,r.Y,d,d,180,90);p.AddArc(r.Right-d,r.Y,d,d,270,90);p.AddArc(r.Right-d,r.Bottom-d,d,d,0,90);p.AddArc(r.X,r.Bottom-d,d,d,90,90);p.CloseFigure();return p;
 }
}
class Choice:ComboBox{
 protected override void WndProc(ref Message m){
  base.WndProc(ref m);
  if((m.Msg==15||((m.Msg==792||m.Msg==791)&&m.WParam!=IntPtr.Zero))&&IsHandleCreated&&!IsDisposed){
   using(Graphics g=m.Msg==15?CreateGraphics():Graphics.FromHdc(m.WParam)){
    var rect=ClientRectangle;var c=Color.FromArgb(40,43,58);
    using(var brush=new SolidBrush(c))g.FillRectangle(brush,rect);
    rect.Inflate(-7,0);rect.Width-=20;
    TextRenderer.DrawText(g,Text,Font,rect,Enabled?Color.White:Color.Silver,TextFormatFlags.NoPrefix|TextFormatFlags.VerticalCenter|TextFormatFlags.EndEllipsis);
    int x=Width-15,y=Height/2;
    using(var pen=new Pen(Color.Silver,1.5f))g.DrawLines(pen,new Point[]{new Point(x-4,y-2),new Point(x,y+2),new Point(x+4,y-2)});
    if(Focused)g.DrawRectangle(new Pen(Color.FromArgb(182,251,106)),0,0,Width-1,Height-1);
   }
  }
 }
}
class ActionButton:Button{
 public ActionButton(){FlatStyle=FlatStyle.Flat;FlatAppearance.BorderSize=0;SetStyle(ControlStyles.UserPaint|ControlStyles.AllPaintingInWmPaint|ControlStyles.OptimizedDoubleBuffer|ControlStyles.ResizeRedraw,true);}
 protected override void OnHandleCreated(EventArgs e){base.OnHandleCreated(e);ApplyRegion();}
 protected override void OnResize(EventArgs e){base.OnResize(e);ApplyRegion();}
 void ApplyRegion(){try{if(Width>0&&Height>0){using(var path=UiRound.Rect(ClientRectangle,Math.Min(10,Math.Min(Width,Height)/2)))Region=new Region(path);}}catch{}}
 protected override void OnPaint(PaintEventArgs e){
  var g=e.Graphics;g.SmoothingMode=SmoothingMode.AntiAlias;
  Color bg=Enabled?BackColor:Color.FromArgb(36,38,52);Color fg=Enabled?ForeColor:Color.FromArgb(120,124,146);
  using(var path=UiRound.Rect(ClientRectangle,Math.Min(10,Math.Min(Width,Height)/2)))using(var br=new SolidBrush(bg))g.FillPath(br,path);
  TextRenderer.DrawText(g,Text,Font,ClientRectangle,fg,TextFormatFlags.HorizontalCenter|TextFormatFlags.VerticalCenter|TextFormatFlags.NoPrefix|TextFormatFlags.EndEllipsis);
 }
}
class AvatarBox:Control{
 public string Initial="?";public Color Fill=Color.FromArgb(96,110,190);
 public AvatarBox(){SetStyle(ControlStyles.UserPaint|ControlStyles.AllPaintingInWmPaint|ControlStyles.OptimizedDoubleBuffer|ControlStyles.ResizeRedraw,true);Enabled=false;}
 protected override void OnPaint(PaintEventArgs e){
  var g=e.Graphics;g.SmoothingMode=SmoothingMode.AntiAlias;
  using(var br=new SolidBrush(Fill))g.FillEllipse(br,1,1,Width-3,Height-3);
  using(var f=new Font("Microsoft YaHei UI",Math.Max(11f,Width*0.42f),FontStyle.Bold,GraphicsUnit.Pixel))TextRenderer.DrawText(g,Initial,f,ClientRectangle,Color.White,TextFormatFlags.HorizontalCenter|TextFormatFlags.VerticalCenter|TextFormatFlags.NoPrefix);
 }
}
class ChannelButton:Button{
 public string Count="";public bool Active;
 public ChannelButton(){FlatStyle=FlatStyle.Flat;FlatAppearance.BorderSize=0;SetStyle(ControlStyles.UserPaint|ControlStyles.AllPaintingInWmPaint|ControlStyles.OptimizedDoubleBuffer|ControlStyles.ResizeRedraw,true);Cursor=Cursors.Hand;UseMnemonic=false;}
 protected override void OnPaint(PaintEventArgs e){
  var g=e.Graphics;g.SmoothingMode=SmoothingMode.AntiAlias;g.Clear(BackColor);
  Color bg=Active?Color.FromArgb(38,42,58):BackColor;
  using(var path=UiRound.Rect(new Rectangle(0,1,Width-1,Height-3),9))using(var br=new SolidBrush(bg))g.FillPath(br,path);
  using(var br=new SolidBrush(Active?Color.FromArgb(182,251,106):Color.FromArgb(126,131,156)))g.FillEllipse(br,11,Height/2-3,6,6);
  int right=Count!=""?66:12;
  TextRenderer.DrawText(g,Text,Font,new Rectangle(26,0,Width-26-right,Height),Active?Color.FromArgb(238,240,247):Color.FromArgb(196,199,214),TextFormatFlags.VerticalCenter|TextFormatFlags.EndEllipsis|TextFormatFlags.NoPrefix);
  if(Count!="")TextRenderer.DrawText(g,Count,Font,new Rectangle(Width-68,0,56,Height),Color.FromArgb(140,144,168),TextFormatFlags.Right|TextFormatFlags.VerticalCenter|TextFormatFlags.NoPrefix);
 }
}
class RoundPanel:Panel{
 public Color Fill=Color.FromArgb(32,34,47);public int Radius=14;public Color Border=Color.Transparent;
 public RoundPanel(){SetStyle(ControlStyles.UserPaint|ControlStyles.AllPaintingInWmPaint|ControlStyles.OptimizedDoubleBuffer|ControlStyles.ResizeRedraw,true);}
 protected override void OnPaint(PaintEventArgs e){
  var g=e.Graphics;g.SmoothingMode=SmoothingMode.AntiAlias;
  using(var path=UiRound.Rect(new Rectangle(0,0,Width-1,Height-1),Radius)){
   using(var br=new SolidBrush(Fill))g.FillPath(br,path);
   if(Border!=Color.Transparent){using(var pen=new Pen(Border,1))g.DrawPath(pen,path);}
  }
 }
}
class BannerPanel:Panel{
 public Color C1=Color.FromArgb(62,48,112),C2=Color.FromArgb(34,96,88);public int Radius=14;
 public string Title="",Sub="";
 public BannerPanel(){SetStyle(ControlStyles.UserPaint|ControlStyles.AllPaintingInWmPaint|ControlStyles.OptimizedDoubleBuffer|ControlStyles.ResizeRedraw,true);}
 protected override void OnPaint(PaintEventArgs e){
  var g=e.Graphics;g.SmoothingMode=SmoothingMode.AntiAlias;
  using(var path=UiRound.Rect(new Rectangle(0,0,Width-1,Height-1),Radius)){
   using(var br=new LinearGradientBrush(new Rectangle(0,0,Width,Height),C1,C2,35f))g.FillPath(br,path);
   using(var br2=new SolidBrush(Color.FromArgb(34,255,255,255)))g.FillEllipse(br2,Width-76,-30,110,110);
   using(var br3=new SolidBrush(Color.FromArgb(24,255,255,255)))g.FillEllipse(br3,Width-118,34,72,72);
  }
  if(Title!="")using(var f=new Font("Microsoft YaHei UI",15,FontStyle.Bold,GraphicsUnit.Pixel))g.DrawString(Title,f,Brushes.White,12,14);
  if(Sub!="")using(var f=new Font("Microsoft YaHei UI",10.5f,FontStyle.Regular,GraphicsUnit.Pixel))using(var br=new SolidBrush(Color.FromArgb(224,228,244)))g.DrawString(Sub,f,br,13,44);
 }
}
class Island : Form {
 static Color ink=Color.FromArgb(18,19,26), pane=Color.FromArgb(27,28,38), chip=Color.FromArgb(40,43,58), text=Color.FromArgb(238,240,247), sub=Color.FromArgb(154,158,180), mint=Color.FromArgb(182,251,106), purple=Color.FromArgb(167,139,250), rose=Color.FromArgb(228,84,100), railBg=Color.FromArgb(15,16,22), card=Color.FromArgb(32,34,47), cardHi=Color.FromArgb(34,42,40);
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
 Button join,rename,mic,listen,share,monitor,send,manage,import,update,imageButton;
 UpdateManifest pendingUpdate;bool updateBusy;
  ComboBox profiles,quality,encoder,input,output;
  object[] inputKeys=new object[0],outputKeys=new object[0];
  string pendingInKey="",pendingOutKey="";
  CheckBox ptt,agc;NumericUpDown gain,gate;
 Label emptyCards,emptyRoster,emptyChat,status,header,summary,hint,stat,rxstat,codec,tag,volume,srvTitle,onlineHeader,cacheInfo,chatInfo;
 TextBox name,line;FlowLayoutPanel chatList,cardList;ListBox roster;Panel main,settings,rail,sidebar;
 ProgressBar level;
 ImageAssembler imgAssembler=new ImageAssembler();
 bool imgBusy,chatPersist=true;
 string chatKey="";
 List<Button> railServers=new List<Button>();string cardSig="";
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
 Button BtnS(Control p,string s,int x,int y,int w,int h,Action fn){
  var b=Place(p,new ActionButton{Text=s,BackColor=chip,ForeColor=text,FlatStyle=FlatStyle.Flat,Cursor=Cursors.Hand,UseMnemonic=false,Font=F(12,true)},x,y,w,h);
  b.FlatAppearance.BorderSize=0;b.Click+=delegate{fn();};return b;}
 static Color AvatarColor(string name){
  Color[] pal={Color.FromArgb(104,116,220),Color.FromArgb(64,150,190),Color.FromArgb(150,100,205),Color.FromArgb(210,110,150),Color.FromArgb(90,160,120),Color.FromArgb(200,140,80),Color.FromArgb(90,130,210)};
  int h=0;if(name!=null)for(int i=0;i<name.Length;i++)h=(h*31+name[i])&0x7fffffff;
  return pal[h%pal.Length];
 }
 static string InitialOf(string name){string t=(name??"").Trim();return t.Length==0?"?":t.Substring(0,1).ToUpperInvariant();}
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
 [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr hwnd,int attr,ref int value,int size);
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
  if(chatList==null)return;
  while(chatList.Controls.Count>0){var c=chatList.Controls[0];chatList.Controls.RemoveAt(0);DropChatControl(c);}
  if(emptyChat!=null)emptyChat.Visible=true;
 }
 void ShowSide(bool chat){if(chat){try{chatList.Focus();}catch{}}}
 void AddMessage(string who,string body,string imagePath,bool own){AddMessageCore(who,body,imagePath,own,DateTime.Now,true);}
 void AddMessageCore(string who,string body,string imagePath,bool own,DateTime when,bool persist){
  if(chatList==null)return;
  while(chatList.Controls.Count>=200){var old=chatList.Controls[0];chatList.Controls.RemoveAt(0);DropChatControl(old);}
  int bw=Math.Max(280,chatList.ClientSize.Width-40);int inner=bw-8;
  var bubble=new Panel{Width=bw,BackColor=ink,Margin=new Padding(4,0,4,10)};
  var head=new Label{Text=who+"   "+when.ToString("HH:mm")+(own?"   ·   我":""),Font=F(12,true),ForeColor=own?mint:purple,AutoSize=false,Location=new Point(0,0),Size=new Size(inner,20),UseMnemonic=false,BackColor=ink};
  bubble.Controls.Add(head);int y=24;
  if(body!=null){
   int th=TextRenderer.MeasureText(body,F(14),new Size(inner,0),TextFormatFlags.WordBreak).Height;
   var lbl=new Label{Text=body,Font=F(14),ForeColor=text,AutoSize=false,Location=new Point(0,y),Size=new Size(inner,th+4),UseMnemonic=false,BackColor=ink};
   bubble.Controls.Add(lbl);y+=th+8;
  }
  if(imagePath!=null){
   Image full=null;try{full=ImageChat.LoadCopy(imagePath);}catch{}
   if(full!=null){
    int ow=full.Width,oh=full.Height;double scale=Math.Min(340.0/ow,230.0/oh);if(scale>1.0)scale=1.0;
    int iw=Math.Max(1,(int)Math.Round(ow*scale)),ih=Math.Max(1,(int)Math.Round(oh*scale));
    var thumb=new Bitmap(iw,ih);
    using(var g=Graphics.FromImage(thumb)){g.InterpolationMode=InterpolationMode.HighQualityBicubic;g.DrawImage(full,0,0,iw,ih);}
    full.Dispose();
    var pic=new PictureBox{Image=thumb,SizeMode=PictureBoxSizeMode.Zoom,Size=new Size(iw,ih),Location=new Point(0,y),Cursor=Cursors.Hand,BackColor=chip};
    string p=imagePath;pic.Click+=delegate{ShowImage(p);};
    bubble.Controls.Add(pic);y+=ih+4;
    var tip=new Label{Text="点击查看大图 · "+ow+"×"+oh,Font=F(11),ForeColor=sub,AutoSize=false,Location=new Point(0,y),Size=new Size(inner,18),UseMnemonic=false,BackColor=ink};
    bubble.Controls.Add(tip);y+=22;
   }else{
    var bad=new Label{Text="[图片无法显示]",Font=F(13),ForeColor=rose,AutoSize=false,Location=new Point(0,y),Size=new Size(inner,24),UseMnemonic=false,BackColor=ink};
    bubble.Controls.Add(bad);y+=28;
   }
  }
  bubble.Height=y+2;
  chatList.Controls.Add(bubble);
  emptyChat.Visible=false;
  try{chatList.ScrollControlIntoView(bubble);}catch{}
  if(persist&&chatPersist&&chatKey!=""){
   ChatHistoryStore.Append(chatKey,new ChatHistoryEntry{Who=who??"",Own=own,Text=body??"",Image=imagePath??"",WhenUtcMs=ChatHistoryStore.NowMs()});
   if(settings!=null&&settings.Visible)RefreshChatCacheInfo();
  }
 }
 void LoadChatForCurrent(bool force=false){
  if(chatList==null)return;
  string key=ChatHistoryStore.KeyFor(current);
  if(!force&&key==chatKey)return;
  chatKey=key;
  ClearChat();
  foreach(var e in ChatHistoryStore.Load(key,200)){
   string body=(e.Text??"").Length>0?e.Text:null;
   string img=(e.Image??"").Length>0?e.Image:null;
   if(body==null&&img==null)continue;
   AddMessageCore(string.IsNullOrEmpty(e.Who)?"队友":e.Who,body,img,e.Own,ChatHistoryStore.FromMs(e.WhenUtcMs),false);
  }
  RefreshChatCacheInfo();
 }
 void RefreshChatCacheInfo(){
  if(chatInfo==null)return;
  try{var st=ChatHistoryStore.GetStats();chatInfo.Text="已缓存 "+st.Entries+" 条 · "+FormatBytes(st.Bytes)+"（每服务器最多保留最近 300 条）";chatInfo.ForeColor=sub;}
  catch(Exception ex){chatInfo.Text="聊天记录缓存不可用："+ex.Message;chatInfo.ForeColor=rose;}
 }
 void OpenChatCacheDir(){
  try{string d=ChatHistoryStore.CacheDir;Directory.CreateDirectory(d);Process.Start("explorer.exe",d);}
  catch(Exception ex){Tell("无法打开聊天记录目录："+ex.Message);}
 }
 void ClearChatHistory(){
  if(MessageBox.Show(this,"清空本机聊天记录缓存？\n会删除所有服务器的本地文字/图片引用记录（图片缓存文件不删除），当前房间显示也会清空。","聊天记录",MessageBoxButtons.YesNo,MessageBoxIcon.Question)!=DialogResult.Yes)return;
  ChatHistoryStore.ClearAll();ClearChat();RefreshChatCacheInfo();hint.ForeColor=sub;hint.Text="已清空本机聊天记录缓存（图片缓存保留）。";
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
   chatPersist=false;ClearChat();
   if(!online&&Environment.GetEnvironmentVariable("SOUNDISLE_SNAPSHOT_NO_CORE")=="1"){
    online=true;live=true;hearing=true;sharing=false;hosting=false;nickname="玩家";own="me";ch=0;
    status.Text="●  已连接";status.ForeColor=mint;
    peers.Clear();
    peers["p1"]=new Dictionary<string,object>{{"id","p1"},{"name","风铃"},{"ch",0},{"mic",true},{"screen",true},{"sound",true},{"deaf",false}};
    peers["p2"]=new Dictionary<string,object>{{"id","p2"},{"name","阿澈"},{"ch",0},{"mic",true},{"screen",false},{"sound",false},{"deaf",false}};
    servers.Clear();servers.Add(new Dictionary<string,object>{{"id","demo"},{"name","音岛测试服"},{"host","8.134.33.90:17839"},{"owner",true}});current="demo";
    profiles.Items.Clear();profiles.Items.Add("音岛测试服");profiles.SelectedIndex=0;tag.Text="房主   /   8.134.33.90";RebuildServerRail();
    UpdateUI();
   }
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
 class Row{public string id,label,name,status="";public bool cast;public override string ToString(){return label;}}
 int VolumeOf(string id){int v;return peerVolume.TryGetValue(id,out v)?v:100;}
 int SoundVolumeOf(string id){return VolumeRouting.VolumeOf(soundVolume,id);}
 bool SoundMutedOf(string id){return VolumeRouting.MutedOf(soundMuted,id);}
 void AdjustVolumeFor(string id,string who){
  if(id==""||id==own){Tell("请选择一位队友");return;}
  using(var d=new Form{Text="队友音量  /  "+who,ClientSize=new Size(410,178),StartPosition=FormStartPosition.CenterParent,BackColor=pane,MaximizeBox=false,MinimizeBox=false,FormBorderStyle=FormBorderStyle.FixedDialog}){
   var label=L(d,"音量   100%",24,20,350,30,text,17,true);
   var track=Place(d,new TrackBar{Minimum=0,Maximum=200,TickFrequency=25,LargeChange=10,SmallChange=5,Value=VolumeOf(id)},24,54,350,36);
   track.ValueChanged+=delegate{label.Text="音量   "+track.Value+"%"+(track.Value==0?"   （已静音）":"");};
   var ok=Btn(d,"保存",230,112,142,36,delegate{d.DialogResult=DialogResult.OK;});
   Btn(d,"取消",72,112,142,36,d.Close);
   if(d.ShowDialog(this)==DialogResult.OK){Post(VolumeRouting.SaveVoice(peerVolume,id,track.Value));UpdateUI();}
  }
 }
 void AdjustSoundFor(string id,string who){
  if(id==""||id==own){Tell("请选择一位队友");return;}
  int current=SoundVolumeOf(id);bool muted=SoundMutedOf(id);
  using(var d=new Form{Text="共享声音  /  "+who,ClientSize=new Size(450,232),StartPosition=FormStartPosition.CenterParent,BackColor=pane,MaximizeBox=false,MinimizeBox=false,FormBorderStyle=FormBorderStyle.FixedDialog}){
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
    foreach(var m in VolumeRouting.SaveSound(soundVolume,soundMuted,id,track.Value,mute.Checked))Post(m);
    UpdateUI();
   }
  }
 }
 void ToggleWatch(string id){
  if(id=="")return;
  if(watched==id){Post(new{t="watch",id=""});return;}
  Obj p=null;if(!online||!peers.TryGetValue(id,out p)||!B(p,"screen")){Tell("该队友当前没有共享屏幕");return;}
  Post(new{t="watch",id=id});
 }
 string PeerStatus(Obj p){
  return (B(p,"mic")?"开麦":"静音")+(B(p,"screen")?" · 共享屏幕":"")+(B(p,"sound")?" · 系统声音":"")+(B(p,"deaf")?" · 已闭听":"");
 }
 Label CL(Control p,string s,int x,int y,int w,int h,Color c,Color bg,float size=12,bool bold=false){var l=L(p,s,x,y,w,h,c,size,bold);l.BackColor=bg;return l;}
 RoundPanel NewCard(Color fill){
  return new RoundPanel{Fill=fill,Radius=14,BackColor=ink,Width=226,Height=154,Margin=new Padding(0,0,8,10)};
 }
 void AddSelfCard(){
  Color fill=sharing?cardHi:card;var c=NewCard(fill);
  c.Controls.Add(new AvatarBox{Initial=InitialOf(nickname),Fill=AvatarColor(nickname),BackColor=fill,Location=new Point(14,14),Size=new Size(46,46)});
  CL(c,nickname+"（我）",70,14,152,24,text,fill,15,true);
  CL(c,(live?(ptt.Checked?"按住右Ctrl说话":"麦克风开启"):"麦克风静音")+(sharing?" · 共享中":"")+(hearing?"":" · 已闭听"),70,38,154,24,sharing?mint:sub,fill,11);
  if(sharing)CL(c,"● 正在共享屏幕",16,72,200,20,mint,fill,11,true);
  else if(watched!="")CL(c,"● 正在观看队友共享",16,72,200,20,purple,fill,11,true);
  else CL(c,"● 语音已连接",16,72,200,20,sub,fill,11);
  BtnS(c,"麦克风",14,108,66,34,delegate{Apply();Post(new{t="mic"});});
  BtnS(c,"声音",86,108,66,34,delegate{Post(new{t="deaf"});});
  var lv=BtnS(c,"离开",158,108,60,34,delegate{Post(new{t="leave"});});Accent(lv,rose);
  cardList.Controls.Add(c);
 }
 void AddPeerCard(Obj p){
  string id=S(p,"id");string nm=S(p,"name");bool cast=B(p,"screen");Color fill=cast?cardHi:card;var c=NewCard(fill);
  c.Controls.Add(new AvatarBox{Initial=InitialOf(nm),Fill=AvatarColor(nm),BackColor=fill,Location=new Point(14,14),Size=new Size(46,46)});
  CL(c,nm,70,14,152,24,text,fill,15,true);
  CL(c,PeerStatus(p),70,38,154,24,cast?mint:sub,fill,11);
  if(cast)CL(c,watched==id?"● 正在观看":"● 屏幕共享",16,72,200,20,watched==id?rose:mint,fill,11,true);
  else if(B(p,"deaf"))CL(c,"● 已闭听",16,72,200,20,sub,fill,11);
  else CL(c,"● 在线",16,72,200,20,sub,fill,11);
  if(cast){
   var wb=BtnS(c,watched==id?"停止观看":"观看",14,108,62,34,delegate{ToggleWatch(id);});Accent(wb,watched==id?rose:purple);
   BtnS(c,"音量",81,108,60,34,delegate{AdjustVolumeFor(id,nm);});
   var sb=BtnS(c,"共享声音",146,108,74,34,delegate{AdjustSoundFor(id,nm);});
   bool can=VolumeRouting.CanAdjustSound(online,true,false,cast);sb.Enabled=can;if(!can)Accent(sb,chip);
  }else{
   BtnS(c,"音量",14,108,100,34,delegate{AdjustVolumeFor(id,nm);});
   var sb=BtnS(c,"共享声音",122,108,96,34,delegate{AdjustSoundFor(id,nm);});
   bool can=VolumeRouting.CanAdjustSound(online,true,false,cast);sb.Enabled=can;if(!can)Accent(sb,chip);
  }
  cardList.Controls.Add(c);
 }
 void RebuildCards(){
  if(cardList==null)return;
  var sig=new StringBuilder();sig.Append(online).Append('|').Append(nickname).Append('|').Append(sharing).Append('|').Append(live).Append('|').Append(hearing).Append('|').Append(watched).Append('|').Append(ch).Append('|').Append(rooms[ch]).Append('|').Append(ptt.Checked);
  if(online){sig.Append("|S:").Append(own).Append(',').Append(nickname).Append(',').Append(sharing).Append(',').Append(live).Append(',').Append(hearing);}
  foreach(var p in peers.Values.Where(p=>I(p,"ch")==ch).OrderByDescending(p=>B(p,"screen")).ThenBy(p=>S(p,"name")))sig.Append("|P:").Append(S(p,"id")).Append(',').Append(S(p,"name")).Append(',').Append(B(p,"mic")).Append(',').Append(B(p,"screen")).Append(',').Append(B(p,"sound")).Append(',').Append(B(p,"deaf"));
  string s=sig.ToString();if(s==cardSig)return;cardSig=s;
  while(cardList.Controls.Count>0){var old=cardList.Controls[0];cardList.Controls.RemoveAt(0);old.Dispose();}
  if(!online)return;
  AddSelfCard();
  foreach(var p in peers.Values.Where(p=>I(p,"ch")==ch).OrderByDescending(p=>B(p,"screen")).ThenBy(p=>S(p,"name")))AddPeerCard(p);
 }
 void SelectServer(int idx){
  if(idx<0||idx>=servers.Count)return;
  if(online||busy){Tell("请先离开小队再切换服务器");return;}
  if(profiles!=null&&idx<profiles.Items.Count)profiles.SelectedIndex=idx;
  string id=S(servers[idx],"id");if(id==current)return;Post(new{t="select",id=id});
 }
 void RebuildServerRail(){
  if(rail==null)return;
  foreach(var old in railServers)old.Dispose();railServers.Clear();
  int n=Math.Min(servers.Count,8);
  for(int i=0;i<n;i++){
   int idx=i;string sid=S(servers[i],"id");string nm=S(servers[i],"name");
   var b=Place(rail,new ActionButton{Text=InitialOf(nm),BackColor=sid==current?mint:chip,ForeColor=sid==current?ink:text,Font=F(14,true),Cursor=Cursors.Hand,UseMnemonic=false},11,14+i*54,46,46);
   b.Click+=delegate{SelectServer(idx);};railServers.Add(b);
  }
  var plus=Place(rail,new ActionButton{Text="＋",BackColor=chip,ForeColor=sub,Font=F(18,true),Cursor=Cursors.Hand,UseMnemonic=false},11,14+n*54,46,46);
  plus.Click+=delegate{Import();};railServers.Add(plus);import=plus;
 }
 void UpdateUI(){
  emptyCards.Visible=!online;
  if(!online){roster.Visible=false;emptyRoster.Visible=true;}else{roster.Visible=true;emptyRoster.Visible=false;}
  emptyChat.Visible=chatList.Controls.Count==0;
  if(emptyChat.Visible)emptyChat.BringToFront();
  join.Text=online?"离开小队":busy?"取消连接":"加入小队";Accent(join,online?rose:mint);
  name.Enabled=!online&&!busy;
  if(profiles!=null)profiles.Enabled=!online&&!busy;
  if(import!=null)import.Enabled=!online&&!busy;
  manage.Enabled=!online&&!busy;encoder.Enabled=!online&&!busy;
  rename.Visible=online&&hosting;
  mic.Enabled=listen.Enabled=share.Enabled=line.Enabled=send.Enabled=imageButton.Enabled=online;
  for(int i=0;i<5;i++){
   var n=peers.Values.Count(p=>I(p,"ch")==i)+(online&&i==ch?1:0);
   var cb=squad[i] as ChannelButton;if(cb!=null){cb.Text=rooms[i];cb.Count=n+"/30";cb.Active=(ch==i);cb.BackColor=pane;cb.Invalidate();}
  }
  header.Text=rooms[ch];
  RebuildCards();
  roster.BeginUpdate();roster.Items.Clear();
  if(online)roster.Items.Add(new Row{id=own,name=nickname,label=nickname,cast=sharing,status=(live?(ptt.Checked?"按住说话":"开麦"):"静音")+(sharing?" · 共享中":"")+(hearing?"":" · 已闭听")});
  foreach(var p in peers.Values.Where(p=>I(p,"ch")==ch).OrderByDescending(p=>B(p,"screen")).ThenBy(p=>S(p,"name"))){
   bool cast=B(p,"screen");string id=S(p,"id");
   roster.Items.Add(new Row{id=id,name=S(p,"name"),cast=cast,label=S(p,"name"),status=PeerStatus(p)});
  }
  roster.EndUpdate();onlineHeader.Text="在线 - "+roster.Items.Count;
  summary.Text=online?roster.Items.Count+" 人在队  ·  "+peers.Values.Count(p=>I(p,"ch")==ch&&B(p,"screen"))+" 路可观看":"加入后显示队友和共享画面";
  if(srvTitle!=null){string sn="";foreach(var sv in servers)if(S(sv,"id")==current)sn=S(sv,"name");srvTitle.Text=sn==""?"未选择服务器":sn;}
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
    RebuildServerRail();LoadChatForCurrent();
    if(S(o,"warning")!="")Tell(S(o,"warning"));else if(current!="preview"){hint.ForeColor=sub;hint.Text="选择小队并加入，麦克风和屏幕共享默认关闭。";}break;
   case "hello":own=S(o,"id");break;
   case "joined":
    online=true;busy=false;hosting=B(o,"owner");peers.Clear();imgAssembler.Reset();LoadChatForCurrent(true);ShowSide(false);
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
    online=busy=hosting=sharing=live=testing=false;watched="";peers.Clear();status.Text="●  未连接";status.ForeColor=sub;codec.Text="";imgAssembler.Reset();ShowSide(false);break;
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
  main.Visible=!yes;sidebar.Visible=!yes;settings.Visible=yes;
  if(yes){RefreshImageCacheInfo();RefreshChatCacheInfo();}else Apply();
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
  L(p,"门限 dB",150,238,90,25,sub);gate=Num(p,150,268,-65,0,-48);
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
  Box(p,512,584,384,1,chip);
  L(p,"聊天记录（本地）",512,596,384,28,text,16,true);
  chatInfo=L(p,"",512,630,384,24,sub,13);
  Btn(p,"打开记录目录",512,660,184,36,OpenChatCacheDir);
  Btn(p,"清空聊天记录",706,660,190,36,ClearChatHistory);
  L(p,"文字、图片引用和时间全部缓存在本机（每个服务器最多保留最近 300 条）；服务器不保存聊天历史。清空记录不会删除图片缓存文件。",512,704,384,54,sub,12);
  agc.CheckedChanged+=delegate{Apply();UpdateUI();};ptt.CheckedChanged+=delegate{Apply();UpdateUI();};gain.ValueChanged+=delegate{Apply();};gate.ValueChanged+=delegate{Apply();};
  output.SelectionChangeCommitted+=delegate{RememberOutputIntent();Apply();};input.SelectionChangeCommitted+=delegate{RememberInputIntent();Apply();};
 }
 Island(string snap){
  snapshot=snap;AutoScaleMode=AutoScaleMode.None;BackColor=ink;ForeColor=text;Font=F(14);DoubleBuffered=true;
  Text="音岛 SoundIsle";StartPosition=FormStartPosition.CenterScreen;ClientSize=new Size(1320,820);
  FormBorderStyle=FormBorderStyle.FixedSingle;MaximizeBox=false;Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
  var top=Box(this,0,0,1320,56,railBg);
  var mark=Box(top,14,9,36,38,railBg);
  mark.Paint+=delegate(object s,PaintEventArgs e){var g=e.Graphics;g.SmoothingMode=SmoothingMode.AntiAlias;
   using(var pen=new Pen(mint,3.5f){StartCap=LineCap.Round,EndCap=LineCap.Round}){
    int[] heights={7,16,28,12,21,8};for(int i=0;i<6;i++)g.DrawLine(pen,5+5*i,19-heights[i]/2,5+5*i,19+heights[i]/2);
   }};
  L(top,"音岛",56,8,58,38,text,21,true);L(top,"SOUNDISLE",116,16,120,24,sub,10,true);
  status=L(top,"●  未连接",250,11,110,34,sub,13,true);
  hint=L(top,"选择频道并加入小队，麦克风和屏幕共享默认关闭。",372,11,560,34,sub,12);
  Btn(top,"设置",1032,10,100,36,delegate{ShowSettings(!settings.Visible);});
  update=Btn(top,"检查更新",1140,10,150,36,UpdateButtonClick);
  rail=Box(this,0,57,68,763,railBg);
  var left=Box(this,68,57,240,763,pane);
  srvTitle=L(left,"未选择服务器",14,12,184,28,text,17,true);
  manage=BtnS(left,"⋯",198,12,30,28,Manage);
  tag=L(left,"",14,40,212,22,mint,12);
  var banner=new BannerPanel{Location=new Point(12,68),Size=new Size(216,86),BackColor=pane,Title="音岛 · 小队语音",Sub="开黑 / 屏幕共享 / 清晰语音"};
  left.Controls.Add(banner);
  L(left,"语音频道",16,168,200,22,sub,12,true);
  for(int i=0;i<5;i++){int j=i;squad[i]=Place(left,new ChannelButton{Text=rooms[i],Count="0/30",Active=false,BackColor=pane,ForeColor=text,Font=F(13,true)},10,194+i*40,220,36);squad[i].Click+=delegate{SelectRoom(j);};}
  L(left,"点击频道切换小队；语音只在本小队内播放。",16,406,208,36,sub,11);
  L(left,"我的昵称",16,452,200,22,sub,11,true);
  name=Edit(left,14,476,212,14);name.Text="玩家";
  name.KeyDown+=delegate(object s,KeyEventArgs e){if(e.KeyCode==Keys.Enter){e.SuppressKeyPress=true;ToggleJoin();}};
  L(left,"房间聊天全房间可见；图片只缓存在本机。",16,520,208,36,sub,11);
  mic=BtnS(left,"",14,636,102,36,delegate{Apply();Post(new{t="mic"});});
  listen=BtnS(left,"",128,636,98,36,delegate{Post(new{t="deaf"});});
  join=Btn(left,"加入小队",14,684,212,40,ToggleJoin);
  profiles=Pick(this,-300,-300,10);profiles.Visible=false;
  main=Box(this,308,57,762,763,ink);
  var hd=Box(main,0,0,762,74,pane);
  header=L(hd,rooms[ch],18,8,180,34,text,22,true);
  rename=BtnS(hd,"改队名",198,12,58,28,delegate{var v=Prompt("小队名称（最多 12 个字）",rooms[ch]);if(v!="")Post(new{t="rename",ch=ch,text=v});});
  summary=L(hd,"",18,42,240,22,sub,12);
  stat=L(hd,"",268,6,252,20,mint,12,true);
  rxstat=L(hd,"",268,26,252,20,sub,12);
  codec=L(hd,"",268,46,252,20,purple,12,true);
  share=BtnS(hd,"共享屏幕",534,18,96,36,Share);
  quality=Pick(hd,638,20,114,"720p / 60","1080p / 60","720p / 90 试验","1080p / 90 试验","720p / 30");quality.Font=F(12);
  quality.SelectionChangeCommitted+=delegate{Post(new{t="quality",quality=Quality()});};
  cardList=Place(main,new FlowLayoutPanel{BackColor=ink,AutoScroll=true,WrapContents=true,FlowDirection=FlowDirection.LeftToRight,Padding=new Padding(14,12,8,4)},10,78,742,180);
  emptyCards=L(main,"加入小队后显示成员卡片",20,90,720,144,sub,14);emptyCards.BackColor=ink;emptyCards.TextAlign=ContentAlignment.MiddleCenter;emptyCards.BringToFront();
  L(main,"房间聊天",18,262,110,24,text,15,true);
  L(main,"全房间可见",112,264,220,22,sub,11);
  chatList=Place(main,new FlowLayoutPanel{BackColor=ink,AutoScroll=true,FlowDirection=FlowDirection.TopDown,WrapContents=false,Padding=new Padding(6,2,6,6)},10,288,742,410);
  emptyChat=L(main,"还没有消息，发一条打个招呼吧",24,300,714,386,sub,14);emptyChat.BackColor=ink;emptyChat.TextAlign=ContentAlignment.MiddleCenter;emptyChat.BringToFront();
  var comp=Box(main,0,706,762,57,pane);
  L(comp,"发送至  房间聊天",14,2,300,18,sub,10);
  line=Edit(comp,14,22,624,300);
  imageButton=BtnS(comp,"图片",646,21,48,34,PickImage);
  send=BtnS(comp,"发送",700,21,48,34,SendChat);
  line.KeyDown+=delegate(object s,KeyEventArgs e){
   if(e.Control&&e.KeyCode==Keys.V){try{if(Clipboard.ContainsImage()){e.SuppressKeyPress=true;SendClipboardImage();return;}}catch{}}
   if(e.KeyCode==Keys.Enter){e.SuppressKeyPress=true;SendChat();}
  };
  sidebar=Box(this,1070,57,250,763,pane);
  onlineHeader=L(sidebar,"在线 - 0",16,14,200,26,mint,14,true);
  roster=Place(sidebar,new ListBox{BackColor=pane,ForeColor=text,BorderStyle=BorderStyle.None,IntegralHeight=false,DrawMode=DrawMode.OwnerDrawFixed,ItemHeight=48,Font=F(13),SelectionMode=SelectionMode.None},0,48,248,700);
  roster.DrawItem+=delegate(object s,DrawItemEventArgs e){
   if(e.Index<0)return;var row=roster.Items[e.Index] as Row;if(row==null)return;
   using(var b=new SolidBrush(pane))e.Graphics.FillRectangle(b,e.Bounds);
   using(var b2=new SolidBrush(AvatarColor(row.name)))e.Graphics.FillEllipse(b2,e.Bounds.X+10,e.Bounds.Y+10,28,28);
   using(var f=new Font("Microsoft YaHei UI",12,FontStyle.Bold,GraphicsUnit.Pixel))TextRenderer.DrawText(e.Graphics,InitialOf(row.name),f,new Rectangle(e.Bounds.X+10,e.Bounds.Y+10,28,28),Color.White,TextFormatFlags.HorizontalCenter|TextFormatFlags.VerticalCenter);
   TextRenderer.DrawText(e.Graphics,row.label,Font,new Rectangle(e.Bounds.X+46,e.Bounds.Y+5,196,20),row.cast?mint:text,TextFormatFlags.VerticalCenter|TextFormatFlags.EndEllipsis|TextFormatFlags.NoPrefix);
   using(var f2=new Font("Microsoft YaHei UI",11,FontStyle.Regular,GraphicsUnit.Pixel))TextRenderer.DrawText(e.Graphics,row.status,f2,new Rectangle(e.Bounds.X+46,e.Bounds.Y+24,196,18),sub,TextFormatFlags.VerticalCenter|TextFormatFlags.EndEllipsis|TextFormatFlags.NoPrefix);
  };
  emptyRoster=L(sidebar,"加入后显示在线成员",16,60,218,120,sub,13);emptyRoster.BackColor=pane;emptyRoster.TextAlign=ContentAlignment.MiddleCenter;emptyRoster.BringToFront();
  settings=Box(this,308,57,1012,763,pane);settings.Visible=false;
  BuildSettings();
  hearing=true;RebuildServerRail();ShowSide(false);UpdateUI();
  if(snapshot!=""){
   string view=Environment.GetEnvironmentVariable("SOUNDISLE_SNAPSHOT_VIEW");
   if(view=="settings")ShowSettings(true);
   else if(view=="chat"&&Environment.GetEnvironmentVariable("SOUNDISLE_SNAPSHOT_DEMO")=="1")SeedChatDemo();
  }
  Shown+=delegate{
   try{int dark=1;DwmSetWindowAttribute(Handle,20,ref dark,4);try{DwmSetWindowAttribute(Handle,19,ref dark,4);}catch{}}catch{}
   if(!(snapshot!=""&&Environment.GetEnvironmentVariable("SOUNDISLE_SNAPSHOT_NO_CORE")=="1"))Start();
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
