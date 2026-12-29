// SoundIsle system-audio spike: Windows 11 process-tree loopback capture helper.
//
// Captures audio rendered by a process tree (include) or by everything except a
// process tree (exclude) through ActivateAudioInterfaceAsync + VAD\Process_Loopback,
// downmixes 48 kHz stereo to 48 kHz mono, and delivers exact 20 ms frames
// (960 samples / 1920 bytes, s16le). Frames go to a WAV file, a raw file and/or
// stdout, so the Go core can spawn this helper and forward frames to Opus.
//
// Built for the .NET Framework 4.x csc (C# 5 syntax). No dependencies.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace SoundIsle.AudioSpike
{
    internal sealed class Options
    {
        public string Include;
        public string Exclude;
        public double Seconds;
        public int FrameMs = 20;
        public string OutWav;
        public string RawPath;
        public string StatsPath;
        public string FrameLogPath;
        public bool Stdout;
        public bool StdinStop;
        public bool Quiet;
        public bool Probe;
        public bool CheckSupport;
        public bool Help;
        public int SimulateBuild; // test hook: pretend the OS build is N (to exercise the Win10/unsupported branch)
    }

    internal sealed class TargetInfo
    {
        public int Pid;
        public string Name;
        public string ResolvedFrom;
    }

    internal sealed class FrameStats
    {
        public int Frames;
        public long Samples;
        public double SumSquares;
        public int Peak;
        public int SilentFrames;
        public int Packets;
        public int SilentPackets;
        public long DroppedTailSamples;
        public double FirstEmitMs = -1;
        public double LastEmitMs = -1;
        public double FirstEpochMs = -1;
        public double LastEpochMs = -1;
        public double FirstIntervalMs = -1;
        public double MinIntervalMs = double.MaxValue;
        public double MaxIntervalMs;
        public double SumIntervalMs;
        public int IntervalCount;
        public readonly List<double> Intervals = new List<double>();
    }

    internal sealed class WavWriter : IDisposable
    {
        private readonly FileStream fs;
        private long dataBytes;
        private bool finished;

        public WavWriter(string path, int sampleRate, int channels)
        {
            fs = new FileStream(path, FileMode.Create, FileAccess.Write, FileShare.Read);
            byte[] h = new byte[44];
            PutAscii(h, 0, "RIFF");
            PutU32(h, 4, 0);
            PutAscii(h, 8, "WAVE");
            PutAscii(h, 12, "fmt ");
            PutU32(h, 16, 16);
            PutU16(h, 20, 1);                              // PCM
            PutU16(h, 22, (ushort)channels);
            PutU32(h, 24, (uint)sampleRate);
            PutU32(h, 28, (uint)(sampleRate * channels * 2));
            PutU16(h, 32, (ushort)(channels * 2));
            PutU16(h, 34, 16);
            PutAscii(h, 36, "data");
            PutU32(h, 40, 0);
            fs.Write(h, 0, h.Length);
        }

        public void Write(byte[] buffer, int offset, int count)
        {
            fs.Write(buffer, offset, count);
            dataBytes += count;
        }

        public void Dispose()
        {
            if (finished) return;
            finished = true;
            try
            {
                if (dataBytes > 0xFFFFFFFFL - 36) dataBytes = 0xFFFFFFFFL - 36;
                fs.Seek(4, SeekOrigin.Begin);
                fs.Write(BitConverter.GetBytes((uint)(dataBytes + 36)), 0, 4);
                fs.Seek(40, SeekOrigin.Begin);
                fs.Write(BitConverter.GetBytes((uint)dataBytes), 0, 4);
                fs.Flush();
            }
            finally
            {
                fs.Close();
            }
        }

        private static void PutAscii(byte[] b, int off, string s)
        {
            for (int i = 0; i < s.Length; i++) b[off + i] = (byte)s[i];
        }
        private static void PutU16(byte[] b, int off, ushort v)
        {
            b[off] = (byte)(v & 0xff);
            b[off + 1] = (byte)((v >> 8) & 0xff);
        }
        private static void PutU32(byte[] b, int off, uint v)
        {
            b[off] = (byte)(v & 0xff);
            b[off + 1] = (byte)((v >> 8) & 0xff);
            b[off + 2] = (byte)((v >> 16) & 0xff);
            b[off + 3] = (byte)((v >> 24) & 0xff);
        }
    }

    internal static class Program
    {
        private const string ToolName = "LoopbackCapture";
        private const string SpikeVersion = "1.0.0";
        private const int SampleRate = 48000;
        private const int OutChannels = 1;
        private static readonly UTF8Encoding Utf8 = new UTF8Encoding(false);

        [MTAThread]
        private static int Main(string[] args)
        {
            try { Console.OutputEncoding = Utf8; } catch { }
            Options o;
            try
            {
                o = Parse(args);
            }
            catch (SpikeException ex)
            {
                Error(ex.Message);
                return ex.ExitCode;
            }

            if (o.Help)
            {
                Console.WriteLine(HelpText);
                return 0;
            }
            if (o.Probe)
            {
                try { return RunProbe(o); }
                catch (SpikeException ex) { Error(ex.Message); return ex.ExitCode; }
            }
            if (o.CheckSupport)
            {
                int build = o.SimulateBuild > 0 ? o.SimulateBuild : OsInfo.Build;
                if (build >= OsInfo.ProcessLoopbackMinBuild)
                {
                    Console.WriteLine("supported build=" + build + " min=" + OsInfo.ProcessLoopbackMinBuild);
                    return 0;
                }
                Console.Error.WriteLine("unsupported build=" + build + " min=" + OsInfo.ProcessLoopbackMinBuild);
                return 2;
            }

            try
            {
                return RunCapture(o);
            }
            catch (SpikeException ex)
            {
                Error(ex.Message + (ex.HResultCode != 0 ? " hr=" + Hr.Hex(ex.HResultCode) : ""));
                return ex.ExitCode;
            }
            catch (Exception ex)
            {
                Error("未预期错误 " + ex.GetType().Name + ": " + ex.Message);
                return 9;
            }
        }

        private static void Error(string msg)
        {
            try { Console.Error.WriteLine("[" + ToolName + "] ERROR: " + msg); } catch { }
        }

        private static void Diag(bool quiet, string msg)
        {
            if (quiet) return;
            try { Console.Error.WriteLine("[" + ToolName + "] " + msg); } catch { }
        }

        private static string HelpText
        {
            get
            {
                return string.Join("\r\n", new string[]
                {
                    "LoopbackCapture - SoundIsle system-audio spike (Windows 11 process-tree loopback)",
                    "",
                    "Usage:",
                    "  LoopbackCapture --exclude <pid|name> [options]   capture all audio except that process tree",
                    "  LoopbackCapture --include <pid|name> [options]   capture only that process tree",
                    "  LoopbackCapture --probe                          print OS/endpoints JSON to stdout",
                    "  LoopbackCapture --check-support                  exit 0 if process loopback is supported",
                    "",
                    "Options:",
                    "  --seconds <n>       capture duration in seconds (0 = until Ctrl+C / --stdin-stop)",
                    "  --out <file.wav>    write 48 kHz mono s16le WAV (20 ms frames only)",
                    "  --raw <file.pcm>    write 48 kHz mono s16le raw PCM",
                    "  --stdout            write 48 kHz mono s16le 20 ms frames (1920 bytes) to stdout",
                    "  --frame-ms <n>      frame duration, default 20 ms (48000*n/1000 samples)",
                    "  --stats <file.json> write capture statistics JSON",
                    "  --frame-log <file>  write per-frame JSON lines (timestamps, peak, rms)",
                    "  --stdin-stop        stop when stdin reaches EOF (for Go integration)",
                    "  --quiet             suppress diagnostics on stderr",
                    "  --simulate-build <n> test hook: pretend the OS build is n (exercises the Win10/unsupported branch)",
                    "",
                    "Exit codes: 0 ok, 2 bad args/unsupported OS, 3 activation/init failure,",
                    "            4 target not found, 5 runtime capture error, 6 I/O error, 9 unexpected",
                    "",
                    "Notes: input is 48 kHz 16-bit stereo (or float32 fallback) downmixed to mono.",
                    "For SoundCore integration: --exclude <own pid> --stdout --stdin-stop"
                });
            }
        }

        // ------------------------------------------------------------- args
        private static Options Parse(string[] args)
        {
            Options o = new Options();
            for (int i = 0; i < args.Length; i++)
            {
                string a = args[i];
                switch (a)
                {
                    case "--help":
                    case "-h":
                        o.Help = true;
                        break;
                    case "--probe":
                        o.Probe = true;
                        break;
                    case "--check-support":
                        o.CheckSupport = true;
                        break;
                    case "--stdout":
                        o.Stdout = true;
                        break;
                    case "--stdin-stop":
                        o.StdinStop = true;
                        break;
                    case "--quiet":
                        o.Quiet = true;
                        break;
                    case "--simulate-build":
                        o.SimulateBuild = ParseInt(a, NeedValue(args, ref i, a));
                        break;
                    case "--include":
                        o.Include = NeedValue(args, ref i, a);
                        break;
                    case "--exclude":
                        o.Exclude = NeedValue(args, ref i, a);
                        break;
                    case "--seconds":
                        o.Seconds = ParseDouble(a, NeedValue(args, ref i, a));
                        break;
                    case "--frame-ms":
                        o.FrameMs = ParseInt(a, NeedValue(args, ref i, a));
                        break;
                    case "--out":
                        o.OutWav = NeedValue(args, ref i, a);
                        break;
                    case "--raw":
                        o.RawPath = NeedValue(args, ref i, a);
                        break;
                    case "--stats":
                        o.StatsPath = NeedValue(args, ref i, a);
                        break;
                    case "--frame-log":
                        o.FrameLogPath = NeedValue(args, ref i, a);
                        break;
                    default:
                        throw new SpikeException("未知参数 " + a + "（用 --help 查看用法）", 2);
                }
            }
            if (!o.Help && !o.Probe && !o.CheckSupport)
            {
                if (o.Include != null && o.Exclude != null)
                    throw new SpikeException("--include 与 --exclude 只能指定一个", 2);
                if (o.Include == null && o.Exclude == null)
                    throw new SpikeException("必须指定 --include <pid|name> 或 --exclude <pid|name>", 2);
                if (o.FrameMs < 5 || o.FrameMs > 100 || (SampleRate * o.FrameMs) % 1000 != 0)
                    throw new SpikeException("--frame-ms 必须在 5..100 之间且能被 48 kHz 整除为整数样本", 2);
                if (o.Seconds < 0 || o.Seconds > 3600)
                    throw new SpikeException("--seconds 必须在 0..3600 之间", 2);
                if (o.Seconds <= 0 && !o.StdinStop)
                    throw new SpikeException("--seconds 为 0 时必须同时指定 --stdin-stop，否则无法确定结束时机", 2);
            }
            return o;
        }

        private static string NeedValue(string[] args, ref int i, string name)
        {
            if (i + 1 >= args.Length) throw new SpikeException("参数 " + name + " 缺少值", 2);
            i++;
            return args[i];
        }

        private static double ParseDouble(string name, string s)
        {
            double v;
            if (!double.TryParse(s, NumberStyles.Float, CultureInfo.InvariantCulture, out v))
                throw new SpikeException("参数 " + name + " 不是数字：" + s, 2);
            return v;
        }

        private static int ParseInt(string name, string s)
        {
            int v;
            if (!int.TryParse(s, NumberStyles.Integer, CultureInfo.InvariantCulture, out v))
                throw new SpikeException("参数 " + name + " 不是整数：" + s, 2);
            return v;
        }

        // ------------------------------------------------------------- target
        private static TargetInfo ResolveTarget(string spec, bool exclude)
        {
            int pid;
            if (int.TryParse(spec, NumberStyles.Integer, CultureInfo.InvariantCulture, out pid))
            {
                if (pid <= 0) throw new SpikeException("目标 PID 无效：" + spec, 2);
                // The audio engine does NOT validate the target PID: excluding a dead PID
                // silently captures everything (verified in the spike, see docs). Fail closed.
                // Only restricted command environments (where the Process API cannot even see
                // System/explorer) fall back to letting activation decide; real users and
                // SoundCore always get target-existence validation.
                string procName;
                if (TryFindProcessName(pid, out procName))
                    return new TargetInfo { Pid = pid, Name = procName, ResolvedFrom = "pid" };
                if (ProcessViewLooksRestricted())
                    return new TargetInfo { Pid = pid, Name = "", ResolvedFrom = "pid-unverified" };
                throw new SpikeException("目标进程不存在或无法访问（PID " + pid + "）；请确认 SoundCore.exe 仍在运行后再开启系统声音", 4);
            }

            string name = spec;
            if (name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) name = name.Substring(0, name.Length - 4);
            if (name.Length == 0) throw new SpikeException("目标进程名为空", 4);
            Process[] procs = Process.GetProcessesByName(name);
            try
            {
                if (procs.Length == 0)
                {
                    if (ProcessViewLooksRestricted())
                        throw new SpikeException("当前进程视图受限，无法按名称查找 " + spec + "；请改用 PID（" + (exclude ? "--exclude" : "--include") + " <pid>）", 4);
                    throw new SpikeException("找不到名为 " + spec + " 的进程；请确认它正在运行，或改用 PID（" + (exclude ? "--exclude" : "--include") + " <pid>）", 4);
                }
                if (procs.Length > 1)
                {
                    StringBuilder sb = new StringBuilder();
                    for (int i = 0; i < procs.Length; i++)
                    {
                        if (i > 0) sb.Append(", ");
                        sb.Append(procs[i].Id);
                    }
                    throw new SpikeException("找到多个 " + spec + " 进程（PID " + sb + "）；请改用 PID 精确指定", 4);
                }
                return new TargetInfo { Pid = procs[0].Id, Name = SafeName(procs[0]), ResolvedFrom = "name" };
            }
            finally
            {
                foreach (Process p in procs) p.Dispose();
            }
        }

        private static string SafeName(Process p)
        {
            try { return p.ProcessName; } catch { return ""; }
        }

        /// <summary>Enumerates processes to find a PID; more tolerant than GetProcessById (no OpenProcess needed).</summary>
        private static bool TryFindProcessName(int pid, out string name)
        {
            name = "";
            Process[] all = null;
            try
            {
                all = Process.GetProcesses();
                foreach (Process p in all)
                {
                    try
                    {
                        if (p.Id == pid) { name = SafeName(p); return true; }
                    }
                    catch { }
                }
                return false;
            }
            catch
            {
                return false;
            }
            finally
            {
                if (all != null) foreach (Process p in all) { try { p.Dispose(); } catch { } }
            }
        }

        /// <summary>
        /// True when the Process API cannot even see System (PID 4) or explorer.exe, which happens
        /// in restricted/sandboxed command environments. Used only to avoid false "missing target"
        /// errors there; a normal desktop always has at least one of those processes.
        /// </summary>
        private static bool ProcessViewLooksRestricted()
        {
            Process[] all = null;
            try
            {
                all = Process.GetProcesses();
                bool hasSystem = false, hasExplorer = false;
                foreach (Process p in all)
                {
                    try
                    {
                        if (p.Id == 4) hasSystem = true;
                        else if (string.Equals(SafeName(p), "explorer", StringComparison.OrdinalIgnoreCase)) hasExplorer = true;
                        if (hasSystem || hasExplorer) return false;
                    }
                    catch { }
                }
                return true;
            }
            catch
            {
                return true;
            }
            finally
            {
                if (all != null) foreach (Process p in all) { try { p.Dispose(); } catch { } }
            }
        }

        // ------------------------------------------------------------- probe
        private static int RunProbe(Options o)
        {
            List<EndpointInfo> eps = Endpoints.ListRender();
            string defaultId = "";
            foreach (EndpointInfo e in eps) if (e.IsDefault) defaultId = e.Id;

            StringBuilder b = new StringBuilder();
            b.Append("{\r\n");
            b.Append("  \"tool\": ").Append(Json.Str(ToolName)).Append(",\r\n");
            b.Append("  \"spike_version\": ").Append(Json.Str(SpikeVersion)).Append(",\r\n");
            b.Append("  \"os\": {\r\n");
            b.Append("    \"label\": ").Append(Json.Str(OsInfo.DisplayLabel)).Append(",\r\n");
            b.Append("    \"version\": ").Append(Json.Str(OsInfo.FullVersionString)).Append(",\r\n");
            b.Append("    \"build\": ").Append(OsInfo.Build).Append(",\r\n");
            b.Append("    \"windows_11\": ").Append(Json.Bool(OsInfo.IsWindows11)).Append(",\r\n");
            b.Append("    \"process_loopback_min_build\": ").Append(OsInfo.ProcessLoopbackMinBuild).Append(",\r\n");
            b.Append("    \"process_loopback_supported\": ").Append(Json.Bool(OsInfo.ProcessLoopbackSupported)).Append("\r\n");
            b.Append("  },\r\n");
            b.Append("  \"default_render_endpoint\": ").Append(Json.Str(defaultId)).Append(",\r\n");
            b.Append("  \"render_endpoints\": [\r\n");
            for (int i = 0; i < eps.Count; i++)
            {
                EndpointInfo e = eps[i];
                b.Append("    { \"id\": ").Append(Json.Str(e.Id))
                 .Append(", \"friendly\": ").Append(Json.Str(e.Friendly))
                 .Append(", \"desc\": ").Append(Json.Str(e.Desc))
                 .Append(", \"interface\": ").Append(Json.Str(e.InterfaceName))
                 .Append(", \"is_default\": ").Append(Json.Bool(e.IsDefault))
                 .Append(", \"state\": ").Append(e.State)
                 .Append(", \"mute\": ").Append(e.MuteKnown ? Json.Bool(e.Mute) : "null")
                 .Append(", \"volume\": ").Append(e.VolumeKnown ? Json.Num(e.Volume, "0.###") : "null")
                 .Append(" }").Append(i + 1 < eps.Count ? "," : "").Append("\r\n");
            }
            b.Append("  ]\r\n");
            b.Append("}\r\n");
            Console.Out.Write(b.ToString());
            Console.Out.Flush();
            return 0;
        }

        // ------------------------------------------------------------- capture
        private static int RunCapture(Options o)
        {
            long runStartTick = Stopwatch.GetTimestamp();
            double runStartEpoch = Native.NowEpochMs();

            int effectiveBuild = o.SimulateBuild > 0 ? o.SimulateBuild : OsInfo.Build;
            if (effectiveBuild < OsInfo.ProcessLoopbackMinBuild)
            {
                throw new SpikeException(
                    "当前 Windows Build " + effectiveBuild + " 不支持进程回环（需要 Windows 11 / Build 20348+）。" +
                    "请关闭“共享系统声音”，避免把队友语音回传成回声。", 2);
            }

            bool exclude = o.Exclude != null;
            TargetInfo target = ResolveTarget(exclude ? o.Exclude : o.Include, exclude);

            // Stop control.
            ManualResetEventSlim stopEvent = new ManualResetEventSlim(false);
            string stopReason = "seconds";
            Console.CancelKeyPress += delegate(object sender, ConsoleCancelEventArgs e)
            {
                e.Cancel = true;
                stopReason = "signal";
                stopEvent.Set();
            };
            if (o.StdinStop)
            {
                Thread stdinThread = new Thread(delegate()
                {
                    try
                    {
                        Stream stdin = Console.OpenStandardInput();
                        byte[] buf = new byte[256];
                        while (stdin.Read(buf, 0, buf.Length) > 0) { }
                    }
                    catch { }
                    stopReason = "stdin-eof";
                    stopEvent.Set();
                });
                stdinThread.IsBackground = true;
                stdinThread.Start();
            }

            int frameSamples = SampleRate * o.FrameMs / 1000;
            byte[] frameBytes = new byte[frameSamples * 2];

            // Outputs are opened before audio starts so file errors are reported as I/O errors.
            WavWriter wav = null;
            FileStream raw = null;
            Stream stdout = null;
            StreamWriter frameLog = null;
            try
            {
                try
                {
                    if (!string.IsNullOrEmpty(o.OutWav)) wav = new WavWriter(o.OutWav, SampleRate, OutChannels);
                    if (!string.IsNullOrEmpty(o.RawPath)) raw = new FileStream(o.RawPath, FileMode.Create, FileAccess.Write, FileShare.Read);
                    if (o.Stdout) stdout = Console.OpenStandardOutput();
                    if (!string.IsNullOrEmpty(o.FrameLogPath))
                    {
                        frameLog = new StreamWriter(new FileStream(o.FrameLogPath, FileMode.Create, FileAccess.Write, FileShare.Read), Utf8);
                        frameLog.AutoFlush = false;
                    }
                }
                catch (Exception ex)
                {
                    if (!(ex is SpikeException)) throw new SpikeException("无法打开输出文件：" + ex.Message, 6);
                    throw;
                }

                // ---- activate the process-loopback virtual capture device
                long actTick = Stopwatch.GetTimestamp();
                object clientObj = AudioNative.ActivateProcessLoopback(target.Pid, exclude);
                double activationMs = StopwatchElapsedMs(actTick);
                IAudioClient client = (IAudioClient)clientObj;

                // Process loopback does not implement GetMixFormat (E_NOTIMPL); the format is hard-coded
                // and AUTOCONVERTPCM makes the audio engine convert from the real mix format.
                uint flags = AudioNative.AUDCLNT_STREAMFLAGS_LOOPBACK |
                             AudioNative.AUDCLNT_STREAMFLAGS_EVENTCALLBACK |
                             AudioNative.AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM |
                             AudioNative.AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
                bool float32 = false;
                int hrInit;
                double initMs;
                IntPtr pFmt = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(WAVEFORMATEX)));
                try
                {
                    WAVEFORMATEX fmt = WAVEFORMATEX.Pcm(SampleRate, 2, 16);
                    Marshal.StructureToPtr(fmt, pFmt, false);
                    long initTick = Stopwatch.GetTimestamp();
                    hrInit = client.Initialize(AudioNative.AUDCLNT_SHAREMODE_SHARED, flags, 0, 0, pFmt, IntPtr.Zero);
                    initMs = StopwatchElapsedMs(initTick);
                    if (hrInit < 0)
                    {
                        // Fallback: 48 kHz 32-bit float stereo, as used by other process-loopback clients.
                        WAVEFORMATEX ff = WAVEFORMATEX.Pcm(SampleRate, 2, 32);
                        ff.wFormatTag = 3; // WAVE_FORMAT_IEEE_FLOAT
                        Marshal.StructureToPtr(ff, pFmt, false);
                        long initTick2 = Stopwatch.GetTimestamp();
                        int hr2 = client.Initialize(AudioNative.AUDCLNT_SHAREMODE_SHARED, flags, 0, 0, pFmt, IntPtr.Zero);
                        initMs += StopwatchElapsedMs(initTick2);
                        if (hr2 >= 0)
                        {
                            float32 = true;
                            hrInit = 0;
                        }
                        else
                        {
                            throw new SpikeException(
                                "Initialize 进程回环音频流失败：" +
                                "pcm16 hr=" + Hr.Hex(hrInit) + "（" + Hr.Describe(hrInit) + "），" +
                                "float32 hr=" + Hr.Hex(hr2) + "（" + Hr.Describe(hr2) + "）", 3, hrInit);
                        }
                    }
                }
                finally
                {
                    Marshal.FreeHGlobal(pFmt);
                }

                uint bufferFrames;
                int hr = client.GetBufferSize(out bufferFrames);
                if (hr < 0) throw new SpikeException("GetBufferSize 失败 hr=" + Hr.Hex(hr) + "（" + Hr.Describe(hr) + "）", 3, hr);
                long streamLatencyHns = 0;
                try { client.GetStreamLatency(out streamLatencyHns); } catch { }

                IAudioCaptureClient cap = AudioNative.GetCaptureClient(client);
                EventWaitHandle captureEvent = new EventWaitHandle(false, EventResetMode.AutoReset);
                try
                {
                    hr = client.SetEventHandle(captureEvent.SafeWaitHandle.DangerousGetHandle());
                    if (hr < 0) throw new SpikeException("SetEventHandle 失败 hr=" + Hr.Hex(hr) + "（" + Hr.Describe(hr) + "）", 3, hr);

                    Diag(o.Quiet, "target=" + (exclude ? "exclude " : "include ") + (target.Name.Length > 0 ? target.Name : "?") + " pid=" + target.Pid +
                        " os_build=" + OsInfo.Build + " apartment=" + Thread.CurrentThread.GetApartmentState() +
                        " activation=" + activationMs.ToString("0.0", CultureInfo.InvariantCulture) + "ms");

                    FrameStats stats = new FrameStats();
                    short[] acc = new short[frameSamples];
                    int accCount = 0;
                    short[] pcmScratch = new short[0];
                    float[] fltScratch = new float[0];
                    double lastEmitMs = -1;
                    bool stdoutBroken = false;
                    string runtimeError = null;

                    Native.timeBeginPeriod(1);
                    double cpuUser0, cpuKernel0, cpuUser1, cpuKernel1;
                    Native.ProcessCpuMs(out cpuUser0, out cpuKernel0);
                    long startTick = Stopwatch.GetTimestamp();
                    double startEpoch = Native.NowEpochMs();
                    hr = client.Start();
                    if (hr < 0)
                    {
                        Native.timeEndPeriod(1);
                        throw new SpikeException("音频流 Start 失败 hr=" + Hr.Hex(hr) + "（" + Hr.Describe(hr) + "）", 3, hr);
                    }
                    Diag(o.Quiet, "capturing: 48000 Hz " + (float32 ? "float32" : "pcm16") + " stereo -> mono16, " +
                        o.FrameMs + " ms frames (" + frameSamples + " samples), buffer=" + bufferFrames + " frames, duration=" +
                        (o.Seconds > 0 ? o.Seconds.ToString("0.###", CultureInfo.InvariantCulture) + "s" : "until stop"));

                    try
                    {
                        while (true)
                        {
                            double elapsedMs = StopwatchElapsedMs(startTick);
                            if (stopEvent.IsSet) break;
                            if (o.Seconds > 0 && elapsedMs >= o.Seconds * 1000.0) { stopReason = "seconds"; break; }

                            captureEvent.WaitOne(2);

                            // Drain every packet currently available; loopback packet sizes vary.
                            while (true)
                            {
                                uint next;
                                hr = cap.GetNextPacketSize(out next);
                                if (hr < 0) throw new SpikeException("GetNextPacketSize 失败 hr=" + Hr.Hex(hr) + "（" + Hr.Describe(hr) + "）", 5, hr);
                                if (next == 0) break;

                                IntPtr pData;
                                uint frames;
                                uint pktFlags;
                                ulong devPos, qpcPos;
                                hr = cap.GetBuffer(out pData, out frames, out pktFlags, out devPos, out qpcPos);
                                if (hr < 0) throw new SpikeException("GetBuffer 失败 hr=" + Hr.Hex(hr) + "（" + Hr.Describe(hr) + "）", 5, hr);
                                if (frames == 0)
                                {
                                    cap.ReleaseBuffer(frames);
                                    continue;
                                }
                                stats.Packets++;
                                bool silent = (pktFlags & AudioNative.AUDCLNT_BUFFERFLAGS_SILENT) != 0;
                                if (silent) stats.SilentPackets++;
                                try
                                {
                                    int n = checked((int)frames);
                                    if (float32)
                                    {
                                        if (fltScratch.Length < n * 2) fltScratch = new float[n * 2];
                                        if (!silent) Marshal.Copy(pData, fltScratch, 0, n * 2);
                                        for (int i = 0; i < n; i++)
                                        {
                                            short m;
                                            if (silent)
                                            {
                                                m = 0;
                                            }
                                            else
                                            {
                                                double v = ((double)fltScratch[2 * i] + (double)fltScratch[2 * i + 1]) * 0.5;
                                                int s = (int)Math.Round(v * 32768.0);
                                                if (s > 32767) s = 32767;
                                                else if (s < -32768) s = -32768;
                                                m = (short)s;
                                            }
                                            acc[accCount++] = m;
                                            if (accCount == frameSamples)
                                            {
                                                if (!EmitFrame(o, stats, acc, frameSamples, frameBytes, wav, raw, stdout, frameLog, startTick, startEpoch, ref lastEmitMs, out stdoutBroken))
                                                {
                                                    stopReason = "stdout-closed";
                                                    stopEvent.Set();
                                                }
                                                accCount = 0;
                                            }
                                        }
                                    }
                                    else
                                    {
                                        if (pcmScratch.Length < n * 2) pcmScratch = new short[n * 2];
                                        if (!silent) Marshal.Copy(pData, pcmScratch, 0, n * 2);
                                        for (int i = 0; i < n; i++)
                                        {
                                            short m;
                                            if (silent)
                                            {
                                                m = 0;
                                            }
                                            else
                                            {
                                                int s = (int)pcmScratch[2 * i] + (int)pcmScratch[2 * i + 1];
                                                m = (short)(s >= 0 ? (s + 1) >> 1 : (s - 1) >> 1);
                                            }
                                            acc[accCount++] = m;
                                            if (accCount == frameSamples)
                                            {
                                                if (!EmitFrame(o, stats, acc, frameSamples, frameBytes, wav, raw, stdout, frameLog, startTick, startEpoch, ref lastEmitMs, out stdoutBroken))
                                                {
                                                    stopReason = "stdout-closed";
                                                    stopEvent.Set();
                                                }
                                                accCount = 0;
                                            }
                                        }
                                    }
                                }
                                finally
                                {
                                    cap.ReleaseBuffer(frames);
                                }
                                if (stdoutBroken) break;
                            }
                            if (stdoutBroken) break;
                        }
                    }
                    catch (Exception ex)
                    {
                        runtimeError = ex.Message;
                    }
                    finally
                    {
                        try { client.Stop(); } catch { }
                        Native.timeEndPeriod(1);
                        Native.ProcessCpuMs(out cpuUser1, out cpuKernel1);
                        stats.DroppedTailSamples = accCount;
                    }
                    double captureWallMs = StopwatchElapsedMs(startTick);

                    // ---- finalize outputs
                    try { if (wav != null) wav.Dispose(); } catch (Exception ex) { if (runtimeError == null) runtimeError = "写 WAV 失败：" + ex.Message; }
                    wav = null;
                    try { if (raw != null) { raw.Flush(); raw.Close(); } } catch { }
                    raw = null;
                    try { if (frameLog != null) { frameLog.Flush(); frameLog.Close(); } } catch { }
                    frameLog = null;

                    double captureCpuMs = Math.Max(0, (cpuUser1 - cpuUser0)) + Math.Max(0, (cpuKernel1 - cpuKernel0));
                    double processWallMs = Math.Max(0.001, StopwatchElapsedMs(runStartTick));
                    double totalCpuMs = cpuUser1 + cpuKernel1;
                    double peakDb = stats.Peak > 0 ? 20.0 * Math.Log10(stats.Peak / 32768.0) : -120.0;
                    double rms = stats.Samples > 0 ? Math.Sqrt(stats.SumSquares / stats.Samples) : 0.0;
                    double rmsDb = rms > 0 ? 20.0 * Math.Log10(rms / 32768.0) : -120.0;

                    double meanInterval = stats.IntervalCount > 0 ? stats.SumIntervalMs / stats.IntervalCount : 0.0;
                    double p95 = 0.0;
                    if (stats.IntervalCount > 0)
                    {
                        List<double> sorted = new List<double>(stats.Intervals);
                        sorted.Sort();
                        int idx = (int)Math.Ceiling(0.95 * sorted.Count) - 1;
                        if (idx < 0) idx = 0;
                        if (idx >= sorted.Count) idx = sorted.Count - 1;
                        p95 = sorted[idx];
                    }

                    StringBuilder sj = new StringBuilder();
                    sj.Append("{\r\n");
                    sj.Append("  \"tool\": ").Append(Json.Str(ToolName)).Append(",\r\n");
                    sj.Append("  \"spike_version\": ").Append(Json.Str(SpikeVersion)).Append(",\r\n");
                    sj.Append("  \"mode\": ").Append(Json.Str(exclude ? "process-exclude" : "process-include")).Append(",\r\n");
                    sj.Append("  \"target\": { \"pid\": ").Append(target.Pid).Append(", \"name\": ").Append(Json.Str(target.Name))
                      .Append(", \"resolved_from\": ").Append(Json.Str(target.ResolvedFrom)).Append(" },\r\n");
                    sj.Append("  \"os\": { \"build\": ").Append(OsInfo.Build).Append(", \"version\": ").Append(Json.Str(OsInfo.FullVersionString))
                      .Append(", \"label\": ").Append(Json.Str(OsInfo.DisplayLabel))
                      .Append(", \"windows_11\": ").Append(Json.Bool(OsInfo.IsWindows11)).Append(" },\r\n");
                    sj.Append("  \"format\": { \"sample_rate\": ").Append(SampleRate).Append(", \"input_channels\": 2, \"input_encoding\": ")
                      .Append(Json.Str(float32 ? "float32" : "pcm16")).Append(", \"output_channels\": ").Append(OutChannels)
                      .Append(", \"output_encoding\": \"pcm16\", \"frame_ms\": ").Append(o.FrameMs)
                      .Append(", \"frame_samples\": ").Append(frameSamples).Append(", \"frame_bytes\": ").Append(frameBytes.Length).Append(" },\r\n");
                    sj.Append("  \"frames_out\": ").Append(stats.Frames).Append(",\r\n");
                    sj.Append("  \"audio_ms\": ").Append((stats.Frames * o.FrameMs).ToString(CultureInfo.InvariantCulture)).Append(",\r\n");
                    sj.Append("  \"dropped_tail_samples\": ").Append(stats.DroppedTailSamples).Append(",\r\n");
                    sj.Append("  \"packets_in\": ").Append(stats.Packets).Append(",\r\n");
                    sj.Append("  \"packets_silent\": ").Append(stats.SilentPackets).Append(",\r\n");
                    sj.Append("  \"activation_ms\": ").Append(activationMs.ToString("0.00", CultureInfo.InvariantCulture)).Append(",\r\n");
                    sj.Append("  \"initialize_ms\": ").Append(initMs.ToString("0.00", CultureInfo.InvariantCulture)).Append(",\r\n");
                    sj.Append("  \"capture_wall_ms\": ").Append(captureWallMs.ToString("0.00", CultureInfo.InvariantCulture)).Append(",\r\n");
                    sj.Append("  \"process_wall_ms\": ").Append(processWallMs.ToString("0.00", CultureInfo.InvariantCulture)).Append(",\r\n");
                    sj.Append("  \"capture_start_epoch_ms\": ").Append(startEpoch.ToString("0.000", CultureInfo.InvariantCulture)).Append(",\r\n");
                    sj.Append("  \"first_frame_epoch_ms\": ").Append(stats.FirstEpochMs >= 0 ? stats.FirstEpochMs.ToString("0.000", CultureInfo.InvariantCulture) : "null").Append(",\r\n");
                    sj.Append("  \"last_frame_epoch_ms\": ").Append(stats.LastEpochMs >= 0 ? stats.LastEpochMs.ToString("0.000", CultureInfo.InvariantCulture) : "null").Append(",\r\n");
                    sj.Append("  \"first_frame_after_start_ms\": ").Append(stats.FirstEmitMs >= 0 ? stats.FirstEmitMs.ToString("0.000", CultureInfo.InvariantCulture) : "null").Append(",\r\n");
                    sj.Append("  \"last_frame_after_start_ms\": ").Append(stats.LastEmitMs >= 0 ? stats.LastEmitMs.ToString("0.000", CultureInfo.InvariantCulture) : "null").Append(",\r\n");
                    sj.Append("  \"frame_interval_ms\": { \"first\": ").Append(stats.FirstIntervalMs >= 0 ? stats.FirstIntervalMs.ToString("0.000", CultureInfo.InvariantCulture) : "null")
                      .Append(", \"min\": ").Append(stats.IntervalCount > 0 ? stats.MinIntervalMs.ToString("0.000", CultureInfo.InvariantCulture) : "null")
                      .Append(", \"mean\": ").Append(meanInterval.ToString("0.000", CultureInfo.InvariantCulture))
                      .Append(", \"p95\": ").Append(p95.ToString("0.000", CultureInfo.InvariantCulture))
                      .Append(", \"max\": ").Append(stats.IntervalCount > 0 ? stats.MaxIntervalMs.ToString("0.000", CultureInfo.InvariantCulture) : "null").Append(" },\r\n");
                    sj.Append("  \"stream_latency_hns\": ").Append(streamLatencyHns).Append(",\r\n");
                    sj.Append("  \"cpu\": { \"capture_user_ms\": ").Append((cpuUser1 - cpuUser0).ToString("0.00", CultureInfo.InvariantCulture))
                      .Append(", \"capture_kernel_ms\": ").Append((cpuKernel1 - cpuKernel0).ToString("0.00", CultureInfo.InvariantCulture))
                      .Append(", \"capture_cpu_ms\": ").Append(captureCpuMs.ToString("0.00", CultureInfo.InvariantCulture))
                      .Append(", \"capture_cpu_percent_one_core\": ").Append(captureWallMs > 0 ? (captureCpuMs / captureWallMs * 100.0).ToString("0.00", CultureInfo.InvariantCulture) : "null")
                      .Append(", \"process_cpu_ms\": ").Append(totalCpuMs.ToString("0.00", CultureInfo.InvariantCulture))
                      .Append(", \"process_cpu_percent_one_core\": ").Append((totalCpuMs / processWallMs * 100.0).ToString("0.00", CultureInfo.InvariantCulture)).Append(" },\r\n");
                    sj.Append("  \"levels\": { \"peak\": ").Append(stats.Peak).Append(", \"peak_dbfs\": ").Append(peakDb.ToString("0.00", CultureInfo.InvariantCulture))
                      .Append(", \"rms\": ").Append(rms.ToString("0.00", CultureInfo.InvariantCulture))
                      .Append(", \"rms_dbfs\": ").Append(rmsDb.ToString("0.00", CultureInfo.InvariantCulture))
                      .Append(", \"silent_frames\": ").Append(stats.SilentFrames).Append(" },\r\n");
                    sj.Append("  \"simulated_build\": ").Append(o.SimulateBuild > 0 ? o.SimulateBuild.ToString(CultureInfo.InvariantCulture) : "null").Append(",\r\n");
                    sj.Append("  \"stop_reason\": ").Append(Json.Str(stopReason)).Append(",\r\n");
                    sj.Append("  \"stdout_mode\": ").Append(Json.Bool(o.Stdout)).Append(",\r\n");
                    sj.Append("  \"outputs\": { \"wav\": ").Append(Json.Str(o.OutWav)).Append(", \"raw\": ").Append(Json.Str(o.RawPath))
                      .Append(", \"frame_log\": ").Append(Json.Str(o.FrameLogPath)).Append(" },\r\n");
                    sj.Append("  \"error\": ").Append(runtimeError == null ? "null" : Json.Str(runtimeError)).Append("\r\n");
                    sj.Append("}\r\n");

                    if (!string.IsNullOrEmpty(o.StatsPath))
                    {
                        try { File.WriteAllText(o.StatsPath, sj.ToString(), Utf8); }
                        catch (Exception ex) { if (runtimeError == null) runtimeError = "写 stats 失败：" + ex.Message; }
                    }

                    Diag(o.Quiet, "done: frames=" + stats.Frames + " (" + ((stats.Frames * o.FrameMs) / 1000.0).ToString("0.00", CultureInfo.InvariantCulture) + "s audio, " +
                        (captureWallMs / 1000.0).ToString("0.00", CultureInfo.InvariantCulture) + "s wall), packets=" + stats.Packets +
                        ", peak=" + peakDb.ToString("0.0", CultureInfo.InvariantCulture) + " dBFS, rms=" + rmsDb.ToString("0.0", CultureInfo.InvariantCulture) +
                        " dBFS, cpu=" + (captureWallMs > 0 ? (captureCpuMs / captureWallMs * 100.0).ToString("0.00", CultureInfo.InvariantCulture) : "0") + "% of one core");
                    if (runtimeError != null)
                    {
                        Error(runtimeError);
                        return 5;
                    }
                    return 0;
                }
                finally
                {
                    try { if (captureEvent != null) captureEvent.Close(); } catch { }
                    try { if (cap != null && Marshal.IsComObject(cap)) Marshal.ReleaseComObject(cap); } catch { }
                }
            }
            finally
            {
                try { if (wav != null) wav.Dispose(); } catch { }
                try { if (raw != null) raw.Close(); } catch { }
                try { if (frameLog != null) frameLog.Close(); } catch { }
            }
        }

        private static bool EmitFrame(
            Options o, FrameStats stats, short[] samples, int count, byte[] bytes,
            WavWriter wav, FileStream raw, Stream stdout, StreamWriter frameLog,
            long startTick, double startEpoch, ref double lastEmitMs, out bool stdoutBroken)
        {
            stdoutBroken = false;
            int peak = 0;
            double sq = 0;
            for (int i = 0; i < count; i++)
            {
                short v = samples[i];
                int a = v < 0 ? -(int)v : (int)v;
                if (a > peak) peak = a;
                sq += (double)v * (double)v;
                bytes[2 * i] = (byte)(v & 0xff);
                bytes[2 * i + 1] = (byte)((v >> 8) & 0xff);
            }
            double elapsedMs = StopwatchElapsedMs(startTick);
            double epochMs = startEpoch + elapsedMs;
            try
            {
                if (wav != null) wav.Write(bytes, 0, bytes.Length);
                if (raw != null) raw.Write(bytes, 0, bytes.Length);
                if (stdout != null)
                {
                    stdout.Write(bytes, 0, bytes.Length);
                    stdout.Flush();
                }
            }
            catch (IOException)
            {
                stdoutBroken = true;
            }
            catch (ObjectDisposedException)
            {
                stdoutBroken = true;
            }

            double interval = lastEmitMs >= 0 ? elapsedMs - lastEmitMs : -1;
            if (stats.Frames == 0)
            {
                stats.FirstEmitMs = elapsedMs;
                stats.FirstEpochMs = epochMs;
                stats.FirstIntervalMs = interval;
            }
            else if (interval >= 0)
            {
                stats.Intervals.Add(interval);
                stats.IntervalCount++;
                stats.SumIntervalMs += interval;
                if (interval < stats.MinIntervalMs) stats.MinIntervalMs = interval;
                if (interval > stats.MaxIntervalMs) stats.MaxIntervalMs = interval;
            }
            lastEmitMs = elapsedMs;
            stats.LastEmitMs = elapsedMs;
            stats.LastEpochMs = epochMs;
            stats.Frames++;
            stats.Samples += count;
            stats.SumSquares += sq;
            if (peak > stats.Peak) stats.Peak = peak;
            if (peak == 0) stats.SilentFrames++;

            if (frameLog != null)
            {
                double frameRms = Math.Sqrt(sq / count);
                frameLog.Write("{\"i\":" + (stats.Frames - 1)
                    + ",\"t_ms\":" + elapsedMs.ToString("0.000", CultureInfo.InvariantCulture)
                    + ",\"epoch_ms\":" + epochMs.ToString("0.000", CultureInfo.InvariantCulture)
                    + ",\"interval_ms\":" + (interval >= 0 ? interval.ToString("0.000", CultureInfo.InvariantCulture) : "null")
                    + ",\"peak\":" + peak
                    + ",\"rms\":" + frameRms.ToString("0.00", CultureInfo.InvariantCulture)
                    + ",\"silent\":" + (peak == 0 ? "true" : "false") + "}\n");
            }
            return !stdoutBroken;
        }

        private static double StopwatchElapsedMs(long startTick)
        {
            return (Stopwatch.GetTimestamp() - startTick) * 1000.0 / Stopwatch.Frequency;
        }
    }
}
