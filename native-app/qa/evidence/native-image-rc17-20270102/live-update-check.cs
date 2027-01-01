using System;
class LiveCheck {
 static int Main(string[] a){
  try{
   string current=a[0];
   UpdateManifest m=UpdateClient.CheckForUpdate(current);
   Console.WriteLine("CURRENT="+current+" SOURCE="+(m==null?"":m.SourceUrl)+" FOUND="+(m==null?"none":m.Version));
   if(m!=null && m.IsNewerThan(current)){
    UpdateAsset asset; bool isPatch;
    asset=UpdateClient.SelectAsset(m,current,out isPatch);
    Console.WriteLine("ASSET="+(asset==null?"null":asset.File)+" bytes="+(asset==null?0:asset.Bytes)+" sha="+(asset==null?"":asset.Sha256)+" isPatch="+isPatch+" urls="+(asset==null?"":string.Join(" | ",asset.Urls.ToArray())));
    if(asset!=null && a.Length>1){
     UpdateClient.DownloadVerified(asset,a[1],null);
     Console.WriteLine("DOWNLOAD_OK bytes="+new System.IO.FileInfo(a[1]).Length);
    }
   }
   return 0;
  }catch(Exception e){ Console.WriteLine("ERR "+e.GetType().Name+": "+e.Message); return 2; }
 }
}
