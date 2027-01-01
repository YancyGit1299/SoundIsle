using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Runtime.Serialization;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

// Offline tests for native/ImageChat.cs (rc.17 image chat helper).
// Compile together with native/ImageChat.cs via qa/test_image_chat.py and run:
//   ImageChatTests.exe
// No window, no network, no audio. Every synthetic image is generated with
// System.Drawing; all temp files live under %TEMP%\soundisle-image-chat-* and
// all cache writes are redirected with SOUNDISLE_IMAGE_CACHE_DIR, so the real
// %LOCALAPPDATA%\SoundIsle\images cache is never touched.
static class ImageChatTests {
    static int checks = 0;
    static int failures = 0;
    static string rootTmp = "";
    static string origCacheDirEnv = null;
    static string origCacheQuotaEnv = null;

    static void Check(bool ok, string name) {
        checks++;
        if (ok) {
            Console.WriteLine("PASS " + name);
        } else {
            failures++;
            Console.WriteLine("FAIL " + name);
        }
    }

    static void Run(string group, Action test) {
        try {
            test();
        } catch (Exception ex) {
            checks++;
            failures++;
            Console.WriteLine("FAIL " + group + " crashed: " + ex.GetType().Name + ": " + ex.Message);
            Console.WriteLine(ex.StackTrace);
        }
    }

    static int Main() {
        origCacheDirEnv = Environment.GetEnvironmentVariable(ImageChat.CacheDirEnvName);
        origCacheQuotaEnv = Environment.GetEnvironmentVariable(ImageChat.CacheQuotaEnvName);
        rootTmp = Path.Combine(Path.GetTempPath(), "soundisle-image-chat-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(rootTmp);
        try {
            Run("constants", TestConstants);
            Run("prepare-images", TestPrepareImages);
            Run("prepare-errors", TestPrepareErrors);
            Run("prepare-limits", TestPrepareLimits);
            Run("chunking", TestChunking);
            Run("assembler", TestAssembler);
            Run("cache", TestCache);
        } finally {
            Environment.SetEnvironmentVariable(ImageChat.CacheDirEnvName, origCacheDirEnv);
            Environment.SetEnvironmentVariable(ImageChat.CacheQuotaEnvName, origCacheQuotaEnv);
            try {
                if (Directory.Exists(rootTmp)) Directory.Delete(rootTmp, true);
            } catch (Exception) { }
        }
        Console.WriteLine("{\"checks\":" + checks + ",\"passed\":" + (checks - failures) +
                          ",\"failed\":" + failures + ",\"failures\":" + failures + "}");
        return failures == 0 ? 0 : 1;
    }

    // =======================================================================
    // Fixtures / helpers
    // =======================================================================

    static string PathOf(string name) {
        return Path.Combine(rootTmp, name);
    }

    static string SubDir(string name) {
        string p = Path.Combine(rootTmp, name);
        Directory.CreateDirectory(p);
        return p;
    }

    static void SetCacheEnv(string dir, string quota) {
        if (dir != null) Directory.CreateDirectory(dir);
        Environment.SetEnvironmentVariable(ImageChat.CacheDirEnvName, dir);
        Environment.SetEnvironmentVariable(ImageChat.CacheQuotaEnvName, quota);
    }

    static bool BytesEqual(byte[] a, byte[] b) {
        if (a == null || b == null) return a == b;
        if (a.Length != b.Length) return false;
        for (int i = 0; i < a.Length; i++) {
            if (a[i] != b[i]) return false;
        }
        return true;
    }

    static bool HasJpegMagic(byte[] d) {
        return d != null && d.Length >= 3 && d[0] == 0xFF && d[1] == 0xD8 && d[2] == 0xFF;
    }

    static bool HasPngMagic(byte[] d) {
        return d != null && d.Length >= 8 && d[0] == 0x89 && d[1] == 0x50 && d[2] == 0x4E && d[3] == 0x47 &&
               d[4] == 0x0D && d[5] == 0x0A && d[6] == 0x1A && d[7] == 0x0A;
    }

    static Bitmap Decode(byte[] data) {
        using (MemoryStream ms = new MemoryStream(data, false)) {
            using (Image img = Image.FromStream(ms, false, true)) {
                return new Bitmap(img);
            }
        }
    }

    static ImageCodecInfo JpegCodec() {
        ImageCodecInfo[] all = ImageCodecInfo.GetImageEncoders();
        for (int i = 0; i < all.Length; i++) {
            if (all[i].MimeType == "image/jpeg") return all[i];
        }
        return null;
    }

    static byte[] EncodeJpeg(Image image, long quality) {
        using (MemoryStream ms = new MemoryStream()) {
            using (EncoderParameters ps = new EncoderParameters(1)) {
                ps.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
                image.Save(ms, JpegCodec(), ps);
            }
            return ms.ToArray();
        }
    }

    static byte[] EncodePng(Image image) {
        using (MemoryStream ms = new MemoryStream()) {
            image.Save(ms, ImageFormat.Png);
            return ms.ToArray();
        }
    }

    // Smooth vertical gradient with some colour variation (small JPEG, no noise).
    static Bitmap Gradient(int w, int h) {
        Bitmap b = new Bitmap(w, h, PixelFormat.Format24bppRgb);
        using (Graphics g = Graphics.FromImage(b)) {
            for (int y = 0; y < h; y++) {
                int r = (y * 255) / Math.Max(1, h - 1);
                int gr = (y * 3) % 256;
                int bl = 255 - r;
                using (Pen p = new Pen(Color.FromArgb(r, gr, bl))) {
                    g.DrawLine(p, 0, y, w, y);
                }
            }
        }
        return b;
    }

    // High-entropy noise so JPEG output spans several 32768-byte chunks.
    static Bitmap Noise(int w, int h, int seed) {
        Bitmap b = new Bitmap(w, h, PixelFormat.Format24bppRgb);
        Random rnd = new Random(seed);
        for (int y = 0; y < h; y++) {
            for (int x = 0; x < w; x++) {
                b.SetPixel(x, y, Color.FromArgb(rnd.Next(256), rnd.Next(256), rnd.Next(256)));
            }
        }
        return b;
    }

    // Left half opaque red, right half opaque blue (vertical split).
    static Bitmap RedBlueSides(int w, int h) {
        Bitmap b = new Bitmap(w, h, PixelFormat.Format24bppRgb);
        using (Graphics g = Graphics.FromImage(b)) {
            g.Clear(Color.Red);
            g.FillRectangle(Brushes.Blue, w / 2, 0, w - w / 2, h);
        }
        return b;
    }

    // Left half fully transparent, right half opaque red: alpha-flatten fixture.
    static Bitmap TransparentRed(int w, int h) {
        Bitmap b = new Bitmap(w, h, PixelFormat.Format32bppArgb);
        using (Graphics g = Graphics.FromImage(b)) {
            g.Clear(Color.FromArgb(0, 0, 0, 0));
            g.FillRectangle(Brushes.Red, w / 2, 0, w - w / 2, h);
        }
        return b;
    }

    static bool IsRed(Color c) {
        return c.R >= 180 && c.G <= 80 && c.B <= 80;
    }

    static bool IsBlue(Color c) {
        return c.B >= 180 && c.R <= 80 && c.G <= 80;
    }

    static bool IsWhite(Color c) {
        return c.R >= 235 && c.G >= 235 && c.B >= 235;
    }

    // Save a 400x200 red|blue JPEG carrying EXIF orientation (0x0112) so the
    // prepare path has to apply RotateFlip. Orientation 1 saves no tag.
    static void SaveWithOrientation(string path, int orientation) {
        using (Bitmap b = RedBlueSides(400, 200)) {
            if (orientation != 1) {
                PropertyItem pi = (PropertyItem)FormatterServices.GetUninitializedObject(typeof(PropertyItem));
                pi.Id = 0x0112;
                pi.Type = 3;
                pi.Len = 2;
                pi.Value = new byte[] { 0, (byte)orientation };
                b.SetPropertyItem(pi);
            }
            File.WriteAllBytes(path, EncodeJpeg(b, 90));
        }
    }

    // Insert a JPEG COM segment right after SOI. The marker text is valid JPEG
    // metadata that a re-encode must not carry over.
    static byte[] WithJpegComment(byte[] jpeg, string marker) {
        byte[] mark = Encoding.ASCII.GetBytes(marker);
        int segLen = mark.Length + 2;
        byte[] result = new byte[jpeg.Length + 2 + segLen];
        result[0] = jpeg[0];
        result[1] = jpeg[1];
        result[2] = 0xFF;
        result[3] = 0xFE;
        result[4] = (byte)(segLen >> 8);
        result[5] = (byte)(segLen & 0xFF);
        Array.Copy(mark, 0, result, 6, mark.Length);
        Array.Copy(jpeg, 2, result, 6 + mark.Length, jpeg.Length - 2);
        return result;
    }

    static void WriteInt32BE(byte[] buf, int offset, int value) {
        buf[offset] = (byte)((value >> 24) & 0xFF);
        buf[offset + 1] = (byte)((value >> 16) & 0xFF);
        buf[offset + 2] = (byte)((value >> 8) & 0xFF);
        buf[offset + 3] = (byte)(value & 0xFF);
    }

    static uint Crc32(byte[] data, int offset, int count) {
        uint c = 0xFFFFFFFFu;
        for (int i = 0; i < count; i++) {
            c ^= data[offset + i];
            for (int k = 0; k < 8; k++) {
                c = ((c & 1u) != 0) ? (0xEDB88320u ^ (c >> 1)) : (c >> 1);
            }
        }
        return c ^ 0xFFFFFFFFu;
    }

    // Insert a valid PNG tEXt chunk just before IEND.
    static byte[] WithPngText(byte[] png, string keyword, string text) {
        byte[] type = Encoding.ASCII.GetBytes("tEXt");
        byte[] payload = Encoding.ASCII.GetBytes(keyword + "\0" + text);
        byte[] chunk = new byte[12 + payload.Length];
        WriteInt32BE(chunk, 0, payload.Length);
        Array.Copy(type, 0, chunk, 4, 4);
        Array.Copy(payload, 0, chunk, 8, payload.Length);
        uint crc = Crc32(chunk, 4, 4 + payload.Length);
        WriteInt32BE(chunk, 8 + payload.Length, unchecked((int)crc));
        int iend = png.Length - 12;
        byte[] result = new byte[png.Length + chunk.Length];
        Array.Copy(png, 0, result, 0, iend);
        Array.Copy(chunk, 0, result, iend, chunk.Length);
        Array.Copy(png, iend, result, iend + chunk.Length, 12);
        return result;
    }

    static bool ContainsAscii(byte[] data, string text) {
        if (data == null || text == null || text.Length == 0) return false;
        byte[] needle = Encoding.ASCII.GetBytes(text);
        for (int i = 0; i + needle.Length <= data.Length; i++) {
            bool ok = true;
            for (int j = 0; j < needle.Length; j++) {
                if (data[i + j] != needle[j]) {
                    ok = false;
                    break;
                }
            }
            if (ok) return true;
        }
        return false;
    }

    static byte[] Slice(byte[] data, int count) {
        byte[] result = new byte[count];
        Array.Copy(data, 0, result, 0, count);
        return result;
    }

    // Minimal PNG signature + IHDR declaring w x h (no pixels, no valid CRC): the
    // header dimension guard must reject it before GDI+ ever decodes it.
    static byte[] CraftedPngHeader(int w, int h) {
        byte[] d = new byte[45];
        byte[] sig = new byte[] { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A };
        Array.Copy(sig, 0, d, 0, 8);
        WriteInt32BE(d, 8, 13);
        d[12] = (byte)'I';
        d[13] = (byte)'H';
        d[14] = (byte)'D';
        d[15] = (byte)'R';
        WriteInt32BE(d, 16, w);
        WriteInt32BE(d, 20, h);
        d[24] = 8;
        d[25] = 2;
        return d;
    }

    // Minimal JPEG SOI + SOF0 declaring w x h; enough for the header guard.
    static byte[] CraftedJpegHeader(int w, int h) {
        byte[] d = new byte[24];
        d[0] = 0xFF;
        d[1] = 0xD8;
        d[2] = 0xFF;
        d[3] = 0xC0;
        d[4] = 0x00;
        d[5] = 0x11;
        d[6] = 8;
        d[7] = (byte)(h >> 8);
        d[8] = (byte)(h & 0xFF);
        d[9] = (byte)(w >> 8);
        d[10] = (byte)(w & 0xFF);
        d[11] = 3;
        d[12] = 1;
        d[13] = 0x11;
        d[14] = 0;
        d[15] = 2;
        d[16] = 0x11;
        d[17] = 1;
        d[18] = 3;
        d[19] = 0x11;
        d[20] = 1;
        return d;
    }

    static bool ThrowsArg(Action action) {
        try {
            action();
            return false;
        } catch (ArgumentException) {
            return true;
        } catch (Exception) {
            return false;
        }
    }

    static bool SafeCacheName(string path, string mid, string ext) {
        if (string.IsNullOrEmpty(path)) return false;
        string name = Path.GetFileName(path);
        if (mid != null) {
            return Regex.IsMatch(name, "^img-[0-9]{8}-[0-9]{6}-" + Regex.Escape(mid) + "\\." + ext + "$");
        }
        return Regex.IsMatch(name, "^img-[0-9]{8}-[0-9]{6}-[0-9a-f]{32}\\." + ext + "$");
    }

    static bool HasFixtureError(byte[] payload, string error) {
        return payload == null && !string.IsNullOrEmpty(error);
    }

    // =======================================================================
    // Constants / ids
    // =======================================================================

    static void TestConstants() {
        Check(ImageChat.MaxChunkBytes == 32768 && ImageChat.MaxChunks == 64 &&
              ImageChat.MaxPayloadBytes == 2097152 &&
              ImageChat.MaxPayloadBytes == ImageChat.MaxChunkBytes * ImageChat.MaxChunks,
              "constants: 32768-byte chunks x 64 = 2097152-byte max payload");
        Check(ImageChat.MaxSendSide == 1600 && ImageChat.MaxReceiveSide == 4096 &&
              ImageChat.MaxReceivePixels == 16000000 && ImageChat.MaxChunkBase64Chars == 44000,
              "constants: send side 1600, receive side 4096, 16M pixels, 44000-char base64 cap");
        Check(ImageChat.CacheMaxBytes == 200L * 1024 * 1024 &&
              ImageChat.MaxSourceFileBytes == 100L * 1024 * 1024 &&
              ImageChat.MaxSourceSide == 10000,
              "constants: 200 MiB cache, 100 MB source file, 10000 px source side");
        Check(ImageAssembler.MaxPendingImages == 24 && ImageAssembler.PendingTimeoutSeconds == 90,
              "constants: assembler caps 24 pending images and a 90 s timeout");

        Regex hex32 = new Regex("^[0-9a-f]{32}$");
        HashSet<string> seen = new HashSet<string>();
        bool allHex = true;
        bool allUnique = true;
        for (int i = 0; i < 200; i++) {
            string mid = ImageChat.NewMid();
            if (!hex32.IsMatch(mid)) allHex = false;
            if (!seen.Add(mid)) allUnique = false;
        }
        Check(allHex, "NewMid: 200 generated ids are exactly 32 lowercase hex characters");
        Check(allUnique, "NewMid: 200 generated ids are unique");
    }

    // =======================================================================
    // PrepareFile / PrepareImage happy paths
    // =======================================================================

    static void TestPrepareImages() {
        string mime, error;
        int w, h;

        // --- large landscape PNG: 2400x1200 -> 1600x800 JPEG ------------------
        string landscape = PathOf("landscape-2400x1200.png");
        using (Bitmap b = Gradient(2400, 1200)) {
            b.Save(landscape, ImageFormat.Png);
        }
        byte[] p = ImageChat.PrepareFile(landscape, out mime, out w, out h, out error);
        Check(p != null && mime == "image/jpeg" && w == 1600 && h == 800 && error == null,
              "PrepareFile: 2400x1200 PNG -> 1600x800 image/jpeg with no error");
        Check(p != null && HasJpegMagic(p), "PrepareFile: landscape output starts with JPEG SOI/APP magic");
        Check(p != null && p.Length > 0 && p.Length <= ImageChat.MaxPayloadBytes,
              "PrepareFile: landscape JPEG fits the 2 MiB payload limit");
        if (p != null) {
            using (Bitmap d = Decode(p)) {
                Check(d.Width == 1600 && d.Height == 800, "PrepareFile: output decodes with the reported 1600x800 dimensions");
            }
        } else {
            Check(false, "PrepareFile: output decodes with the reported 1600x800 dimensions");
        }
        Check(File.Exists(landscape) && landscape.Length > 0, "PrepareFile fixture: source file still present");
        File.Delete(landscape);
        Check(!File.Exists(landscape), "PrepareFile: source file is not kept locked (deletable after prepare)");

        // --- large portrait JPEG: 1000x2400 -> 667x1600 -----------------------
        string portrait = PathOf("portrait-1000x2400.jpg");
        using (Bitmap b = Gradient(1000, 2400)) {
            File.WriteAllBytes(portrait, EncodeJpeg(b, 90));
        }
        p = ImageChat.PrepareFile(portrait, out mime, out w, out h, out error);
        Check(p != null && mime == "image/jpeg" && w == 667 && h == 1600 && error == null,
              "PrepareFile: 1000x2400 JPEG -> 667x1600 image/jpeg (portrait long side capped)");
        Check(p != null && p.Length <= ImageChat.MaxPayloadBytes && HasJpegMagic(p),
              "PrepareFile: portrait output is a JPEG within the payload limit");

        // --- small image is never enlarged ------------------------------------
        string small = PathOf("small-320x200.png");
        using (Bitmap b = Gradient(320, 200)) {
            b.Save(small, ImageFormat.Png);
        }
        p = ImageChat.PrepareFile(small, out mime, out w, out h, out error);
        Check(p != null && w == 320 && h == 200 && error == null, "PrepareFile: small 320x200 image is not enlarged");
        Check(p != null && HasJpegMagic(p) && mime == "image/jpeg", "PrepareFile: small image is still encoded as JPEG");

        // --- exact 1600 boundary stays; 3200x2000 scales to exactly 1600x1000 --
        string exact = PathOf("exact-1600x1000.png");
        using (Bitmap b = Gradient(1600, 1000)) {
            b.Save(exact, ImageFormat.Png);
        }
        p = ImageChat.PrepareFile(exact, out mime, out w, out h, out error);
        Check(p != null && w == 1600 && h == 1000, "PrepareFile: an image already 1600 px on the long side keeps its dimensions");

        string wide = PathOf("wide-3200x2000.png");
        using (Bitmap b = Gradient(3200, 2000)) {
            b.Save(wide, ImageFormat.Png);
        }
        p = ImageChat.PrepareFile(wide, out mime, out w, out h, out error);
        Check(p != null && w == 1600 && h == 1000 && error == null,
              "PrepareFile: 3200x2000 scales with aspect ratio to exactly 1600x1000");

        // --- alpha flatten onto white -----------------------------------------
        string alpha = PathOf("alpha-300x200.png");
        using (Bitmap b = TransparentRed(300, 200)) {
            b.Save(alpha, ImageFormat.Png);
        }
        p = ImageChat.PrepareFile(alpha, out mime, out w, out h, out error);
        Check(p != null && w == 300 && h == 200 && error == null, "PrepareFile: transparent PNG prepares at its original 300x200 size");
        if (p != null) {
            using (Bitmap d = Decode(p)) {
                Check(IsWhite(d.GetPixel(40, 100)), "alpha flatten: transparent left half becomes white in the JPEG");
                Check(IsRed(d.GetPixel(260, 100)), "alpha flatten: opaque red right half stays red");
            }
        } else {
            Check(false, "alpha flatten: transparent left half becomes white in the JPEG");
            Check(false, "alpha flatten: opaque red right half stays red");
        }

        // --- EXIF orientation 1/3/6/8 -----------------------------------------
        // Source is always 400x200 red|blue (red on the left).
        string exif1 = PathOf("exif-ori1.jpg");
        SaveWithOrientation(exif1, 1);
        p = ImageChat.PrepareFile(exif1, out mime, out w, out h, out error);
        Check(p != null && w == 400 && h == 200, "EXIF: orientation 1 keeps the 400x200 layout");
        if (p != null) {
            using (Bitmap d = Decode(p)) {
                Check(IsRed(d.GetPixel(100, 100)) && IsBlue(d.GetPixel(300, 100)),
                      "EXIF: orientation 1 keeps red left / blue right");
            }
        } else {
            Check(false, "EXIF: orientation 1 keeps red left / blue right");
        }

        string exif3 = PathOf("exif-ori3.jpg");
        SaveWithOrientation(exif3, 3);
        p = ImageChat.PrepareFile(exif3, out mime, out w, out h, out error);
        Check(p != null && w == 400 && h == 200, "EXIF: orientation 3 (180 degrees) keeps 400x200");
        if (p != null) {
            using (Bitmap d = Decode(p)) {
                Check(IsBlue(d.GetPixel(100, 100)) && IsRed(d.GetPixel(300, 100)),
                      "EXIF: orientation 3 rotates 180 degrees (blue left / red right)");
            }
        } else {
            Check(false, "EXIF: orientation 3 rotates 180 degrees (blue left / red right)");
        }

        string exif6 = PathOf("exif-ori6.jpg");
        SaveWithOrientation(exif6, 6);
        p = ImageChat.PrepareFile(exif6, out mime, out w, out h, out error);
        Check(p != null && w == 200 && h == 400, "EXIF: orientation 6 (rotate 90 CW) swaps to 200x400");
        if (p != null) {
            using (Bitmap d = Decode(p)) {
                Check(IsRed(d.GetPixel(100, 80)) && IsBlue(d.GetPixel(100, 320)),
                      "EXIF: orientation 6 moves red to the top and blue to the bottom");
            }
        } else {
            Check(false, "EXIF: orientation 6 moves red to the top and blue to the bottom");
        }

        string exif8 = PathOf("exif-ori8.jpg");
        SaveWithOrientation(exif8, 8);
        p = ImageChat.PrepareFile(exif8, out mime, out w, out h, out error);
        Check(p != null && w == 200 && h == 400, "EXIF: orientation 8 (rotate 270 CW) swaps to 200x400");
        if (p != null) {
            using (Bitmap d = Decode(p)) {
                Check(IsBlue(d.GetPixel(100, 80)) && IsRed(d.GetPixel(100, 320)),
                      "EXIF: orientation 8 moves blue to the top and red to the bottom");
            }
        } else {
            Check(false, "EXIF: orientation 8 moves blue to the top and red to the bottom");
        }

        // --- BMP and GIF sources from the file dialog filter ------------------
        string bmp = PathOf("small-160x100.bmp");
        using (Bitmap b = Gradient(160, 100)) {
            b.Save(bmp, ImageFormat.Bmp);
        }
        p = ImageChat.PrepareFile(bmp, out mime, out w, out h, out error);
        Check(p != null && mime == "image/jpeg" && w == 160 && h == 100 && HasJpegMagic(p),
              "PrepareFile: BMP source decodes and becomes a 160x100 JPEG");

        string gif = PathOf("small-120x80.gif");
        using (Bitmap b = Gradient(120, 80)) {
            b.Save(gif, ImageFormat.Gif);
        }
        p = ImageChat.PrepareFile(gif, out mime, out w, out h, out error);
        Check(p != null && mime == "image/jpeg" && w == 120 && h == 80 && HasJpegMagic(p),
              "PrepareFile: GIF source decodes and becomes a 120x80 JPEG");

        // --- direct PrepareImage (clipboard-style source) ----------------------
        using (Bitmap src = Gradient(500, 300)) {
            p = ImageChat.PrepareImage(src, out mime, out w, out h, out error);
            Check(p != null && w == 500 && h == 300 && mime == "image/jpeg" && error == null,
                  "PrepareImage: 500x300 bitmap prepares without resizing");
            bool alive = true;
            try {
                int stillThere = src.Width;
                if (stillThere != 500) alive = false;
            } catch (Exception) {
                alive = false;
            }
            Check(alive, "PrepareImage: caller's source image is not disposed or mutated");
        }
        using (Bitmap src = TransparentRed(300, 200)) {
            p = ImageChat.PrepareImage(src, out mime, out w, out h, out error);
            if (p != null) {
                using (Bitmap d = Decode(p)) {
                    Check(IsWhite(d.GetPixel(40, 100)) && IsRed(d.GetPixel(260, 100)),
                          "PrepareImage: transparent source is flattened onto white like PrepareFile");
                }
            } else {
                Check(false, "PrepareImage: transparent source is flattened onto white like PrepareFile");
            }
        }
    }

    // =======================================================================
    // PrepareFile / PrepareImage error paths (never throw, always an error)
    // =======================================================================

    static void TestPrepareErrors() {
        string mime, error;
        int w, h;

        // missing, empty, non-image
        byte[] p = ImageChat.PrepareFile(PathOf("does-not-exist.png"), out mime, out w, out h, out error);
        Check(HasFixtureError(p, error), "PrepareFile: missing file -> null + error");

        string empty = PathOf("empty.bin");
        File.WriteAllBytes(empty, new byte[0]);
        p = ImageChat.PrepareFile(empty, out mime, out w, out h, out error);
        Check(HasFixtureError(p, error), "PrepareFile: empty file -> null + error");

        string text = PathOf("not-an-image.txt");
        File.WriteAllText(text, "this is definitely not an image");
        p = ImageChat.PrepareFile(text, out mime, out w, out h, out error);
        Check(HasFixtureError(p, error), "PrepareFile: non-image text file -> null + error");

        // null / disposed Image sources
        bool threw = false;
        p = null;
        error = null;
        mime = null;
        w = -1;
        h = -1;
        try {
            p = ImageChat.PrepareImage(null, out mime, out w, out h, out error);
        } catch (Exception) {
            threw = true;
        }
        Check(!threw && p == null && !string.IsNullOrEmpty(error) && mime == null && w == 0 && h == 0,
              "PrepareImage: null source -> null payload, zero dims, non-empty error, no throw");

        threw = false;
        p = null;
        error = null;
        Bitmap dead = new Bitmap(32, 32);
        dead.Dispose();
        try {
            p = ImageChat.PrepareImage(dead, out mime, out w, out h, out error);
        } catch (Exception) {
            threw = true;
        }
        Check(!threw && HasFixtureError(p, error), "PrepareImage: disposed source -> null + error, no throw");

        // over 100 MB (sparse-ish file; rejected from FileInfo.Length before reading)
        string huge = PathOf("over-100mb.bin");
        using (FileStream fs = new FileStream(huge, FileMode.Create, FileAccess.Write, FileShare.None)) {
            fs.SetLength(ImageChat.MaxSourceFileBytes + 1);
        }
        p = ImageChat.PrepareFile(huge, out mime, out w, out h, out error);
        Check(HasFixtureError(p, error) && error.Contains("100"),
              "PrepareFile: file larger than 100 MB -> null + size error");
        File.Delete(huge);

        // source side > 10000 px (real 10001x1 PNG and JPEG, rejected from header)
        string widePng = PathOf("source-10001x1.png");
        using (Bitmap b = new Bitmap(10001, 1, PixelFormat.Format24bppRgb)) {
            using (Graphics g = Graphics.FromImage(b)) {
                g.Clear(Color.Teal);
            }
            b.Save(widePng, ImageFormat.Png);
        }
        p = ImageChat.PrepareFile(widePng, out mime, out w, out h, out error);
        Check(HasFixtureError(p, error) && error.Contains("10000"),
              "PrepareFile: 10001x1 PNG rejected by the 10000 px source side limit");

        string wideJpg = PathOf("source-10001x1.jpg");
        using (Bitmap b = new Bitmap(10001, 1, PixelFormat.Format24bppRgb)) {
            using (Graphics g = Graphics.FromImage(b)) {
                g.Clear(Color.Teal);
            }
            File.WriteAllBytes(wideJpg, EncodeJpeg(b, 85));
        }
        p = ImageChat.PrepareFile(wideJpg, out mime, out w, out h, out error);
        Check(HasFixtureError(p, error) && error.Contains("10000"),
              "PrepareFile: 10001x1 JPEG rejected by the 10000 px source side limit");

        // crafted huge headers: rejected from the header BEFORE GDI+ allocation
        string craftedPng = PathOf("crafted-9000x9000.png");
        File.WriteAllBytes(craftedPng, CraftedPngHeader(9000, 9000));
        p = ImageChat.PrepareFile(craftedPng, out mime, out w, out h, out error);
        Check(HasFixtureError(p, error) && error.Contains("5000"),
              "PrepareFile: crafted 9000x9000 PNG (81M px) rejected by the 50M source pixel cap");

        string craftedJpg = PathOf("crafted-9000x9000.jpg");
        File.WriteAllBytes(craftedJpg, CraftedJpegHeader(9000, 9000));
        p = ImageChat.PrepareFile(craftedJpg, out mime, out w, out h, out error);
        Check(HasFixtureError(p, error) && error.Contains("5000"),
              "PrepareFile: crafted 9000x9000 JPEG header rejected by the 50M source pixel cap");

        // damaged / truncated files
        string completeJpg = PathOf("complete-400x200.jpg");
        SaveWithOrientation(completeJpg, 1);
        byte[] fullJpg = File.ReadAllBytes(completeJpg);
        string cutJpg = PathOf("truncated.jpg");
        File.WriteAllBytes(cutJpg, Slice(fullJpg, fullJpg.Length * 2 / 3));
        p = ImageChat.PrepareFile(cutJpg, out mime, out w, out h, out error);
        Check(HasFixtureError(p, error), "PrepareFile: truncated JPEG (no EOI) -> null + error");

        string completePng = PathOf("complete-400x200.png");
        using (Bitmap b = Gradient(400, 200)) {
            b.Save(completePng, ImageFormat.Png);
        }
        byte[] fullPng = File.ReadAllBytes(completePng);
        string cutPng = PathOf("truncated.png");
        File.WriteAllBytes(cutPng, Slice(fullPng, fullPng.Length * 2 / 3));
        p = ImageChat.PrepareFile(cutPng, out mime, out w, out h, out error);
        Check(HasFixtureError(p, error), "PrepareFile: truncated PNG (no IEND) -> null + error");

        // garbage with a JPEG signature
        string junkJpg = PathOf("junk-with-jpeg-magic.jpg");
        byte[] junk = new byte[8192];
        new Random(17).NextBytes(junk);
        junk[0] = 0xFF;
        junk[1] = 0xD8;
        junk[2] = 0xFF;
        File.WriteAllBytes(junkJpg, junk);
        p = ImageChat.PrepareFile(junkJpg, out mime, out w, out h, out error);
        Check(HasFixtureError(p, error), "PrepareFile: garbage bytes with JPEG magic -> null + error");
    }

    // =======================================================================
    // Prepare output size: quality fallback and hard ceiling
    // =======================================================================

    static void TestPrepareLimits() {
        string mime, error;
        int w, h, quality;
        byte[] q85 = null;
        using (Bitmap noise = Noise(1600, 1600, 42)) {
            // Public path: real 2 MiB ceiling.
            byte[] pub = ImageChat.PrepareImage(noise, out mime, out w, out h, out error);
            Check(pub != null && pub.Length > 0 && pub.Length <= ImageChat.MaxPayloadBytes &&
                  w == 1600 && h == 1600 && mime == "image/jpeg" && HasJpegMagic(pub),
                  "PrepareImage: 1600x1600 noise JPEG fits the real 2 MiB limit at 1600x1600");

            // Internal hook: force q85 -> q75 -> q65 and then the failure path.
            q85 = ImageChat.PrepareImageLimited(noise, ImageChat.MaxPayloadBytes,
                out mime, out w, out h, out error, out quality);
            Check(q85 != null && quality == 85 && w == 1600 && h == 1600 && error == null,
                  "quality retry: noise image fits at q85 when the 2 MiB limit allows it");
            Check(q85 != null && q85.Length > ImageChat.MaxChunkBytes && q85.Length < 1887500,
                  "quality retry fixture: q85 noise payload is multi-chunk (~1.89 MB)");

            byte[] q75 = ImageChat.PrepareImageLimited(noise, q85.Length - 1,
                out mime, out w, out h, out error, out quality);
            Check(q75 != null && quality == 75 && q75.Length <= q85.Length - 1 && error == null,
                  "quality retry: limit one byte below q85 falls back to q75 and stays under the limit");
            Check(q75 != null && q85 != null && q75.Length < q85.Length,
                  "quality retry: q75 output is smaller than q85 output");

            byte[] q65 = null;
            if (q75 != null) {
                q65 = ImageChat.PrepareImageLimited(noise, q75.Length - 1,
                    out mime, out w, out h, out error, out quality);
            }
            Check(q65 != null && quality == 65 && q75 != null && q65.Length <= q75.Length - 1 && error == null,
                  "quality retry: limit one byte below q75 falls back to q65 and stays under the limit");
            Check(q65 != null && q75 != null && q65.Length < q75.Length,
                  "quality retry: q65 output is smaller than q75 output");

            byte[] tooBig = ImageChat.PrepareImageLimited(noise, 1024,
                out mime, out w, out h, out error, out quality);
            Check(tooBig == null && quality == 0 && !string.IsNullOrEmpty(error) &&
                  mime == null && w == 0 && h == 0,
                  "quality retry: payload limit below q65 -> null, quality 0, zero dims, non-empty error");
        }
        Check(ImageChat.PrepareImage(null, out mime, out w, out h, out error) == null,
              "PrepareImage: null source rejected on the public path as well");
    }

    // =======================================================================
    // Chunk builder
    // =======================================================================

    static void TestChunking() {
        string mid = ImageChat.NewMid();
        int[] sizes = new int[] {
            1, 2, 3, 32767, 32768, 32769, 65536, 65537, 98304, ImageChat.MaxPayloadBytes
        };
        for (int si = 0; si < sizes.Length; si++) {
            int size = sizes[si];
            byte[] payload = new byte[size];
            for (int i = 0; i < size; i++) payload[i] = (byte)((i * 31 + 7) & 0xFF);
            List<Dictionary<string, object>> chunks = ImageChat.BuildChunks(payload, "image/jpeg", 400, 300, mid);
            int expectedTotal = (size + ImageChat.MaxChunkBytes - 1) / ImageChat.MaxChunkBytes;
            Check(chunks.Count == expectedTotal,
                  "chunks: " + size + " bytes -> " + expectedTotal + " chunks");
            bool ok = chunks.Count == expectedTotal;
            if (ok) {
                byte[] rebuilt = new byte[size];
                int offset = 0;
                for (int seq = 0; seq < chunks.Count; seq++) {
                    Dictionary<string, object> c = chunks[seq];
                    bool fields = c.Count == 8 && (string)c["t"] == "img" && (string)c["mid"] == mid &&
                                  (string)c["mime"] == "image/jpeg" &&
                                  Convert.ToInt32(c["w"]) == 400 && Convert.ToInt32(c["h"]) == 300 &&
                                  Convert.ToInt32(c["seq"]) == seq &&
                                  Convert.ToInt32(c["total"]) == expectedTotal && !c.ContainsKey("src");
                    if (!fields) {
                        ok = false;
                        break;
                    }
                    string data = c["data"] as string;
                    if (data == null || data.Length > ImageChat.MaxChunkBase64Chars || (data.Length & 3) != 0) {
                        ok = false;
                        break;
                    }
                    byte[] raw;
                    try {
                        raw = Convert.FromBase64String(data);
                    } catch (FormatException) {
                        ok = false;
                        break;
                    }
                    if (Convert.ToBase64String(raw) != data) {
                        ok = false;
                        break;
                    }
                    int want = Math.Min(ImageChat.MaxChunkBytes, size - offset);
                    if (raw.Length != want) {
                        ok = false;
                        break;
                    }
                    Buffer.BlockCopy(raw, 0, rebuilt, offset, raw.Length);
                    offset += raw.Length;
                }
                if (offset != size || !BytesEqual(rebuilt, payload)) ok = false;
            }
            Check(ok, "chunks: " + size + " bytes fields, standard base64, chunk sizes and payload roundtrip");
            if (size == 1 && chunks.Count == 1) {
                string d = (string)chunks[0]["data"];
                Check(d == "Bw==" && d.Length == 4, "chunks: 1-byte payload uses padded standard base64 (Bw==)");
            }
            if (size == 2 && chunks.Count == 1) {
                string d = (string)chunks[0]["data"];
                Check(d.Length == 4 && d.EndsWith("=") && !d.EndsWith("=="),
                      "chunks: 2-byte payload uses a single '=' pad");
            }
            if (size == 32769) {
                byte[] tail = Convert.FromBase64String((string)chunks[1]["data"]);
                Check(tail.Length == 1 && ((string)chunks[1]["data"]).EndsWith("=="),
                      "chunks: 32769 bytes -> full 32768 chunk plus a padded 1-byte final chunk");
            }
        }

        // 2 MiB boundary: full chunk base64 is 43692 chars; 64 chunks; last is full.
        {
            byte[] payload = new byte[ImageChat.MaxPayloadBytes];
            List<Dictionary<string, object>> chunks = ImageChat.BuildChunks(payload, "image/jpeg", 400, 300, mid);
            string first = (string)chunks[0]["data"];
            byte[] lastRaw = Convert.FromBase64String((string)chunks[chunks.Count - 1]["data"]);
            Check(chunks.Count == 64 && first.Length == 43692 && first.Length <= ImageChat.MaxChunkBase64Chars &&
                  lastRaw.Length == 32768,
                  "chunks: 2 MiB payload -> 64 chunks, 43692-char base64 per full chunk, full final chunk");
        }

        // JSON serialization with the same serializer Post() uses.
        byte[] realJpeg;
        int rw, rh;
        string rm, re;
        using (Bitmap b = Noise(640, 480, 11)) {
            realJpeg = ImageChat.PrepareImage(b, out rm, out rw, out rh, out re);
        }
        string realMid = ImageChat.NewMid();
        List<Dictionary<string, object>> realChunks = ImageChat.BuildChunks(realJpeg, "image/jpeg", rw, rh, realMid);
        Check(realChunks.Count > 1,
              "chunks fixture: noise JPEG spans multiple chunks (total=" + realChunks.Count + ")");
        JavaScriptSerializer jss = new JavaScriptSerializer();
        string json = jss.Serialize(realChunks);
        List<Dictionary<string, object>> back = jss.Deserialize<List<Dictionary<string, object>>>(json);
        bool rt = back != null && back.Count == realChunks.Count;
        if (rt) {
            byte[] rebuilt = new byte[realJpeg.Length];
            int offset = 0;
            for (int i = 0; i < back.Count; i++) {
                Dictionary<string, object> c = back[i];
                bool fields = c.Count == 8 && (string)c["t"] == "img" && (string)c["mid"] == realMid &&
                              (string)c["mime"] == "image/jpeg" &&
                              Convert.ToInt32(c["w"]) == rw && Convert.ToInt32(c["h"]) == rh &&
                              Convert.ToInt32(c["seq"]) == i &&
                              Convert.ToInt32(c["total"]) == realChunks.Count;
                if (!fields) {
                    rt = false;
                    break;
                }
                byte[] raw = Convert.FromBase64String((string)c["data"]);
                if (offset + raw.Length > rebuilt.Length) {
                    rt = false;
                    break;
                }
                Buffer.BlockCopy(raw, 0, rebuilt, offset, raw.Length);
                offset += raw.Length;
            }
            if (offset != rebuilt.Length || !BytesEqual(rebuilt, realJpeg)) rt = false;
        }
        Check(rt, "chunks: JavaScriptSerializer roundtrip preserves every field and reassembles the JPEG");
        Check(json.Contains("\"t\":\"img\"") && json.Contains("\"total\":" + realChunks.Count) &&
              json.Contains("\"mid\":\"" + realMid + "\""),
              "chunks: serialized JSON carries t:img, mid and total");

        // Programmer errors throw ArgumentException (prepared payloads never do).
        byte[] tiny = new byte[8];
        string goodMid = ImageChat.NewMid();
        string overloaded = "ABCDEF0123456789ABCDEF0123456789";
        Check(ThrowsArg(delegate { ImageChat.BuildChunks(null, "image/jpeg", 10, 10, goodMid); }),
              "chunks reject: null payload");
        Check(ThrowsArg(delegate { ImageChat.BuildChunks(new byte[0], "image/jpeg", 10, 10, goodMid); }),
              "chunks reject: empty payload");
        Check(ThrowsArg(delegate { ImageChat.BuildChunks(new byte[ImageChat.MaxPayloadBytes + 1], "image/jpeg", 10, 10, goodMid); }),
              "chunks reject: payload larger than 2 MiB");
        Check(ThrowsArg(delegate { ImageChat.BuildChunks(tiny, "image/gif", 10, 10, goodMid); }),
              "chunks reject: unsupported mime");
        Check(ThrowsArg(delegate { ImageChat.BuildChunks(tiny, "image/jpeg", 10, 10, overloaded); }),
              "chunks reject: uppercase mid");
        Check(ThrowsArg(delegate { ImageChat.BuildChunks(tiny, "image/jpeg", 10, 10, goodMid.Substring(0, 31)); }),
              "chunks reject: 31-character mid");
        Check(ThrowsArg(delegate { ImageChat.BuildChunks(tiny, "image/jpeg", 10, 10, "../../" + goodMid); }),
              "chunks reject: path-like mid");
        Check(ThrowsArg(delegate { ImageChat.BuildChunks(tiny, "image/jpeg", 0, 10, goodMid); }),
              "chunks reject: width 0");
        Check(ThrowsArg(delegate { ImageChat.BuildChunks(tiny, "image/jpeg", 4097, 10, goodMid); }),
              "chunks reject: width 4097");
        Check(ThrowsArg(delegate { ImageChat.BuildChunks(tiny, "image/jpeg", 10, 0, goodMid); }),
              "chunks reject: height 0");
        Check(ThrowsArg(delegate { ImageChat.BuildChunks(tiny, "image/jpeg", 10, 4097, goodMid); }),
              "chunks reject: height 4097");
        Check(ThrowsArg(delegate { ImageChat.BuildChunks(tiny, "image/jpeg", 4096, 4096, goodMid); }),
              "chunks reject: 4096x4096 exceeds the 16M pixel cap");
    }

    // =======================================================================
    // Assembler
    // =======================================================================

    sealed class ChunkSet {
        public byte[] Payload;
        public string Mime;
        public string Mid;
        public int W;
        public int H;
        public List<Dictionary<string, object>> Chunks;
    }

    static ChunkSet SetFor(byte[] payload, string mime, int w, int h, string mid) {
        ChunkSet s = new ChunkSet();
        s.Payload = payload;
        s.Mime = mime;
        s.Mid = mid;
        s.W = w;
        s.H = h;
        s.Chunks = ImageChat.BuildChunks(payload, mime, w, h, mid);
        return s;
    }

    static ImagePacket Pkt(ChunkSet s, int seq, string src) {
        Dictionary<string, object> c = s.Chunks[seq];
        ImagePacket p = new ImagePacket();
        p.Src = src;
        p.Mid = (string)c["mid"];
        p.Mime = (string)c["mime"];
        p.W = Convert.ToInt32(c["w"]);
        p.H = Convert.ToInt32(c["h"]);
        p.Seq = Convert.ToInt32(c["seq"]);
        p.Total = Convert.ToInt32(c["total"]);
        p.Data = (string)c["data"];
        return p;
    }

    static ImagePacket Pkt(ChunkSet s, int seq, string src, string midOverride) {
        ImagePacket p = Pkt(s, seq, src);
        p.Mid = midOverride;
        return p;
    }

    static ImagePacket Copy(ImagePacket p) {
        if (p == null) return null;
        ImagePacket q = new ImagePacket();
        q.Src = p.Src;
        q.Mid = p.Mid;
        q.Mime = p.Mime;
        q.W = p.W;
        q.H = p.H;
        q.Seq = p.Seq;
        q.Total = p.Total;
        q.Data = p.Data;
        return q;
    }

    static AssembledImage FeedAll(ImageAssembler asm, ChunkSet s, string src) {
        AssembledImage got = null;
        for (int i = 0; i < s.Chunks.Count; i++) {
            AssembledImage r = asm.Offer(Pkt(s, i, src));
            if (r != null) got = r;
        }
        return got;
    }

    static bool RejectedOnCompletion(ChunkSet s, string src) {
        ImageAssembler asm = new ImageAssembler();
        AssembledImage got = FeedAll(asm, s, src);
        return got == null && asm.PendingCount == 0;
    }

    static void TestAssembler() {
        string mime, error;
        int sw, sh, ww, wh, mw, mh;
        byte[] jpegSmall;
        using (Bitmap b = Gradient(64, 64)) {
            jpegSmall = ImageChat.PrepareImage(b, out mime, out sw, out sh, out error);
        }
        byte[] jpegWide;
        using (Bitmap b = Gradient(320, 200)) {
            jpegWide = ImageChat.PrepareImage(b, out mime, out ww, out wh, out error);
        }
        byte[] jpegMulti;
        using (Bitmap b = Noise(640, 480, 11)) {
            jpegMulti = ImageChat.PrepareImage(b, out mime, out mw, out mh, out error);
        }
        byte[] pngBytes;
        using (Bitmap b = TransparentRed(320, 200)) {
            pngBytes = EncodePng(b);
        }

        // --- ordered single-chunk JPEG ----------------------------------------
        ChunkSet single = SetFor(jpegSmall, "image/jpeg", sw, sh, ImageChat.NewMid());
        Check(single.Chunks.Count == 1, "assembler fixture: small JPEG fits one chunk");
        ImageAssembler asm = new ImageAssembler();
        AssembledImage got = asm.Offer(Pkt(single, 0, "peer-a"));
        Check(got != null, "assembler: valid single-chunk JPEG completes on its first (only) chunk");
        Check(got != null && got.Src == "peer-a" && got.Mid == single.Mid && got.Mime == "image/jpeg" &&
              got.Width == sw && got.Height == sh && BytesEqual(got.Data, jpegSmall),
              "assembler: completed image carries exact src/mid/mime/dims/raw bytes");
        Check(asm.PendingCount == 0, "assembler: completed image is removed from pending");

        // --- valid PNG (no alpha loss in the raw payload) ---------------------
        ChunkSet pngSet = SetFor(pngBytes, "image/png", 320, 200, ImageChat.NewMid());
        got = new ImageAssembler().Offer(Pkt(pngSet, 0, "peer-png"));
        Check(got != null && got.Mime == "image/png" && got.Width == 320 && got.Height == 200 &&
              BytesEqual(got.Data, pngBytes),
              "assembler: valid PNG completes with mime image/png and exact bytes");

        // --- multi-chunk, out of order ----------------------------------------
        ChunkSet multi = SetFor(jpegMulti, "image/jpeg", mw, mh, ImageChat.NewMid());
        Check(multi.Chunks.Count > 1 && multi.Chunks.Count <= ImageChat.MaxChunks,
              "assembler fixture: noise JPEG spans " + multi.Chunks.Count + " chunks");
        asm = new ImageAssembler();
        int total = multi.Chunks.Count;
        int[] order = new int[total];
        order[0] = total - 1;
        for (int i = 1; i < total; i++) order[i] = i - 1;
        AssembledImage done = null;
        bool premature = false;
        bool midPending = true;
        for (int k = 0; k < order.Length; k++) {
            int seq = order[k];
            AssembledImage r = asm.Offer(Pkt(multi, seq, "peer-multi"));
            if (r != null && k != order.Length - 1) premature = true;
            if (k == 0 && asm.PendingCount != 1) midPending = false;
            if (k == order.Length - 1) done = r;
        }
        Check(midPending, "assembler: first out-of-order chunk creates exactly one pending image");
        Check(!premature, "assembler: out-of-order chunks return null until the last missing chunk arrives");
        Check(done != null && done.Src == "peer-multi" && done.Mid == multi.Mid &&
              done.Width == mw && done.Height == mh && BytesEqual(done.Data, jpegMulti),
              "assembler: out-of-order image completes with the exact reassembled bytes");
        Check(asm.PendingCount == 0, "assembler: out-of-order completion empties pending state");

        // --- missing chunk -----------------------------------------------------
        string midMissing = ImageChat.NewMid();
        asm = new ImageAssembler();
        bool early = false;
        for (int seq = 0; seq < total - 1; seq++) {
            if (asm.Offer(Pkt(multi, seq, "peer-miss", midMissing)) != null) early = true;
        }
        Check(!early && asm.PendingCount == 1,
              "assembler: image missing its last chunk stays incomplete (pending 1)");
        got = asm.Offer(Pkt(multi, total - 1, "peer-miss", midMissing));
        Check(got != null && BytesEqual(got.Data, jpegMulti) && asm.PendingCount == 0,
              "assembler: the missing final chunk completes the image");

        // --- duplicate seq with identical data is ignored ---------------------
        string midDup = ImageChat.NewMid();
        asm = new ImageAssembler();
        AssembledImage dupEarly = asm.Offer(Pkt(multi, 0, "peer-dup", midDup));
        AssembledImage dupAgain = asm.Offer(Pkt(multi, 0, "peer-dup", midDup));
        Check(dupEarly == null && dupAgain == null && asm.PendingCount == 1,
              "assembler: duplicate seq with identical data is ignored without completing");
        for (int seq = 1; seq < total; seq++) {
            got = asm.Offer(Pkt(multi, seq, "peer-dup", midDup));
        }
        Check(got != null && BytesEqual(got.Data, jpegMulti),
              "assembler: image still completes after an identical duplicate chunk");

        // --- duplicate seq with conflicting data is ignored -------------------
        string midConflict = ImageChat.NewMid();
        asm = new ImageAssembler();
        asm.Offer(Pkt(multi, 0, "peer-conflict", midConflict));
        ImagePacket conflict = Pkt(multi, 0, "peer-conflict", midConflict);
        conflict.Data = Convert.ToBase64String(new byte[ImageChat.MaxChunkBytes]);
        AssembledImage conflictResult = asm.Offer(conflict);
        Check(conflictResult == null && asm.PendingCount == 1,
              "assembler: conflicting duplicate for an already-received seq is rejected and keeps the entry");
        for (int seq = 1; seq < total; seq++) {
            got = asm.Offer(Pkt(multi, seq, "peer-conflict", midConflict));
        }
        Check(got != null && BytesEqual(got.Data, jpegMulti),
              "assembler: conflicting duplicate did not replace the first chunk; image completes with original bytes");

        // --- inconsistent metadata is ignored (entry intact) ------------------
        string midMeta = ImageChat.NewMid();
        asm = new ImageAssembler();
        asm.Offer(Pkt(multi, 0, "peer-meta", midMeta));
        ImagePacket metaBase = Pkt(multi, 0, "peer-meta", midMeta);
        ImagePacket[] badMeta = new ImagePacket[5];
        badMeta[0] = Copy(metaBase);
        badMeta[0].Mime = "image/png";
        badMeta[1] = Copy(metaBase);
        badMeta[1].W = mw + 1;
        badMeta[2] = Copy(metaBase);
        badMeta[2].H = mh + 1;
        badMeta[3] = Copy(metaBase);
        badMeta[3].Total = total + 1;
        badMeta[4] = Copy(metaBase);
        badMeta[4].Total = total - 1;
        bool metaOk = true;
        for (int i = 0; i < badMeta.Length; i++) {
            if (asm.Offer(badMeta[i]) != null || asm.PendingCount != 1) metaOk = false;
        }
        Check(metaOk, "assembler: inconsistent mime/w/h/total for an existing src|mid is ignored (entry intact)");
        for (int seq = 1; seq < total; seq++) {
            got = asm.Offer(Pkt(multi, seq, "peer-meta", midMeta));
        }
        Check(got != null && BytesEqual(got.Data, jpegMulti) && asm.PendingCount == 0,
              "assembler: image still completes after ignored inconsistent-meta packets");

        // --- same mid from two sources stays isolated -------------------------
        string midShared = ImageChat.NewMid();
        asm = new ImageAssembler();
        asm.Offer(Pkt(multi, 0, "peer-x", midShared));
        asm.Offer(Pkt(multi, 0, "peer-y", midShared));
        Check(asm.PendingCount == 2, "assembler: same mid from two different sources creates two pending entries");
        AssembledImage fromX = null;
        for (int seq = 1; seq < total; seq++) {
            fromX = asm.Offer(Pkt(multi, seq, "peer-x", midShared));
        }
        Check(fromX != null && fromX.Src == "peer-x" && BytesEqual(fromX.Data, jpegMulti),
              "assembler: src peer-x completes only from its own chunks");
        Check(asm.PendingCount == 1, "assembler: peer-y entry remains pending after peer-x completes");
        AssembledImage fromY = null;
        for (int seq = 1; seq < total; seq++) {
            fromY = asm.Offer(Pkt(multi, seq, "peer-y", midShared));
        }
        Check(fromY != null && fromY.Src == "peer-y" && BytesEqual(fromY.Data, jpegMulti) && asm.PendingCount == 0,
              "assembler: peer-y completes independently with the shared mid");

        // --- expiry ------------------------------------------------------------
        string midExp = ImageChat.NewMid();
        asm = new ImageAssembler();
        asm.Offer(Pkt(multi, 0, "peer-exp", midExp));
        asm.Expire(DateTime.UtcNow.AddSeconds(30));
        Check(asm.PendingCount == 1, "assembler: a 30 s old incomplete image is not expired yet");
        asm.Expire(DateTime.UtcNow.AddSeconds(91));
        Check(asm.PendingCount == 0, "assembler: Expire drops incomplete images after more than 90 s");
        bool laterComplete = false;
        for (int seq = 1; seq < total; seq++) {
            if (asm.Offer(Pkt(multi, seq, "peer-exp", midExp)) != null) laterComplete = true;
        }
        Check(!laterComplete, "assembler: remaining chunks after expiry cannot complete the dropped image");
        Check(asm.PendingCount == 1, "assembler: post-expiry chunks start one fresh incomplete entry");
        got = asm.Offer(Pkt(multi, 0, "peer-exp", midExp));
        Check(got != null && BytesEqual(got.Data, jpegMulti),
              "assembler: re-sending the missing first chunk completes the fresh entry");
        asm.Expire(DateTime.UtcNow.AddSeconds(-600));
        Check(asm.PendingCount == 0, "assembler: Expire with a past timestamp is harmless");

        // --- pending cap: 24 incomplete images, oldest evicted -----------------
        asm = new ImageAssembler();
        string[] capMids = new string[25];
        for (int i = 0; i < capMids.Length; i++) capMids[i] = ImageChat.NewMid();
        for (int i = 0; i < capMids.Length; i++) {
            asm.Offer(Pkt(multi, 0, "peer-cap", capMids[i]));
        }
        Check(asm.PendingCount == ImageAssembler.MaxPendingImages,
              "assembler: 25 started images leave exactly 24 pending (oldest evicted)");
        bool evictedCompleted = false;
        for (int seq = 1; seq < total; seq++) {
            if (asm.Offer(Pkt(multi, seq, "peer-cap", capMids[0])) != null) evictedCompleted = true;
        }
        Check(!evictedCompleted, "assembler: the oldest (25th-oldest) entry was the one evicted");
        Check(asm.PendingCount == ImageAssembler.MaxPendingImages,
              "assembler: continuing an evicted image's chunks keeps the pending count at the 24 cap");
        AssembledImage newest = null;
        for (int seq = 1; seq < total; seq++) {
            newest = asm.Offer(Pkt(multi, seq, "peer-cap", capMids[24]));
        }
        Check(newest != null && BytesEqual(newest.Data, jpegMulti),
              "assembler: the newest entry survived eviction and completes");
        Check(asm.PendingCount == ImageAssembler.MaxPendingImages - 1,
              "assembler: pending count drops to 23 after the newest image completes");
        asm.Reset();
        Check(asm.PendingCount == 0, "assembler: Reset clears all pending images");

        // --- packet-level rejection matrix ------------------------------------
        string validMid = ImageChat.NewMid();
        ImagePacket basePkt = Pkt(multi, 0, "peer-bad", validMid);
        List<string> labels = new List<string>();
        List<ImagePacket> bads = new List<ImagePacket>();
        labels.Add("null packet");
        bads.Add(null);
        ImagePacket q;
        q = Copy(basePkt); q.Src = ""; labels.Add("empty src"); bads.Add(q);
        q = Copy(basePkt); q.Src = "   "; labels.Add("whitespace src"); bads.Add(q);
        q = Copy(basePkt); q.Src = new string('a', ImageAssembler.MaxSrcLength + 1); labels.Add("overlong src"); bads.Add(q);
        q = Copy(basePkt); q.Src = "peer\u0001bad"; labels.Add("control character in src"); bads.Add(q);
        q = Copy(basePkt); q.Mid = validMid.ToUpperInvariant(); labels.Add("uppercase mid"); bads.Add(q);
        q = Copy(basePkt); q.Mid = validMid.Substring(0, 31); labels.Add("31-char mid"); bads.Add(q);
        q = Copy(basePkt); q.Mid = "../../etc/passwd"; labels.Add("path-like mid"); bads.Add(q);
        q = Copy(basePkt); q.Mime = "image/gif"; labels.Add("mime image/gif"); bads.Add(q);
        q = Copy(basePkt); q.Mime = "IMAGE/JPEG"; labels.Add("uppercase mime"); bads.Add(q);
        q = Copy(basePkt); q.Mime = ""; labels.Add("empty mime"); bads.Add(q);
        q = Copy(basePkt); q.W = 0; labels.Add("w=0"); bads.Add(q);
        q = Copy(basePkt); q.H = 0; labels.Add("h=0"); bads.Add(q);
        q = Copy(basePkt); q.W = -5; labels.Add("negative w"); bads.Add(q);
        q = Copy(basePkt); q.W = 4097; labels.Add("w=4097"); bads.Add(q);
        q = Copy(basePkt); q.H = 4097; labels.Add("h=4097"); bads.Add(q);
        q = Copy(basePkt); q.W = 4096; q.H = 4096; labels.Add("4096x4096 (over 16M pixels)"); bads.Add(q);
        q = Copy(basePkt); q.Total = 0; labels.Add("total=0"); bads.Add(q);
        q = Copy(basePkt); q.Total = 65; labels.Add("total=65"); bads.Add(q);
        q = Copy(basePkt); q.Seq = -1; labels.Add("seq=-1"); bads.Add(q);
        q = Copy(basePkt); q.Seq = q.Total; labels.Add("seq==total"); bads.Add(q);
        q = Copy(basePkt); q.Data = null; labels.Add("null data"); bads.Add(q);
        q = Copy(basePkt); q.Data = ""; labels.Add("empty data"); bads.Add(q);
        q = Copy(basePkt); q.Data = "!!!!"; labels.Add("non-base64 characters"); bads.Add(q);
        q = Copy(basePkt); q.Data = "abc"; labels.Add("base64 length not multiple of 4"); bads.Add(q);
        q = Copy(basePkt); q.Data = "AA=A"; labels.Add("base64 data after padding"); bads.Add(q);
        q = Copy(basePkt); q.Data = "===="; labels.Add("base64 all padding"); bads.Add(q);
        q = Copy(basePkt); q.Data = "AAAA "; labels.Add("whitespace in base64"); bads.Add(q);
        q = Copy(basePkt); q.Data = " " + basePkt.Data; labels.Add("leading whitespace in base64"); bads.Add(q);
        q = Copy(basePkt); q.Data = new string('A', ImageChat.MaxChunkBase64Chars + 4);
        labels.Add("base64 longer than 44000 chars"); bads.Add(q);
        q = Copy(basePkt); q.Data = Convert.ToBase64String(new byte[ImageChat.MaxChunkBytes + 1]);
        labels.Add("decoded chunk longer than 32768 bytes"); bads.Add(q);
        q = Copy(basePkt); q.Data = Convert.ToBase64String(new byte[100]);
        labels.Add("non-final chunk shorter than 32768 bytes"); bads.Add(q);
        q = Copy(basePkt); q.Seq = q.Total - 1; q.Data = Convert.ToBase64String(new byte[ImageChat.MaxChunkBytes + 1]);
        labels.Add("final chunk longer than 32768 bytes"); bads.Add(q);
        q = Copy(basePkt); q.Seq = 1; q.Data = Convert.ToBase64String(new byte[100]);
        labels.Add("short middle chunk"); bads.Add(q);
        asm = new ImageAssembler();
        for (int i = 0; i < bads.Count; i++) {
            bool threwHere = false;
            AssembledImage r = null;
            try {
                r = asm.Offer(bads[i]);
            } catch (Exception) {
                threwHere = true;
            }
            Check(!threwHere && r == null && asm.PendingCount == 0,
                  "assembler rejects packet: " + labels[i]);
        }

        // --- completed payloads that fail validation are rejected and dropped --
        string src = "peer-complete";
        byte[] junk = new byte[40000];
        new Random(23).NextBytes(junk);
        Check(RejectedOnCompletion(SetFor(junk, "image/jpeg", 10, 10, ImageChat.NewMid()), src),
              "assembler rejects completed image: payload magic does not match image/jpeg");
        byte[] fakeJpeg = new byte[40000];
        new Random(24).NextBytes(fakeJpeg);
        fakeJpeg[0] = 0xFF;
        fakeJpeg[1] = 0xD8;
        fakeJpeg[2] = 0xFF;
        Check(RejectedOnCompletion(SetFor(fakeJpeg, "image/jpeg", 10, 10, ImageChat.NewMid()), src),
              "assembler rejects completed image: JPEG magic but undecodable body");
        Check(RejectedOnCompletion(SetFor(pngBytes, "image/jpeg", 320, 200, ImageChat.NewMid()), src),
              "assembler rejects completed image: PNG payload declared as image/jpeg");
        Check(RejectedOnCompletion(SetFor(jpegSmall, "image/png", sw, sh, ImageChat.NewMid()), src),
              "assembler rejects completed image: JPEG payload declared as image/png");
        Check(RejectedOnCompletion(SetFor(Slice(jpegMulti, jpegMulti.Length * 7 / 10), "image/jpeg", mw, mh, ImageChat.NewMid()), src),
              "assembler rejects completed image: truncated JPEG (GDI+ alone would tolerate it)");
        Check(RejectedOnCompletion(SetFor(Slice(pngBytes, pngBytes.Length - 16), "image/png", 320, 200, ImageChat.NewMid()), src),
              "assembler rejects completed image: truncated PNG (IEND missing)");
        Check(RejectedOnCompletion(SetFor(jpegWide, "image/jpeg", ww + 1, wh, ImageChat.NewMid()), src),
              "assembler rejects completed image: claimed width does not match decoded width");
        Check(RejectedOnCompletion(SetFor(jpegWide, "image/jpeg", ww, wh + 1, ImageChat.NewMid()), src),
              "assembler rejects completed image: claimed height does not match decoded height");
        Check(RejectedOnCompletion(SetFor(jpegWide, "image/jpeg", wh, ww, ImageChat.NewMid()), src),
              "assembler rejects completed image: swapped claimed width/height");
        Check(RejectedOnCompletion(SetFor(new byte[ImageChat.MaxPayloadBytes], "image/jpeg", 10, 10, ImageChat.NewMid()), src),
              "assembler rejects completed image: 64 chunks / 2 MiB of non-image data");
        Check(RejectedOnCompletion(SetFor(new byte[] { 0x41, 0x42, 0x43, 0x44 }, "image/jpeg", 1, 1, ImageChat.NewMid()), src),
              "assembler rejects completed image: tiny non-JPEG payload");
        // Rejections above must not leave pending state, and a valid image still works afterwards.
        ChunkSet after = SetFor(jpegWide, "image/jpeg", ww, wh, ImageChat.NewMid());
        ImageAssembler fresh = new ImageAssembler();
        got = FeedAll(fresh, after, "peer-after");
        Check(got != null && BytesEqual(got.Data, jpegWide) && fresh.PendingCount == 0,
              "assembler: valid image still completes after rejected completions");
    }

    // =======================================================================
    // Cache
    // =======================================================================

    static void TestCache() {
        string savedDir = Environment.GetEnvironmentVariable(ImageChat.CacheDirEnvName);
        string savedQuota = Environment.GetEnvironmentVariable(ImageChat.CacheQuotaEnvName);
        try {
            string main = Path.Combine(rootTmp, "cache-main");
            Directory.CreateDirectory(main);
            SetCacheEnv(main, null);
            Check(ImageChat.CacheDirectory == Path.GetFullPath(main),
                  "cache: SOUNDISLE_IMAGE_CACHE_DIR override is honored");
            string aliasDir = Path.Combine(rootTmp, "cache-alias");
            Directory.CreateDirectory(aliasDir);
            Environment.SetEnvironmentVariable(ImageChat.CacheDirEnvName, null);
            Environment.SetEnvironmentVariable(ImageChat.CacheDirAliasEnvName, aliasDir);
            Check(ImageChat.CacheDirectory == Path.GetFullPath(aliasDir),
                  "cache: alternate SOUNDSILE_IMAGE_CACHE_DIR spelling is honored as a fallback");
            Environment.SetEnvironmentVariable(ImageChat.CacheDirAliasEnvName, null);
            Environment.SetEnvironmentVariable(ImageChat.CacheDirEnvName, main);
            Environment.SetEnvironmentVariable(ImageChat.CacheDirEnvName, null);
            string expectedDefault = Path.GetFullPath(Path.Combine(
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "SoundIsle"), "images"));
            Check(ImageChat.CacheDirectory == expectedDefault,
                  "cache: default directory is %LOCALAPPDATA%\\SoundIsle\\images");
            Environment.SetEnvironmentVariable(ImageChat.CacheDirEnvName, main);

            // quota env parsing
            Environment.SetEnvironmentVariable(ImageChat.CacheQuotaEnvName, null);
            Check(ImageChat.EffectiveQuotaBytes == ImageChat.CacheMaxBytes,
                  "quota: unset env -> 200 MiB default");
            Environment.SetEnvironmentVariable(ImageChat.CacheQuotaEnvName, "1234567");
            Check(ImageChat.EffectiveQuotaBytes == 1234567L, "quota: numeric env override is honored");
            Environment.SetEnvironmentVariable(ImageChat.CacheQuotaEnvName, null);
            Environment.SetEnvironmentVariable(ImageChat.CacheQuotaAliasEnvName, "4242");
            Check(ImageChat.EffectiveQuotaBytes == 4242L, "quota: alternate SOUNDSILE_IMAGE_CACHE_MAX_BYTES spelling is honored");
            Environment.SetEnvironmentVariable(ImageChat.CacheQuotaAliasEnvName, null);
            Environment.SetEnvironmentVariable(ImageChat.CacheQuotaEnvName, "1234567");
            Environment.SetEnvironmentVariable(ImageChat.CacheQuotaEnvName, "0");
            Check(ImageChat.EffectiveQuotaBytes == 0L, "quota: zero env override is honored");
            Environment.SetEnvironmentVariable(ImageChat.CacheQuotaEnvName, "not-a-number");
            Check(ImageChat.EffectiveQuotaBytes == ImageChat.CacheMaxBytes,
                  "quota: invalid env value falls back to 200 MiB");
            Environment.SetEnvironmentVariable(ImageChat.CacheQuotaEnvName, "-5");
            Check(ImageChat.EffectiveQuotaBytes == ImageChat.CacheMaxBytes,
                  "quota: negative env value falls back to 200 MiB");
            Environment.SetEnvironmentVariable(ImageChat.CacheQuotaEnvName, "100000000");

            // fixtures
            string cm, ce;
            int jw, jh, pw = 240, ph = 160;
            byte[] jpegWide;
            using (Bitmap b = Gradient(320, 200)) {
                jpegWide = ImageChat.PrepareImage(b, out cm, out jw, out jh, out ce);
            }
            byte[] pngPayload;
            using (Bitmap b = TransparentRed(pw, ph)) {
                pngPayload = EncodePng(b);
            }

            // --- SaveOutgoing JPEG/PNG ---------------------------------------
            string mainMid = ImageChat.NewMid();
            string pJpg = ImageChat.SaveOutgoing(jpegWide, "image/jpeg", mainMid);
            Check(pJpg != null && File.Exists(pJpg), "cache: SaveOutgoing writes a JPEG file");
            Check(pJpg != null && Path.GetDirectoryName(Path.GetFullPath(pJpg)) == Path.GetFullPath(main),
                  "cache: SaveOutgoing path is inside the cache directory");
            Check(pJpg != null && SafeCacheName(pJpg, mainMid, "jpg"),
                  "cache: outgoing name is img-<UTC yyyyMMdd-HHmmss>-<mid>.jpg");
            Check(pJpg != null && BytesEqual(File.ReadAllBytes(pJpg), jpegWide),
                  "cache: SaveOutgoing stores the exact outgoing payload bytes");
            ImageCacheStats st = ImageChat.GetStats();
            Check(st.Count == 1 && st.Bytes == jpegWide.Length,
                  "cache: stats after first save are Count=1 and the payload byte length");
            string pPng = ImageChat.SaveOutgoing(pngPayload, "image/png", ImageChat.NewMid());
            Check(pPng != null && SafeCacheName(pPng, null, "png") && File.Exists(pPng),
                  "cache: SaveOutgoing PNG gets a safe .png file name");
            Check(pPng != null && BytesEqual(File.ReadAllBytes(pPng), pngPayload),
                  "cache: SaveOutgoing preserves PNG bytes exactly");
            st = ImageChat.GetStats();
            Check(st.Count == 2 && st.Bytes == jpegWide.Length + pngPayload.Length,
                  "cache: stats sum both saved files");
            File.WriteAllText(Path.Combine(main, "notes.txt"), "foreign file");
            st = ImageChat.GetStats();
            Check(st.Count == 2 && st.Bytes == jpegWide.Length + pngPayload.Length,
                  "cache: GetStats ignores foreign files in the cache directory");

            // --- SaveOutgoing failures / out-overload -------------------------
            int countBefore = ImageChat.GetStats().Count;
            long bytesBefore = ImageChat.GetStats().Bytes;
            string e1 = null;
            string r1 = ImageChat.SaveOutgoing(null, "image/jpeg", ImageChat.NewMid(), out e1);
            Check(r1 == null && !string.IsNullOrEmpty(e1), "cache: SaveOutgoing rejects null payload with an error");
            e1 = null;
            r1 = ImageChat.SaveOutgoing(new byte[0], "image/jpeg", ImageChat.NewMid(), out e1);
            Check(r1 == null && !string.IsNullOrEmpty(e1), "cache: SaveOutgoing rejects empty payload");
            e1 = null;
            r1 = ImageChat.SaveOutgoing(new byte[ImageChat.MaxPayloadBytes + 1], "image/jpeg", ImageChat.NewMid(), out e1);
            Check(r1 == null && !string.IsNullOrEmpty(e1), "cache: SaveOutgoing rejects payload over 2 MiB");
            e1 = null;
            r1 = ImageChat.SaveOutgoing(jpegWide, "image/gif", ImageChat.NewMid(), out e1);
            Check(r1 == null && !string.IsNullOrEmpty(e1), "cache: SaveOutgoing rejects unsupported mime");
            e1 = null;
            r1 = ImageChat.SaveOutgoing(jpegWide, "image/png", ImageChat.NewMid(), out e1);
            Check(r1 == null && !string.IsNullOrEmpty(e1), "cache: SaveOutgoing rejects mime/magic mismatch");
            e1 = null;
            r1 = ImageChat.SaveOutgoing(jpegWide, null, ImageChat.NewMid(), out e1);
            Check(r1 == null && !string.IsNullOrEmpty(e1), "cache: SaveOutgoing rejects null mime");
            e1 = null;
            r1 = ImageChat.SaveOutgoing(new byte[] { 0x00, 0x01, 0x02, 0x03 }, "image/jpeg", ImageChat.NewMid(), out e1);
            Check(r1 == null && !string.IsNullOrEmpty(e1), "cache: SaveOutgoing rejects non-image bytes");
            st = ImageChat.GetStats();
            Check(st.Count == countBefore && st.Bytes == bytesBefore,
                  "cache: failed SaveOutgoing calls write nothing");
            string eOk = "sentinel";
            string pOk = ImageChat.SaveOutgoing(jpegWide, "image/jpeg", ImageChat.NewMid(), out eOk);
            Check(pOk != null && File.Exists(pOk) && eOk == null,
                  "cache: SaveOutgoing out-overload returns a path and clears the error on success");

            // --- mid sanitization ---------------------------------------------
            string evilMid = "..\\..\\evil/../" + ImageChat.NewMid() + "\u0001x";
            string pEvil = ImageChat.SaveOutgoing(jpegWide, "image/jpeg", evilMid);
            Check(pEvil != null && File.Exists(pEvil) &&
                  Path.GetDirectoryName(Path.GetFullPath(pEvil)) == Path.GetFullPath(main) &&
                  SafeCacheName(pEvil, null, "jpg") &&
                  Path.GetFileName(pEvil).IndexOf("..", StringComparison.Ordinal) < 0,
                  "cache: malicious mid is sanitized to a safe 32-hex file name inside the cache dir");
            Check(!File.Exists(Path.Combine(Path.GetDirectoryName(main), "evil")) &&
                  !File.Exists(Path.Combine(main, "evil")),
                  "cache: malicious mid writes nothing outside the cache directory");
            string upperMid = mainMid.ToUpperInvariant();
            string pUpper = ImageChat.SaveOutgoing(jpegWide, "image/jpeg", upperMid);
            Check(pUpper != null && File.Exists(pUpper) && SafeCacheName(pUpper, mainMid, "jpg"),
                  "cache: uppercase mid is sanitized to lowercase hex in the file name");

            // --- SaveIncoming JPEG: metadata stripped, re-encoded ------------
            byte[] markedJpg = WithJpegComment(jpegWide, "SOUNDISLE_SECRET_MARKER");
            Check(ContainsAscii(markedJpg, "SOUNDISLE_SECRET_MARKER"),
                  "cache fixture: incoming JPEG carries a COM marker before SaveIncoming");
            string midInJpg = ImageChat.NewMid();
            AssembledImage aJpg = new AssembledImage();
            aJpg.Src = "peer-jpg";
            aJpg.Mid = midInJpg;
            aJpg.Mime = "image/jpeg";
            aJpg.Width = jw;
            aJpg.Height = jh;
            aJpg.Data = markedJpg;
            string inErr = "sentinel";
            string pInJpg = ImageChat.SaveIncoming(aJpg, out inErr);
            Check(pInJpg != null && File.Exists(pInJpg) && inErr == null,
                  "cache: SaveIncoming accepts a valid JPEG and clears the error");
            Check(pInJpg != null && SafeCacheName(pInJpg, midInJpg, "jpg") &&
                  Path.GetDirectoryName(Path.GetFullPath(pInJpg)) == Path.GetFullPath(main),
                  "cache: incoming JPEG name is img-<UTC>-<mid>.jpg under the cache dir");
            if (pInJpg != null) {
                byte[] savedJpg = File.ReadAllBytes(pInJpg);
                Check(!ContainsAscii(savedJpg, "SOUNDISLE_SECRET_MARKER"),
                      "cache: SaveIncoming strips JPEG metadata (COM marker gone)");
                Check(HasJpegMagic(savedJpg), "cache: incoming JPEG cache file is a JPEG");
                Check(!BytesEqual(savedJpg, markedJpg),
                      "cache: incoming JPEG is re-encoded, not copied byte-for-byte");
                using (Bitmap d = Decode(savedJpg)) {
                    Check(d.Width == jw && d.Height == jh,
                          "cache: incoming JPEG re-encode preserves the 320x200 dimensions");
                }
            } else {
                Check(false, "cache: SaveIncoming strips JPEG metadata (COM marker gone)");
                Check(false, "cache: incoming JPEG cache file is a JPEG");
                Check(false, "cache: incoming JPEG is re-encoded, not copied byte-for-byte");
                Check(false, "cache: incoming JPEG re-encode preserves the 320x200 dimensions");
            }

            // --- SaveIncoming PNG: metadata stripped, alpha preserved --------
            byte[] markedPng = WithPngText(pngPayload, "Comment", "SOUNDISLE_SECRET_MARKER");
            Check(ContainsAscii(markedPng, "SOUNDISLE_SECRET_MARKER"),
                  "cache fixture: incoming PNG carries a tEXt marker before SaveIncoming");
            string midInPng = ImageChat.NewMid();
            AssembledImage aPng = new AssembledImage();
            aPng.Src = "peer-png";
            aPng.Mid = midInPng;
            aPng.Mime = "image/png";
            aPng.Width = pw;
            aPng.Height = ph;
            aPng.Data = markedPng;
            string pngErr = "sentinel";
            string pInPng = ImageChat.SaveIncoming(aPng, out pngErr);
            Check(pInPng != null && File.Exists(pInPng) && pngErr == null,
                  "cache: SaveIncoming accepts a valid PNG and clears the error");
            Check(pInPng != null && SafeCacheName(pInPng, midInPng, "png") &&
                  Path.GetDirectoryName(Path.GetFullPath(pInPng)) == Path.GetFullPath(main),
                  "cache: incoming PNG name is img-<UTC>-<mid>.png under the cache dir");
            if (pInPng != null) {
                byte[] savedPng = File.ReadAllBytes(pInPng);
                Check(!ContainsAscii(savedPng, "SOUNDISLE_SECRET_MARKER"),
                      "cache: SaveIncoming strips PNG metadata (tEXt marker gone)");
                Check(HasPngMagic(savedPng), "cache: incoming PNG cache file is a PNG");
                using (Bitmap d = Decode(savedPng)) {
                    Check(d.Width == pw && d.Height == ph,
                          "cache: incoming PNG re-encode preserves the 240x160 dimensions");
                    Color transparent = d.GetPixel(20, 80);
                    Color red = d.GetPixel(200, 80);
                    Check(transparent.A == 0 && red.A == 255 && IsRed(red),
                          "cache: incoming PNG re-encode preserves alpha (transparent left, opaque red right)");
                }
            } else {
                Check(false, "cache: SaveIncoming strips PNG metadata (tEXt marker gone)");
                Check(false, "cache: incoming PNG cache file is a PNG");
                Check(false, "cache: incoming PNG re-encode preserves the 240x160 dimensions");
                Check(false, "cache: incoming PNG re-encode preserves alpha (transparent left, opaque red right)");
            }

            // --- SaveIncoming failures write nothing --------------------------
            st = ImageChat.GetStats();
            int incCountBefore = st.Count;
            long incBytesBefore = st.Bytes;
            string be = null;
            Check(ImageChat.SaveIncoming(null, out be) == null && !string.IsNullOrEmpty(be),
                  "cache: SaveIncoming rejects null image");
            be = null;
            AssembledImage bad = new AssembledImage();
            bad.Mid = ImageChat.NewMid();
            bad.Mime = "image/jpeg";
            bad.Width = jw;
            bad.Height = jh;
            bad.Data = null;
            Check(ImageChat.SaveIncoming(bad, out be) == null && !string.IsNullOrEmpty(be),
                  "cache: SaveIncoming rejects null data");
            bad.Data = jpegWide;
            bad.Mime = "image/gif";
            be = null;
            Check(ImageChat.SaveIncoming(bad, out be) == null && !string.IsNullOrEmpty(be),
                  "cache: SaveIncoming rejects unsupported mime");
            bad.Mime = "image/png";
            be = null;
            Check(ImageChat.SaveIncoming(bad, out be) == null && !string.IsNullOrEmpty(be),
                  "cache: SaveIncoming rejects JPEG bytes declared as PNG");
            bad.Mime = "image/jpeg";
            bad.Width = jw + 1;
            be = null;
            Check(ImageChat.SaveIncoming(bad, out be) == null && !string.IsNullOrEmpty(be),
                  "cache: SaveIncoming rejects a claimed width that does not match the image");
            bad.Width = jh;
            bad.Height = jw;
            be = null;
            Check(ImageChat.SaveIncoming(bad, out be) == null && !string.IsNullOrEmpty(be),
                  "cache: SaveIncoming rejects swapped claimed dimensions");
            bad.Width = 5000;
            bad.Height = jh;
            be = null;
            Check(ImageChat.SaveIncoming(bad, out be) == null && !string.IsNullOrEmpty(be),
                  "cache: SaveIncoming rejects a claimed width above 4096");
            bad.Width = 4096;
            bad.Height = 4096;
            be = null;
            Check(ImageChat.SaveIncoming(bad, out be) == null && !string.IsNullOrEmpty(be),
                  "cache: SaveIncoming rejects a claimed 4096x4096 (>16M px) size");
            bad.Width = 10;
            bad.Height = 10;
            bad.Data = new byte[] { 0xFF, 0xD8, 0xFF, 0x00, 0x00, 0x00, 0x00, 0x00 };
            be = null;
            Check(ImageChat.SaveIncoming(bad, out be) == null && !string.IsNullOrEmpty(be),
                  "cache: SaveIncoming rejects a corrupt JPEG body");
            byte[] over = new byte[ImageChat.MaxPayloadBytes + 1];
            over[0] = 0xFF;
            over[1] = 0xD8;
            over[2] = 0xFF;
            bad.Data = over;
            be = null;
            Check(ImageChat.SaveIncoming(bad, out be) == null && !string.IsNullOrEmpty(be),
                  "cache: SaveIncoming rejects data over 2 MiB");
            st = ImageChat.GetStats();
            Check(st.Count == incCountBefore && st.Bytes == incBytesBefore,
                  "cache: failed SaveIncoming calls write nothing");

            // --- SaveIncoming mid sanitization --------------------------------
            AssembledImage travel = new AssembledImage();
            travel.Src = "peer-travel";
            travel.Mid = "../../" + ImageChat.NewMid();
            travel.Mime = "image/jpeg";
            travel.Width = jw;
            travel.Height = jh;
            travel.Data = jpegWide;
            string travelErr = null;
            string pTravel = ImageChat.SaveIncoming(travel, out travelErr);
            Check(pTravel != null && File.Exists(pTravel) && travelErr == null &&
                  Path.GetDirectoryName(Path.GetFullPath(pTravel)) == Path.GetFullPath(main) &&
                  SafeCacheName(pTravel, null, "jpg"),
                  "cache: SaveIncoming sanitizes a path-like mid into a safe file inside the cache dir");

            // --- LoadCopy: detached, unlocked, alpha preserved ---------------
            Bitmap copy = ImageChat.LoadCopy(pJpg);
            Check(copy != null && copy.Width == jw && copy.Height == jh,
                  "cache: LoadCopy returns a Bitmap with the saved dimensions");
            bool deleted = false;
            try {
                File.Delete(pJpg);
                deleted = !File.Exists(pJpg);
            } catch (Exception) {
                deleted = false;
            }
            Check(deleted, "cache: LoadCopy does not keep the cache file locked (delete succeeds while loaded)");
            bool stillUsable = false;
            try {
                stillUsable = copy != null && copy.Width == jw && copy.GetPixel(10, 10).A == 255;
            } catch (Exception) {
                stillUsable = false;
            }
            Check(stillUsable, "cache: LoadCopy bitmap stays usable after its file is deleted");
            if (copy != null) copy.Dispose();
            Bitmap pngCopy = ImageChat.LoadCopy(pInPng);
            Check(pngCopy != null && pngCopy.Width == pw && pngCopy.Height == ph,
                  "cache: LoadCopy returns a Bitmap for the saved PNG");
            if (pngCopy != null) {
                bool alphaKept = false;
                try {
                    alphaKept = pngCopy.GetPixel(20, 80).A == 0 && pngCopy.GetPixel(200, 80).A == 255;
                } catch (Exception) {
                    alphaKept = false;
                }
                Check(alphaKept, "cache: LoadCopy preserves PNG alpha");
                pngCopy.Dispose();
            } else {
                Check(false, "cache: LoadCopy preserves PNG alpha");
            }
            Check(ImageChat.LoadCopy(Path.Combine(main, "missing.jpg")) == null,
                  "cache: LoadCopy returns null for a missing file");
            Check(ImageChat.LoadCopy(null) == null && ImageChat.LoadCopy("") == null,
                  "cache: LoadCopy returns null for null/empty paths");
            string notImage = Path.Combine(main, "notes.txt");
            Check(ImageChat.LoadCopy(notImage) == null, "cache: LoadCopy returns null for a non-image file");
            string corrupt = Path.Combine(main, "img-corrupt.jpg");
            File.WriteAllText(corrupt, "this is not a jpeg");
            Check(ImageChat.LoadCopy(corrupt) == null, "cache: LoadCopy returns null for a corrupt img-* file");

            // --- explicit TrimToQuota: oldest first, sizes known --------------
            string cEvict = Path.Combine(rootTmp, "cache-evict");
            Directory.CreateDirectory(cEvict);
            SetCacheEnv(cEvict, "100000000");
            byte[] sA, sB, sC;
            int dw, dh;
            string dm, de;
            using (Bitmap b = Gradient(300, 200)) sA = ImageChat.PrepareImage(b, out dm, out dw, out dh, out de);
            using (Bitmap b = Noise(320, 240, 5)) sB = ImageChat.PrepareImage(b, out dm, out dw, out dh, out de);
            using (Bitmap b = Noise(400, 300, 6)) sC = ImageChat.PrepareImage(b, out dm, out dw, out dh, out de);
            byte[][] bySize = new byte[][] { sA, sB, sC };
            Array.Sort(bySize, delegate(byte[] x, byte[] y) { return x.Length.CompareTo(y.Length); });
            sA = bySize[0];
            sB = bySize[1];
            sC = bySize[2];
            string evA = ImageChat.SaveOutgoing(sA, "image/jpeg", ImageChat.NewMid());
            string evB = ImageChat.SaveOutgoing(sB, "image/jpeg", ImageChat.NewMid());
            string evC = ImageChat.SaveOutgoing(sC, "image/jpeg", ImageChat.NewMid());
            Check(evA != null && evB != null && evC != null && File.Exists(evA) && File.Exists(evB) && File.Exists(evC),
                  "cache fixture: three outgoing files saved for eviction");
            DateTime now = DateTime.UtcNow;
            File.SetLastWriteTimeUtc(evA, now.AddHours(-3));
            File.SetLastWriteTimeUtc(evB, now.AddHours(-2));
            File.SetLastWriteTimeUtc(evC, now.AddHours(-1));
            ImageChat.TrimToQuota(sB.Length + sC.Length);
            Check(!File.Exists(evA) && File.Exists(evB) && File.Exists(evC),
                  "cache: TrimToQuota deletes the oldest LastWriteTime file first");
            st = ImageChat.GetStats();
            Check(st.Count == 2 && st.Bytes == sB.Length + sC.Length,
                  "cache: stats match the two survivors after the first trim");
            ImageChat.TrimToQuota(sC.Length);
            Check(!File.Exists(evB) && File.Exists(evC),
                  "cache: a second tighter trim removes the next-oldest file");
            st = ImageChat.GetStats();
            Check(st.Count == 1 && st.Bytes == sC.Length, "cache: stats match the single survivor after the second trim");
            ImageChat.TrimToQuota(0);
            st = ImageChat.GetStats();
            Check(st.Count == 0 && st.Bytes == 0 && !File.Exists(evC),
                  "cache: TrimToQuota(0) removes every img-* file");
            bool repeatThrew = false;
            try {
                ImageChat.TrimToQuota(0);
                ImageChat.TrimToQuota(-100);
            } catch (Exception) {
                repeatThrew = true;
            }
            Check(!repeatThrew && ImageChat.GetStats().Count == 0,
                  "cache: trimming an empty cache again and with a negative quota is tolerated");

            // --- env-driven auto trim on save --------------------------------
            string cAuto = Path.Combine(rootTmp, "cache-auto");
            Directory.CreateDirectory(cAuto);
            long autoQuota = sB.Length + sC.Length;
            SetCacheEnv(cAuto, autoQuota.ToString(CultureInfo.InvariantCulture));
            Check(ImageChat.EffectiveQuotaBytes == autoQuota,
                  "cache: SOUNDISLE_IMAGE_CACHE_MAX_BYTES override drives the effective quota");
            string auA = ImageChat.SaveOutgoing(sA, "image/jpeg", ImageChat.NewMid());
            if (auA != null) File.SetLastWriteTimeUtc(auA, now.AddHours(-3));
            string auB = ImageChat.SaveOutgoing(sB, "image/jpeg", ImageChat.NewMid());
            if (auB != null) File.SetLastWriteTimeUtc(auB, now.AddHours(-2));
            string auC = ImageChat.SaveOutgoing(sC, "image/jpeg", ImageChat.NewMid());
            if (auC != null) File.SetLastWriteTimeUtc(auC, now.AddHours(-1));
            Check(auA != null && auB != null && auC != null && !File.Exists(auA) &&
                  File.Exists(auB) && File.Exists(auC),
                  "cache: saving with a small quota override auto-trims the oldest file");
            st = ImageChat.GetStats();
            Check(st.Count == 2 && st.Bytes == autoQuota,
                  "cache: env-quota auto-trim leaves exactly the newest two files within quota");

            // --- locked files: TrimToQuota tolerates -------------------------
            string cLock = Path.Combine(rootTmp, "cache-lock");
            Directory.CreateDirectory(cLock);
            SetCacheEnv(cLock, "100000000");
            string lkA = ImageChat.SaveOutgoing(sA, "image/jpeg", ImageChat.NewMid());
            string lkB = ImageChat.SaveOutgoing(sB, "image/jpeg", ImageChat.NewMid());
            File.SetLastWriteTimeUtc(lkA, now.AddHours(-2));
            File.SetLastWriteTimeUtc(lkB, now.AddHours(-1));
            FileStream hold = null;
            bool trimLockThrew = false;
            try {
                hold = new FileStream(lkA, FileMode.Open, FileAccess.ReadWrite, FileShare.None);
                try {
                    ImageChat.TrimToQuota(0);
                } catch (Exception) {
                    trimLockThrew = true;
                }
                Check(!trimLockThrew && File.Exists(lkA) && !File.Exists(lkB),
                      "cache: TrimToQuota tolerates a locked file and still removes unlocked ones");
                st = ImageChat.GetStats();
                Check(st.Count == 1 && st.Bytes == sA.Length,
                      "cache: stats count the locked survivor after trim");
            } finally {
                if (hold != null) hold.Dispose();
            }
            ImageChat.TrimToQuota(0);
            Check(!File.Exists(lkA) && ImageChat.GetStats().Count == 0,
                  "cache: the locked file is evicted once it is closed");

            // --- Clear: tolerates locks, keeps foreign files -----------------
            string cClear = Path.Combine(rootTmp, "cache-clear");
            Directory.CreateDirectory(cClear);
            SetCacheEnv(cClear, "100000000");
            string clA = ImageChat.SaveOutgoing(sA, "image/jpeg", ImageChat.NewMid());
            string clB = ImageChat.SaveOutgoing(sB, "image/jpeg", ImageChat.NewMid());
            string foreign = Path.Combine(cClear, "notes.txt");
            File.WriteAllText(foreign, "keep me");
            string keep2 = Path.Combine(cClear, "keep.bin");
            File.WriteAllBytes(keep2, new byte[] { 1, 2, 3 });
            FileStream hold2 = null;
            ImageCacheStats leftover = null;
            bool clearThrew = false;
            try {
                hold2 = new FileStream(clA, FileMode.Open, FileAccess.ReadWrite, FileShare.None);
                try {
                    leftover = ImageChat.Clear();
                } catch (Exception) {
                    clearThrew = true;
                }
                Check(!clearThrew && leftover != null && leftover.Count == 1 && leftover.Bytes == sA.Length,
                      "cache: Clear tolerates a locked file and reports it as leftover");
                Check(File.Exists(clA) && !File.Exists(clB),
                      "cache: Clear deletes unlocked img-* files and leaves only the locked one");
                Check(File.Exists(foreign) && File.Exists(keep2),
                      "cache: Clear never touches foreign files");
            } finally {
                if (hold2 != null) hold2.Dispose();
            }
            leftover = ImageChat.Clear();
            Check(leftover.Count == 0 && leftover.Bytes == 0 && !File.Exists(clA),
                  "cache: Clear removes the locked file once it is closed");
            Check(File.Exists(foreign) && File.Exists(keep2),
                  "cache: foreign files survive a second Clear");
            Check(ImageChat.Clear().Count == 0, "cache: Clear on an empty cache returns zero leftover");

            // --- missing / unusable cache directory --------------------------
            string cMissing = Path.Combine(rootTmp, "cache-missing");
            Environment.SetEnvironmentVariable(ImageChat.CacheDirEnvName, cMissing);
            Environment.SetEnvironmentVariable(ImageChat.CacheQuotaEnvName, "100000000");
            st = ImageChat.GetStats();
            Check(st.Count == 0 && st.Bytes == 0, "cache: GetStats on a missing directory returns zeros");
            ImageCacheStats missingLeft = ImageChat.Clear();
            Check(missingLeft.Count == 0 && !Directory.Exists(cMissing),
                  "cache: Clear on a missing directory is a no-op and does not create it");
            bool missingTrimThrew = false;
            try {
                ImageChat.TrimToQuota();
            } catch (Exception) {
                missingTrimThrew = true;
            }
            Check(!missingTrimThrew, "cache: TrimToQuota on a missing directory does not throw");

            string blocked = Path.Combine(rootTmp, "cache-blocked-file");
            File.WriteAllText(blocked, "not a directory");
            Environment.SetEnvironmentVariable(ImageChat.CacheDirEnvName, blocked);
            string blockedErr = null;
            string blockedPath = ImageChat.SaveOutgoing(jpegWide, "image/jpeg", ImageChat.NewMid(), out blockedErr);
            Check(blockedPath == null && !string.IsNullOrEmpty(blockedErr),
                  "cache: an unusable cache location returns null + error instead of throwing on save");
            ImageCacheStats blockedStats = ImageChat.GetStats();
            Check(blockedStats.Count == 0 && blockedStats.Bytes == 0,
                  "cache: stats on an unusable cache location return zeros");
        } finally {
            Environment.SetEnvironmentVariable(ImageChat.CacheDirEnvName, savedDir);
            Environment.SetEnvironmentVariable(ImageChat.CacheQuotaEnvName, savedQuota);
        }
    }
}
