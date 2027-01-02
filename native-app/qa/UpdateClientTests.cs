using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Text;
using System.Web.Script.Serialization;

class UpdateClientTests {
 static int passed, failed;
 static void Check(string name, bool ok, string detail) {
  if (ok) passed++; else failed++;
  Console.WriteLine((ok ? "PASS " : "FAIL ") + name + (ok || string.IsNullOrEmpty(detail) ? "" : " :: " + detail));
 }
 static string Sha(char c) { return new string(c, 64); }
 static string FilesJson(params string[] extra) {
  StringBuilder sb = new StringBuilder();
  string[] names = new string[] { "SoundIsle.exe", "SoundCore.exe", "LoopbackCapture.exe", "ffmpeg.exe", "libopus.dll", "VERSION", "SHA256SUMS", "Update-SoundIsle.ps1" };
  for (int i = 0; i < names.Length; i++) {
   if (i > 0) sb.Append(",");
   sb.Append("\"" + names[i] + "\":{\"bytes\":1,\"sha256\":\"" + Sha('a') + "\"}");
  }
  for (int i = 0; i < extra.Length; i++) {
   string e = extra[i];
   if (e.StartsWith("RAW:")) sb.Append("," + e.Substring(4));
  }
  return sb.ToString();
 }
 static string Manifest(string version, string patches, string files, string minUpdater, string fullUrl, string fullSha, string fullBytes) {
  return "{\"schema\":1,\"product\":\"SoundIsle\",\"channel\":\"native-win-x64\",\"version\":\"" + version +
   "\",\"notes\":\"test notes\",\"publishedAt\":\"2027-01-02T00:00:00Z\",\"minUpdaterVersion\":\"" + minUpdater +
   "\",\"full\":{\"file\":\"full.zip\",\"bytes\":" + fullBytes + ",\"sha256\":\"" + fullSha + "\",\"urls\":[\"" + fullUrl + "\"]},\"patches\":[" + patches + "],\"files\":{" + files + "}}";
 }
 static string BaseManifest(string version) {
  return Manifest(version, "", FilesJson(), "0.2.0-rc.16", "https://example.com/full.zip", Sha('b'), "10");
 }
 static bool Throws(Action a) {
  try { a(); return false; } catch (UpdateException) { return true; } catch { return false; }
 }
 static void RunPure() {
  Check("version rc.15 < rc.16", UpdateVersion.Compare("0.2.0-rc.15", "0.2.0-rc.16") < 0, "");
  Check("version rc.9 < rc.10", UpdateVersion.Compare("0.2.0-rc.9", "0.2.0-rc.10") < 0, "");
  Check("version rc.16 < release", UpdateVersion.Compare("0.2.0-rc.16", "0.2.0") < 0, "");
  Check("version 0.2.0 < 0.2.1", UpdateVersion.Compare("0.2.0", "0.2.1") < 0, "");
  Check("version equal", UpdateVersion.Compare("0.2.0-rc.16", "0.2.0-rc.16") == 0, "");
  Check("version invalid rejected", !UpdateVersion.IsValid("0.2.0-rc.") && Throws(delegate { UpdateVersion.Compare("bad", "0.2.0-rc.16"); }), "");
  Check("URL https allowed", UpdateClient.IsAllowedUrl("https://wwryuyin.online/updates/native/latest.json"), "");
  Check("URL plain http rejected", !UpdateClient.IsAllowedUrl("http://example.com/a.zip"), "");
  Check("safe filename rejects traversal", !UpdateClient.IsSafeFileNameForTest("../evil.exe") && !UpdateClient.IsSafeFileNameForTest("a/b.exe") && !UpdateClient.IsSafeFileNameForTest("SoundIsle.team"), "");
  Check("safe filename accepts Chinese docs", UpdateClient.IsSafeFileNameForTest("使用说明.txt"), "");

  UpdateManifest m = UpdateClient.ParseManifest(BaseManifest("0.2.0-rc.17"), "https://example.com/latest.json");
  Check("parse manifest", m.Version == "0.2.0-rc.17" && m.Files.Count == 8 && m.Patches.Count == 0 && m.Full.Bytes == 10, "");
  Check("manifest newer", m.IsNewerThan("0.2.0-rc.16"), "");
  bool isPatch;
  UpdateAsset a = UpdateClient.SelectAsset(m, "0.2.0-rc.16", out isPatch);
  Check("select full when no patch", a != null && !isPatch && a.Sha256 == Sha('b'), "");
  Check("equal version is not an update", UpdateClient.SelectAsset(m, "0.2.0-rc.17", out isPatch) == null && !isPatch, "");
  Check("older manifest is not an update", UpdateClient.SelectAsset(UpdateClient.ParseManifest(BaseManifest("0.2.0-rc.15"), "x"), "0.2.0-rc.16", out isPatch) == null, "");

  string patch = "{\"from\":[\"0.2.0-rc.16\"],\"file\":\"patch.zip\",\"bytes\":5,\"sha256\":\"" + Sha('c') + "\",\"urls\":[\"https://example.com/patch.zip\"]}";
  UpdateManifest mp = UpdateClient.ParseManifest(Manifest("0.2.0-rc.17", patch, FilesJson(), "0.2.0-rc.16", "https://example.com/full.zip", Sha('b'), "10"), "x");
  UpdateAsset pa = UpdateClient.SelectAsset(mp, "0.2.0-rc.16", out isPatch);
  Check("select incremental patch first", pa != null && isPatch && pa.Sha256 == Sha('c') && pa.Bytes == 5, "");
  string patchOther = "{\"from\":[\"0.2.0-rc.17\"],\"file\":\"patch.zip\",\"bytes\":5,\"sha256\":\"" + Sha('c') + "\",\"urls\":[\"https://example.com/patch.zip\"]}";
  UpdateManifest mfo = UpdateClient.ParseManifest(Manifest("0.2.0-rc.17", patchOther, FilesJson(), "0.2.0-rc.14", "https://example.com/full.zip", Sha('b'), "10"), "x");
  UpdateAsset fa = UpdateClient.SelectAsset(mfo, "0.2.0-rc.16", out isPatch);
  Check("fallback to full when from does not match", fa != null && !isPatch && fa.Sha256 == Sha('b'), "");

  UpdateManifest mu = UpdateClient.ParseManifest(Manifest("0.2.0-rc.18", "", FilesJson(), "0.2.0-rc.17", "https://example.com/full.zip", Sha('b'), "10"), "x");
  Check("min updater enforced", UpdateClient.RequiresNewerUpdater(mu, "0.2.0-rc.16") && Throws(delegate { UpdateClient.SelectAsset(mu, "0.2.0-rc.16", out isPatch); }), "");

  Check("reject HTTP asset URL", Throws(delegate { UpdateClient.ParseManifest(Manifest("0.2.0-rc.17", "", FilesJson(), "0.2.0-rc.16", "http://example.com/full.zip", Sha('b'), "10"), "x"); }), "");
  Check("reject bad schema", Throws(delegate { UpdateClient.ParseManifest(BaseManifest("0.2.0-rc.17").Replace("\"schema\":1", "\"schema\":2"), "x"); }), "");
  Check("reject wrong product", Throws(delegate { UpdateClient.ParseManifest(BaseManifest("0.2.0-rc.17").Replace("\"product\":\"SoundIsle\"", "\"product\":\"Other\""), "x"); }), "");
  Check("reject wrong channel", Throws(delegate { UpdateClient.ParseManifest(BaseManifest("0.2.0-rc.17").Replace("native-win-x64", "other"), "x"); }), "");
  Check("reject bad SHA", Throws(delegate { UpdateClient.ParseManifest(Manifest("0.2.0-rc.17", "", FilesJson(), "0.2.0-rc.16", "https://example.com/full.zip", "xyz", "10"), "x"); }), "");
  Check("reject missing critical file", Throws(delegate { UpdateClient.ParseManifest(Manifest("0.2.0-rc.17", "", "{\"SoundIsle.exe\":{\"bytes\":1,\"sha256\":\"" + Sha('a') + "\"}}", "0.2.0-rc.16", "https://example.com/full.zip", Sha('b'), "10"), "x"); }), "");
  Check("reject team file in manifest", Throws(delegate { UpdateClient.ParseManifest(Manifest("0.2.0-rc.17", "", FilesJson("RAW:\"SoundIsle.team\":{\"bytes\":1,\"sha256\":\"" + Sha('a') + "\"}"), "0.2.0-rc.16", "https://example.com/full.zip", Sha('b'), "10"), "x"); }), "");
  Check("reject traversal file in manifest", Throws(delegate { UpdateClient.ParseManifest(Manifest("0.2.0-rc.17", "", FilesJson("RAW:\"../SoundIsle.exe\":{\"bytes\":1,\"sha256\":\"" + Sha('a') + "\"}"), "0.2.0-rc.16", "https://example.com/full.zip", Sha('b'), "10"), "x"); }), "");
  Check("reject invalid patch from", Throws(delegate { UpdateClient.ParseManifest(Manifest("0.2.0-rc.17", "{\"from\":[\"bad\"],\"file\":\"p.zip\",\"bytes\":1,\"sha256\":\"" + Sha('c') + "\",\"urls\":[\"https://example.com/p.zip\"]}", FilesJson(), "0.2.0-rc.16", "https://example.com/full.zip", Sha('b'), "10"), "x"); }), "");

  string tmp = Path.Combine(Path.GetTempPath(), "soundisle-update-meta-" + Guid.NewGuid().ToString("N") + ".json");
  try {
   UpdateClient.WriteApplyMetadata(m, "0.2.0-rc.16", false, tmp);
   string text = File.ReadAllText(tmp, Encoding.UTF8);
   Dictionary<string, object> root = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(text);
   Dictionary<string, object> files = root["files"] as Dictionary<string, object>;
   Check("metadata JSON has files map", root["version"].ToString() == "0.2.0-rc.17" && root["mode"].ToString() == "full" && files != null && files.Count == 8 && files.ContainsKey("SoundIsle.exe"), text);
  } finally { try { if (File.Exists(tmp)) File.Delete(tmp); } catch { } }

  // rc.18: fetch helper discovery and argument formatting (pure; no helper runs).
  Check("fetch helper absent by default", UpdateClient.ResolveFetchHelperForTest() == null, "");
  string dummy = Path.Combine(Path.GetTempPath(), "soundisle-fake-helper-" + Guid.NewGuid().ToString("N") + ".exe");
  File.WriteAllText(dummy, "not a real helper");
  string oldFetcher = Environment.GetEnvironmentVariable("SOUNDISLE_UPDATE_FETCHER");
  string oldUse = Environment.GetEnvironmentVariable("SOUNDISLE_UPDATE_USE_FETCHER");
  try {
   Environment.SetEnvironmentVariable("SOUNDISLE_UPDATE_FETCHER", dummy);
   Environment.SetEnvironmentVariable("SOUNDISLE_UPDATE_USE_FETCHER", null);
   string resolved = UpdateClient.ResolveFetchHelperForTest();
   Check("fetch helper honors env path", resolved != null && string.Equals(resolved, Path.GetFullPath(dummy), StringComparison.OrdinalIgnoreCase), resolved);
   Environment.SetEnvironmentVariable("SOUNDISLE_UPDATE_USE_FETCHER", "0");
   Check("fetch helper disabled by env", UpdateClient.ResolveFetchHelperForTest() == null, "");
   Environment.SetEnvironmentVariable("SOUNDISLE_UPDATE_USE_FETCHER", null);
   Environment.SetEnvironmentVariable("SOUNDISLE_UPDATE_FETCHER", Path.Combine(Path.GetTempPath(), "soundisle-missing-" + Guid.NewGuid().ToString("N") + ".exe"));
   Check("missing fetch helper falls back", UpdateClient.ResolveFetchHelperForTest() == null, "");
   Environment.SetEnvironmentVariable("SOUNDISLE_UPDATE_FETCHER", dummy);
   string helperArgs = UpdateClient.FetchHelperArgumentsForTest("https://wwryuyin.online/updates/native/latest.json", "C:\\Temp\\a b\\out.json", 15, 2097152);
   Check("fetch helper args quoted", helperArgs == "--fetch https://wwryuyin.online/updates/native/latest.json \"C:\\Temp\\a b\\out.json\" 15 2097152", helperArgs);
   string helperArgsPlain = UpdateClient.FetchHelperArgumentsForTest("https://example.com/x.json", "C:\\Temp\\out.json", 600, 5900583);
   Check("fetch helper args plain", helperArgsPlain == "--fetch https://example.com/x.json C:\\Temp\\out.json 600 5900583", helperArgsPlain);
  } finally {
   Environment.SetEnvironmentVariable("SOUNDISLE_UPDATE_FETCHER", oldFetcher);
   Environment.SetEnvironmentVariable("SOUNDISLE_UPDATE_USE_FETCHER", oldUse);
   try { if (File.Exists(dummy)) File.Delete(dummy); } catch { }
  }
 }

 // Minimal stand-in for `SoundCore.exe --fetch`, used only by the QA script so
 // the C# helper path can be exercised without building the Go core. The
 // compiled test exe is pointed at via SOUNDISLE_UPDATE_FETCHER (or copied to
 // SoundCore.exe next to itself for the default-discovery check).
 //   FAKE_HELPER_LOG=<file>   append "<url>|exit=<code>" per invocation
 //   FAKE_HELPER_FAIL=1       always fail with exit 3
 //   URL containing /helper-fail  fail that one URL with exit 3
 static int FakeFetch(string[] args) {
  if (args.Length < 3) { Console.Error.WriteLine("usage: --fetch <url> <outputPath> [timeoutSeconds] [maxBytes]"); return 2; }
  string url = args[1], output = args[2];
  string logPath = Environment.GetEnvironmentVariable("FAKE_HELPER_LOG");
  int code = 0;
  string err = "";
  try {
   int timeoutMs = 20000;
   long maxBytes = 160L * 1024 * 1024;
   if (args.Length > 3) timeoutMs = int.Parse(args[3], System.Globalization.CultureInfo.InvariantCulture) * 1000;
   if (args.Length > 4) maxBytes = long.Parse(args[4], System.Globalization.CultureInfo.InvariantCulture);
   if (Environment.GetEnvironmentVariable("FAKE_HELPER_FAIL") == "1" || url.IndexOf("/helper-fail", StringComparison.Ordinal) >= 0) {
    err = "simulated helper failure";
    code = 3;
   } else {
    HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
    req.Method = "GET";
    req.UserAgent = "SoundIsleUpdater/1.0";
    req.Timeout = timeoutMs;
    req.ReadWriteTimeout = timeoutMs;
    using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse()) {
     if ((int)resp.StatusCode < 200 || (int)resp.StatusCode >= 300) throw new Exception("HTTP " + (int)resp.StatusCode);
     string dir = Path.GetDirectoryName(output);
     if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
     string tmp = output + ".tmp";
     long total = resp.ContentLength, done = 0;
     int n;
     byte[] buf = new byte[65536];
     using (Stream input = resp.GetResponseStream())
     using (FileStream fs = new FileStream(tmp, FileMode.Create, FileAccess.Write, FileShare.None)) {
      while ((n = input.Read(buf, 0, buf.Length)) > 0) {
       if (done + n > maxBytes) throw new Exception("response too large");
       fs.Write(buf, 0, n);
       done += n;
      }
     }
     if (File.Exists(output)) File.Delete(output);
     File.Move(tmp, output);
     Console.WriteLine("P " + done + " " + (total > 0 ? total : -1));
    }
   }
  } catch (Exception ex) {
   err = ex.Message.Replace('\r', ' ').Replace('\n', ' ');
   code = 4;
  }
  if (logPath != null) { try { File.AppendAllText(logPath, url + "|exit=" + code + "\n"); } catch { } }
  if (code != 0) { Console.Error.WriteLine(err); return code; }
  return 0;
 }

 static void Main(string[] args) {
  if (args.Length >= 3 && args[0] == "--fetch") {
   Environment.ExitCode = FakeFetch(args);
   return;
  }
  if (args.Length == 2 && args[0] == "--check") {
   try {
    UpdateManifest m = UpdateClient.CheckForUpdate(args[1]);
    Console.WriteLine("CHECK_OK " + m.Version + " " + m.SourceUrl);
    return;
   } catch (Exception ex) {
    Console.WriteLine("CHECK_ERR " + ex.Message.Replace('\r', ' ').Replace('\n', ' '));
    Environment.ExitCode = 2; return;
   }
  }
  if (args.Length == 6 && args[0] == "--download") {
   try {
    UpdateAsset a = new UpdateAsset();
    foreach (string u in args[1].Split(new char[] { ';' }, StringSplitOptions.RemoveEmptyEntries)) a.Urls.Add(u);
    a.Sha256 = args[2]; a.Bytes = long.Parse(args[3]); a.File = "test.zip";
    int progressCalls = 0;
    UpdateClient.DownloadVerified(a, args[4], delegate(long done, long total) { progressCalls++; });
    Console.WriteLine("DOWNLOAD_OK bytes=" + new FileInfo(args[4]).Length + " progressCalls=" + progressCalls + " expectedBytes=" + args[5]);
    return;
   } catch (Exception ex) {
    Console.WriteLine("DOWNLOAD_ERR " + ex.Message.Replace('\r', ' ').Replace('\n', ' '));
    Environment.ExitCode = 3; return;
   }
  }
  if (args.Length == 3 && args[0] == "--live") {
   try {
    string current = args[1];
    string outDir = args[2];
    UpdateManifest m = UpdateClient.CheckForUpdate(current);
    Console.WriteLine("CHECK_OK " + m.Version + " " + m.SourceUrl);
    bool isPatch;
    UpdateAsset a = UpdateClient.SelectAsset(m, current, out isPatch);
    if (a == null) {
     Console.WriteLine("UP_TO_DATE current=" + current + " manifest=" + m.Version);
     return;
    }
    Console.WriteLine("ASSET file=" + a.File + " bytes=" + a.Bytes + " sha256=" + a.Sha256 + " patch=" + (isPatch ? "true" : "false") + " urls=" + a.Urls.Count);
    Directory.CreateDirectory(outDir);
    string dest = Path.Combine(outDir, "live-download.bin");
    int progressCalls = 0;
    long firstDone = -1, firstTotal = -1, lastDone = -1, lastTotal = -1;
    UpdateClient.DownloadVerified(a, dest, delegate(long done, long total) {
     if (progressCalls == 0) { firstDone = done; firstTotal = total; }
     lastDone = done; lastTotal = total; progressCalls++;
    });
    long bytes = new FileInfo(dest).Length;
    string sha = UpdateClient.Sha256File(dest);
    Console.WriteLine("PROGRESS calls=" + progressCalls + " first=" + firstDone + "/" + firstTotal + " last=" + lastDone + "/" + lastTotal);
    Console.WriteLine("DOWNLOAD_OK bytes=" + bytes + " sha256=" + sha + " expectedBytes=" + a.Bytes + " expectedSha256=" + a.Sha256);
    Console.WriteLine("DOWNLOAD_MATCH bytes=" + (bytes == a.Bytes ? "true" : "false") + " sha256=" + (string.Equals(sha, a.Sha256, StringComparison.OrdinalIgnoreCase) ? "true" : "false"));
    return;
   } catch (Exception ex) {
    Console.WriteLine("LIVE_ERR " + ex.Message.Replace('\r', ' ').Replace('\n', ' '));
    Environment.ExitCode = 4; return;
   }
  }
  try { RunPure(); }
  catch (Exception ex) {
   Console.WriteLine("HARNESS_EXCEPTION " + ex.GetType().FullName + " :: " + ex.Message);
   Environment.ExitCode = 9; return;
  }
  Console.WriteLine("{\"passed\":" + passed + ",\"failed\":" + failed + "}");
  Environment.ExitCode = failed == 0 ? 0 : 1;
 }
}
