using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Cache;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;

// Self-update support for the Windows native client (rc.16+).
//
// Manifest: native-update.json (schema 1), served from the Aliyun web host as
// the primary source and mirrored as a GitHub Release asset as fallback.
// Every package/URL is covered by an HTTPS URL and a SHA-256 digest. The apply
// step itself runs in Update-SoundIsle.ps1 after the UI exits; this file only
// parses manifests, selects a patch/full asset, and downloads+verifies it.
public class UpdateException : Exception {
 public UpdateException(string message) : base(message) { }
}

public static class UpdateVersion {
 sealed class Parsed {
  public int Major, Minor, Patch;
  public string[] Pre;
 }
 static readonly Regex Pattern = new Regex(@"^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*))?$", RegexOptions.CultureInvariant);
 static Parsed Parse(string value) {
  if (string.IsNullOrEmpty(value)) throw new UpdateException("版本号为空");
  Match m = Pattern.Match(value.Trim());
  if (!m.Success) throw new UpdateException("无效版本号：" + value);
  Parsed p = new Parsed();
  if (!int.TryParse(m.Groups[1].Value, NumberStyles.None, CultureInfo.InvariantCulture, out p.Major) ||
      !int.TryParse(m.Groups[2].Value, NumberStyles.None, CultureInfo.InvariantCulture, out p.Minor) ||
      !int.TryParse(m.Groups[3].Value, NumberStyles.None, CultureInfo.InvariantCulture, out p.Patch)) {
   throw new UpdateException("无效版本号：" + value);
  }
  p.Pre = m.Groups[4].Success ? m.Groups[4].Value.Split(new char[] { '.', '-' }, StringSplitOptions.RemoveEmptyEntries) : new string[0];
  return p;
 }
 public static bool IsValid(string value) {
  try { Parse(value); return true; } catch (UpdateException) { return false; }
 }
 static int CompareToken(string a, string b) {
  long na, nb;
  bool ia = long.TryParse(a, NumberStyles.None, CultureInfo.InvariantCulture, out na);
  bool ib = long.TryParse(b, NumberStyles.None, CultureInfo.InvariantCulture, out nb);
  if (ia && ib) return na.CompareTo(nb);
  if (ia != ib) return ia ? -1 : 1;
  return string.Compare(a, b, StringComparison.OrdinalIgnoreCase);
 }
 public static int Compare(string a, string b) {
  Parsed pa = Parse(a), pb = Parse(b);
  int c = pa.Major.CompareTo(pb.Major); if (c != 0) return c;
  c = pa.Minor.CompareTo(pb.Minor); if (c != 0) return c;
  c = pa.Patch.CompareTo(pb.Patch); if (c != 0) return c;
  if (pa.Pre.Length == 0 && pb.Pre.Length == 0) return 0;
  if (pa.Pre.Length == 0) return 1;
  if (pb.Pre.Length == 0) return -1;
  int n = Math.Min(pa.Pre.Length, pb.Pre.Length);
  for (int i = 0; i < n; i++) {
   c = CompareToken(pa.Pre[i], pb.Pre[i]);
   if (c != 0) return c;
  }
  return pa.Pre.Length.CompareTo(pb.Pre.Length);
 }
 public static bool IsNewer(string candidate, string current) {
  return Compare(candidate, current) > 0;
 }
}

public class UpdateFileInfo {
 public string Name;
 public long Bytes;
 public string Sha256;
}

public class UpdateAsset {
 public string File;
 public long Bytes;
 public string Sha256;
 public List<string> Urls = new List<string>();
}

public class UpdatePatch {
 public string File;
 public long Bytes;
 public string Sha256;
 public List<string> From = new List<string>();
 public List<string> Urls = new List<string>();
 public bool AppliesTo(string version) {
  for (int i = 0; i < From.Count; i++) {
   try { if (UpdateVersion.Compare(From[i], version) == 0) return true; } catch (UpdateException) { }
  }
  return false;
 }
}

public class UpdateManifest {
 public int Schema;
 public string Product, Channel, Version, Notes, PublishedAt, MinUpdaterVersion, SourceUrl;
 public UpdateAsset Full;
 public List<UpdatePatch> Patches = new List<UpdatePatch>();
 public Dictionary<string, UpdateFileInfo> Files = new Dictionary<string, UpdateFileInfo>(StringComparer.OrdinalIgnoreCase);
 public bool IsNewerThan(string current) {
  return UpdateVersion.IsNewer(Version, current);
 }
}

public static class UpdateClient {
 public const int Schema = 1;
 public const string Product = "SoundIsle";
 public const string Channel = "native-win-x64";
 public static readonly string[] DefaultManifestUrls = new string[] {
  "https://wwryuyin.online/updates/native/latest.json",
  "https://github.com/YancyGit1299/SoundIsle/releases/latest/download/native-update.json"
 };
 static readonly string[] RequiredFiles = new string[] {
  "SoundIsle.exe", "SoundCore.exe", "LoopbackCapture.exe", "ffmpeg.exe", "libopus.dll",
  "VERSION", "SHA256SUMS", "Update-SoundIsle.ps1"
 };
 static readonly Regex ShaPattern = new Regex(@"^[0-9a-fA-F]{64}$", RegexOptions.CultureInvariant);
 static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
 static readonly UTF8Encoding Utf8NoBom = new UTF8Encoding(false);
 // rc.18: Go fetch helper (SoundCore.exe --fetch). See update_fetch.go.
 const string AllowLoopbackHttpEnv = "SOUNDISLE_UPDATE_ALLOW_LOOPBACK_HTTP";
 const string FetchHelperEnv = "SOUNDISLE_UPDATE_FETCHER";
 const string UseFetchHelperEnv = "SOUNDISLE_UPDATE_USE_FETCHER";
 const int ManifestTimeoutMs = 15000;
 const int ManifestMaxBytes = 524288;
 const long HelperManifestMaxBytes = 2L * 1024 * 1024;
 const long HelperDefaultAssetMaxBytes = 160L * 1024 * 1024;
 const int AssetHelperTimeoutSeconds = 600;
 const int FallbackRetryDelayMs = 1500;
 public static bool AllowLoopbackHttp {
  get { return Environment.GetEnvironmentVariable(AllowLoopbackHttpEnv) == "1"; }
 }
 static UpdateClient() {
  try {
   // The .NET 4.x default is often TLS 1.0; both update hosts require TLS 1.2.
   ServicePointManager.SecurityProtocol = (SecurityProtocolType)(768 | 3072);
  } catch { }
 }

 public static string ReadCurrentVersion(string root) {
  try {
   string file = Path.Combine(root, "VERSION");
   if (File.Exists(file)) return File.ReadAllText(file, Encoding.UTF8).Trim();
  } catch { }
  return "0.0.0";
 }

 public static string[] GetManifestUrls() {
  string custom = Environment.GetEnvironmentVariable("SOUNDISLE_UPDATE_MANIFEST_URLS");
  if (!string.IsNullOrEmpty(custom)) {
   List<string> urls = new List<string>();
   foreach (string part in custom.Split(new char[] { ';' }, StringSplitOptions.RemoveEmptyEntries)) {
    string t = part.Trim();
    if (t.Length > 0) urls.Add(t);
   }
   if (urls.Count > 0) return urls.ToArray();
  }
  return (string[])DefaultManifestUrls.Clone();
 }

 public static bool IsAllowedUrl(string value) {
  Uri uri;
  if (!Uri.TryCreate(value, UriKind.Absolute, out uri)) return false;
  if (uri.Scheme == Uri.UriSchemeHttps) return true;
  return uri.Scheme == Uri.UriSchemeHttp && AllowLoopbackHttp && uri.IsLoopback;
 }

 static bool IsSafeFileName(string name) {
  if (string.IsNullOrEmpty(name)) return false;
  if (name.Trim() != name || name == "." || name == "..") return false;
  if (name.IndexOfAny(new char[] { '/', '\\', ':' }) >= 0) return false;
  if (name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0) return false;
  if (name.Equals("SoundIsle.team", StringComparison.OrdinalIgnoreCase)) return false;
  if (name.EndsWith(".team", StringComparison.OrdinalIgnoreCase)) return false;
  return true;
 }

 public static bool IsSafeFileNameForTest(string name) { return IsSafeFileName(name); }

 static string RequiredString(Dictionary<string, object> o, string key) {
  if (o == null || !o.ContainsKey(key) || o[key] == null) throw new UpdateException("清单缺少字段：" + key);
  string s = Convert.ToString(o[key], CultureInfo.InvariantCulture);
  if (s == null || s.Trim().Length == 0) throw new UpdateException("清单字段为空：" + key);
  return s.Trim();
 }

 static string OptionalString(Dictionary<string, object> o, string key, string fallback) {
  if (o == null || !o.ContainsKey(key) || o[key] == null) return fallback;
  return Convert.ToString(o[key], CultureInfo.InvariantCulture).Trim();
 }

 static long RequiredLong(Dictionary<string, object> o, string key) {
  if (o == null || !o.ContainsKey(key) || o[key] == null) throw new UpdateException("清单缺少字段：" + key);
  try {
   long v = Convert.ToInt64(o[key], CultureInfo.InvariantCulture);
   if (v <= 0) throw new UpdateException("清单字段必须为正数：" + key);
   return v;
  } catch (UpdateException) { throw; }
  catch { throw new UpdateException("清单字段不是整数：" + key); }
 }

 static string RequiredSha(Dictionary<string, object> o, string key) {
  string s = RequiredString(o, key);
  if (!ShaPattern.IsMatch(s)) throw new UpdateException("清单 SHA-256 格式错误：" + key);
  return s.ToLowerInvariant();
 }

 static List<string> ReadUrls(Dictionary<string, object> o, string what) {
 if (o == null || !o.ContainsKey("urls") || o["urls"] == null) throw new UpdateException(what + " 缺少 urls");
  IEnumerable raw = o["urls"] as IEnumerable;
  if (raw == null) throw new UpdateException(what + " 的 urls 不是数组");
  List<string> urls = new List<string>();
  foreach (object item in raw) {
   string u = item == null ? "" : Convert.ToString(item, CultureInfo.InvariantCulture).Trim();
   if (!IsAllowedUrl(u)) throw new UpdateException(what + " 含不允许的下载地址：" + u);
   if (!urls.Contains(u)) urls.Add(u);
  }
  if (urls.Count == 0) throw new UpdateException(what + " 没有下载地址");
  if (urls.Count > 8) throw new UpdateException(what + " 下载地址过多");
  return urls;
 }

 static UpdateAsset ParseAsset(Dictionary<string, object> o, string what) {
  if (o == null) throw new UpdateException("清单缺少 " + what);
  UpdateAsset a = new UpdateAsset();
  a.File = RequiredString(o, "file");
  if (!IsSafeFileName(a.File)) throw new UpdateException(what + " 文件名不安全");
  a.Bytes = RequiredLong(o, "bytes");
  a.Sha256 = RequiredSha(o, "sha256");
  a.Urls = ReadUrls(o, what);
  return a;
 }

 public static UpdateManifest ParseManifest(string text, string sourceUrl) {
  if (string.IsNullOrEmpty(text)) throw new UpdateException("更新清单为空");
  Dictionary<string, object> root;
  try { root = Json.Deserialize<Dictionary<string, object>>(text); }
  catch { throw new UpdateException("更新清单不是有效 JSON"); }
  if (root == null) throw new UpdateException("更新清单为空");
  UpdateManifest m = new UpdateManifest();
  m.SourceUrl = sourceUrl;
  m.Schema = (int)RequiredLong(root, "schema");
  if (m.Schema != Schema) throw new UpdateException("不支持的更新清单版本：" + m.Schema);
  m.Product = RequiredString(root, "product");
  m.Channel = RequiredString(root, "channel");
  if (m.Product != Product) throw new UpdateException("更新清单产品不匹配");
  if (m.Channel != Channel) throw new UpdateException("更新清单通道不匹配");
  m.Version = RequiredString(root, "version");
  if (!UpdateVersion.IsValid(m.Version)) throw new UpdateException("更新清单版本无效：" + m.Version);
  m.Notes = OptionalString(root, "notes", "");
  if (m.Notes.Length > 6000) m.Notes = m.Notes.Substring(0, 6000);
  m.PublishedAt = OptionalString(root, "publishedAt", "");
  m.MinUpdaterVersion = OptionalString(root, "minUpdaterVersion", "");
  if (m.MinUpdaterVersion.Length > 0 && !UpdateVersion.IsValid(m.MinUpdaterVersion)) {
   throw new UpdateException("更新清单 minUpdaterVersion 无效");
  }
  object fullObj;
  if (!root.TryGetValue("full", out fullObj)) throw new UpdateException("更新清单缺少 full");
  m.Full = ParseAsset(fullObj as Dictionary<string, object>, "full");

  object patchesObj;
  if (root.TryGetValue("patches", out patchesObj) && patchesObj != null) {
   IEnumerable patches = patchesObj as IEnumerable;
   if (patches == null) throw new UpdateException("patches 不是数组");
   foreach (object po in patches) {
    Dictionary<string, object> p = po as Dictionary<string, object>;
    if (p == null) throw new UpdateException("patches 项不是对象");
    UpdateAsset a = ParseAsset(p, "patch");
    IEnumerable fromRaw = p.ContainsKey("from") ? p["from"] as IEnumerable : null;
    if (fromRaw == null) throw new UpdateException("patch 缺少 from");
    UpdatePatch patch = new UpdatePatch();
    patch.File = a.File; patch.Bytes = a.Bytes; patch.Sha256 = a.Sha256; patch.Urls = a.Urls;
    int fromCount = 0;
    foreach (object fr in fromRaw) {
     fromCount++;
     string v = fr == null ? "" : Convert.ToString(fr, CultureInfo.InvariantCulture).Trim();
     if (!UpdateVersion.IsValid(v)) throw new UpdateException("patch from 版本无效：" + v);
     if (!patch.From.Contains(v)) patch.From.Add(v);
    }
    if (fromCount == 0) throw new UpdateException("patch 缺少 from");
    m.Patches.Add(patch);
   }
  }

  object filesObj;
  if (!root.TryGetValue("files", out filesObj)) throw new UpdateException("更新清单缺少 files");
  Dictionary<string, object> files = filesObj as Dictionary<string, object>;
  if (files == null || files.Count == 0) throw new UpdateException("更新清单 files 为空");
  foreach (KeyValuePair<string, object> kv in files) {
   if (!IsSafeFileName(kv.Key)) throw new UpdateException("更新清单含非法文件名：" + kv.Key);
   Dictionary<string, object> fo = kv.Value as Dictionary<string, object>;
   if (fo == null) throw new UpdateException("files 项格式错误：" + kv.Key);
   UpdateFileInfo fi = new UpdateFileInfo();
   fi.Name = kv.Key;
   fi.Bytes = RequiredLong(fo, "bytes");
   fi.Sha256 = RequiredSha(fo, "sha256");
   if (m.Files.ContainsKey(kv.Key)) throw new UpdateException("更新清单文件名重复：" + kv.Key);
   m.Files.Add(kv.Key, fi);
  }
  foreach (string required in RequiredFiles) {
   if (!m.Files.ContainsKey(required)) throw new UpdateException("更新清单缺少关键文件：" + required);
  }
  return m;
 }

 // ---- rc.18 Go fetch helper ------------------------------------------------
 //
 // On some Windows machines Schannel resets TLS handshakes to the primary
 // update host while Go's TLS stack still works. When SoundCore.exe (the Go
 // core shipped next to SoundIsle.exe) is present, transfers go through
 // `SoundCore.exe --fetch <url> <outputPath> <timeoutSeconds> <maxBytes>`.
 // Without the helper (or if the helper fails for an asset) the previous
 // HttpWebRequest implementation below is used unchanged.
 static string FindFetchHelperPath() {
  try {
   if (Environment.GetEnvironmentVariable(UseFetchHelperEnv) == "0") return null;
   string env = Environment.GetEnvironmentVariable(FetchHelperEnv);
   string path = env != null && env.Trim().Length > 0
    ? env.Trim()
    : Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "SoundCore.exe");
   if (path.Length == 0) return null;
   path = Path.GetFullPath(path);
   if (!File.Exists(path)) return null;
   return path;
  } catch { return null; }
 }

 // Test hooks for helper discovery and argument formatting.
 public static string ResolveFetchHelperForTest() { return FindFetchHelperPath(); }
 public static string FetchHelperArgumentsForTest(string url, string outputPath, int timeoutSeconds, long maxBytes) {
  return BuildFetchHelperArguments(url, outputPath, timeoutSeconds, maxBytes);
 }

 // Quotes one argument using the CommandLineToArgvW / Go os.Args rules so
 // URLs and temp paths containing spaces survive the round trip.
 static string QuoteArgument(string value) {
  if (value == null) value = "";
  bool needsQuotes = value.Length == 0;
  for (int i = 0; i < value.Length && !needsQuotes; i++) {
   char c = value[i];
   if (c == ' ' || c == '\t' || c == '\n' || c == '\v' || c == '"') needsQuotes = true;
  }
  if (!needsQuotes) return value;
  StringBuilder sb = new StringBuilder();
  sb.Append('"');
  int backslashes = 0;
  for (int i = 0; i < value.Length; i++) {
   char c = value[i];
   if (c == '\\') { backslashes++; continue; }
   if (c == '"') {
    sb.Append('\\', backslashes * 2 + 1);
    sb.Append('"');
    backslashes = 0;
    continue;
   }
   if (backslashes > 0) { sb.Append('\\', backslashes); backslashes = 0; }
   sb.Append(c);
  }
  if (backslashes > 0) sb.Append('\\', backslashes * 2);
  sb.Append('"');
  return sb.ToString();
 }

 static string BuildFetchHelperArguments(string url, string outputPath, int timeoutSeconds, long maxBytes) {
  StringBuilder sb = new StringBuilder();
  sb.Append("--fetch ");
  sb.Append(QuoteArgument(url));
  sb.Append(' ');
  sb.Append(QuoteArgument(outputPath));
  sb.Append(' ');
  sb.Append(timeoutSeconds.ToString(CultureInfo.InvariantCulture));
  sb.Append(' ');
  sb.Append(maxBytes.ToString(CultureInfo.InvariantCulture));
  return sb.ToString();
 }

 static int HelperTimeoutSeconds(int timeoutMs) {
  int seconds = (timeoutMs + 999) / 1000;
  if (seconds < 1) seconds = 1;
  if (seconds > 3600) seconds = 3600;
  return seconds;
 }

 // Runs the helper and forwards its stdout progress lines (`P <done> <total>`)
 // to the caller. Throws UpdateException("fetch helper: ...") on launch
 // failure, timeout, missing output file or non-zero exit code.
 static void RunFetchHelper(string helper, string url, string outputPath, int timeoutSeconds, long maxBytes, Action<long, long> progress) {
  ProcessStartInfo psi = new ProcessStartInfo();
  psi.FileName = helper;
  psi.Arguments = BuildFetchHelperArguments(url, outputPath, timeoutSeconds, maxBytes);
  psi.UseShellExecute = false;
  psi.CreateNoWindow = true;
  psi.WindowStyle = ProcessWindowStyle.Hidden;
  psi.RedirectStandardInput = false;
  psi.RedirectStandardOutput = true;
  psi.RedirectStandardError = true;
  psi.StandardOutputEncoding = Utf8NoBom;
  psi.StandardErrorEncoding = Utf8NoBom;
  string helperDir = Path.GetDirectoryName(helper);
  if (!string.IsNullOrEmpty(helperDir)) psi.WorkingDirectory = helperDir;
  object gate = new object();
  StringBuilder stderr = new StringBuilder();
  Process proc = new Process();
  proc.StartInfo = psi;
  proc.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e) {
   if (e.Data == null || progress == null) return;
   string line = e.Data.Trim();
   if (line.Length < 4 || line[0] != 'P' || line[1] != ' ') return;
   int sp = line.IndexOf(' ', 2);
   if (sp < 0) return;
   long done, total;
   if (!long.TryParse(line.Substring(2, sp - 2), NumberStyles.Integer, CultureInfo.InvariantCulture, out done)) return;
   if (!long.TryParse(line.Substring(sp + 1), NumberStyles.Integer, CultureInfo.InvariantCulture, out total)) return;
   if (done < 0) return;
   try { progress(done, total); } catch { }
  };
  proc.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e) {
   if (e.Data == null) return;
   string line = e.Data.Trim();
   if (line.Length == 0) return;
   lock (gate) {
    if (stderr.Length >= 4000) return;
    if (stderr.Length > 0) stderr.Append(' ');
    stderr.Append(line);
   }
  };
  try {
   proc.Start();
  } catch (Exception ex) {
   try { proc.Dispose(); } catch { }
   throw new UpdateException("fetch helper: 无法启动（" + FriendlyError(ex) + "）");
  }
  try {
   proc.BeginOutputReadLine();
   proc.BeginErrorReadLine();
   int waitMs = (timeoutSeconds + 30) * 1000;
   bool exited;
   try { exited = proc.WaitForExit(waitMs); }
   catch (Exception ex) {
    try { proc.Kill(); } catch { }
    throw new UpdateException("fetch helper: 等待失败（" + FriendlyError(ex) + "）");
   }
   if (!exited) {
    try { proc.Kill(); } catch { }
    try { proc.WaitForExit(5000); } catch { }
    string partial;
    lock (gate) { partial = stderr.ToString(); }
    throw new UpdateException("fetch helper: 运行超时" + (partial.Length > 0 ? "：" + partial : ""));
   }
   // The parameterless overload flushes the asynchronous output handlers.
   try { proc.WaitForExit(); } catch { }
   int code;
   try { code = proc.ExitCode; } catch { code = -1; }
   string detail;
   lock (gate) { detail = stderr.ToString(); }
   if (code != 0) {
    throw new UpdateException("fetch helper: 退出码 " + code + (detail.Length > 0 ? "：" + detail : ""));
   }
   if (!File.Exists(outputPath)) throw new UpdateException("fetch helper: 未生成输出文件");
  } finally {
   try { proc.Dispose(); } catch { }
  }
 }

 static string DownloadString(string url, int timeoutMs) {
  if (!IsAllowedUrl(url)) throw new UpdateException("不允许的更新地址：" + url);
  string helper = FindFetchHelperPath();
  if (helper != null) return DownloadStringViaHelper(helper, url, timeoutMs);
  return DownloadStringDirect(url, timeoutMs);
 }

 static string DownloadStringViaHelper(string helper, string url, int timeoutMs) {
  string temp = Path.Combine(Path.GetTempPath(), "soundisle-update-" + Guid.NewGuid().ToString("N") + ".json");
  string helperTemp = temp + ".tmp";
  try {
   RunFetchHelper(helper, url, temp, HelperTimeoutSeconds(timeoutMs), HelperManifestMaxBytes, null);
   FileInfo info = new FileInfo(temp);
   if (!info.Exists) throw new UpdateException("fetch helper: 未生成清单文件");
   if (info.Length > ManifestMaxBytes) throw new UpdateException("更新清单过大");
   byte[] bytes = File.ReadAllBytes(temp);
   if (bytes.Length > ManifestMaxBytes) throw new UpdateException("更新清单过大");
   return Encoding.UTF8.GetString(bytes).TrimStart('\uFEFF');
  } catch (UpdateException) { throw; }
  catch (Exception ex) { throw new UpdateException("fetch helper: " + FriendlyError(ex)); }
  finally {
   try { if (File.Exists(temp)) File.Delete(temp); } catch { }
   try { if (File.Exists(helperTemp)) File.Delete(helperTemp); } catch { }
  }
 }

 static string DownloadStringDirect(string url, int timeoutMs) {
  HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
  req.Method = "GET";
  req.UserAgent = "SoundIsleUpdater/1.0";
  req.Accept = "application/json";
  req.AllowAutoRedirect = true;
  req.CachePolicy = new RequestCachePolicy(RequestCacheLevel.NoCacheNoStore);
  req.Headers[HttpRequestHeader.CacheControl] = "no-cache";
  req.Timeout = timeoutMs;
  req.ReadWriteTimeout = timeoutMs;
  req.AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate;
  using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse()) {
   if ((int)resp.StatusCode < 200 || (int)resp.StatusCode >= 300) throw new UpdateException("HTTP " + (int)resp.StatusCode);
   using (Stream stream = resp.GetResponseStream())
   using (MemoryStream ms = new MemoryStream()) {
    byte[] buf = new byte[32768];
    int n;
    while ((n = stream.Read(buf, 0, buf.Length)) > 0) {
     if (ms.Length + n > 524288) throw new UpdateException("更新清单过大");
     ms.Write(buf, 0, n);
    }
    return Encoding.UTF8.GetString(ms.ToArray()).TrimStart('\uFEFF');
   }
  }
 }

 static string FriendlyError(Exception ex) {
  if (ex == null) return "未知错误";
  string s = ex.Message;
  if (s == null) s = ex.GetType().Name;
  s = s.Replace('\r', ' ').Replace('\n', ' ').Trim();
  if (s.Length > 180) s = s.Substring(0, 180) + "…";
  return s;
 }

 public static UpdateManifest CheckForUpdate(string currentVersion) {
  if (!UpdateVersion.IsValid(currentVersion)) throw new UpdateException("当前版本号无效：" + currentVersion);
  string[] urls = GetManifestUrls();
  List<string> errors = new List<string>();
  for (int i = 0; i < urls.Length; i++) {
   bool primary = i == 0;
   // The fallback mirror (GitHub) is slower/flakier: give it one extra try
   // with a short pause. The primary source fails over immediately.
   int attempts = primary ? 1 : 2;
   for (int attempt = 0; attempt < attempts; attempt++) {
    try {
     string text = DownloadString(urls[i], ManifestTimeoutMs);
     return ParseManifest(text, urls[i]);
    } catch (Exception ex) {
     if (attempt + 1 < attempts) {
      try { Thread.Sleep(FallbackRetryDelayMs); } catch { }
      continue;
     }
     errors.Add((primary ? "主源 " : "备用源 ") + FriendlyError(ex));
    }
   }
  }
  throw new UpdateException("检查更新失败：" + string.Join("；", errors.ToArray()));
 }

 // True when the manifest needs an updater newer than the currently running app.
 public static bool RequiresNewerUpdater(UpdateManifest manifest, string currentVersion) {
  if (manifest == null || string.IsNullOrEmpty(manifest.MinUpdaterVersion)) return false;
  return UpdateVersion.Compare(currentVersion, manifest.MinUpdaterVersion) < 0;
 }

 public static UpdateAsset SelectAsset(UpdateManifest manifest, string currentVersion, out bool isPatch) {
  isPatch = false;
  if (manifest == null) throw new UpdateException("没有可用的更新清单");
  if (!manifest.IsNewerThan(currentVersion)) return null;
  if (RequiresNewerUpdater(manifest, currentVersion)) {
   throw new UpdateException("新版本要求先手动更新到 " + manifest.MinUpdaterVersion + " 或更高版本");
  }
  for (int i = 0; i < manifest.Patches.Count; i++) {
   if (manifest.Patches[i].AppliesTo(currentVersion)) {
    UpdatePatch p = manifest.Patches[i];
    UpdateAsset a = new UpdateAsset();
    a.File = p.File; a.Bytes = p.Bytes; a.Sha256 = p.Sha256; a.Urls = p.Urls;
    isPatch = true;
    return a;
   }
  }
  if (manifest.Full == null) throw new UpdateException("更新清单没有完整包");
  return manifest.Full;
 }

 static long DownloadToFile(string url, string path, Action<long, long> progress, long expectedBytes) {
  if (!IsAllowedUrl(url)) throw new UpdateException("不允许的下载地址：" + url);
  string helper = FindFetchHelperPath();
  if (helper != null) {
   long maxBytes = expectedBytes > 0 ? expectedBytes : HelperDefaultAssetMaxBytes;
   bool progressSeen = false;
   Action<long, long> tracked = null;
   if (progress != null) {
    tracked = delegate(long done, long total) {
     progressSeen = true;
     progress(done, total);
    };
   }
   try {
    RunFetchHelper(helper, url, path, AssetHelperTimeoutSeconds, maxBytes, tracked);
    FileInfo info = new FileInfo(path);
    if (!info.Exists) throw new UpdateException("fetch helper: 未生成输出文件");
    if (progress != null && !progressSeen) { try { progress(info.Length, info.Length); } catch { } }
    return info.Length;
   } catch (Exception helperEx) {
    // The helper is preferred (Go TLS works where Schannel may not), but for
    // any single URL the old HttpWebRequest path is still a safe fallback.
    try { if (File.Exists(path)) File.Delete(path); } catch { }
    try { if (File.Exists(path + ".tmp")) File.Delete(path + ".tmp"); } catch { }
    try {
     return DownloadToFileDirect(url, path, progress);
    } catch (Exception directEx) {
     throw new UpdateException(FriendlyError(helperEx) + "；直连失败: " + FriendlyError(directEx));
    }
   }
  }
  return DownloadToFileDirect(url, path, progress);
 }

 static long DownloadToFileDirect(string url, string path, Action<long, long> progress) {
  HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
  req.Method = "GET";
  req.UserAgent = "SoundIsleUpdater/1.0";
  req.Accept = "*/*";
  req.AllowAutoRedirect = true;
  req.CachePolicy = new RequestCachePolicy(RequestCacheLevel.NoCacheNoStore);
  req.Timeout = 20000;
  req.ReadWriteTimeout = 30000;
  using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse()) {
   if ((int)resp.StatusCode < 200 || (int)resp.StatusCode >= 300) throw new UpdateException("HTTP " + (int)resp.StatusCode);
   long total = resp.ContentLength;
   using (Stream input = resp.GetResponseStream())
   using (FileStream output = new FileStream(path, FileMode.Create, FileAccess.Write, FileShare.None)) {
    byte[] buf = new byte[131072];
    long done = 0;
    int lastPercent = -100;
    Stopwatch sw = Stopwatch.StartNew();
    int n;
    while ((n = input.Read(buf, 0, buf.Length)) > 0) {
     output.Write(buf, 0, n);
     done += n;
     if (progress != null) {
      int pct = total > 0 ? (int)(done * 100 / total) : -1;
      if (pct != lastPercent || sw.ElapsedMilliseconds >= 300) {
       lastPercent = pct; sw.Restart();
       progress(done, total);
      }
     }
    }
    if (progress != null) progress(done, total > 0 ? total : done);
    return done;
   }
  }
 }

 public static string Sha256File(string path) {
  using (FileStream fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read))
  using (SHA256 sha = SHA256.Create()) {
   byte[] hash = sha.ComputeHash(fs);
   StringBuilder sb = new StringBuilder(hash.Length * 2);
   for (int i = 0; i < hash.Length; i++) sb.Append(hash[i].ToString("x2", CultureInfo.InvariantCulture));
   return sb.ToString();
  }
 }

 public static void DownloadVerified(UpdateAsset asset, string destination, Action<long, long> progress) {
  if (asset == null || asset.Urls == null || asset.Urls.Count == 0) throw new UpdateException("没有可用的下载地址");
  string dir = Path.GetDirectoryName(destination);
  if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
  string part = destination + ".part";
  List<string> errors = new List<string>();
  for (int i = 0; i < asset.Urls.Count; i++) {
   try {
    try { if (File.Exists(part)) File.Delete(part); } catch { }
    long bytes = DownloadToFile(asset.Urls[i], part, progress, asset.Bytes);
    if (bytes != asset.Bytes) throw new UpdateException("大小不符（期望 " + asset.Bytes + "，实际 " + bytes + "）");
    string sha = Sha256File(part);
    if (!string.Equals(sha, asset.Sha256, StringComparison.OrdinalIgnoreCase)) throw new UpdateException("SHA-256 校验失败");
    if (File.Exists(destination)) File.Delete(destination);
    File.Move(part, destination);
    return;
   } catch (Exception ex) {
    try { if (File.Exists(part)) File.Delete(part); } catch { }
    string label = i == 0 ? "主源" : "备用源";
    if (asset.Urls.Count > 2) label += " #" + (i + 1);
    errors.Add(label + " " + FriendlyError(ex));
   }
  }
  throw new UpdateException("下载更新失败：" + string.Join("；", errors.ToArray()));
 }

 public static void WriteApplyMetadata(UpdateManifest manifest, string oldVersion, bool isPatch, string path) {
 Dictionary<string, object> root = new Dictionary<string, object>();
  root["version"] = manifest.Version;
  root["oldVersion"] = oldVersion;
  root["mode"] = isPatch ? "patch" : "full";
  Dictionary<string, object> files = new Dictionary<string, object>();
  foreach (KeyValuePair<string, UpdateFileInfo> kv in manifest.Files) {
   Dictionary<string, object> item = new Dictionary<string, object>();
   item["sha256"] = kv.Value.Sha256;
   item["bytes"] = kv.Value.Bytes;
   files[kv.Key] = item;
  }
  root["files"] = files;
  string json = Json.Serialize(root);
  string dir = Path.GetDirectoryName(path);
  if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
  File.WriteAllText(path, json, Utf8NoBom);
 }
}
