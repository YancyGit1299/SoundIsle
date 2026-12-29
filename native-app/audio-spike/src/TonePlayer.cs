// SoundIsle system-audio spike: low-volume sine test-tone player.
//
// Renders a short, quiet (default peak -33 dBFS) 440/880 Hz sine to an explicit
// WASAPI render endpoint. The spike harness uses --endpoint nondefault so the
// tone never goes to the same endpoint the user's ongoing call / Chrome audio
// share is capturing. It prints a JSON summary with the actual playback time so
// capture latency can be estimated across processes.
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
    internal sealed class ToneOptions
    {
        public double Freq = 440.0;
        public int Amp = 700;
        public double Seconds = 3.0;
        public string Endpoint = "nondefault";
        public string OutPath;
        public int FadeMs = 15;
        public int StartDelayMs = 0;
        public string Api = "wasapi";
        public int WaveOutDevice = -1;
        public bool Quiet;
        public bool Help;
    }

    // winmm waveOut interop: used only for the "SoundCore-like" test fixture so the spike
    // can also verify exclusion of a process that plays through the same API as SoundCore
    // (existing SoundCore playback uses winmm waveOut).
    [StructLayout(LayoutKind.Sequential)]
    internal struct WAVEHDR
    {
        public IntPtr lpData;
        public uint dwBufferLength;
        public uint dwBytesRecorded;
        public IntPtr dwUser;
        public uint dwFlags;
        public uint dwLoops;
        public IntPtr lpNext;
        public IntPtr reserved;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    internal struct WAVEOUTCAPSW
    {
        public ushort wMid;
        public ushort wPid;
        public uint vDriverVersion;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)]
        public string szPname;
        public uint dwFormats;
        public ushort wChannels;
        public ushort wReserved1;
        public uint dwSupport;
    }

    internal static class WinMM
    {
        public const uint WAVE_MAPPER = 0xFFFFFFFF;
        public const uint WHDR_DONE = 0x00000001;

        [DllImport("winmm.dll", ExactSpelling = true, CharSet = CharSet.Unicode)]
        public static extern uint waveOutOpen(out IntPtr hwo, uint uDeviceID, ref WAVEFORMATEX pwfx, IntPtr dwCallback, IntPtr dwInstance, uint fdwOpen);

        [DllImport("winmm.dll", ExactSpelling = true)]
        public static extern uint waveOutPrepareHeader(IntPtr hwo, IntPtr pwh, uint cbwh);

        [DllImport("winmm.dll", ExactSpelling = true)]
        public static extern uint waveOutWrite(IntPtr hwo, IntPtr pwh, uint cbwh);

        [DllImport("winmm.dll", ExactSpelling = true)]
        public static extern uint waveOutUnprepareHeader(IntPtr hwo, IntPtr pwh, uint cbwh);

        [DllImport("winmm.dll", ExactSpelling = true)]
        public static extern uint waveOutReset(IntPtr hwo);

        [DllImport("winmm.dll", ExactSpelling = true)]
        public static extern uint waveOutClose(IntPtr hwo);

        [DllImport("winmm.dll", ExactSpelling = true)]
        public static extern uint waveOutGetNumDevs();

        [DllImport("winmm.dll", ExactSpelling = true, CharSet = CharSet.Unicode)]
        public static extern uint waveOutGetDevCapsW(UIntPtr uDeviceID, ref WAVEOUTCAPSW pwc, uint cbwoc);

        public static string DeviceName(int index)
        {
            try
            {
                WAVEOUTCAPSW caps = new WAVEOUTCAPSW();
                if (waveOutGetDevCapsW((UIntPtr)(uint)index, ref caps, (uint)Marshal.SizeOf(typeof(WAVEOUTCAPSW))) == 0)
                    return caps.szPname ?? "";
            }
            catch { }
            return "";
        }
    }

    internal static class ToneProgram
    {
        private const string ToolName = "TonePlayer";
        private const string SpikeVersion = "1.0.0";
        private const int SampleRate = 48000;
        private const int Channels = 2;
        private const int MaxAmp = 4000; // safety cap: never a loud tone
        private static readonly UTF8Encoding Utf8 = new UTF8Encoding(false);

        [MTAThread]
        private static int Main(string[] args)
        {
            try { Console.OutputEncoding = Utf8; } catch { }
            ToneOptions o;
            try { o = Parse(args); }
            catch (SpikeException ex) { Error(ex.Message); return ex.ExitCode; }
            if (o.Help)
            {
                Console.WriteLine("TonePlayer --freq 440 --amp 700 --seconds 3 --endpoint nondefault [--out tone.json]");
                Console.WriteLine("  --endpoint default | nondefault | <substring of endpoint name/description>");
                Console.WriteLine("  --amp is the int16 peak; capped at " + MaxAmp + " (-18.3 dBFS) for safety.");
                Console.WriteLine("  --start-delay-ms N  wait N ms after stream init, before Start()/start_epoch_ms");
                Console.WriteLine("  --api wasapi|waveout  playback API (default wasapi). waveout is for SoundCore-like fixture tests");
                Console.WriteLine("  --waveout-device N    waveOut device index (required with --api waveout; on the test host 0=HyperX headset, 1=AMD HDMI)");
                return 0;
            }
            try
            {
                return Run(o);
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

        private static ToneOptions Parse(string[] args)
        {
            ToneOptions o = new ToneOptions();
            for (int i = 0; i < args.Length; i++)
            {
                string a = args[i];
                switch (a)
                {
                    case "--help":
                    case "-h":
                        o.Help = true;
                        break;
                    case "--quiet":
                        o.Quiet = true;
                        break;
                    case "--freq":
                        o.Freq = DoubleArg(a, Value(args, ref i, a));
                        break;
                    case "--amp":
                        o.Amp = IntArg(a, Value(args, ref i, a));
                        break;
                    case "--seconds":
                        o.Seconds = DoubleArg(a, Value(args, ref i, a));
                        break;
                    case "--endpoint":
                        o.Endpoint = Value(args, ref i, a);
                        break;
                    case "--out":
                        o.OutPath = Value(args, ref i, a);
                        break;
                    case "--fade-ms":
                        o.FadeMs = IntArg(a, Value(args, ref i, a));
                        break;
                    case "--start-delay-ms":
                        o.StartDelayMs = IntArg(a, Value(args, ref i, a));
                        break;
                    case "--api":
                        o.Api = Value(args, ref i, a).ToLowerInvariant();
                        break;
                    case "--waveout-device":
                        o.WaveOutDevice = IntArg(a, Value(args, ref i, a));
                        break;
                    default:
                        throw new SpikeException("未知参数 " + a, 2);
                }
            }
            if (!o.Help)
            {
                if (o.Freq < 20 || o.Freq > 8000) throw new SpikeException("--freq 必须在 20..8000 Hz", 2);
                if (o.Amp < 1) throw new SpikeException("--amp 必须 >= 1", 2);
                if (o.Amp > MaxAmp) throw new SpikeException("--amp 超过安全上限 " + MaxAmp + "（约 -18.3 dBFS）；本工具有意限制测试音音量", 2);
                if (o.Seconds < 0.05 || o.Seconds > 30) throw new SpikeException("--seconds 必须在 0.05..30 之间", 2);
                if (o.FadeMs < 0 || o.FadeMs > 200) throw new SpikeException("--fade-ms 必须在 0..200 之间", 2);
                if (o.StartDelayMs < 0 || o.StartDelayMs > 10000) throw new SpikeException("--start-delay-ms 必须在 0..10000 之间", 2);
                if (o.Api != "wasapi" && o.Api != "waveout") throw new SpikeException("--api 只能是 wasapi 或 waveout", 2);
                if (o.Api == "waveout" && o.WaveOutDevice < 0)
                    throw new SpikeException("使用 --api waveout 时必须指定 --waveout-device <索引>；本机 0=默认耳机（HyperX），测试音应使用非默认的 1=AMD HDMI", 2);
            }
            return o;
        }

        private static string Value(string[] args, ref int i, string name)
        {
            if (i + 1 >= args.Length) throw new SpikeException("参数 " + name + " 缺少值", 2);
            i++;
            return args[i];
        }

        private static double DoubleArg(string name, string s)
        {
            double v;
            if (!double.TryParse(s, NumberStyles.Float, CultureInfo.InvariantCulture, out v))
                throw new SpikeException("参数 " + name + " 不是数字：" + s, 2);
            return v;
        }

        private static int IntArg(string name, string s)
        {
            int v;
            if (!int.TryParse(s, NumberStyles.Integer, CultureInfo.InvariantCulture, out v))
                throw new SpikeException("参数 " + name + " 不是整数：" + s, 2);
            return v;
        }

        private static int Run(ToneOptions o)
        {
            if (o.Api == "waveout") return RunWaveOut(o);
            List<EndpointInfo> eps = Endpoints.ListRender();
            EndpointInfo ep = Endpoints.SelectRender(o.Endpoint, eps);

            IAudioClient client = Endpoints.ActivateRenderClient(ep.Id);
            uint flags = AudioNative.AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AudioNative.AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
            long bufferDuration = 1000000; // 100 ms
            int hr;
            IntPtr pFmt = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(WAVEFORMATEX)));
            try
            {
                WAVEFORMATEX fmt = WAVEFORMATEX.Pcm(SampleRate, Channels, 16);
                Marshal.StructureToPtr(fmt, pFmt, false);
                hr = client.Initialize(AudioNative.AUDCLNT_SHAREMODE_SHARED, flags, bufferDuration, 0, pFmt, IntPtr.Zero);
                if (hr < 0)
                    throw new SpikeException("初始化输出端点失败 hr=" + Hr.Hex(hr) + "（" + Hr.Describe(hr) + "）；端点=" + ep.DisplayName, 3, hr);
            }
            finally
            {
                Marshal.FreeHGlobal(pFmt);
            }

            uint bufferFrames;
            hr = client.GetBufferSize(out bufferFrames);
            if (hr < 0) throw new SpikeException("GetBufferSize 失败 hr=" + Hr.Hex(hr) + "（" + Hr.Describe(hr) + "）", 3, hr);
            IAudioRenderClient rc = AudioNative.GetRenderClient(client);

            int totalFrames = (int)Math.Round(o.Seconds * SampleRate);
            int fadeSamples = (int)Math.Round(o.FadeMs * SampleRate / 1000.0);
            if (fadeSamples * 2 > totalFrames) fadeSamples = totalFrames / 2;
            short[] scratch = new short[0];
            double omega = 2.0 * Math.PI * o.Freq / SampleRate;

            if (o.StartDelayMs > 0) Thread.Sleep(o.StartDelayMs);
            Native.timeBeginPeriod(1);
            double startEpoch = Native.NowEpochMs();
            long startTick = Stopwatch.GetTimestamp();
            hr = client.Start();
            if (hr < 0)
            {
                Native.timeEndPeriod(1);
                throw new SpikeException("Start 输出流失败 hr=" + Hr.Hex(hr) + "（" + Hr.Describe(hr) + "）", 3, hr);
            }

            int written = 0;
            double scheduledEndEpoch = 0;
            try
            {
                while (written < totalFrames)
                {
                    uint padding;
                    hr = client.GetCurrentPadding(out padding);
                    if (hr < 0) throw new SpikeException("GetCurrentPadding 失败 hr=" + Hr.Hex(hr) + "（" + Hr.Describe(hr) + "）", 5, hr);
                    int avail = (int)bufferFrames - (int)padding;
                    if (avail <= 0)
                    {
                        Thread.Sleep(2);
                        continue;
                    }
                    int n = Math.Min(avail, totalFrames - written);
                    IntPtr pData;
                    hr = rc.GetBuffer((uint)n, out pData);
                    if (hr < 0) throw new SpikeException("GetBuffer 失败 hr=" + Hr.Hex(hr) + "（" + Hr.Describe(hr) + "）", 5, hr);
                    if (scratch.Length < n * Channels) scratch = new short[n * Channels];
                    for (int k = 0; k < n; k++)
                    {
                        int idx = written + k;
                        double env = 1.0;
                        if (fadeSamples > 0)
                        {
                            if (idx < fadeSamples) env = (double)idx / fadeSamples;
                            else if (idx >= totalFrames - fadeSamples) env = (double)(totalFrames - 1 - idx) / fadeSamples;
                            if (env < 0) env = 0;
                            if (env > 1) env = 1;
                        }
                        int v = (int)Math.Round(Math.Sin(omega * idx) * o.Amp * env);
                        if (v > 32767) v = 32767;
                        else if (v < -32768) v = -32768;
                        short sv = (short)v;
                        scratch[2 * k] = sv;
                        scratch[2 * k + 1] = sv;
                    }
                    Marshal.Copy(scratch, 0, pData, n * Channels);
                    hr = rc.ReleaseBuffer((uint)n, 0);
                    if (hr < 0) throw new SpikeException("ReleaseBuffer 失败 hr=" + Hr.Hex(hr) + "（" + Hr.Describe(hr) + "）", 5, hr);
                    written += n;
                }
                scheduledEndEpoch = Native.NowEpochMs();
                // Let the endpoint drain the queued frames before stopping.
                long drainTick = Stopwatch.GetTimestamp();
                while ((Stopwatch.GetTimestamp() - drainTick) * 1000.0 / Stopwatch.Frequency < 400.0)
                {
                    uint padding;
                    if (client.GetCurrentPadding(out padding) < 0 || padding == 0) break;
                    Thread.Sleep(3);
                }
            }
            finally
            {
                try { client.Stop(); } catch { }
                Native.timeEndPeriod(1);
            }
            double endEpoch = Native.NowEpochMs();
            double actualMs = (endEpoch - startEpoch);

            Diag(o.Quiet, "played " + o.Freq.ToString("0.##", CultureInfo.InvariantCulture) + " Hz amp=" + o.Amp +
                " for " + ((double)written / SampleRate).ToString("0.000", CultureInfo.InvariantCulture) + "s on endpoint \"" + ep.DisplayName + "\"" +
                (ep.IsDefault ? " [DEFAULT]" : " [non-default]") +
                (ep.MuteKnown ? (ep.Mute ? " [MUTED]" : " [unmuted]") : "") +
                (ep.VolumeKnown ? " volume=" + (ep.Volume * 100.0).ToString("0.#", CultureInfo.InvariantCulture) + "%" : ""));

            StringBuilder b = new StringBuilder();
            b.Append("{\r\n");
            b.Append("  \"tool\": ").Append(Json.Str(ToolName)).Append(",\r\n");
            b.Append("  \"spike_version\": ").Append(Json.Str(SpikeVersion)).Append(",\r\n");
            b.Append("  \"api\": \"wasapi\",\r\n");
            b.Append("  \"freq\": ").Append(o.Freq.ToString("0.###", CultureInfo.InvariantCulture)).Append(",\r\n");
            b.Append("  \"amp\": ").Append(o.Amp).Append(",\r\n");
            b.Append("  \"amp_dbfs\": ").Append((20.0 * Math.Log10(o.Amp / 32768.0)).ToString("0.00", CultureInfo.InvariantCulture)).Append(",\r\n");
            b.Append("  \"seconds_requested\": ").Append(o.Seconds.ToString("0.###", CultureInfo.InvariantCulture)).Append(",\r\n");
            b.Append("  \"start_delay_ms\": ").Append(o.StartDelayMs).Append(",\r\n");
            b.Append("  \"sample_rate\": ").Append(SampleRate).Append(",\r\n");
            b.Append("  \"channels\": ").Append(Channels).Append(",\r\n");
            b.Append("  \"frames_written\": ").Append(written).Append(",\r\n");
            b.Append("  \"actual_duration_ms\": ").Append(((double)written / SampleRate * 1000.0).ToString("0.00", CultureInfo.InvariantCulture)).Append(",\r\n");
            b.Append("  \"endpoint\": { \"id\": ").Append(Json.Str(ep.Id)).Append(", \"friendly\": ").Append(Json.Str(ep.Friendly))
             .Append(", \"desc\": ").Append(Json.Str(ep.Desc)).Append(", \"is_default\": ").Append(Json.Bool(ep.IsDefault))
             .Append(", \"mute\": ").Append(ep.MuteKnown ? Json.Bool(ep.Mute) : "null")
             .Append(", \"volume\": ").Append(ep.VolumeKnown ? Json.Num(ep.Volume, "0.###") : "null").Append(" },\r\n");
            b.Append("  \"start_epoch_ms\": ").Append(startEpoch.ToString("0.000", CultureInfo.InvariantCulture)).Append(",\r\n");
            b.Append("  \"scheduled_end_epoch_ms\": ").Append(scheduledEndEpoch.ToString("0.000", CultureInfo.InvariantCulture)).Append(",\r\n");
            b.Append("  \"end_epoch_ms\": ").Append(endEpoch.ToString("0.000", CultureInfo.InvariantCulture)).Append(",\r\n");
            b.Append("  \"wall_ms\": ").Append(actualMs.ToString("0.00", CultureInfo.InvariantCulture)).Append("\r\n");
            b.Append("}\r\n");

            string json = b.ToString();
            if (!string.IsNullOrEmpty(o.OutPath))
            {
                try { File.WriteAllText(o.OutPath, json, Utf8); }
                catch (Exception ex) { throw new SpikeException("写 JSON 失败：" + ex.Message, 6); }
            }
            Console.Out.Write(json);
            Console.Out.Flush();
            return 0;
        }

        /// <summary>
        /// winmm waveOut playback, mirroring how SoundCore renders peers/mic monitor. Used only by the
        /// SoundCore-named test fixture to prove that audio rendered through waveOut is excluded too.
        /// </summary>
        private static int RunWaveOut(ToneOptions o)
        {
            int count = (int)WinMM.waveOutGetNumDevs();
            if (o.WaveOutDevice < 0 || o.WaveOutDevice >= count)
                throw new SpikeException("waveOut 设备索引无效：" + o.WaveOutDevice + "（本机共 " + count + " 个；0=默认耳机，1=AMD HDMI）", 3);
            string devName = WinMM.DeviceName(o.WaveOutDevice);
            if (devName.Length == 0) devName = "waveOut device " + o.WaveOutDevice;

            // Map the waveOut device to a WASAPI endpoint by name so we never play on the default endpoint.
            bool? isDefault = null;
            string matchedEndpointDesc = "";
            try
            {
                List<EndpointInfo> eps = Endpoints.ListRender();
                foreach (EndpointInfo e in eps)
                {
                    if (!e.IsDefault) continue;
                    if ((!string.IsNullOrEmpty(e.InterfaceName) && devName.IndexOf(e.InterfaceName, StringComparison.OrdinalIgnoreCase) >= 0) ||
                        (!string.IsNullOrEmpty(e.Desc) && devName.IndexOf(e.Desc, StringComparison.OrdinalIgnoreCase) >= 0))
                    {
                        isDefault = true;
                        matchedEndpointDesc = e.Desc;
                    }
                }
                if (isDefault == null)
                {
                    foreach (EndpointInfo e in eps)
                    {
                        if (e.IsDefault) continue;
                        if ((!string.IsNullOrEmpty(e.InterfaceName) && devName.IndexOf(e.InterfaceName, StringComparison.OrdinalIgnoreCase) >= 0) ||
                            (!string.IsNullOrEmpty(e.Desc) && devName.IndexOf(e.Desc, StringComparison.OrdinalIgnoreCase) >= 0))
                        {
                            isDefault = false;
                            matchedEndpointDesc = e.Desc;
                            break;
                        }
                    }
                }
            }
            catch { }
            if (isDefault == true)
                throw new SpikeException("拒绝在默认音频端点（" + devName + "）上用 waveOut 播放测试音；请改用非默认端点（本机 1=AMD HDMI）", 2);

            int totalFrames = (int)Math.Round(o.Seconds * SampleRate);
            int fadeSamples = (int)Math.Round(o.FadeMs * SampleRate / 1000.0);
            if (fadeSamples * 2 > totalFrames) fadeSamples = totalFrames / 2;
            short[] data = new short[totalFrames * Channels];
            double omega = 2.0 * Math.PI * o.Freq / SampleRate;
            for (int idx = 0; idx < totalFrames; idx++)
            {
                double env = 1.0;
                if (fadeSamples > 0)
                {
                    if (idx < fadeSamples) env = (double)idx / fadeSamples;
                    else if (idx >= totalFrames - fadeSamples) env = (double)(totalFrames - 1 - idx) / fadeSamples;
                    if (env < 0) env = 0;
                    if (env > 1) env = 1;
                }
                int v = (int)Math.Round(Math.Sin(omega * idx) * o.Amp * env);
                if (v > 32767) v = 32767;
                else if (v < -32768) v = -32768;
                data[2 * idx] = (short)v;
                data[2 * idx + 1] = (short)v;
            }

            WAVEFORMATEX fmt = WAVEFORMATEX.Pcm(SampleRate, Channels, 16);
            GCHandle pinned = GCHandle.Alloc(data, GCHandleType.Pinned);
            IntPtr pHdr = IntPtr.Zero;
            IntPtr hwo = IntPtr.Zero;
            bool opened = false, prepared = false, periodSet = false;
            double startEpoch = 0, scheduledEndEpoch = 0, endEpoch = 0;
            int written = 0;
            try
            {
                WAVEHDR hdr = new WAVEHDR();
                hdr.lpData = pinned.AddrOfPinnedObject();
                hdr.dwBufferLength = (uint)(totalFrames * Channels * 2);
                pHdr = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(WAVEHDR)));
                Marshal.StructureToPtr(hdr, pHdr, false);
                uint rc = WinMM.waveOutOpen(out hwo, (uint)o.WaveOutDevice, ref fmt, IntPtr.Zero, IntPtr.Zero, 0);
                if (rc != 0) throw new SpikeException("waveOutOpen 失败 code=" + rc + "（设备被占用或不可用：" + devName + "）", 3);
                opened = true;
                rc = WinMM.waveOutPrepareHeader(hwo, pHdr, (uint)Marshal.SizeOf(typeof(WAVEHDR)));
                if (rc != 0) throw new SpikeException("waveOutPrepareHeader 失败 code=" + rc, 3);
                prepared = true;
                if (o.StartDelayMs > 0) Thread.Sleep(o.StartDelayMs);
                Native.timeBeginPeriod(1);
                periodSet = true;
                startEpoch = Native.NowEpochMs();
                scheduledEndEpoch = startEpoch + totalFrames * 1000.0 / SampleRate;
                long startTick = Stopwatch.GetTimestamp();
                rc = WinMM.waveOutWrite(hwo, pHdr, (uint)Marshal.SizeOf(typeof(WAVEHDR)));
                if (rc != 0) throw new SpikeException("waveOutWrite 失败 code=" + rc, 3);
                written = totalFrames;
                while (true)
                {
                    WAVEHDR cur = (WAVEHDR)Marshal.PtrToStructure(pHdr, typeof(WAVEHDR));
                    if ((cur.dwFlags & WinMM.WHDR_DONE) != 0) break;
                    if ((Stopwatch.GetTimestamp() - startTick) * 1000.0 / Stopwatch.Frequency > (o.Seconds + 2.0) * 1000.0) break;
                    Thread.Sleep(2);
                }
                endEpoch = Native.NowEpochMs();
            }
            finally
            {
                try { if (opened) WinMM.waveOutReset(hwo); } catch { }
                try { if (prepared) WinMM.waveOutUnprepareHeader(hwo, pHdr, (uint)Marshal.SizeOf(typeof(WAVEHDR))); } catch { }
                try { if (opened) WinMM.waveOutClose(hwo); } catch { }
                try { if (pHdr != IntPtr.Zero) Marshal.FreeHGlobal(pHdr); } catch { }
                try { pinned.Free(); } catch { }
                try { if (periodSet) Native.timeEndPeriod(1); } catch { }
            }
            double actualMs = endEpoch - startEpoch;

            Diag(o.Quiet, "played " + o.Freq.ToString("0.##", CultureInfo.InvariantCulture) + " Hz amp=" + o.Amp +
                " for " + ((double)written / SampleRate).ToString("0.000", CultureInfo.InvariantCulture) + "s via winmm waveOut device " + o.WaveOutDevice +
                " \"" + devName + "\"" + (isDefault == false ? " [non-default]" : "") +
                (matchedEndpointDesc.Length > 0 ? " -> endpoint \"" + matchedEndpointDesc + "\"" : ""));

            StringBuilder b = new StringBuilder();
            b.Append("{\r\n");
            b.Append("  \"tool\": ").Append(Json.Str(ToolName)).Append(",\r\n");
            b.Append("  \"spike_version\": ").Append(Json.Str(SpikeVersion)).Append(",\r\n");
            b.Append("  \"api\": \"waveout\",\r\n");
            b.Append("  \"waveout_device\": ").Append(o.WaveOutDevice).Append(",\r\n");
            b.Append("  \"waveout_device_name\": ").Append(Json.Str(devName)).Append(",\r\n");
            b.Append("  \"freq\": ").Append(o.Freq.ToString("0.###", CultureInfo.InvariantCulture)).Append(",\r\n");
            b.Append("  \"amp\": ").Append(o.Amp).Append(",\r\n");
            b.Append("  \"amp_dbfs\": ").Append((20.0 * Math.Log10(o.Amp / 32768.0)).ToString("0.00", CultureInfo.InvariantCulture)).Append(",\r\n");
            b.Append("  \"seconds_requested\": ").Append(o.Seconds.ToString("0.###", CultureInfo.InvariantCulture)).Append(",\r\n");
            b.Append("  \"start_delay_ms\": ").Append(o.StartDelayMs).Append(",\r\n");
            b.Append("  \"sample_rate\": ").Append(SampleRate).Append(",\r\n");
            b.Append("  \"channels\": ").Append(Channels).Append(",\r\n");
            b.Append("  \"frames_written\": ").Append(written).Append(",\r\n");
            b.Append("  \"actual_duration_ms\": ").Append(((double)written / SampleRate * 1000.0).ToString("0.00", CultureInfo.InvariantCulture)).Append(",\r\n");
            b.Append("  \"endpoint\": { \"id\": null, \"friendly\": \"\", \"desc\": ").Append(Json.Str(devName))
             .Append(", \"matched_endpoint_desc\": ").Append(Json.Str(matchedEndpointDesc))
             .Append(", \"is_default\": ").Append(isDefault.HasValue ? Json.Bool(isDefault.Value) : "null")
             .Append(", \"mute\": null, \"volume\": null },\r\n");
            b.Append("  \"start_epoch_ms\": ").Append(startEpoch.ToString("0.000", CultureInfo.InvariantCulture)).Append(",\r\n");
            b.Append("  \"scheduled_end_epoch_ms\": ").Append(scheduledEndEpoch.ToString("0.000", CultureInfo.InvariantCulture)).Append(",\r\n");
            b.Append("  \"end_epoch_ms\": ").Append(endEpoch.ToString("0.000", CultureInfo.InvariantCulture)).Append(",\r\n");
            b.Append("  \"wall_ms\": ").Append(actualMs.ToString("0.00", CultureInfo.InvariantCulture)).Append("\r\n");
            b.Append("}\r\n");

            string json = b.ToString();
            if (!string.IsNullOrEmpty(o.OutPath))
            {
                try { File.WriteAllText(o.OutPath, json, Utf8); }
                catch (Exception ex) { throw new SpikeException("写 JSON 失败：" + ex.Message, 6); }
            }
            Console.Out.Write(json);
            Console.Out.Flush();
            return 0;
        }
    }
}
