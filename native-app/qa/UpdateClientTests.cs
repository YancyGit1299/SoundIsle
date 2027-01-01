using System;
using System.Collections.Generic;
using System.IO;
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
 }
 static void Main(string[] args) {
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
  try { RunPure(); }
  catch (Exception ex) {
   Console.WriteLine("HARNESS_EXCEPTION " + ex.GetType().FullName + " :: " + ex.Message);
   Environment.ExitCode = 9; return;
  }
  Console.WriteLine("{\"passed\":" + passed + ",\"failed\":" + failed + "}");
  Environment.ExitCode = failed == 0 ? 0 : 1;
 }
}
