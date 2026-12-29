// Shared COM interop for the SoundIsle system-audio spike.
// Compiled with the .NET Framework 4.x csc (C# 5 syntax only).
// No third-party dependencies; no driver or system configuration changes.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32;

namespace SoundIsle.AudioSpike
{
    /// <summary>Error carrying a process exit code and optional HRESULT.</summary>
    internal sealed class SpikeException : Exception
    {
        public readonly int ExitCode;
        public readonly int HResultCode;

        public SpikeException(string message, int exitCode) : base(message)
        {
            ExitCode = exitCode;
            HResultCode = 0;
        }

        public SpikeException(string message, int exitCode, int hr) : base(message)
        {
            ExitCode = exitCode;
            HResultCode = hr;
        }
    }

    internal static class Hr
    {
        public static string Hex(int hr)
        {
            return "0x" + ((uint)hr).ToString("X8", CultureInfo.InvariantCulture);
        }

        /// <summary>Human readable hint for the HRESULTs that matter for this spike.</summary>
        public static string Describe(int hr)
        {
            switch ((uint)hr)
            {
                case 0x8000000E: return "E_ILLEGAL_METHOD_CALL（完成回调不是敏捷对象，或未在 MTA 线程调用 ActivateAudioInterfaceAsync）";
                case 0x80070005: return "拒绝访问（音频服务、目标进程或会话权限不足）";
                case 0x80070057: return "参数无效（目标进程 ID 或音频格式/缓冲区设置无效）";
                case 0x80004001: return "系统未实现该功能（旧版 Windows 无进程回环，或音频驱动不支持）";
                case 0x80004005: return "音频引擎返回未指定错误（可能没有活动的音频输出设备）";
                case 0x80070490: return "找不到音频输出设备";
                case 0x80040154: return "未注册音频类（MMDevApi 不可用）";
                case 0x8007000E: return "内存不足";
                case 0x800706BA: return "RPC 服务器不可用（Windows 音频服务 Audiosrv 未运行）";
                case 0x88890001: return "AUDCLNT_E_NOT_INITIALIZED（音频客户端未初始化）";
                case 0x88890002: return "AUDCLNT_E_ALREADY_INITIALIZED（音频客户端已初始化）";
                case 0x88890003: return "AUDCLNT_E_WRONG_ENDPOINT_TYPE（端点类型错误）";
                case 0x88890004: return "AUDCLNT_E_DEVICE_INVALIDATED（音频设备已失效/被拔出）";
                case 0x88890005: return "AUDCLNT_E_NOT_STOPPED（音频流未停止）";
                case 0x88890006: return "AUDCLNT_E_BUFFER_TOO_LARGE（缓冲区过大）";
                case 0x88890007: return "AUDCLNT_E_OUT_OF_ORDER（调用顺序错误）";
                case 0x88890008: return "AUDCLNT_E_UNSUPPORTED_FORMAT（不支持的音频格式）";
                case 0x88890009: return "AUDCLNT_E_DEVICE_IN_USE（设备被独占占用）";
                case 0x8889000A: return "AUDCLNT_E_BUFFER_SIZE_NOT_ALIGNED（缓冲区大小未对齐）";
                case 0x8889000B: return "AUDCLNT_E_INVALID_DEVICE_PERIOD（设备周期无效）";
                case 0x8889000C: return "AUDCLNT_E_INVALID_STREAM_FLAG（流标志无效）";
                case 0x8889000D: return "AUDCLNT_E_ENDPOINT_CREATE_FAILED（无法创建端点）";
                case 0x8889000E: return "AUDCLNT_E_SERVICE_NOT_RUNNING（音频服务未运行）";
                case 0x8889000F: return "AUDCLNT_E_EVENTHANDLE_NOT_EXPECTED（未请求事件回调却设置了事件句柄）";
                case 0x88890010: return "AUDCLNT_E_EXCLUSIVE_MODE_ONLY（仅支持独占模式）";
                case 0x88890011: return "AUDCLNT_E_BUFDURATION_PERIOD_NOT_EQUAL（缓冲区时长与周期不匹配）";
                case 0x88890012: return "AUDCLNT_E_EVENTHANDLE_NOT_SET（未设置事件句柄）";
                case 0x88890013: return "AUDCLNT_E_INCORRECT_BUFFER_SIZE（缓冲区大小不正确）";
                case 0x88890014: return "AUDCLNT_E_BUFFER_ERROR（缓冲区错误）";
                case 0x88890015: return "AUDCLNT_E_BUFFER_OPERATION_PENDING（缓冲区操作挂起）";
                case 0x88890016: return "AUDCLNT_E_THREAD_NOT_REGISTERED（线程未注册）";
                case 0x88890017: return "AUDCLNT_E_EXCLUSIVE_MODE_NOT_ALLOWED（不允许独占模式）";
                case 0x88890018: return "AUDCLNT_E_ENDPOINT_CREATE_FAILED / 端点不可用";
                case 0x88890019: return "AUDCLNT_E_CPUUSAGE_EXCEEDED（CPU 占用超限）";
                case 0x8889001A: return "AUDCLNT_E_DEVICE_INVALIDATED（设备已失效）";
                case 0x88890020: return "AUDCLNT_E_DEVICE_INVALIDATED / 端点已失效";
                case 0x88890021: return "AUDCLNT_E_SERVICE_NOT_RUNNING（音频服务未运行）";
                default: return "未知音频错误";
            }
        }
    }

    internal static class Native
    {
        [DllImport("winmm.dll", ExactSpelling = true)]
        public static extern uint timeBeginPeriod(uint uMilliseconds);

        [DllImport("winmm.dll", ExactSpelling = true)]
        public static extern uint timeEndPeriod(uint uMilliseconds);

        [StructLayout(LayoutKind.Sequential)]
        public struct FILETIME
        {
            public uint dwLowDateTime;
            public uint dwHighDateTime;
        }

        [DllImport("kernel32.dll", ExactSpelling = true)]
        public static extern IntPtr GetCurrentProcess();

        [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
        public static extern bool GetProcessTimes(IntPtr hProcess, out FILETIME creation, out FILETIME exit, out FILETIME kernel, out FILETIME user);

        /// <summary>Process CPU time in milliseconds (user + kernel) via GetProcessTimes.</summary>
        public static void ProcessCpuMs(out double userMs, out double kernelMs)
        {
            FILETIME creation, exit, kernel, user;
            userMs = 0;
            kernelMs = 0;
            if (GetProcessTimes(GetCurrentProcess(), out creation, out exit, out kernel, out user))
            {
                userMs = FileTimeToMs(user);
                kernelMs = FileTimeToMs(kernel);
            }
        }

        private static double FileTimeToMs(FILETIME ft)
        {
            long v = ((long)ft.dwHighDateTime << 32) | (uint)ft.dwLowDateTime;
            return v / 10000.0;
        }

        public static double NowEpochMs()
        {
            return (DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
        }
    }

    internal static class OsInfo
    {
        public const int ProcessLoopbackMinBuild = 20348;
        public const int Windows11MinBuild = 22000;
        public static int Major = 10;
        public static int Minor = 0;
        public static int Build = 0;
        public static int Ubr = 0;
        public static string ProductName = ReadString("ProductName");
        public static string DisplayVersion = ReadString("DisplayVersion");
        public static string CurrentVersion = ReadString("CurrentVersion");

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct RTL_OSVERSIONINFOEXW
        {
            public uint dwOSVersionInfoSize;
            public uint dwMajorVersion;
            public uint dwMinorVersion;
            public uint dwBuildNumber;
            public uint dwPlatformId;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)]
            public string szCSDVersion;
            public ushort wServicePackMajor;
            public ushort wServicePackMinor;
            public ushort wSuiteMask;
            public byte wProductType;
            public byte wReserved;
        }

        [DllImport("ntdll.dll", ExactSpelling = true)]
        private static extern int RtlGetVersion(ref RTL_OSVERSIONINFOEXW info);

        static OsInfo()
        {
            try
            {
                RTL_OSVERSIONINFOEXW v = new RTL_OSVERSIONINFOEXW();
                v.dwOSVersionInfoSize = (uint)Marshal.SizeOf(typeof(RTL_OSVERSIONINFOEXW));
                if (RtlGetVersion(ref v) == 0)
                {
                    Major = (int)v.dwMajorVersion;
                    Minor = (int)v.dwMinorVersion;
                    Build = (int)v.dwBuildNumber;
                }
            }
            catch { }
            if (Build == 0) Build = ReadBuild();
            Ubr = ReadInt("UBR");
        }

        private static RegistryKey VersionKey()
        {
            try { return Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows NT\CurrentVersion"); }
            catch { return null; }
        }

        private static string ReadString(string name)
        {
            using (RegistryKey k = VersionKey())
            {
                if (k == null) return "";
                object v = k.GetValue(name);
                return v == null ? "" : Convert.ToString(v, CultureInfo.InvariantCulture);
            }
        }

        private static int ReadInt(string name)
        {
            using (RegistryKey k = VersionKey())
            {
                if (k == null) return 0;
                object v = k.GetValue(name);
                if (v == null) return 0;
                try { return Convert.ToInt32(v, CultureInfo.InvariantCulture); }
                catch { return 0; }
            }
        }

        private static int ReadBuild()
        {
            string s = ReadString("CurrentBuildNumber");
            int n;
            if (int.TryParse(s, NumberStyles.Integer, CultureInfo.InvariantCulture, out n)) return n;
            try { return Environment.OSVersion.Version.Build; }
            catch { return 0; }
        }

        public static bool ProcessLoopbackSupported
        {
            get { return Build >= ProcessLoopbackMinBuild; }
        }

        public static bool IsWindows11
        {
            get { return Major >= 10 && Build >= Windows11MinBuild; }
        }

        /// <summary>e.g. "10.0.26300". RtlGetVersion is authoritative on Win11 (registry CurrentVersion is stale 6.3).</summary>
        public static string VersionString
        {
            get { return Major + "." + Minor + "." + Build; }
        }

        public static string FullVersionString
        {
            get { return VersionString + (Ubr > 0 ? "." + Ubr : ""); }
        }

        /// <summary>Best-effort display label; registry ProductName is stale on some Win11 builds.</summary>
        public static string DisplayLabel
        {
            get
            {
                string p = ProductName;
                if (IsWindows11 && p.StartsWith("Windows 10", StringComparison.OrdinalIgnoreCase))
                    p = "Windows 11" + p.Substring("Windows 10".Length);
                if (string.IsNullOrEmpty(p)) p = IsWindows11 ? "Windows 11" : "Windows";
                return p + (string.IsNullOrEmpty(DisplayVersion) ? "" : " " + DisplayVersion);
            }
        }
    }

    internal sealed class EndpointInfo
    {
        public string Id;
        public string Friendly;
        public string Desc;
        public string InterfaceName;
        public bool IsDefault;
        public uint State;
        public bool MuteKnown;
        public bool Mute;
        public bool VolumeKnown;
        public float Volume;

        public string DisplayName
        {
            get
            {
                if (!string.IsNullOrEmpty(Friendly)) return Friendly;
                if (!string.IsNullOrEmpty(Desc) && !string.IsNullOrEmpty(InterfaceName)) return Desc + " (" + InterfaceName + ")";
                if (!string.IsNullOrEmpty(Desc)) return Desc;
                if (!string.IsNullOrEmpty(InterfaceName)) return InterfaceName;
                return Id;
            }
        }
    }

    internal static class Json
    {
        public static string Str(string s)
        {
            if (s == null) return "null";
            StringBuilder b = new StringBuilder(s.Length + 8);
            b.Append('"');
            foreach (char c in s)
            {
                switch (c)
                {
                    case '"': b.Append("\\\""); break;
                    case '\\': b.Append("\\\\"); break;
                    case '\n': b.Append("\\n"); break;
                    case '\r': b.Append("\\r"); break;
                    case '\t': b.Append("\\t"); break;
                    default:
                        if (c < 0x20) b.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
                        else b.Append(c);
                        break;
                }
            }
            b.Append('"');
            return b.ToString();
        }

        public static string Num(double v, string format)
        {
            if (double.IsNaN(v) || double.IsInfinity(v)) return "null";
            return v.ToString(format, CultureInfo.InvariantCulture);
        }

        public static string Bool(bool v) { return v ? "true" : "false"; }
    }

    // ---------------------------------------------------------------------
    // COM interfaces. Vtable order mirrors the Windows SDK headers exactly.
    // Only methods up to the ones actually used are declared.
    // ---------------------------------------------------------------------

    [StructLayout(LayoutKind.Sequential, Pack = 1)]
    internal struct WAVEFORMATEX
    {
        public ushort wFormatTag;
        public ushort nChannels;
        public uint nSamplesPerSec;
        public uint nAvgBytesPerSec;
        public ushort nBlockAlign;
        public ushort wBitsPerSample;
        public ushort cbSize;

        public static WAVEFORMATEX Pcm(int sampleRate, int channels, int bits)
        {
            WAVEFORMATEX w = new WAVEFORMATEX();
            w.wFormatTag = 1;
            w.nChannels = (ushort)channels;
            w.nSamplesPerSec = (uint)sampleRate;
            w.wBitsPerSample = (ushort)bits;
            w.nBlockAlign = (ushort)(channels * bits / 8);
            w.nAvgBytesPerSec = (uint)(sampleRate * w.nBlockAlign);
            w.cbSize = 0;
            return w;
        }
    }

    [ComImport, Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IAudioClient
    {
        [PreserveSig] int Initialize(int ShareMode, uint StreamFlags, long hnsBufferDuration, long hnsPeriodicity, IntPtr pFormat, IntPtr AudioSessionGuid);
        [PreserveSig] int GetBufferSize(out uint pNumBufferFrames);
        [PreserveSig] int GetStreamLatency(out long phnsLatency);
        [PreserveSig] int GetCurrentPadding(out uint pNumPaddingFrames);
        [PreserveSig] int IsFormatSupported(int ShareMode, IntPtr pFormat, out IntPtr ppClosestMatch);
        [PreserveSig] int GetMixFormat(out IntPtr ppDeviceFormat);
        [PreserveSig] int GetDevicePeriod(out long phnsDefaultDevicePeriod, out long phnsMinimumDevicePeriod);
        [PreserveSig] int Start();
        [PreserveSig] int Stop();
        [PreserveSig] int Reset();
        [PreserveSig] int SetEventHandle(IntPtr eventHandle);
        [PreserveSig] int GetService(ref Guid riid, out IntPtr ppv);
    }

    [ComImport, Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IAudioCaptureClient
    {
        [PreserveSig] int GetBuffer(out IntPtr ppData, out uint pNumFramesToRead, out uint pdwFlags, out ulong pu64DevicePosition, out ulong pu64QPCPosition);
        [PreserveSig] int ReleaseBuffer(uint NumFramesRead);
        [PreserveSig] int GetNextPacketSize(out uint pNumFramesInNextPacket);
    }

    [ComImport, Guid("F294ACFC-3146-4483-A7BF-ADDCA7C260E2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IAudioRenderClient
    {
        [PreserveSig] int GetBuffer(uint NumFramesRequested, out IntPtr ppData);
        [PreserveSig] int ReleaseBuffer(uint NumFramesWritten, uint dwFlags);
    }

    [ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IAudioEndpointVolume
    {
        [PreserveSig] int RegisterControlChangeNotify(IntPtr pNotify);
        [PreserveSig] int UnregisterControlChangeNotify(IntPtr pNotify);
        [PreserveSig] int GetChannelCount(out uint pnChannelCount);
        [PreserveSig] int SetMasterVolumeLevel(float fLevelDB, ref Guid pguidEventContext);
        [PreserveSig] int SetMasterVolumeLevelScalar(float fLevel, ref Guid pguidEventContext);
        [PreserveSig] int GetMasterVolumeLevel(out float pfLevelDB);
        [PreserveSig] int GetMasterVolumeLevelScalar(out float pfLevel);
        [PreserveSig] int SetChannelVolumeLevel(uint nChannel, float fLevelDB, ref Guid pguidEventContext);
        [PreserveSig] int SetChannelVolumeLevelScalar(uint nChannel, float fLevel, ref Guid pguidEventContext);
        [PreserveSig] int GetChannelVolumeLevel(uint nChannel, out float pfLevelDB);
        [PreserveSig] int GetChannelVolumeLevelScalar(uint nChannel, out float pfLevel);
        [PreserveSig] int SetMute(int bMute, ref Guid pguidEventContext);
        [PreserveSig] int GetMute(out int pbMute);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IMMDevice
    {
        [PreserveSig] int Activate(ref Guid iid, uint dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
        [PreserveSig] int OpenPropertyStore(uint stgmAccess, out IntPtr ppProperties);
        [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string ppstrId);
        [PreserveSig] int GetState(out uint pdwState);
    }

    [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IMMDeviceCollection
    {
        [PreserveSig] int GetCount(out uint pcDevices);
        [PreserveSig] int Item(uint nDevice, out IMMDevice ppDevice);
    }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IMMDeviceEnumerator
    {
        [PreserveSig] int EnumAudioEndpoints(int dataFlow, uint dwStateMask, out IMMDeviceCollection ppDevices);
        [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppEndpoint);
        [PreserveSig] int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string pwstrId, out IMMDevice ppDevice);
        [PreserveSig] int RegisterEndpointNotificationCallback(IntPtr pClient);
        [PreserveSig] int UnregisterEndpointNotificationCallback(IntPtr pClient);
    }

    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    internal class MMDeviceEnumeratorCom
    {
    }

    [ComImport, Guid("41D949AB-9862-444A-80F6-C261334DA5EB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IActivateAudioInterfaceCompletionHandler
    {
        [PreserveSig] int ActivateCompleted(IActivateAudioInterfaceAsyncOperation activateOperation);
    }

    [ComImport, Guid("72A22D78-CDE4-431D-B8CC-843A71199B6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IActivateAudioInterfaceAsyncOperation
    {
        [PreserveSig] int GetActivateResult(out int activateResult, [MarshalAs(UnmanagedType.IUnknown)] out object activatedInterface);
    }

    // Marker interface: ActivateAudioInterfaceAsync requires the completion handler to be agile.
    // The CLR CCW only answers QI(IAgileObject) when the managed class implements this interface.
    [ComImport, Guid("94EA2B94-E9CC-49E0-C0FF-EE64CA8F5B90"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IAgileObject
    {
    }

    // ---------------------------------------------------------------------
    // Win32 API + activation helpers
    // ---------------------------------------------------------------------

    internal static class AudioNative
    {
        public const uint AUDCLNT_STREAMFLAGS_LOOPBACK = 0x00020000;
        public const uint AUDCLNT_STREAMFLAGS_EVENTCALLBACK = 0x00040000;
        public const uint AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM = 0x80000000;
        public const uint AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY = 0x08000000;
        public const int AUDCLNT_SHAREMODE_SHARED = 0;
        public const uint AUDCLNT_BUFFERFLAGS_SILENT = 0x2;
        public const uint CLSCTX_ALL = 23;
        public const int eRender = 0;
        public const int eConsole = 0;
        public const uint DEVICE_STATE_ACTIVE = 1;
        public const string ProcessLoopbackDevice = "VAD\\Process_Loopback";

        [DllImport("Mmdevapi.dll", ExactSpelling = true, PreserveSig = false, CharSet = CharSet.Unicode)]
        private static extern void ActivateAudioInterfaceAsync(
            [MarshalAs(UnmanagedType.LPWStr)] string deviceInterfacePath,
            ref Guid riid,
            IntPtr activationParams,
            [MarshalAs(UnmanagedType.Interface)] IActivateAudioInterfaceCompletionHandler completionHandler,
            [MarshalAs(UnmanagedType.Interface)] out IActivateAudioInterfaceAsyncOperation activationOperation);

        private static Guid IID_IAudioClient = new Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2");
        private static Guid IID_IAudioCaptureClient = new Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317");
        private static Guid IID_IAudioRenderClient = new Guid("F294ACFC-3146-4483-A7BF-ADDCA7C260E2");

        private sealed class ActivationHandler : IActivateAudioInterfaceCompletionHandler, IAgileObject
        {
            public readonly ManualResetEventSlim Done = new ManualResetEventSlim(false);
            public int Hr = unchecked((int)0x80004005);
            public object Client;

            public int ActivateCompleted(IActivateAudioInterfaceAsyncOperation activateOperation)
            {
                try
                {
                    int hrActivate;
                    object punk;
                    int hr = activateOperation.GetActivateResult(out hrActivate, out punk);
                    if (hr < 0) Hr = hr;
                    else if (hrActivate < 0) Hr = hrActivate;
                    else { Client = punk; Hr = 0; }
                }
                catch (Exception ex)
                {
                    Hr = Marshal.GetHRForException(ex);
                }
                finally
                {
                    Done.Set();
                }
                return 0;
            }
        }

        /// <summary>
        /// Activate IAudioClient for a process-tree loopback virtual device.
        /// ActivationType = AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK (1);
        /// ProcessLoopbackMode 0 = INCLUDE_TARGET_PROCESS_TREE, 1 = EXCLUDE_TARGET_PROCESS_TREE.
        /// </summary>
        public static object ActivateProcessLoopback(int targetPid, bool excludeTree)
        {
            if (targetPid <= 0)
                throw new SpikeException("目标进程 ID 无效：" + targetPid, 2);

            Guid iid = IID_IAudioClient;
            IntPtr pParams = Marshal.AllocHGlobal(12);
            IntPtr pv = Marshal.AllocHGlobal(24);
            try
            {
                for (int i = 0; i < 24; i++) Marshal.WriteByte(pv, i, 0);
                // AUDIOCLIENT_ACTIVATION_PARAMS { ActivationType; union { TargetProcessId; ProcessLoopbackMode; } }
                Marshal.WriteInt32(pParams, 0, 1);                       // AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK
                Marshal.WriteInt32(pParams, 4, targetPid);               // TargetProcessId
                Marshal.WriteInt32(pParams, 8, excludeTree ? 1 : 0);     // PROCESS_LOOPBACK_MODE_*_TARGET_PROCESS_TREE
                // PROPVARIANT { vt = VT_BLOB(65); blob = { cbSize, pBlobData } } (x64 layout)
                Marshal.WriteInt16(pv, 0, 65);
                Marshal.WriteInt32(pv, 8, 12);
                Marshal.WriteIntPtr(pv, 16, pParams);

                ActivationHandler handler = new ActivationHandler();
                IActivateAudioInterfaceAsyncOperation op = null;
                try
                {
                    ActivateAudioInterfaceAsync(ProcessLoopbackDevice, ref iid, pv, handler, out op);
                }
                catch (COMException ex)
                {
                    int hr = ex.ErrorCode;
                    throw new SpikeException("ActivateAudioInterfaceAsync 调用失败 hr=" + Hr.Hex(hr) + "（" + Hr.Describe(hr) + "）", 3, hr);
                }

                if (!handler.Done.Wait(5000))
                {
                    GC.KeepAlive(op);
                    throw new SpikeException("等待进程回环激活超时（5000 ms）；音频服务可能无响应", 3, unchecked((int)0x800705B4));
                }
                GC.KeepAlive(handler);
                GC.KeepAlive(op);
                if (handler.Hr < 0)
                {
                    throw new SpikeException("进程回环激活失败 hr=" + Hr.Hex(handler.Hr) + "（" + Hr.Describe(handler.Hr) + "）", 3, handler.Hr);
                }
                if (handler.Client == null)
                {
                    throw new SpikeException("进程回环激活返回空接口", 3);
                }
                return handler.Client;
            }
            finally
            {
                Marshal.FreeHGlobal(pv);
                Marshal.FreeHGlobal(pParams);
            }
        }

        public static IAudioCaptureClient GetCaptureClient(IAudioClient client)
        {
            Guid iid = IID_IAudioCaptureClient;
            IntPtr p;
            int hr = client.GetService(ref iid, out p);
            if (hr < 0) throw new SpikeException("GetService(IAudioCaptureClient) 失败 hr=" + Hr.Hex(hr) + "（" + Hr.Describe(hr) + "）", 3, hr);
            try
            {
                return (IAudioCaptureClient)Marshal.GetObjectForIUnknown(p);
            }
            finally
            {
                Marshal.Release(p);
            }
        }

        public static IAudioRenderClient GetRenderClient(IAudioClient client)
        {
            Guid iid = IID_IAudioRenderClient;
            IntPtr p;
            int hr = client.GetService(ref iid, out p);
            if (hr < 0) throw new SpikeException("GetService(IAudioRenderClient) 失败 hr=" + Hr.Hex(hr) + "（" + Hr.Describe(hr) + "）", 3, hr);
            try
            {
                return (IAudioRenderClient)Marshal.GetObjectForIUnknown(p);
            }
            finally
            {
                Marshal.Release(p);
            }
        }
    }

    internal static class Endpoints
    {
        private const string RenderRoot = @"SOFTWARE\Microsoft\Windows\CurrentVersion\MMDevices\Audio\Render\";
        private const string PkeyFriendly = "{a45c254e-df1c-4efd-8020-67d146a850e0},14";
        private const string PkeyDesc = "{a45c254e-df1c-4efd-8020-67d146a850e0},2";
        private const string PkeyInterface = "{b3f8fa53-0004-438e-9003-51a46e139bfc},6";

        /// <summary>IMMDevice ids look like "{0.0.0.00000000}.{guid}"; the registry key is just "{guid}".</summary>
        private static string RegistryKeyPart(string endpointId)
        {
            if (string.IsNullOrEmpty(endpointId)) return endpointId;
            int i = endpointId.LastIndexOf('{');
            return i > 0 ? endpointId.Substring(i) : endpointId;
        }

        private static string ReadRegProp(string endpointId, string valueName)
        {
            try
            {
                using (RegistryKey k = Registry.LocalMachine.OpenSubKey(RenderRoot + RegistryKeyPart(endpointId) + "\\Properties"))
                {
                    if (k == null) return "";
                    object v = k.GetValue(valueName);
                    if (v == null) return "";
                    string s = v as string;
                    if (s != null) return s;
                    byte[] b = v as byte[];
                    if (b != null)
                    {
                        // Some properties are stored as REG_BINARY UTF-16 strings.
                        try { return Encoding.Unicode.GetString(b).TrimEnd('\0'); }
                        catch { return ""; }
                    }
                    return Convert.ToString(v, CultureInfo.InvariantCulture);
                }
            }
            catch
            {
                return "";
            }
        }

        private static void ReadVolume(IMMDevice dev, EndpointInfo info)
        {
            object obj = null;
            try
            {
                Guid iid = typeof(IAudioEndpointVolume).GUID;
                int hr = dev.Activate(ref iid, AudioNative.CLSCTX_ALL, IntPtr.Zero, out obj);
                if (hr < 0 || obj == null) return;
                IAudioEndpointVolume vol = (IAudioEndpointVolume)obj;
                float scalar;
                if (vol.GetMasterVolumeLevelScalar(out scalar) == 0)
                {
                    info.Volume = scalar;
                    info.VolumeKnown = true;
                }
                int mute;
                if (vol.GetMute(out mute) == 0)
                {
                    info.Mute = mute != 0;
                    info.MuteKnown = true;
                }
            }
            catch
            {
                // Volume is diagnostic only; never fail endpoint enumeration because of it.
            }
            finally
            {
                if (obj != null && Marshal.IsComObject(obj)) Marshal.ReleaseComObject(obj);
            }
        }

        /// <summary>Enumerates active render (playback) endpoints and marks the default one.</summary>
        public static List<EndpointInfo> ListRender()
        {
            List<EndpointInfo> list = new List<EndpointInfo>();
            IMMDeviceEnumerator en = (IMMDeviceEnumerator)new MMDeviceEnumeratorCom();
            string defaultId = "";
            IMMDevice def = null;
            try
            {
                try
                {
                    int hr = en.GetDefaultAudioEndpoint(AudioNative.eRender, AudioNative.eConsole, out def);
                    if (hr == 0 && def != null)
                    {
                        string id;
                        if (def.GetId(out id) == 0) defaultId = id;
                    }
                }
                catch { /* no default device is reported as an empty list */ }

                IMMDeviceCollection coll;
                int hr2 = en.EnumAudioEndpoints(AudioNative.eRender, AudioNative.DEVICE_STATE_ACTIVE, out coll);
                if (hr2 < 0)
                {
                    throw new SpikeException("枚举音频输出端点失败 hr=" + Hr.Hex(hr2) + "（" + Hr.Describe(hr2) + "）", 3, hr2);
                }
                try
                {
                    uint count;
                    coll.GetCount(out count);
                    for (uint i = 0; i < count; i++)
                    {
                        IMMDevice dev;
                        if (coll.Item(i, out dev) != 0 || dev == null) continue;
                        try
                        {
                            EndpointInfo info = new EndpointInfo();
                            dev.GetId(out info.Id);
                            dev.GetState(out info.State);
                            info.IsDefault = !string.IsNullOrEmpty(defaultId) && string.Equals(info.Id, defaultId, StringComparison.OrdinalIgnoreCase);
                            info.Friendly = ReadRegProp(info.Id, PkeyFriendly);
                            info.Desc = ReadRegProp(info.Id, PkeyDesc);
                            info.InterfaceName = ReadRegProp(info.Id, PkeyInterface);
                            ReadVolume(dev, info);
                            list.Add(info);
                        }
                        finally
                        {
                            if (Marshal.IsComObject(dev)) Marshal.ReleaseComObject(dev);
                        }
                    }
                }
                finally
                {
                    if (Marshal.IsComObject(coll)) Marshal.ReleaseComObject(coll);
                }
            }
            finally
            {
                if (def != null && Marshal.IsComObject(def)) Marshal.ReleaseComObject(def);
                if (Marshal.IsComObject(en)) Marshal.ReleaseComObject(en);
            }
            return list;
        }

        public static bool Matches(EndpointInfo e, string needle)
        {
            if (string.IsNullOrEmpty(needle)) return false;
            if (!string.IsNullOrEmpty(e.Friendly) && e.Friendly.IndexOf(needle, StringComparison.OrdinalIgnoreCase) >= 0) return true;
            if (!string.IsNullOrEmpty(e.Desc) && e.Desc.IndexOf(needle, StringComparison.OrdinalIgnoreCase) >= 0) return true;
            if (!string.IsNullOrEmpty(e.InterfaceName) && e.InterfaceName.IndexOf(needle, StringComparison.OrdinalIgnoreCase) >= 0) return true;
            return false;
        }

        /// <summary>Pick a render endpoint. spec: "default", "nondefault", or a friendly-name/description substring.</summary>
        public static EndpointInfo SelectRender(string spec, List<EndpointInfo> all)
        {
            if (all == null) all = ListRender();
            if (all.Count == 0) throw new SpikeException("未找到活动的音频输出设备（扬声器/耳机）", 3);
            if (string.IsNullOrEmpty(spec) || spec.Equals("default", StringComparison.OrdinalIgnoreCase))
            {
                foreach (EndpointInfo e in all) if (e.IsDefault) return e;
                return all[0];
            }
            if (spec.Equals("nondefault", StringComparison.OrdinalIgnoreCase))
            {
                foreach (EndpointInfo e in all) if (!e.IsDefault) return e;
                throw new SpikeException("没有非默认音频输出端点可用于安全测试音", 3);
            }
            foreach (EndpointInfo e in all) if (Matches(e, spec)) return e;
            throw new SpikeException("未找到匹配的音频输出端点：" + spec, 3);
        }

        public static IMMDevice GetDeviceById(string id)
        {
            IMMDeviceEnumerator en = (IMMDeviceEnumerator)new MMDeviceEnumeratorCom();
            try
            {
                IMMDevice dev;
                int hr = en.GetDevice(id, out dev);
                if (hr < 0 || dev == null)
                    throw new SpikeException("打开音频端点失败 hr=" + Hr.Hex(hr) + "（" + Hr.Describe(hr) + "）", 3, hr);
                return dev;
            }
            finally
            {
                if (Marshal.IsComObject(en)) Marshal.ReleaseComObject(en);
            }
        }

        /// <summary>Activates an IAudioClient on an explicit render endpoint (used for the tone player).</summary>
        public static IAudioClient ActivateRenderClient(string endpointId)
        {
            IMMDevice dev = GetDeviceById(endpointId);
            try
            {
                Guid iid = new Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2");
                object obj;
                int hr = dev.Activate(ref iid, AudioNative.CLSCTX_ALL, IntPtr.Zero, out obj);
                if (hr < 0 || obj == null)
                    throw new SpikeException("激活音频输出端点失败 hr=" + Hr.Hex(hr) + "（" + Hr.Describe(hr) + "）", 3, hr);
                return (IAudioClient)obj;
            }
            finally
            {
                if (Marshal.IsComObject(dev)) Marshal.ReleaseComObject(dev);
            }
        }
    }
}
