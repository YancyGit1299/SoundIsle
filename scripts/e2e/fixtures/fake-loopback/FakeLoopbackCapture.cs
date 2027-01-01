// Test-only fake LoopbackCapture helper for SoundIsle native automation.
//
// This is NOT the product LoopbackCapture helper and it never touches a real
// audio device, WASAPI, or any user audio. It exists so zero-human tests can
// exercise SoundCore's real "shared system sound" pipeline (helper process ->
// 48 kHz mono s16le 20 ms PCM stdin/stdout pipe -> Opus 96 kbps -> SFU) without
// capturing the host's speakers or any private application audio.
//
// Contract implemented (mirrors what SoundCore.exe calls):
//   FakeLoopbackCapture.exe --check-support
//       Prints a support marker to stdout and exits 0.
//   FakeLoopbackCapture.exe --exclude <pid> --stdout --stdin-stop --quiet
//       Emits raw 48 kHz mono little-endian signed 16-bit PCM to stdout:
//       750 Hz sine, amplitude ~2000, 960 samples (1920 bytes) per 20 ms frame,
//       paced in real time. It ignores --exclude/--quiet/unknown arguments,
//       never writes text to stdout in capture mode, and exits 0 as soon as
//       stdin closes (--stdin-stop) or stdout is closed.
//
// Build with .NET Framework 4.x csc (C# 5 compatible):
//   csc.exe /nologo /target:exe /optimize+ /r:System.dll /out:LoopbackCapture.exe FakeLoopbackCapture.cs
using System;
using System.Diagnostics;
using System.IO;
using System.Threading;

internal static class FakeLoopbackCapture
{
    private const double SampleRate = 48000.0;
    private const double FrequencyHz = 750.0;
    private const double Amplitude = 2000.0;
    private const int FrameSamples = 960;          // 20 ms at 48 kHz
    private const int FrameBytes = FrameSamples * 2; // s16le mono
    private const double FrameMs = 1000.0 * FrameSamples / SampleRate; // 20 ms

    private static int Main(string[] args)
    {
        bool checkSupport = false;
        bool stdinStop = false;
        bool debug = false;
        for (int i = 0; i < args.Length; i++)
        {
            string a = args[i] ?? string.Empty;
            switch (a)
            {
                case "--check-support":
                    checkSupport = true;
                    break;
                case "--stdin-stop":
                    stdinStop = true;
                    break;
                case "--exclude":
                    // Consume the excluded PID value; the fake helper excludes
                    // nothing because it never captures any real audio.
                    i++;
                    break;
                case "--quiet":
                case "--stdout":
                    break;
                case "--fake-debug":
                    debug = true;
                    break;
                default:
                    // Unknown flags are ignored so SoundCore/QA can evolve its
                    // invocation without breaking the fixture.
                    break;
            }
        }

        if (checkSupport)
        {
            // Marker is test-only; SoundCore only checks the exit status.
            Console.Out.WriteLine("supported build=26300 min=20348 fake-loopback=1");
            Console.Out.Flush();
            return 0;
        }

        try
        {
            return Capture(stdinStop, debug);
        }
        catch (IOException)
        {
            // SoundCore cancelled/closed the pipe: clean exit is expected.
            return 0;
        }
        catch (ObjectDisposedException)
        {
            return 0;
        }
        catch (Exception ex)
        {
            if (debug)
            {
                try { Console.Error.WriteLine("[fake-loopback] " + ex.Message); } catch { }
            }
            return 1;
        }
    }

    private static int Capture(bool stdinStop, bool debug)
    {
        ManualResetEvent stop = new ManualResetEvent(false);
        if (stdinStop)
        {
            // SoundCore keeps the helper's stdin pipe open and closes it on
            // context cancel (stop/share-off/leave). EOF therefore means stop.
            Thread watcher = new Thread(delegate()
            {
                try
                {
                    Stream stdin = Console.OpenStandardInput();
                    byte[] scratch = new byte[256];
                    while (true)
                    {
                        int n = stdin.Read(scratch, 0, scratch.Length);
                        if (n <= 0) break;
                    }
                }
                catch (Exception)
                {
                    // Pipe closed or invalid handle: treat as shutdown.
                }
                finally
                {
                    try { stop.Set(); } catch (ObjectDisposedException) { }
                }
            });
            watcher.IsBackground = true;
            watcher.Name = "fake-loopback-stdin-watch";
            watcher.Start();
        }

        Stream stdout = Console.OpenStandardOutput();
        byte[] frame = new byte[FrameBytes];
        double phase = 0.0;
        double step = 2.0 * Math.PI * FrequencyHz / SampleRate;
        Stopwatch clock = Stopwatch.StartNew();
        long frames = 0;

        if (debug)
        {
            try { Console.Error.WriteLine("[fake-loopback] capture start: 48000 Hz mono s16le 750 Hz amp 2000, 960 samples/20ms"); } catch { }
        }

        while (!stop.WaitOne(0))
        {
            for (int i = 0; i < FrameSamples; i++)
            {
                int v = (int)Math.Round(Amplitude * Math.Sin(phase));
                if (v > 32767) v = 32767;
                else if (v < -32768) v = -32768;
                frame[2 * i] = (byte)(v & 0xFF);
                frame[2 * i + 1] = (byte)((v >> 8) & 0xFF);
                phase += step;
                if (phase >= 2.0 * Math.PI) phase -= 2.0 * Math.PI;
            }
            try
            {
                stdout.Write(frame, 0, frame.Length);
                stdout.Flush();
            }
            catch (IOException)
            {
                return 0; // consumer closed stdout: clean stop
            }
            catch (ObjectDisposedException)
            {
                return 0;
            }
            frames++;

            // Real-time pacing against an absolute schedule so the average rate
            // is 50 frames/s (960 samples/20 ms) without drifting.
            double dueMs = frames * FrameMs;
            double elapsedMs = clock.Elapsed.TotalMilliseconds;
            double waitMs = dueMs - elapsedMs;
            if (waitMs > 0.0)
            {
                if (stop.WaitOne((int)Math.Floor(waitMs)))
                {
                    break;
                }
            }
            else if (waitMs < -1000.0)
            {
                // Severe host stall: resynchronise instead of bursting many
                // catch-up frames into the pipe.
                clock.Reset();
                clock.Start();
                frames = 0;
            }
        }

        if (debug)
        {
            try { Console.Error.WriteLine("[fake-loopback] capture stop after " + frames + " frames"); } catch { }
        }
        return 0;
    }
}
