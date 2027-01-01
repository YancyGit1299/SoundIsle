using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Text;

// SoundIsle rc.17 -- image chat helper (protocol v1, C# 5 / .NET Framework 4.x).
//
// The server only relays "img" chunks in memory: no echo to the sender, no
// storage, no history. This file owns everything the native client does with
// an image besides drawing it:
//   * prepare an outgoing file/clipboard image: EXIF orientation, downscale to
//     a 1600 px long side, flatten transparency onto white, JPEG q85 with q75 /
//     q65 retries, hard 2 MiB limit;
//   * split the raw payload into canonical chunks (32768 B each, last may be
//     short) for the existing JavaScriptSerializer-based Post(object);
//   * reassemble and strictly validate incoming chunks per src|mid, then hand
//     the raw bytes to the cache;
//   * keep a local-only cache under %LOCALAPPDATA%\SoundIsle\images (200 MiB
//     quota, oldest-first eviction, metadata stripped by re-encoding);
//   * hand WinForms detached Bitmap copies that do not keep cache files locked.
//
// No namespace on purpose: SoundIsle.cs uses the global namespace.
public static class ImageChat {
    // ---- protocol v1 limits (must match Go server and peer clients) --------
    public const int MaxChunkBytes = 32768;
    public const int MaxChunks = 64;
    public const int MaxPayloadBytes = 2097152;       // 2 MiB
    public const int MaxSendSide = 1600;
    public const int MaxReceiveSide = 4096;
    public const int MaxReceivePixels = 16000000;     // 16M (4096x4096 is too big)
    public const int MaxChunkBase64Chars = 44000;
    public const long CacheMaxBytes = 200L * 1024 * 1024;

    // ---- local source / cache limits ---------------------------------------
    public const int MaxSourceSide = 10000;
    public const int MaxSourcePixels = 50000000;      // 50M source pixels
    public const long MaxSourceFileBytes = 100L * 1024 * 1024;
    public const int MaxCacheEntryBytes = 16 * 1024 * 1024;

    // ---- environment overrides (tests / portable setups) -------------------
    public const string CacheDirEnvName = "SOUNDISLE_IMAGE_CACHE_DIR";
    public const string CacheQuotaEnvName = "SOUNDISLE_IMAGE_CACHE_MAX_BYTES";
    // Fallback spellings for scripts that type the product name the other way
    // round (SOUNDSILE_*). The SOUNDISLE_* names above take precedence.
    public const string CacheDirAliasEnvName = "SOUNDSILE_IMAGE_CACHE_DIR";
    public const string CacheQuotaAliasEnvName = "SOUNDSILE_IMAGE_CACHE_MAX_BYTES";

    static readonly object cacheLock = new object();
    static readonly int[] JpegQualities = new int[] { 85, 75, 65 };

    // =======================================================================
    // Sending
    // =======================================================================

    /// <summary>New random message id: 32 lowercase hex characters.</summary>
    public static string NewMid() {
        return Guid.NewGuid().ToString("N");
    }

    /// <summary>
    /// Prepare a file for image chat. Never throws for user input errors: returns
    /// null and sets <paramref name="error"/> to a user-facing Chinese message.
    /// On success <paramref name="error"/> is null and mime is "image/jpeg".
    /// </summary>
    public static byte[] PrepareFile(string path, out string mime, out int width, out int height, out string error) {
        mime = null;
        width = 0;
        height = 0;
        error = null;
        try {
            if (string.IsNullOrEmpty(path) || !File.Exists(path)) {
                error = "图片文件不存在";
                return null;
            }
            long length;
            try {
                length = new FileInfo(path).Length;
            } catch (Exception) {
                error = "无法读取图片文件";
                return null;
            }
            if (length <= 0) {
                error = "图片文件为空";
                return null;
            }
            if (length > MaxSourceFileBytes) {
                error = "图片文件过大（最大 100 MB）";
                return null;
            }
            byte[] data;
            try {
                data = File.ReadAllBytes(path);
            } catch (Exception) {
                error = "无法读取图片文件";
                return null;
            }
            if (data.Length == 0) {
                error = "图片文件为空";
                return null;
            }
            if (data.Length > MaxSourceFileBytes) {
                error = "图片文件过大（最大 100 MB）";
                return null;
            }

            // Check declared dimensions from the header BEFORE handing the bytes
            // to GDI+, so a crafted 10000x10000 header cannot trigger a huge
            // allocation first. Unknown formats (TIFF/WMF...) fall back to GDI+
            // and are checked against the same limits after decoding.
            int sw, sh;
            bool known;
            if (!TryReadHeaderDimensions(data, out sw, out sh, out known)) {
                error = "图片无效或已损坏";
                return null;
            }
            if (known) {
                if (sw < 1 || sh < 1) {
                    error = "图片无效或已损坏";
                    return null;
                }
                if (sw > MaxSourceSide || sh > MaxSourceSide) {
                    error = "图片尺寸过大（最长边不能超过 10000 像素）";
                    return null;
                }
                if ((long)sw * sh > MaxSourcePixels) {
                    error = "图片像素数过大（最多 5000 万像素）";
                    return null;
                }
            }
            // Reject JPEG/PNG files that end in the middle of the data. GDI+
            // happily decodes such files (filling grey), which would send a
            // truncated picture as if it were valid.
            if (LooksLikeJpeg(data)) {
                if (!IsCompleteJpeg(data)) {
                    error = "图片文件不完整或已损坏";
                    return null;
                }
            } else if (LooksLikePng(data)) {
                if (!IsCompletePng(data)) {
                    error = "图片文件不完整或已损坏";
                    return null;
                }
            }

            using (MemoryStream ms = new MemoryStream(data, false)) {
                Image img = null;
                try {
                    img = Image.FromStream(ms, false, true);
                } catch (Exception) {
                    error = "图片无效或已损坏";
                    return null;
                }
                using (img) {
                    if (img.Width < 1 || img.Height < 1 ||
                        img.Width > MaxSourceSide || img.Height > MaxSourceSide) {
                        error = "图片尺寸过大（最长边不能超过 10000 像素）";
                        return null;
                    }
                    if ((long)img.Width * img.Height > MaxSourcePixels) {
                        error = "图片像素数过大（最多 5000 万像素）";
                        return null;
                    }
                    return PrepareImage(img, out mime, out width, out height, out error);
                }
            }
        } catch (Exception) {
            mime = null;
            width = 0;
            height = 0;
            error = "图片处理失败";
            return null;
        }
    }

    /// <summary>
    /// Prepare a decoded image (file bitmap or clipboard image) for image chat.
    /// EXIF orientation is applied, the image is never enlarged, the long side
    /// is capped at 1600 px, transparency is flattened onto white and the result
    /// is JPEG (q85, then q75, then q65 if it would exceed 2 MiB). Never throws
    /// for user input errors: returns null and a non-empty error instead. The
    /// caller keeps ownership of <paramref name="source"/> (it is not disposed).
    /// </summary>
    public static byte[] PrepareImage(Image source, out string mime, out int width, out int height, out string error) {
        int quality;
        return PrepareImageLimited(source, MaxPayloadBytes, out mime, out width, out height, out error, out quality);
    }

    // Same as PrepareImage but with an explicit payload ceiling and the JPEG
    // quality that was chosen. Internal only: lets the offline tests exercise
    // the q85 -> q75 -> q65 retry and the "still too big" rejection path, which
    // cannot be reached with a 1600 px image under the real 2 MiB limit.
    internal static byte[] PrepareImageLimited(Image source, int payloadLimit, out string mime, out int width,
                                               out int height, out string error, out int quality) {
        mime = null;
        width = 0;
        height = 0;
        error = null;
        quality = 0;
        if (source == null) {
            error = "图片为空";
            return null;
        }
        if (payloadLimit < 1) payloadLimit = 1;
        if (payloadLimit > MaxPayloadBytes) payloadLimit = MaxPayloadBytes;
        Bitmap work = null;
        try {
            int sw, sh;
            try {
                sw = source.Width;
                sh = source.Height;
            } catch (Exception) {
                error = "图片无效或已损坏";
                return null;
            }
            if (sw < 1 || sh < 1) {
                error = "图片无效或已损坏";
                return null;
            }
            if (sw > MaxSourceSide || sh > MaxSourceSide) {
                error = "图片尺寸过大（最长边不能超过 10000 像素）";
                return null;
            }
            if ((long)sw * sh > MaxSourcePixels) {
                error = "图片像素数过大（最多 5000 万像素）";
                return null;
            }
            int orientation = ReadOrientation(source);

            // Detach pixels from the caller's Image first: GDI+ keeps a stream
            // backed image lazy, and clipboard images can be indexed/1bpp.
            work = new Bitmap(sw, sh, PixelFormat.Format32bppArgb);
            using (Graphics copy = Graphics.FromImage(work)) {
                copy.CompositingMode = CompositingMode.SourceOver;
                copy.DrawImageUnscaled(source, 0, 0);
            }
            ApplyOrientation(work, orientation);

            int ow = work.Width, oh = work.Height;
            int tw = ow, th = oh;
            int longest = Math.Max(ow, oh);
            if (longest > MaxSendSide) {
                double scale = (double)MaxSendSide / (double)longest;
                tw = (int)Math.Round(ow * scale);
                th = (int)Math.Round(oh * scale);
                if (tw < 1) tw = 1;
                if (th < 1) th = 1;
                if (tw > MaxSendSide) tw = MaxSendSide;
                if (th > MaxSendSide) th = MaxSendSide;
            }

            using (Bitmap canvas = new Bitmap(tw, th, PixelFormat.Format24bppRgb)) {
                using (Graphics g = Graphics.FromImage(canvas)) {
                    g.Clear(Color.White);
                    g.CompositingMode = CompositingMode.SourceOver;
                    g.CompositingQuality = CompositingQuality.HighQuality;
                    g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                    g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                    g.SmoothingMode = SmoothingMode.HighQuality;
                    if (tw == ow && th == oh) {
                        // No enlargement and no downscale: keep pixels exact while
                        // still compositing alpha over the white background.
                        g.DrawImageUnscaled(work, 0, 0);
                    } else {
                        using (ImageAttributes attrs = new ImageAttributes()) {
                            attrs.SetWrapMode(WrapMode.TileFlipXY);
                            g.DrawImage(work, new Rectangle(0, 0, tw, th), 0, 0, ow, oh, GraphicsUnit.Pixel, attrs);
                        }
                    }
                }

                byte[] payload = null;
                for (int i = 0; i < JpegQualities.Length; i++) {
                    byte[] encoded = EncodeJpeg(canvas, JpegQualities[i]);
                    if (encoded == null || encoded.Length == 0) {
                        error = "图片编码失败";
                        return null;
                    }
                    if (encoded.Length <= payloadLimit) {
                        payload = encoded;
                        quality = JpegQualities[i];
                        break;
                    }
                }
                if (payload == null) {
                    error = "图片压缩后仍超过大小限制（2 MB），请换一张更小的图片";
                    return null;
                }
                mime = "image/jpeg";
                width = tw;
                height = th;
                return payload;
            }
        } catch (Exception) {
            mime = null;
            width = 0;
            height = 0;
            quality = 0;
            error = "图片处理失败";
            return null;
        } finally {
            if (work != null) {
                try { work.Dispose(); } catch (Exception) { }
            }
        }
    }

    /// <summary>
    /// Split a prepared payload into protocol v1 message chunks. Each returned
    /// dictionary is ready for SoundIsle's Post(object) and has exactly the keys
    /// t, mid, mime, w, h, seq, total, data. Throws ArgumentException for an
    /// invalid argument (programming error); valid prepared payloads never throw.
    /// </summary>
    public static List<Dictionary<string, object>> BuildChunks(byte[] payload, string mime, int width, int height, string mid) {
        if (payload == null) throw new ArgumentNullException("payload");
        if (payload.Length < 1 || payload.Length > MaxPayloadBytes) {
            throw new ArgumentException("payload must be 1.." + MaxPayloadBytes + " bytes", "payload");
        }
        if (!IsValidMime(mime)) {
            throw new ArgumentException("mime must be image/jpeg or image/png", "mime");
        }
        if (width < 1 || height < 1 || width > MaxReceiveSide || height > MaxReceiveSide ||
            (long)width * height > MaxReceivePixels) {
            throw new ArgumentException("image dimensions are outside the protocol limits", "width");
        }
        if (!IsValidMid(mid)) {
            throw new ArgumentException("mid must be 32 lowercase hex characters", "mid");
        }
        int total = (payload.Length + MaxChunkBytes - 1) / MaxChunkBytes;
        if (total < 1 || total > MaxChunks) {
            throw new ArgumentException("payload needs more than " + MaxChunks + " chunks", "payload");
        }
        List<Dictionary<string, object>> chunks = new List<Dictionary<string, object>>(total);
        for (int seq = 0; seq < total; seq++) {
            int offset = seq * MaxChunkBytes;
            int count = Math.Min(MaxChunkBytes, payload.Length - offset);
            Dictionary<string, object> m = new Dictionary<string, object>(8);
            m["t"] = "img";
            m["mid"] = mid;
            m["mime"] = mime;
            m["w"] = width;
            m["h"] = height;
            m["seq"] = seq;
            m["total"] = total;
            m["data"] = Convert.ToBase64String(payload, offset, count);
            chunks.Add(m);
        }
        return chunks;
    }

    // =======================================================================
    // Local cache
    // =======================================================================

    /// <summary>
    /// Cache directory: SOUNDISLE_IMAGE_CACHE_DIR when set (tests/portable),
    /// otherwise %LOCALAPPDATA%\SoundIsle\images. Read on every access so tests
    /// can redirect it; no file is created by reading this property.
    /// </summary>
    public static string CacheDirectory {
        get {
            try {
                string over = Environment.GetEnvironmentVariable(CacheDirEnvName);
                if (string.IsNullOrEmpty(over) || over.Trim().Length == 0) {
                    over = Environment.GetEnvironmentVariable(CacheDirAliasEnvName);
                }
                if (!string.IsNullOrEmpty(over) && over.Trim().Length > 0) {
                    return Path.GetFullPath(over.Trim());
                }
            } catch (Exception) { }
            try {
                string root = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                if (string.IsNullOrEmpty(root)) root = Environment.GetEnvironmentVariable("LOCALAPPDATA");
                if (!string.IsNullOrEmpty(root)) {
                    return Path.GetFullPath(Path.Combine(Path.Combine(root, "SoundIsle"), "images"));
                }
            } catch (Exception) { }
            try {
                return Path.GetFullPath(Path.Combine(Path.Combine(Path.GetTempPath(), "SoundIsle"), "images"));
            } catch (Exception) { }
            return "SoundIsle-images";
        }
    }

    /// <summary>
    /// Quota used by TrimToQuota() / automatic trimming: CacheMaxBytes, or
    /// SOUNDISLE_IMAGE_CACHE_MAX_BYTES when it parses as a non-negative integer
    /// (tests set a tiny value). Invalid values are ignored.
    /// </summary>
    public static long EffectiveQuotaBytes {
        get {
            try {
                string raw = Environment.GetEnvironmentVariable(CacheQuotaEnvName);
                if (string.IsNullOrEmpty(raw)) raw = Environment.GetEnvironmentVariable(CacheQuotaAliasEnvName);
                if (!string.IsNullOrEmpty(raw)) {
                    long parsed;
                    if (long.TryParse(raw.Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out parsed) &&
                        parsed >= 0) {
                        return parsed;
                    }
                }
            } catch (Exception) { }
            return CacheMaxBytes;
        }
    }

    /// <summary>
    /// Save the raw outgoing payload (exactly the bytes that are sent and shown)
    /// atomically under the cache directory, then trim to quota. Returns the
    /// cache path, or null on invalid input / I/O failure. Mid is sanitized.
    /// </summary>
    public static string SaveOutgoing(byte[] payload, string mime, string mid) {
        string error;
        return SaveOutgoing(payload, mime, mid, out error);
    }

    /// <summary>SaveOutgoing with an error message for diagnostics.</summary>
    public static string SaveOutgoing(byte[] payload, string mime, string mid, out string error) {
        error = null;
        if (payload == null || payload.Length == 0) {
            error = "图片数据为空";
            return null;
        }
        if (payload.Length > MaxPayloadBytes) {
            error = "图片数据超过 2 MB";
            return null;
        }
        if (!IsValidMime(mime)) {
            error = "不支持的图片格式";
            return null;
        }
        try {
            using (Bitmap check = DecodeToDetached(payload, mime, out error)) {
                if (check == null) {
                    if (error == null) error = "图片无效或已损坏";
                    return null;
                }
            }
        } catch (Exception) {
            error = "图片处理失败";
            return null;
        }
        string ext = MimeToExtension(mime);
        lock (cacheLock) {
            try {
                string dir = CacheDirectory;
                string name = BuildFileName(mid, ext);
                if (!WriteAtomic(dir, name, payload, out error)) return null;
                TrimToQuotaCore(dir, EffectiveQuotaBytes);
                return Path.Combine(dir, name);
            } catch (Exception ex) {
                error = "写入图片缓存失败：" + ex.Message;
                return null;
            }
        }
    }

    /// <summary>
    /// Re-encode a validated incoming image with metadata stripped (JPEG q90,
    /// PNG for PNG), verify the result, save it atomically and trim to quota.
    /// File name: img-&lt;UTC yyyyMMdd-HHmmss&gt;-&lt;mid&gt;.(jpg|png); mid is sanitized.
    /// Returns the cache path, or null with a non-empty error.
    /// </summary>
    public static string SaveIncoming(AssembledImage img, out string error) {
        error = null;
        if (img == null) {
            error = "图片数据为空";
            return null;
        }
        if (img.Data == null || img.Data.Length == 0) {
            error = "图片数据为空";
            return null;
        }
        if (img.Data.Length > MaxPayloadBytes) {
            error = "图片数据超过 2 MB";
            return null;
        }
        if (!IsValidMime(img.Mime)) {
            error = "不支持的图片格式";
            return null;
        }
        if (img.Width < 1 || img.Height < 1 || img.Width > MaxReceiveSide || img.Height > MaxReceiveSide) {
            error = "图片尺寸超出范围";
            return null;
        }
        if ((long)img.Width * img.Height > MaxReceivePixels) {
            error = "图片像素数超出范围";
            return null;
        }
        byte[] output = null;
        try {
            using (Bitmap decoded = DecodeToDetached(img.Data, img.Mime, out error)) {
                if (decoded == null) {
                    if (error == null) error = "图片无效或已损坏";
                    return null;
                }
                if (decoded.Width != img.Width || decoded.Height != img.Height) {
                    error = "图片尺寸与声明不符";
                    return null;
                }
                output = ReencodeForCache(decoded, img.Mime, out error);
            }
        } catch (Exception) {
            error = "图片处理失败";
            return null;
        }
        if (output == null) {
            if (error == null) error = "图片处理失败";
            return null;
        }
        string ext = MimeToExtension(img.Mime);
        lock (cacheLock) {
            try {
                string dir = CacheDirectory;
                string name = BuildFileName(img.Mid, ext);
                if (!WriteAtomic(dir, name, output, out error)) return null;
                TrimToQuotaCore(dir, EffectiveQuotaBytes);
                return Path.Combine(dir, name);
            } catch (Exception ex) {
                error = "写入图片缓存失败：" + ex.Message;
                return null;
            }
        }
    }

    /// <summary>
    /// Delete cached img-* files, oldest LastWriteTime first, until their total
    /// size is at most the effective quota. Locked or vanished files are skipped
    /// and never make this throw.
    /// </summary>
    public static void TrimToQuota() {
        TrimToQuota(EffectiveQuotaBytes);
    }

    /// <summary>TrimToQuota with an explicit byte ceiling (0 removes all img-* files).</summary>
    public static void TrimToQuota(long maxBytes) {
        lock (cacheLock) {
            try {
                TrimToQuotaCore(CacheDirectory, maxBytes);
            } catch (Exception) { }
        }
    }

    /// <summary>Current cache stats: img-* regular files only (Count, Bytes).</summary>
    public static ImageCacheStats GetStats() {
        lock (cacheLock) {
            try {
                return GetStatsCore(CacheDirectory);
            } catch (Exception) {
                return new ImageCacheStats();
            }
        }
    }

    /// <summary>
    /// Delete every img-* file (and our tmp-* leftovers) in the cache directory.
    /// Locked files are left in place. Returns stats for what remains; foreign
    /// files are never touched. Never throws.
    /// </summary>
    public static ImageCacheStats Clear() {
        lock (cacheLock) {
            string dir = CacheDirectory;
            try {
                if (Directory.Exists(dir)) {
                    string[] paths = Directory.GetFiles(dir);
                    for (int i = 0; i < paths.Length; i++) {
                        string name = Path.GetFileName(paths[i]);
                        if (name == null || !IsOwnCacheFile(name)) continue;
                        try {
                            try { File.SetAttributes(paths[i], FileAttributes.Normal); } catch (Exception) { }
                            File.Delete(paths[i]);
                        } catch (Exception) { }
                    }
                }
            } catch (Exception) { }
            try {
                return GetStatsCore(dir);
            } catch (Exception) {
                return new ImageCacheStats();
            }
        }
    }

    /// <summary>
    /// Load a detached Bitmap copy (the file is fully read and closed, so it can
    /// be deleted/replaced immediately and is never kept locked). Returns null
    /// for missing, unreadable, oversized or invalid files. Never throws.
    /// </summary>
    public static Bitmap LoadCopy(string path) {
        try {
            if (string.IsNullOrEmpty(path) || !File.Exists(path)) return null;
            FileInfo fi = new FileInfo(path);
            if (fi.Length <= 0 || fi.Length > MaxCacheEntryBytes) return null;
            byte[] bytes = File.ReadAllBytes(path);
            if (bytes.Length == 0) return null;
            using (MemoryStream ms = new MemoryStream(bytes, false)) {
                using (Image img = Image.FromStream(ms, false, true)) {
                    if (img.Width < 1 || img.Height < 1 ||
                        img.Width > MaxReceiveSide || img.Height > MaxReceiveSide) return null;
                    if ((long)img.Width * img.Height > MaxReceivePixels) return null;
                    return new Bitmap(img);
                }
            }
        } catch (Exception) {
            return null;
        }
    }

    // =======================================================================
    // Internal helpers: cache
    // =======================================================================

    static void TrimToQuotaCore(string dir, long maxBytes) {
        try {
            if (maxBytes < 0) maxBytes = 0;
            if (string.IsNullOrEmpty(dir) || !Directory.Exists(dir)) return;
            string[] paths = Directory.GetFiles(dir);
            List<CacheEntry> files = new List<CacheEntry>();
            for (int i = 0; i < paths.Length; i++) {
                string name = Path.GetFileName(paths[i]);
                if (name == null || !name.StartsWith("img-", StringComparison.OrdinalIgnoreCase)) continue;
                try {
                    FileInfo fi = new FileInfo(paths[i]);
                    if (!fi.Exists) continue;
                    files.Add(new CacheEntry(paths[i], name, fi.Length, fi.LastWriteTimeUtc));
                } catch (Exception) { }
            }
            files.Sort(delegate(CacheEntry a, CacheEntry b) {
                int c = a.TouchedUtc.CompareTo(b.TouchedUtc);
                return c != 0 ? c : string.CompareOrdinal(a.Name, b.Name);
            });
            long total = 0;
            for (int i = 0; i < files.Count; i++) total += files[i].Length;
            for (int i = 0; i < files.Count && total > maxBytes; i++) {
                CacheEntry f = files[i];
                try {
                    if (File.Exists(f.Path)) {
                        try { File.SetAttributes(f.Path, FileAttributes.Normal); } catch (Exception) { }
                        File.Delete(f.Path);
                    }
                    total -= f.Length;
                    if (total < 0) total = 0;
                } catch (Exception) {
                    // Locked or otherwise undeletable: keep it and try the next one.
                }
            }
        } catch (Exception) { }
    }

    static ImageCacheStats GetStatsCore(string dir) {
        ImageCacheStats stats = new ImageCacheStats();
        try {
            if (string.IsNullOrEmpty(dir) || !Directory.Exists(dir)) return stats;
            string[] paths = Directory.GetFiles(dir);
            for (int i = 0; i < paths.Length; i++) {
                string name = Path.GetFileName(paths[i]);
                if (name == null || !name.StartsWith("img-", StringComparison.OrdinalIgnoreCase)) continue;
                try {
                    FileInfo fi = new FileInfo(paths[i]);
                    if (!fi.Exists) continue;
                    stats.Count++;
                    stats.Bytes += fi.Length;
                } catch (Exception) { }
            }
        } catch (Exception) { }
        return stats;
    }

    static bool IsOwnCacheFile(string name) {
        return name.StartsWith("img-", StringComparison.OrdinalIgnoreCase) ||
               name.StartsWith("tmp-", StringComparison.OrdinalIgnoreCase);
    }

    // Writes bytes to a temp file in the cache directory, flushes it, then
    // atomically renames it over the final name (same directory => same volume).
    static bool WriteAtomic(string dir, string fileName, byte[] data, out string error) {
        error = null;
        string tmpPath = null;
        try {
            if (string.IsNullOrEmpty(dir) || string.IsNullOrEmpty(fileName)) {
                error = "缓存路径无效";
                return false;
            }
            if (fileName.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 ||
                fileName.IndexOf('/') >= 0 || fileName.IndexOf('\\') >= 0 ||
                fileName.IndexOf("..", StringComparison.Ordinal) >= 0) {
                error = "缓存文件名无效";
                return false;
            }
            Directory.CreateDirectory(dir);
            string root = Path.GetFullPath(dir);
            if (!root.EndsWith(Path.DirectorySeparatorChar.ToString(), StringComparison.Ordinal)) {
                root += Path.DirectorySeparatorChar;
            }
            string full = Path.GetFullPath(Path.Combine(root, fileName));
            if (!full.StartsWith(root, StringComparison.OrdinalIgnoreCase)) {
                error = "缓存路径无效";
                return false;
            }
            tmpPath = Path.Combine(dir, "tmp-" + Guid.NewGuid().ToString("N") + ".part");
            using (FileStream fs = new FileStream(tmpPath, FileMode.CreateNew, FileAccess.Write, FileShare.None)) {
                fs.Write(data, 0, data.Length);
                fs.Flush(true);
            }
            if (File.Exists(full)) {
                try {
                    File.Replace(tmpPath, full, null);
                    tmpPath = null;
                    return true;
                } catch (IOException) {
                    try { File.Delete(full); } catch (Exception) { }
                } catch (UnauthorizedAccessException) {
                    try { File.Delete(full); } catch (Exception) { }
                }
            }
            File.Move(tmpPath, full);
            tmpPath = null;
            return true;
        } catch (Exception ex) {
            error = "写入图片缓存失败：" + ex.Message;
            return false;
        } finally {
            if (tmpPath != null) {
                try { if (File.Exists(tmpPath)) File.Delete(tmpPath); } catch (Exception) { }
            }
        }
    }

    static string BuildFileName(string mid, string ext) {
        return "img-" + DateTime.UtcNow.ToString("yyyyMMdd-HHmmss", CultureInfo.InvariantCulture) +
               "-" + SanitizeMid(mid) + "." + ext;
    }

    // Only [0-9a-f] survive (lowercased), truncated/padded to exactly 32 chars.
    // A valid NewMid() passes through unchanged; every other input still yields
    // a safe, fixed-shape 32-hex file name component (never a separator or "..").
    static string SanitizeMid(string mid) {
        StringBuilder sb = new StringBuilder(32);
        if (!string.IsNullOrEmpty(mid)) {
            for (int i = 0; i < mid.Length && sb.Length < 32; i++) {
                char c = mid[i];
                if (c >= 'A' && c <= 'Z') c = (char)(c + ('a' - 'A'));
                if ((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) sb.Append(c);
            }
        }
        while (sb.Length < 32) sb.Append('0');
        return sb.ToString();
    }

    static string MimeToExtension(string mime) {
        return mime == "image/png" ? "png" : "jpg";
    }

    internal static bool IsValidMime(string mime) {
        return mime == "image/jpeg" || mime == "image/png";
    }

    internal static bool IsValidMid(string mid) {
        if (mid == null || mid.Length != 32) return false;
        for (int i = 0; i < 32; i++) {
            char c = mid[i];
            if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return false;
        }
        return true;
    }

    // Re-encode a decoded incoming image without carrying any metadata over:
    // JPEG q90 onto white (strips EXIF/COM/etc.), PNG for PNG (keeps alpha).
    static byte[] ReencodeForCache(Bitmap decoded, string mime, out string error) {
        error = null;
        try {
            if (mime == "image/jpeg") {
                byte[] jpg = null;
                using (Bitmap rgb = new Bitmap(decoded.Width, decoded.Height, PixelFormat.Format24bppRgb)) {
                    using (Graphics g = Graphics.FromImage(rgb)) {
                        g.Clear(Color.White);
                        g.CompositingMode = CompositingMode.SourceOver;
                        g.DrawImageUnscaled(decoded, 0, 0);
                    }
                    jpg = EncodeJpeg(rgb, 90);
                }
                if (jpg == null || jpg.Length == 0) {
                    error = "图片重新编码失败";
                    return null;
                }
                if (jpg.Length > MaxCacheEntryBytes) {
                    error = "图片过大，无法缓存（上限 16 MB）";
                    return null;
                }
                using (Bitmap check = DecodeToDetached(jpg, "image/jpeg", out error)) {
                    if (check == null) {
                        if (error == null) error = "缓存图片校验失败";
                        return null;
                    }
                    if (check.Width != decoded.Width || check.Height != decoded.Height) {
                        error = "缓存图片校验失败";
                        return null;
                    }
                }
                return jpg;
            } else {
                byte[] png;
                using (MemoryStream ms = new MemoryStream()) {
                    decoded.Save(ms, ImageFormat.Png);
                    png = ms.ToArray();
                }
                if (png == null || png.Length == 0) {
                    error = "图片重新编码失败";
                    return null;
                }
                if (png.Length > MaxCacheEntryBytes) {
                    error = "图片过大，无法缓存（上限 16 MB）";
                    return null;
                }
                using (Bitmap check = DecodeToDetached(png, "image/png", out error)) {
                    if (check == null) {
                        if (error == null) error = "缓存图片校验失败";
                        return null;
                    }
                    if (check.Width != decoded.Width || check.Height != decoded.Height) {
                        error = "缓存图片校验失败";
                        return null;
                    }
                }
                return png;
            }
        } catch (Exception ex) {
            error = "图片重新编码失败：" + ex.Message;
            return null;
        }
    }

    sealed class CacheEntry {
        public string Path;
        public string Name;
        public long Length;
        public DateTime TouchedUtc;
        public CacheEntry(string path, string name, long length, DateTime touchedUtc) {
            Path = path;
            Name = name;
            Length = length;
            TouchedUtc = touchedUtc;
        }
    }

    // =======================================================================
    // Internal helpers: image validation / decoding
    // =======================================================================

    internal static bool MagicMatches(byte[] data, string mime) {
        if (data == null) return false;
        if (mime == "image/jpeg") {
            return data.Length >= 3 && data[0] == 0xFF && data[1] == 0xD8 && data[2] == 0xFF;
        }
        if (mime == "image/png") {
            return data.Length >= 8 && data[0] == 0x89 && data[1] == 0x50 && data[2] == 0x4E && data[3] == 0x47 &&
                   data[4] == 0x0D && data[5] == 0x0A && data[6] == 0x1A && data[7] == 0x0A;
        }
        return false;
    }

    // Strict receive-side decode: mime/magic match, complete JPEG/PNG structure,
    // bounded dimensions/pixels, GDI+ validation, then a full pixel copy (forces
    // every scanline to decode and detaches the returned bitmap from the stream).
    internal static Bitmap DecodeToDetached(byte[] data, string mime, out string error) {
        error = null;
        if (data == null || data.Length == 0) {
            error = "图片数据为空";
            return null;
        }
        if (!IsValidMime(mime)) {
            error = "不支持的图片格式";
            return null;
        }
        if (!MagicMatches(data, mime)) {
            error = "图片格式与声明不符";
            return null;
        }
        bool complete = (mime == "image/jpeg") ? IsCompleteJpeg(data) : IsCompletePng(data);
        if (!complete) {
            error = "图片数据不完整";
            return null;
        }
        try {
            using (MemoryStream ms = new MemoryStream(data, false)) {
                using (Image img = Image.FromStream(ms, false, true)) {
                    int w = img.Width, h = img.Height;
                    if (w < 1 || h < 1 || w > MaxReceiveSide || h > MaxReceiveSide) {
                        error = "图片尺寸超出范围";
                        return null;
                    }
                    if ((long)w * h > MaxReceivePixels) {
                        error = "图片像素数超出范围";
                        return null;
                    }
                    Bitmap clone = new Bitmap(w, h, PixelFormat.Format32bppArgb);
                    try {
                        using (Graphics g = Graphics.FromImage(clone)) {
                            g.CompositingMode = CompositingMode.SourceOver;
                            g.DrawImageUnscaled(img, 0, 0);
                        }
                        return clone;
                    } catch (Exception) {
                        try { clone.Dispose(); } catch (Exception) { }
                        throw;
                    }
                }
            }
        } catch (Exception) {
            error = "图片解码失败（文件可能已损坏）";
            return null;
        }
    }

    // Complete JPEG check: SOI, walk marker segments (skipping APP payloads so a
    // thumbnail's EOI cannot fool us), scan entropy-coded data for the next real
    // marker, and require an EOI. Handles progressive JPEGs.
    internal static bool IsCompleteJpeg(byte[] d) {
        if (d == null || d.Length < 4) return false;
        if (d[0] != 0xFF || d[1] != 0xD8) return false;
        int i = 2;
        int guard = 0;
        while (i < d.Length && guard++ < 1000000) {
            if (d[i] != 0xFF) return false;
            while (i < d.Length && d[i] == 0xFF) i++;
            if (i >= d.Length) return false;
            int marker = d[i];
            i++;
            if (marker == 0xD9) return true;       // EOI
            if (marker == 0x00) return false;
            if ((marker >= 0xD0 && marker <= 0xD7) || marker == 0x01 || marker == 0xD8) continue;
            if (i + 2 > d.Length) return false;
            int len = (d[i] << 8) | d[i + 1];
            if (len < 2) return false;
            i += len;
            if (i > d.Length) return false;
            if (marker == 0xDA) {
                // Entropy-coded scan data: stuffed 0xFF00 and RSTn stay inside the
                // scan; the first other FF xx is the next marker.
                while (i < d.Length) {
                    if (d[i] != 0xFF) {
                        i++;
                        continue;
                    }
                    int j = i + 1;
                    while (j < d.Length && d[j] == 0xFF) j++;
                    if (j >= d.Length) return false;
                    int c = d[j];
                    if (c == 0x00) {
                        i = j + 1;
                        continue;
                    }
                    if (c >= 0xD0 && c <= 0xD7) {
                        i = j + 1;
                        continue;
                    }
                    i = j - 1; // leave i on the FF that starts the next marker
                    break;
                }
            }
        }
        return false;
    }

    // Complete PNG check: walk length/type/data/CRC chunks from the signature and
    // require a well-formed IEND (chunk payloads bounded by the buffer).
    internal static bool IsCompletePng(byte[] d) {
        if (d == null || d.Length < 8) return false;
        if (!(d[0] == 0x89 && d[1] == 0x50 && d[2] == 0x4E && d[3] == 0x47 &&
              d[4] == 0x0D && d[5] == 0x0A && d[6] == 0x1A && d[7] == 0x0A)) return false;
        int i = 8;
        int guard = 0;
        while (i + 12 <= d.Length && guard++ < 1000000) {
            long len = ((long)d[i] << 24) | ((long)d[i + 1] << 16) | ((long)d[i + 2] << 8) | (long)d[i + 3];
            if (len < 0 || len > 0x7FFFFFFFL) return false;
            if ((long)i + 12L + len > (long)d.Length) return false;
            bool iend = d[i + 4] == (byte)'I' && d[i + 5] == (byte)'E' && d[i + 6] == (byte)'N' && d[i + 7] == (byte)'D';
            i += 12 + (int)len;
            if (iend) return len == 0;
        }
        return false;
    }

    static bool LooksLikeJpeg(byte[] d) {
        return d != null && d.Length >= 3 && d[0] == 0xFF && d[1] == 0xD8 && d[2] == 0xFF;
    }

    static bool LooksLikePng(byte[] d) {
        return MagicMatches(d, "image/png");
    }

    static bool LooksLikeGif(byte[] d) {
        return d != null && d.Length >= 6 && d[0] == (byte)'G' && d[1] == (byte)'I' && d[2] == (byte)'F' &&
               d[3] == (byte)'8' && (d[4] == (byte)'7' || d[4] == (byte)'9') && d[5] == (byte)'a';
    }

    static bool LooksLikeBmp(byte[] d) {
        return d != null && d.Length >= 2 && d[0] == (byte)'B' && d[1] == (byte)'M';
    }

    // Reads dimensions from PNG/JPEG/GIF/BMP headers before GDI+ sees the bytes.
    // known=true means the signature matched a known format; false (with true
    // return) means "unknown format, let GDI+ try". A false return is a
    // recognised-but-malformed header and the caller rejects the file.
    static bool TryReadHeaderDimensions(byte[] d, out int w, out int h, out bool known) {
        w = 0;
        h = 0;
        known = false;
        if (d == null || d.Length < 2) return false;
        if (LooksLikePng(d)) {
            known = true;
            if (d.Length < 24) return false;
            if (d[12] != (byte)'I' || d[13] != (byte)'H' || d[14] != (byte)'D' || d[15] != (byte)'R') return false;
            w = ReadInt32BE(d, 16);
            h = ReadInt32BE(d, 20);
            return true;
        }
        if (LooksLikeJpeg(d)) {
            known = true;
            return TryReadJpegDimensions(d, out w, out h);
        }
        if (LooksLikeGif(d)) {
            known = true;
            if (d.Length < 10) return false;
            w = d[6] | (d[7] << 8);
            h = d[8] | (d[9] << 8);
            return true;
        }
        if (LooksLikeBmp(d)) {
            known = true;
            if (d.Length < 26) return false;
            int headerSize = BitConverter.ToInt32(d, 14);
            if (headerSize == 12) {
                w = BitConverter.ToInt16(d, 18);
                h = BitConverter.ToInt16(d, 20);
                return w > 0 && h > 0;
            }
            int bw = BitConverter.ToInt32(d, 18);
            int bh = BitConverter.ToInt32(d, 22);
            if (bw <= 0 || bh == int.MinValue) return false;
            w = bw;
            h = bh < 0 ? -bh : bh;
            return h > 0;
        }
        return true;
    }

    static int ReadInt32BE(byte[] d, int o) {
        return (d[o] << 24) | (d[o + 1] << 16) | (d[o + 2] << 8) | d[o + 3];
    }

    // Walk JPEG marker segments up to the first SOF and read its height/width.
    static bool TryReadJpegDimensions(byte[] d, out int w, out int h) {
        w = 0;
        h = 0;
        int i = 2;
        int guard = 0;
        while (i < d.Length && guard++ < 1000000) {
            if (d[i] != 0xFF) return false;
            while (i < d.Length && d[i] == 0xFF) i++;
            if (i >= d.Length) return false;
            int marker = d[i];
            i++;
            if (marker == 0x00) return false;
            if (marker == 0xD9 || marker == 0xDA) return false; // no SOF before EOI/SOS
            if ((marker >= 0xD0 && marker <= 0xD7) || marker == 0x01 || marker == 0xD8) continue;
            if (i + 2 > d.Length) return false;
            int len = (d[i] << 8) | d[i + 1];
            if (len < 2 || i + len > d.Length) return false;
            bool sof = (marker >= 0xC0 && marker <= 0xC3) || (marker >= 0xC5 && marker <= 0xC7) ||
                       (marker >= 0xC9 && marker <= 0xCB) || (marker >= 0xCD && marker <= 0xCF);
            if (sof) {
                if (len < 7) return false;
                h = (d[i + 3] << 8) | d[i + 4];
                w = (d[i + 5] << 8) | d[i + 6];
                return w > 0 && h > 0;
            }
            i += len;
        }
        return false;
    }

    // =======================================================================
    // Internal helpers: prepare / EXIF / JPEG encode
    // =======================================================================

    static int ReadOrientation(Image source) {
        try {
            PropertyItem pi = source.GetPropertyItem(0x0112);
            if (pi != null && pi.Value != null && pi.Value.Length >= 2) {
                int a = pi.Value[0];
                int b = pi.Value[1];
                if (b == 0 && a >= 1 && a <= 8) return a;   // little-endian SHORT
                if (a == 0 && b >= 1 && b <= 8) return b;   // big-endian SHORT
            }
        } catch (Exception) { }
        return 1;
    }

    // Maps EXIF orientation 2..8 (1 is normal) to GDI+ RotateFlip operations.
    static void ApplyOrientation(Bitmap work, int orientation) {
        switch (orientation) {
            case 2: work.RotateFlip(RotateFlipType.RotateNoneFlipX); break;
            case 3: work.RotateFlip(RotateFlipType.Rotate180FlipNone); break;
            case 4: work.RotateFlip(RotateFlipType.Rotate180FlipX); break;
            case 5: work.RotateFlip(RotateFlipType.Rotate90FlipX); break;
            case 6: work.RotateFlip(RotateFlipType.Rotate90FlipNone); break;
            case 7: work.RotateFlip(RotateFlipType.Rotate270FlipX); break;
            case 8: work.RotateFlip(RotateFlipType.Rotate270FlipNone); break;
            default: break;
        }
    }

    static ImageCodecInfo FindJpegCodec() {
        try {
            ImageCodecInfo[] codecs = ImageCodecInfo.GetImageEncoders();
            for (int i = 0; i < codecs.Length; i++) {
                if (string.Equals(codecs[i].MimeType, "image/jpeg", StringComparison.OrdinalIgnoreCase)) return codecs[i];
            }
        } catch (Exception) { }
        return null;
    }

    static byte[] EncodeJpeg(Bitmap bitmap, long quality) {
        try {
            ImageCodecInfo codec = FindJpegCodec();
            if (codec == null) return null;
            using (MemoryStream ms = new MemoryStream()) {
                using (EncoderParameters ps = new EncoderParameters(1)) {
                    ps.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
                    bitmap.Save(ms, codec, ps);
                }
                return ms.ToArray();
            }
        } catch (Exception) {
            return null;
        }
    }
}

// Result of GetStats() and Clear(): img-* files currently in the cache.
public sealed class ImageCacheStats {
    public int Count;
    public long Bytes;
}

// One incoming image chunk, already parsed from the server's JSON object
// (src is added by the server; the other fields come from the sender).
public class ImagePacket {
    public string Src, Mid, Mime, Data;
    public int W, H, Seq, Total;
}

// A fully reassembled, validated incoming image. Data is the raw assembled
// payload (still base64-decoded, metadata included); lead calls
// ImageChat.SaveIncoming(img, out error) to re-encode and cache it.
public class AssembledImage {
    public string Src, Mid, Mime;
    public int Width, Height;
    public byte[] Data;
}

// Per-connection reassembly of protocol v1 image chunks.
//
// Key = src + "|" + mid. At most MaxPendingImages incomplete images are kept;
// adding a new one evicts the oldest. Incomplete entries older than
// PendingTimeoutSeconds are dropped by Expire(utcNow) and automatically at the
// start of every Offer. Offer returns an AssembledImage exactly once, when the
// last missing chunk arrives and the result passes all validation; every other
// case (invalid, conflicting, duplicate, incomplete, expired, failed decode)
// returns null. Failed completion removes the entry; conflicting metadata and
// duplicate sequence numbers are ignored without changing the stored entry.
// All methods are thread-safe and never throw.
public class ImageAssembler {
    public const int MaxPendingImages = 24;
    public const int PendingTimeoutSeconds = 90;
    public const int MaxSrcLength = 256;

    sealed class Pending {
        public string Src, Mid, Mime;
        public int W, H, Total;
        public DateTime CreatedUtc;
        public byte[][] Chunks;
        public int Received;
        public long Bytes;
    }

    readonly object sync = new object();
    readonly Dictionary<string, Pending> pending = new Dictionary<string, Pending>(StringComparer.Ordinal);
    readonly List<string> order = new List<string>();

    /// <summary>Number of incomplete images currently buffered.</summary>
    public int PendingCount {
        get {
            lock (sync) {
                return pending.Count;
            }
        }
    }

    /// <summary>
    /// Feed one packet. Returns the completed image once, or null (see the class
    /// comment for the exact accept/ignore rules).
    /// </summary>
    public AssembledImage Offer(ImagePacket p) {
        lock (sync) {
            try {
                ExpireCore(DateTime.UtcNow);
                byte[] bytes;
                if (!ValidatePacket(p, out bytes)) return null;
                string key = p.Src + "|" + p.Mid;
                Pending entry;
                if (!pending.TryGetValue(key, out entry)) {
                    while (pending.Count >= MaxPendingImages) {
                        if (order.Count == 0) break;
                        string oldest = order[0];
                        order.RemoveAt(0);
                        pending.Remove(oldest);
                    }
                    entry = new Pending();
                    entry.Src = p.Src;
                    entry.Mid = p.Mid;
                    entry.Mime = p.Mime;
                    entry.W = p.W;
                    entry.H = p.H;
                    entry.Total = p.Total;
                    entry.CreatedUtc = DateTime.UtcNow;
                    entry.Chunks = new byte[p.Total][];
                    pending[key] = entry;
                    order.Add(key);
                } else {
                    if (entry.Mime != p.Mime || entry.W != p.W || entry.H != p.H || entry.Total != p.Total) {
                        return null; // inconsistent metadata for an existing image: ignore
                    }
                    if (entry.Chunks[p.Seq] != null) return null; // duplicate seq: ignore
                }
                entry.Chunks[p.Seq] = bytes;
                entry.Received++;
                entry.Bytes += bytes.Length;
                if (entry.Received < entry.Total) return null;
                RemoveCore(key);
                return Complete(entry);
            } catch (Exception) {
                return null;
            }
        }
    }

    /// <summary>
    /// Drop incomplete images older than PendingTimeoutSeconds relative to
    /// utcNow. A timestamp in the past (clock skew) expires nothing.
    /// </summary>
    public void Expire(DateTime utcNow) {
        lock (sync) {
            try {
                ExpireCore(utcNow);
            } catch (Exception) { }
        }
    }

    /// <summary>Forget every buffered image (leave/offline/joined).</summary>
    public void Reset() {
        lock (sync) {
            pending.Clear();
            order.Clear();
        }
    }

    void ExpireCore(DateTime utcNow) {
        for (int i = order.Count - 1; i >= 0; i--) {
            string key = order[i];
            Pending entry;
            if (!pending.TryGetValue(key, out entry)) {
                order.RemoveAt(i);
                continue;
            }
            if (utcNow > entry.CreatedUtc &&
                (utcNow - entry.CreatedUtc).TotalSeconds > PendingTimeoutSeconds) {
                pending.Remove(key);
                order.RemoveAt(i);
            }
        }
    }

    void RemoveCore(string key) {
        pending.Remove(key);
        order.Remove(key);
    }

    // Validates one packet and decodes its base64 chunk. Does not touch state.
    static bool ValidatePacket(ImagePacket p, out byte[] bytes) {
        bytes = null;
        if (p == null) return false;
        if (p.Src == null) return false;
        if (p.Src.Trim().Length == 0 || p.Src.Length > MaxSrcLength) return false;
        for (int i = 0; i < p.Src.Length; i++) {
            char c = p.Src[i];
            if (c < 0x20 || c == 0x7F) return false;
        }
        if (!ImageChat.IsValidMid(p.Mid)) return false;
        if (!ImageChat.IsValidMime(p.Mime)) return false;
        if (p.W < 1 || p.W > ImageChat.MaxReceiveSide || p.H < 1 || p.H > ImageChat.MaxReceiveSide) return false;
        if ((long)p.W * p.H > ImageChat.MaxReceivePixels) return false;
        if (p.Total < 1 || p.Total > ImageChat.MaxChunks) return false;
        if (p.Seq < 0 || p.Seq >= p.Total) return false;
        if (!TryDecodeChunkBase64(p.Data, out bytes)) return false;
        // Canonical v1 chunking: every non-final chunk is exactly 32768 bytes and
        // the final chunk is 1..32768 bytes. Together with total = ceil(len/32768)
        // this enforces "(total-1)*32768 < assembled <= total*32768".
        if (p.Seq < p.Total - 1) {
            if (bytes.Length != ImageChat.MaxChunkBytes) return false;
        } else {
            if (bytes.Length < 1 || bytes.Length > ImageChat.MaxChunkBytes) return false;
        }
        return true;
    }

    // Strict standard base64: alphabet only, '=' only in the final two positions,
    // length a multiple of 4, at most 44000 chars; decoded size 1..32768 bytes.
    static bool TryDecodeChunkBase64(string data, out byte[] bytes) {
        bytes = null;
        if (string.IsNullOrEmpty(data)) return false;
        if (data.Length > ImageChat.MaxChunkBase64Chars) return false;
        if ((data.Length & 3) != 0) return false;
        int pad = 0;
        for (int i = 0; i < data.Length; i++) {
            char c = data[i];
            if (c == '=') {
                if (i < data.Length - 2) return false;
                pad++;
                continue;
            }
            if (pad > 0) return false;
            bool ok = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '+' || c == '/';
            if (!ok) return false;
        }
        if (pad > 2) return false;
        try {
            bytes = Convert.FromBase64String(data);
        } catch (FormatException) {
            bytes = null;
            return false;
        }
        if (bytes.Length < 1 || bytes.Length > ImageChat.MaxChunkBytes) {
            bytes = null;
            return false;
        }
        return true;
    }

    // The entry is already removed from the pending map. Assemble, verify the
    // total-length rule, magic, completeness, GDI+ decode and exact dimensions.
    static AssembledImage Complete(Pending e) {
        try {
            if (e.Total < 1 || e.Total > ImageChat.MaxChunks || e.Chunks == null) return null;
            long expectedMin = (long)(e.Total - 1) * ImageChat.MaxChunkBytes;
            long expectedMax = (long)e.Total * ImageChat.MaxChunkBytes;
            if (e.Bytes <= expectedMin || e.Bytes > expectedMax) return null;
            if (e.Bytes > ImageChat.MaxPayloadBytes) return null;
            byte[] data = new byte[(int)e.Bytes];
            int offset = 0;
            for (int i = 0; i < e.Total; i++) {
                byte[] chunk = e.Chunks[i];
                if (chunk == null) return null;
                if (i < e.Total - 1) {
                    if (chunk.Length != ImageChat.MaxChunkBytes) return null;
                } else {
                    if (chunk.Length < 1 || chunk.Length > ImageChat.MaxChunkBytes) return null;
                }
                Buffer.BlockCopy(chunk, 0, data, offset, chunk.Length);
                offset += chunk.Length;
            }
            if (offset != data.Length) return null;
            if (!ImageChat.MagicMatches(data, e.Mime)) return null;
            string error;
            Bitmap check = ImageChat.DecodeToDetached(data, e.Mime, out error);
            if (check == null) return null;
            try {
                if (check.Width != e.W || check.Height != e.H) return null;
            } finally {
                try { check.Dispose(); } catch (Exception) { }
            }
            AssembledImage img = new AssembledImage();
            img.Src = e.Src;
            img.Mid = e.Mid;
            img.Mime = e.Mime;
            img.Width = e.W;
            img.Height = e.H;
            img.Data = data;
            return img;
        } catch (Exception) {
            return null;
        }
    }
}
