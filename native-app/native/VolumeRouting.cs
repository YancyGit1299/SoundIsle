using System;
using System.Collections.Generic;

// Pure playback-volume rules shared by SoundIsle.cs and exercised by
// qa/VolumeRoutingTests.cs without creating any window or opening an audio
// device. The native client keeps two independent gains per remote member:
//
//   mic   - microphone/voice playback (the legacy peerVolume map, 0..200%,
//           default 100%). The rc.14 member-volume dialog keeps this behaviour
//           but now sends kind:"mic" explicitly.
//   sound - shared system-sound playback (soundVolume + soundMuted, 0..200%,
//           default 100% / unmuted). Mute is an overlay: the chosen volume is
//           remembered, so unmuting restores the previous level and never
//           changes the member's voice gain.
//
// The JSON wire format (C# -> SoundCore) is:
//   {"t":"volume","id":"peer","kind":"mic"|"sound","volume":0..200}
//   {"t":"mute","id":"peer","kind":"mic"|"sound","muted":true|false}
// Legacy {t:"volume",id,volume} without kind stays the microphone/voice gain
// on the Go side and when handling old-core events here.
static class VolumeRouting {
    public const int MinVolume = 0;
    public const int MaxVolume = 200;
    public const int DefaultVolume = 100;
    public const string KindMic = "mic";
    public const string KindSound = "sound";

    public static int Clamp(int value) {
        if (value < MinVolume) return MinVolume;
        if (value > MaxVolume) return MaxVolume;
        return value;
    }

    // Only an explicit "sound" selects shared-sound playback; anything else,
    // including the legacy message without a kind, is microphone/voice gain.
    public static string KindOf(string kind) {
        return string.Equals(kind, KindSound, StringComparison.OrdinalIgnoreCase) ? KindSound : KindMic;
    }

    // --- per-peer dictionaries ------------------------------------------------
    public static int VolumeOf(Dictionary<string, int> volumes, string id) {
        int v;
        if (id != null && volumes != null && volumes.TryGetValue(id, out v)) return Clamp(v);
        return DefaultVolume;
    }

    public static int SetVolume(Dictionary<string, int> volumes, string id, int value) {
        int v = Clamp(value);
        if (id != null && volumes != null) volumes[id] = v;
        return v;
    }

    public static bool MutedOf(Dictionary<string, bool> mutes, string id) {
        bool muted;
        return id != null && mutes != null && mutes.TryGetValue(id, out muted) && muted;
    }

    public static void SetMuted(Dictionary<string, bool> mutes, string id, bool muted) {
        if (id == null || mutes == null) return;
        if (muted) mutes[id] = true;
        else mutes.Remove(id);
    }

    // The gain the core actually applies: mute overrides the remembered volume
    // to 0 (silence, picture kept); unmuting restores that remembered volume.
    public static int EffectiveSound(Dictionary<string, int> soundVolumes, Dictionary<string, bool> soundMutes, string id) {
        if (MutedOf(soundMutes, id)) return 0;
        return VolumeOf(soundVolumes, id);
    }

    // Save one shared-sound dialog result: remember the chosen volume and mute
    // flag independently (muting here never touches voice state).
    public static void SetSound(Dictionary<string, int> soundVolumes, Dictionary<string, bool> soundMutes, string id, int volume, bool muted) {
        SetVolume(soundVolumes, id, volume);
        SetMuted(soundMutes, id, muted);
    }

    // A member left the room: forget only that member's voice/sound state.
    public static void ForgetPeer(Dictionary<string, int> voiceVolumes, Dictionary<string, int> soundVolumes, Dictionary<string, bool> soundMutes, string id) {
        if (id == null) return;
        if (voiceVolumes != null) voiceVolumes.Remove(id);
        if (soundVolumes != null) soundVolumes.Remove(id);
        if (soundMutes != null) soundMutes.Remove(id);
    }

    // Going offline (or a fresh join): every per-peer gain/mute returns to its
    // default (100%, unmuted). Cores clear their own maps on offline too.
    public static void ClearAll(Dictionary<string, int> voiceVolumes, Dictionary<string, int> soundVolumes, Dictionary<string, bool> soundMutes) {
        if (voiceVolumes != null) voiceVolumes.Clear();
        if (soundVolumes != null) soundVolumes.Clear();
        if (soundMutes != null) soundMutes.Clear();
    }

    // --- pure formatting / enablement ----------------------------------------
    // Roster suffix for shared sound. The voice part of the row is unchanged
    // from rc.14; this badge is empty for a standard (100%, unmuted) member who
    // is not casting, and otherwise shows the remembered level or "静音".
    public static string SoundBadge(bool cast, int soundVolume, bool soundMuted) {
        int v = Clamp(soundVolume);
        if (!cast && !soundMuted && v == DefaultVolume) return "";
        if (soundMuted) return "    · 共享声音 静音";
        return "    · 共享声音 " + v + "%";
    }

    // Full roster label for a remote member. The voice prefix is byte-for-byte
    // the rc.14 format: name + "   · " + voice% + optional states.
    public static string RosterLabel(string name, int voiceVolume, bool cast, bool micOn, bool deaf, int soundVolume, bool soundMuted) {
        return (name ?? "") + "   · " + Clamp(voiceVolume) + "%" + (cast ? "    共享中" : "") +
            SoundBadge(cast, soundVolume, soundMuted) + (micOn ? "    开麦" : "    静音") + (deaf ? "    闭耳" : "");
    }

    // Label inside the shared-sound dialog. It shows the remembered volume even
    // while muted, which is what unmuting will restore.
    public static string SoundDialogLabel(int volume, bool muted) {
        int v = Clamp(volume);
        string s = "共享声音音量   " + v + "%";
        if (muted) return s + "   （已静音，保留画面）";
        if (v == 0) return s + "   （0% 无声）";
        return s;
    }

    // The roster only exposes a peer's screen flag; a casting peer is the one
    // that can carry a shared-sound track, so that is when the shared-sound
    // button is enabled. Remembered sound state still shows in the roster badge.
    public static bool CanAdjustSound(bool online, bool hasSelection, bool isSelf, bool cast) {
        return online && hasSelection && !isSelf && cast;
    }

    // --- JSON messages (serialized by SoundIsle.cs with JavaScriptSerializer) --
    public static Dictionary<string, object> VolumeMessage(string id, string kind, int volume) {
        var m = new Dictionary<string, object>();
        m["t"] = "volume";
        m["id"] = id ?? "";
        m["kind"] = KindOf(kind);
        m["volume"] = Clamp(volume);
        return m;
    }

    public static Dictionary<string, object> MuteMessage(string id, string kind, bool muted) {
        var m = new Dictionary<string, object>();
        m["t"] = "mute";
        m["id"] = id ?? "";
        m["kind"] = KindOf(kind);
        m["muted"] = muted;
        return m;
    }

    // Voice dialog save: same state/behaviour as rc.14 (0..200%, default 100%)
    // and now an explicit kind:"mic" so it can never be read as sound.
    public static Dictionary<string, object> SaveVoice(Dictionary<string, int> voiceVolumes, string id, int volume) {
        int v = SetVolume(voiceVolumes, id, volume);
        return VolumeMessage(id, KindMic, v);
    }

    // Shared-sound dialog save: always emit the volume message (so the core can
    // remember the level even while muted) followed by the mute overlay state.
    public static List<Dictionary<string, object>> SaveSound(Dictionary<string, int> soundVolumes, Dictionary<string, bool> soundMutes, string id, int volume, bool muted) {
        SetSound(soundVolumes, soundMutes, id, volume, muted);
        var messages = new List<Dictionary<string, object>>();
        messages.Add(VolumeMessage(id, KindSound, volume));
        messages.Add(MuteMessage(id, KindSound, muted));
        return messages;
    }

    // Apply a volume/mute confirmation emitted by the core. Legacy core events
    // ({t:"volume",id,value} without kind) update voice only; sound events carry
    // kind:"sound". This only updates local dictionaries; it never posts back,
    // so confirmations cannot loop.
    public static bool ApplyEvent(Dictionary<string, int> voiceVolumes, Dictionary<string, int> soundVolumes, Dictionary<string, bool> soundMutes, string id, string rawKind, bool hasVolume, int volume, bool hasMuted, bool muted) {
        if (id == null || id.Length == 0) return false;
        if (KindOf(rawKind) == KindSound) {
            if (hasVolume) SetVolume(soundVolumes, id, volume);
            if (hasMuted) SetMuted(soundMutes, id, muted);
            return hasVolume || hasMuted;
        }
        if (hasVolume) SetVolume(voiceVolumes, id, volume);
        return hasVolume;
    }
}
