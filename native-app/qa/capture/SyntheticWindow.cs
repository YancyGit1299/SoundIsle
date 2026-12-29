// SoundIsle QA synthetic capture target.
// A borderless, non-activating WinForms window that paints a full-frame animated
// pattern at a requested rate (60 or 90 fps), then exits by itself.
// It is a QA-only tool: it never captures, reads or interacts with other apps.
//
// Safety properties added after the 2026-12-30 temp-subdir incident:
//  * no unhandled-exception dialog can appear: UI-thread/AppDomain exceptions are
//    logged and the process exits immediately;
//  * every output file write is wrapped; on failure it falls back to
//    %TEMP%\<basename> and <exe-dir>\logs\<basename>, and an error log is written;
//  * a watchdog thread hard-exits the process a few seconds after --seconds even
//    if the window or render thread gets stuck;
//  * --selftest-write exercises the write path headlessly (no window).
//
// Build: qa/capture/build_synthetic.py  (csc, C# 5 compatible, .NET Framework 4.x)
// Usage: SyntheticWindow.exe --title "SoundIsle QA Synthetic 60fps" --fps 60 --seconds 12 --stats out.json --ready ready.json
//        SyntheticWindow.exe --occluder --target-title "SoundIsle QA Synthetic 60fps" --seconds 8 --ready occ-ready.json
//        SyntheticWindow.exe --selftest-write some\dir\ready.json

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

static class Native {
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string cls, string title);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("winmm.dll")] public static extern uint timeBeginPeriod(uint ms);
    [DllImport("winmm.dll")] public static extern uint timeEndPeriod(uint ms);

    public static readonly IntPtr HWND_TOP = IntPtr.Zero;
    public const uint SWP_NOACTIVATE = 0x0010;
    public const uint SWP_SHOWWINDOW = 0x0040;

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT { public int Left, Top, Right, Bottom; }
}

// Safe file output. Primary path is tried first; fallbacks are the TEMP root and
// <exe-dir>\logs, so a bad ACL on a subdirectory can never strand the caller.
static class SafeIO {
    public static string LogDir { get { return Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "logs"); } }

    static void AppendError(string text) {
        string[] logs = {
            Path.Combine(LogDir, "synthetic-window-errors.log"),
            Path.Combine(Path.GetTempPath(), "SoundIsleQA-synthetic-window-errors.log")
        };
        foreach (string p in logs) {
            try {
                Directory.CreateDirectory(Path.GetDirectoryName(p));
                File.AppendAllText(p, text + "\n", new UTF8Encoding(false));
            } catch (Exception) { }
        }
    }

    // Returns the path actually written, or null on total failure. Never throws.
    public static string Write(string path, string text) {
        if (string.IsNullOrEmpty(path)) return null;
        Exception first = null;
        try {
            Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(path)));
            File.WriteAllText(path, text, new UTF8Encoding(false));
            return path;
        } catch (Exception ex) { first = ex; }
        string name = Path.GetFileName(path);
        string[] fallbacks = {
            Path.Combine(Path.GetTempPath(), name),
            Path.Combine(LogDir, name)
        };
        foreach (string p in fallbacks) {
            try {
                if (string.Equals(Path.GetFullPath(p), Path.GetFullPath(path), StringComparison.OrdinalIgnoreCase)) continue;
                Directory.CreateDirectory(Path.GetDirectoryName(p));
                File.WriteAllText(p, text, new UTF8Encoding(false));
                AppendError(DateTime.UtcNow.ToString("o", CultureInfo.InvariantCulture) + " primary write failed: " + path + " :: " + first.Message + " :: fallback used: " + p);
                return p;
            } catch (Exception) { }
        }
        AppendError(DateTime.UtcNow.ToString("o", CultureInfo.InvariantCulture) + " write failed everywhere: " + path + " :: " + first);
        return null;
    }

    public static void Fatal(Exception ex) {
        string text = DateTime.UtcNow.ToString("o", CultureInfo.InvariantCulture) + " FATAL " + ex;
        AppendError(text);
        try { Console.Error.WriteLine(text); } catch (Exception) { }
        Environment.Exit(1);
    }
}

static class JsonHelp {
    public static string Str(string s) {
        if (s == null) return "\"\"";
        StringBuilder b = new StringBuilder("\"");
        foreach (char c in s) {
            if (c == '\\') b.Append("\\\\");
            else if (c == '"') b.Append("\\\"");
            else if (c == '\n') b.Append("\\n");
            else if (c == '\r') b.Append("\\r");
            else if (c == '\t') b.Append("\\t");
            else if (c < 32) b.Append(' ');
            else b.Append(c);
        }
        return b.Append('"').ToString();
    }
    public static string Num(double d) { return d.ToString("0.###", CultureInfo.InvariantCulture); }
}

class Options {
    public string Mode = "animation";
    public string Title = "SoundIsle QA Synthetic 60fps";
    public string TargetTitle = "SoundIsle QA Synthetic 60fps";
    public int Fps = 60;
    public double Seconds = 12.0;
    public int Width = 640;
    public int Height = 360;
    public int X = int.MinValue;
    public int Y = int.MinValue;
    public string Stats = "";
    public string Ready = "";
    public string SelfTest = "";

    public static Options Parse(string[] args) {
        Options o = new Options();
        for (int i = 0; i < args.Length; i++) {
            string a = args[i];
            string v = (i + 1 < args.Length) ? args[i + 1] : null;
            switch (a) {
                case "--title": o.Title = v; i++; break;
                case "--target-title": o.TargetTitle = v; i++; break;
                case "--fps": o.Fps = int.Parse(v, CultureInfo.InvariantCulture); i++; break;
                case "--seconds": o.Seconds = double.Parse(v, CultureInfo.InvariantCulture); i++; break;
                case "--width": o.Width = int.Parse(v, CultureInfo.InvariantCulture); i++; break;
                case "--height": o.Height = int.Parse(v, CultureInfo.InvariantCulture); i++; break;
                case "--x": o.X = int.Parse(v, CultureInfo.InvariantCulture); i++; break;
                case "--y": o.Y = int.Parse(v, CultureInfo.InvariantCulture); i++; break;
                case "--stats": o.Stats = v; i++; break;
                case "--ready": o.Ready = v; i++; break;
                case "--selftest-write": o.SelfTest = v; i++; break;
                case "--occluder": o.Mode = "occluder"; break;
                case "--help":
                case "-h":
                    Console.WriteLine("SyntheticWindow.exe [--title T] [--fps N] [--seconds S] [--width W] [--height H] [--x X] [--y Y] [--stats FILE] [--ready FILE]");
                    Console.WriteLine("SyntheticWindow.exe --occluder --target-title T [--seconds S] [--ready FILE]");
                    Console.WriteLine("SyntheticWindow.exe --selftest-write FILE");
                    Environment.Exit(0);
                    break;
                default: throw new ArgumentException("unknown option: " + a);
            }
        }
        if (o.Fps < 1 || o.Fps > 240) throw new ArgumentException("fps out of range");
        if (o.Width < 64 || o.Height < 64 || o.Width > 3840 || o.Height > 2160) throw new ArgumentException("size out of range");
        if (o.Seconds <= 0 || o.Seconds > 3600) throw new ArgumentException("seconds out of range");
        return o;
    }
}

class SyntheticForm : Form {
    const int WS_EX_NOACTIVATE = 0x08000000;
    const int WS_EX_TOOLWINDOW = 0x00000080;

    readonly Options o;
    readonly Stopwatch clock = new Stopwatch();
    readonly List<double> paintTimesMs = new List<double>();
    readonly object gate = new object();
    readonly System.Windows.Forms.Timer guard = new System.Windows.Forms.Timer();
    Thread worker;
    volatile bool stopping;
    volatile int frameIndex;
    int paintedFrames;
    bool statsWritten;
    bool becameForeground;
    IntPtr hwnd;
    string lastError = "";

    public SyntheticForm(Options options) {
        o = options;
        AutoScaleMode = AutoScaleMode.None;
        Text = o.Title;
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        TopMost = false;
        StartPosition = FormStartPosition.Manual;
        ClientSize = new Size(o.Width, o.Height);
        BackColor = Color.Black;
        DoubleBuffered = true;
        SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.Opaque, true);
    }

    protected override bool ShowWithoutActivation { get { return true; } }

    protected override CreateParams CreateParams {
        get {
            CreateParams cp = base.CreateParams;
            cp.ExStyle |= WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW;
            return cp;
        }
    }

    Rectangle WorkArea() {
        Rectangle wa = Screen.PrimaryScreen.WorkingArea;
        if (wa.Width < 100 || wa.Height < 100) wa = new Rectangle(0, 0, 1024, 768);
        return wa;
    }

    protected override void OnLoad(EventArgs e) {
        base.OnLoad(e);
        Rectangle wa = WorkArea();
        int x = o.X, y = o.Y;
        if (x == int.MinValue) x = Math.Max(wa.Left, wa.Right - o.Width - 24);
        if (y == int.MinValue) y = Math.Max(wa.Top, wa.Bottom - o.Height - 24);
        Location = new Point(x, y);
    }

    protected override void OnShown(EventArgs e) {
        base.OnShown(e);
        // Arrange auto-exit before any I/O so a failed write can never keep the
        // window alive.
        guard.Interval = (int)Math.Min(int.MaxValue, o.Seconds * 1000.0 + 500.0);
        guard.Tick += delegate { guard.Stop(); Close(); };
        guard.Start();
        try {
            hwnd = Handle;
            clock.Start();
            becameForeground = Native.GetForegroundWindow() == hwnd;
            string ready = "{\n" +
                "  \"mode\": \"animation\",\n" +
                "  \"title\": " + JsonHelp.Str(o.Title) + ",\n" +
                "  \"hwnd\": \"0x" + hwnd.ToInt64().ToString("X", CultureInfo.InvariantCulture) + "\",\n" +
                "  \"pid\": " + Process.GetCurrentProcess().Id.ToString(CultureInfo.InvariantCulture) + ",\n" +
                "  \"target_fps\": " + o.Fps.ToString(CultureInfo.InvariantCulture) + ",\n" +
                "  \"width\": " + Width.ToString(CultureInfo.InvariantCulture) + ",\n" +
                "  \"height\": " + Height.ToString(CultureInfo.InvariantCulture) + ",\n" +
                "  \"x\": " + Left.ToString(CultureInfo.InvariantCulture) + ",\n" +
                "  \"y\": " + Top.ToString(CultureInfo.InvariantCulture) + ",\n" +
                "  \"started_utc\": " + JsonHelp.Str(DateTime.UtcNow.ToString("o", CultureInfo.InvariantCulture)) + "\n" +
                "}\n";
            string wrote = SafeIO.Write(o.Ready, ready);
            if (wrote == null) lastError = "ready write failed";
            worker = new Thread(RenderLoop);
            worker.IsBackground = true;
            worker.Start();
        } catch (Exception ex) {
            // Do not let a UI-thread exception reach WinForms' default dialog.
            lastError = ex.ToString();
            SafeIO.Fatal(ex);
        }
    }

    void RenderLoop() {
        Native.timeBeginPeriod(1);
        try {
            double frameMs = 1000.0 / o.Fps;
            double durationMs = o.Seconds * 1000.0;
            int seq = 0;
            while (!stopping && clock.Elapsed.TotalMilliseconds < durationMs) {
                double due = seq * frameMs;
                double now = clock.Elapsed.TotalMilliseconds;
                if (now < due) {
                    int wait = (int)Math.Ceiling(Math.Min(due - now, 4.0));
                    if (wait > 0) Thread.Sleep(wait);
                    continue;
                }
                int f = seq;
                try {
                    Invoke((Action)delegate {
                        if (stopping) return;
                        frameIndex = f;
                        Invalidate();
                        Update();
                    });
                } catch (Exception) { break; }
                seq++;
            }
        } catch (Exception ex) {
            lastError = ex.ToString();
        } finally {
            Native.timeEndPeriod(1);
        }
        try { BeginInvoke((Action)delegate { if (!stopping) Close(); }); } catch (Exception) { }
    }

    protected override void OnPaint(PaintEventArgs e) {
        base.OnPaint(e);
        double ms = 0;
        try {
            if (clock.IsRunning) {
                ms = clock.Elapsed.TotalMilliseconds;
                lock (gate) {
                    paintTimesMs.Add(ms);
                    paintedFrames++;
                }
            }
            DrawFrame(e.Graphics, frameIndex, ms);
        } catch (Exception ex) {
            lastError = ex.ToString();
        }
    }

    // Full-frame animated checker with a sweeping bar and a frame counter. Every
    // frame changes every pixel, so gdigrab duplicates are easy to detect.
    void DrawFrame(Graphics g, int frame, double ms) {
        int w = ClientSize.Width, h = ClientSize.Height;
        if (w <= 0 || h <= 0) return;
        int cols = 8, rows = 4;
        for (int r = 0; r < rows; r++) {
            for (int c = 0; c < cols; c++) {
                float hue = ((frame * 11 + c * 37 + r * 53) % 360);
                Color col = Hsv(hue, 0.78f, 0.22f + 0.7f * (((frame + c + r) % 3) / 2.0f));
                using (SolidBrush b = new SolidBrush(col)) {
                    g.FillRectangle(b, c * w / cols, r * h / rows, w / cols + 1, h / rows + 1);
                }
            }
        }
        int barW = Math.Max(40, w / 12);
        int span = w + barW;
        int bx = (int)((frame * (long)Math.Max(4, w / 18)) % span) - barW;
        using (SolidBrush white = new SolidBrush(Color.FromArgb(245, 245, 245))) {
            g.FillRectangle(white, bx, 0, barW, h);
        }
        using (Pen dark = new Pen(Color.FromArgb(12, 14, 20), 3f)) {
            g.DrawRectangle(dark, bx, 0, barW, h);
        }
        int stripe = (int)((frame * 5L) % (w + h));
        using (Pen p = new Pen(Color.FromArgb(255, 220, 40), 6f)) {
            g.DrawLine(p, stripe - h, 0, stripe, h);
        }
        using (SolidBrush band = new SolidBrush(Color.FromArgb(190, 12, 14, 20))) {
            g.FillRectangle(band, 0, 0, w, 54);
            g.FillRectangle(band, 0, h - 36, w, 36);
        }
        using (Font big = new Font("Segoe UI", 18f, FontStyle.Bold, GraphicsUnit.Pixel))
        using (Font small = new Font("Segoe UI", 13f, FontStyle.Regular, GraphicsUnit.Pixel))
        using (SolidBrush fg = new SolidBrush(Color.FromArgb(245, 248, 252)))
        using (SolidBrush dim = new SolidBrush(Color.FromArgb(180, 196, 214))) {
            g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
            g.DrawString("SoundIsle QA synthetic target", big, fg, 12, 14);
            g.DrawString("frame " + frame.ToString("00000", CultureInfo.InvariantCulture) + "   target " + o.Fps.ToString(CultureInfo.InvariantCulture) + " fps   " + o.Width.ToString(CultureInfo.InvariantCulture) + "x" + o.Height.ToString(CultureInfo.InvariantCulture), small, fg, 12, h - 27);
            double elapsed = ms / 1000.0;
            double progress = Math.Min(1.0, elapsed / o.Seconds);
            g.DrawString("t=" + elapsed.ToString("0.00", CultureInfo.InvariantCulture) + "s", small, dim, w - 82, 18);
            using (SolidBrush prog = new SolidBrush(Color.FromArgb(108, 234, 191))) {
                g.FillRectangle(prog, 0, h - 4, (int)(w * progress), 4);
            }
        }
        int cx = w / 2 + (int)(w * 0.34 * Math.Sin(frame * 0.21));
        int cy = h / 2 + (int)(h * 0.26 * Math.Cos(frame * 0.17));
        using (SolidBrush c = new SolidBrush(Color.FromArgb(255, 143, 151))) {
            g.FillEllipse(c, cx - 26, cy - 26, 52, 52);
        }
        using (Pen rim = new Pen(Color.WhiteSmoke, 3f)) {
            g.DrawEllipse(rim, cx - 26, cy - 26, 52, 52);
        }
    }

    static Color Hsv(float hue, float sat, float val) {
        float h = (hue % 360f + 360f) % 360f / 60f;
        int i = (int)Math.Floor(h);
        float f = h - i;
        float p = val * (1f - sat);
        float q = val * (1f - sat * f);
        float t = val * (1f - sat * (1f - f));
        float r, gg, b;
        switch (i % 6) {
            case 0: r = val; gg = t; b = p; break;
            case 1: r = q; gg = val; b = p; break;
            case 2: r = p; gg = val; b = t; break;
            case 3: r = p; gg = q; b = val; break;
            case 4: r = t; gg = p; b = val; break;
            default: r = val; gg = p; b = q; break;
        }
        return Color.FromArgb(255, Clamp(r), Clamp(gg), Clamp(b));
    }
    static int Clamp(float v) { return (int)Math.Max(0f, Math.Min(255f, v * 255f)); }

    protected override void OnFormClosing(FormClosingEventArgs e) {
        stopping = true;
        base.OnFormClosing(e);
    }

    protected override void OnFormClosed(FormClosedEventArgs e) {
        stopping = true;
        clock.Stop();
        try { if (worker != null) worker.Join(800); } catch (Exception) { }
        try { WriteStats(); } catch (Exception ex) { SafeIO.Fatal(ex); }
        base.OnFormClosed(e);
    }

    void WriteStats() {
        lock (gate) {
            if (statsWritten) return;
            statsWritten = true;
            double elapsed = clock.Elapsed.TotalSeconds;
            List<double> times = new List<double>(paintTimesMs);
            int frames = paintedFrames;
            double fps = elapsed > 0 ? frames / elapsed : 0;
            double mean = 0, p50 = 0, p95 = 0, max = 0;
            if (times.Count >= 2) {
                List<double> deltas = new List<double>();
                for (int i = 1; i < times.Count; i++) deltas.Add(times[i] - times[i - 1]);
                deltas.Sort();
                double sum = 0;
                foreach (double d in deltas) sum += d;
                mean = sum / deltas.Count;
                p50 = deltas[deltas.Count / 2];
                p95 = deltas[Math.Min(deltas.Count - 1, (int)Math.Ceiling(deltas.Count * 0.95) - 1)];
                max = deltas[deltas.Count - 1];
            }
            StringBuilder b = new StringBuilder();
            b.Append("{\n");
            b.Append("  \"mode\": \"animation\",\n");
            b.Append("  \"title\": " + JsonHelp.Str(o.Title) + ",\n");
            b.Append("  \"target_fps\": " + o.Fps.ToString(CultureInfo.InvariantCulture) + ",\n");
            b.Append("  \"width\": " + o.Width.ToString(CultureInfo.InvariantCulture) + ",\n");
            b.Append("  \"height\": " + o.Height.ToString(CultureInfo.InvariantCulture) + ",\n");
            b.Append("  \"hwnd\": \"0x" + hwnd.ToInt64().ToString("X", CultureInfo.InvariantCulture) + "\",\n");
            b.Append("  \"pid\": " + Process.GetCurrentProcess().Id.ToString(CultureInfo.InvariantCulture) + ",\n");
            b.Append("  \"painted_frames\": " + frames.ToString(CultureInfo.InvariantCulture) + ",\n");
            b.Append("  \"elapsed_s\": " + JsonHelp.Num(elapsed) + ",\n");
            b.Append("  \"painted_fps\": " + JsonHelp.Num(fps) + ",\n");
            b.Append("  \"frame_interval_ms\": {\"mean\": " + JsonHelp.Num(mean) + ", \"p50\": " + JsonHelp.Num(p50) + ", \"p95\": " + JsonHelp.Num(p95) + ", \"max\": " + JsonHelp.Num(max) + "},\n");
            b.Append("  \"became_foreground\": " + (becameForeground ? "true" : "false") + ",\n");
            b.Append("  \"last_error\": " + JsonHelp.Str(lastError) + ",\n");
            b.Append("  \"ended_utc\": " + JsonHelp.Str(DateTime.UtcNow.ToString("o", CultureInfo.InvariantCulture)) + "\n");
            b.Append("}\n");
            SafeIO.Write(o.Stats, b.ToString());
        }
    }
}

class OccluderForm : Form {
    const int WS_EX_NOACTIVATE = 0x08000000;
    const int WS_EX_TOOLWINDOW = 0x00000080;

    readonly Options o;
    readonly Stopwatch clock = new Stopwatch();
    readonly System.Windows.Forms.Timer poll = new System.Windows.Forms.Timer();
    readonly System.Windows.Forms.Timer guard = new System.Windows.Forms.Timer();
    IntPtr target = IntPtr.Zero;
    bool readyWritten;
    int notFound;
    IntPtr hwnd;

    public OccluderForm(Options options) {
        o = options;
        AutoScaleMode = AutoScaleMode.None;
        Text = "SoundIsle QA Occluder";
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        TopMost = false;
        StartPosition = FormStartPosition.Manual;
        ClientSize = new Size(320, 180);
        BackColor = Color.FromArgb(255, 0, 255);
        DoubleBuffered = true;
        SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.Opaque, true);
        Location = new Point(8, 8);
    }

    protected override bool ShowWithoutActivation { get { return true; } }

    protected override CreateParams CreateParams {
        get {
            CreateParams cp = base.CreateParams;
            cp.ExStyle |= WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW;
            return cp;
        }
    }

    protected override void OnPaint(PaintEventArgs e) {
        base.OnPaint(e);
        try {
            using (SolidBrush b = new SolidBrush(Color.FromArgb(255, 0, 255))) e.Graphics.FillRectangle(b, ClientRectangle);
            using (SolidBrush fg = new SolidBrush(Color.White))
            using (Font f = new Font("Segoe UI", 20f, FontStyle.Bold, GraphicsUnit.Pixel)) {
                e.Graphics.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
                e.Graphics.DrawString("SoundIsle QA OCCLUDER", f, fg, 16, 16);
                e.Graphics.DrawString("covers the synthetic target", f, fg, 16, 48);
            }
            using (Pen p = new Pen(Color.Black, 4f)) e.Graphics.DrawRectangle(p, 2, 2, ClientSize.Width - 4, ClientSize.Height - 4);
        } catch (Exception ex) { SafeIO.Fatal(ex); }
    }

    protected override void OnShown(EventArgs e) {
        base.OnShown(e);
        try {
            hwnd = Handle;
            clock.Start();
            guard.Interval = (int)Math.Min(int.MaxValue, o.Seconds * 1000.0);
            guard.Tick += delegate { guard.Stop(); Close(); };
            guard.Start();
            poll.Interval = 50;
            poll.Tick += delegate { Poll(); };
            poll.Start();
        } catch (Exception ex) { SafeIO.Fatal(ex); }
    }

    void Poll() {
        try {
            if (!readyWritten) {
                target = Native.FindWindow(null, o.TargetTitle);
                if (target == IntPtr.Zero) {
                    notFound++;
                    if (notFound > 60) Close();
                    return;
                }
                Native.RECT r;
                if (!Native.GetWindowRect(target, out r)) { Close(); return; }
                int w = r.Right - r.Left, h = r.Bottom - r.Top;
                if (w < 16 || h < 16) return;
                Native.SetWindowPos(hwnd, Native.HWND_TOP, r.Left, r.Top, w, h, Native.SWP_NOACTIVATE | Native.SWP_SHOWWINDOW);
                Native.RECT mine;
                Native.GetWindowRect(hwnd, out mine);
                if (mine.Left != r.Left || mine.Top != r.Top || (mine.Right - mine.Left) != w || (mine.Bottom - mine.Top) != h) return;
                readyWritten = true;
                string ready = "{\n" +
                    "  \"mode\": \"occluder\",\n" +
                    "  \"target_title\": " + JsonHelp.Str(o.TargetTitle) + ",\n" +
                    "  \"target_hwnd\": \"0x" + target.ToInt64().ToString("X", CultureInfo.InvariantCulture) + "\",\n" +
                    "  \"hwnd\": \"0x" + hwnd.ToInt64().ToString("X", CultureInfo.InvariantCulture) + "\",\n" +
                    "  \"pid\": " + Process.GetCurrentProcess().Id.ToString(CultureInfo.InvariantCulture) + ",\n" +
                    "  \"x\": " + mine.Left.ToString(CultureInfo.InvariantCulture) + ",\n" +
                    "  \"y\": " + mine.Top.ToString(CultureInfo.InvariantCulture) + ",\n" +
                    "  \"width\": " + (mine.Right - mine.Left).ToString(CultureInfo.InvariantCulture) + ",\n" +
                    "  \"height\": " + (mine.Bottom - mine.Top).ToString(CultureInfo.InvariantCulture) + ",\n" +
                    "  \"started_utc\": " + JsonHelp.Str(DateTime.UtcNow.ToString("o", CultureInfo.InvariantCulture)) + "\n" +
                    "}\n";
                SafeIO.Write(o.Ready, ready);
            }
            if (Native.FindWindow(null, o.TargetTitle) == IntPtr.Zero) { Close(); return; }
        } catch (Exception ex) { SafeIO.Fatal(ex); }
    }

    protected override void OnFormClosed(FormClosedEventArgs e) {
        try { poll.Stop(); guard.Stop(); } catch (Exception) { }
        try {
            if (o.Stats.Length > 0) SafeIO.Write(o.Stats, "{\"mode\":\"occluder\",\"elapsed_s\":" + JsonHelp.Num(clock.Elapsed.TotalSeconds) + "}\n");
        } catch (Exception) { }
        base.OnFormClosed(e);
    }
}

static class Program {
    static void StartWatchdog(double seconds) {
        Thread wd = new Thread(delegate() {
            int ms = (int)Math.Min(int.MaxValue, (seconds + 6.0) * 1000.0);
            Thread.Sleep(ms);
            try {
                SafeIO.Fatal(new TimeoutException("watchdog expired after " + ms + " ms (window did not exit on its own)"));
            } catch (Exception) { Environment.Exit(4); }
        });
        wd.IsBackground = true;
        wd.Start();
    }

    [STAThread]
    static void Main(string[] args) {
        Options o;
        try { o = Options.Parse(args); } catch (Exception ex) {
            try { Console.Error.WriteLine("SyntheticWindow: " + ex.Message); } catch (Exception) { }
            Environment.ExitCode = 2;
            return;
        }
        if (o.SelfTest.Length > 0) {
            // Headless write-path self test; never creates a window.
            string wrote = SafeIO.Write(o.SelfTest, "{\"selftest\":true,\"utc\":" + JsonHelp.Str(DateTime.UtcNow.ToString("o", CultureInfo.InvariantCulture)) + "}\n");
            Environment.ExitCode = wrote == null ? 3 : 0;
            return;
        }
        // Replace WinForms' default unhandled-exception dialog with log + exit.
        Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
        Application.ThreadException += delegate(object s, ThreadExceptionEventArgs e) { SafeIO.Fatal(e.Exception); };
        AppDomain.CurrentDomain.UnhandledException += delegate(object s, UnhandledExceptionEventArgs e) {
            SafeIO.Fatal(e.ExceptionObject as Exception ?? new Exception(Convert.ToString(e.ExceptionObject)));
        };
        StartWatchdog(o.Seconds + 2.0);
        try {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            if (o.Mode == "occluder") Application.Run(new OccluderForm(o));
            else Application.Run(new SyntheticForm(o));
        } catch (Exception ex) {
            SafeIO.Fatal(ex);
        }
    }
}
