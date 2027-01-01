using System;
using System.Collections.Generic;
using System.Web.Script.Serialization;

// Offline tests for the pure C# playback-volume/shared-sound rules used by
// SoundIsle.cs. Compile together with native/VolumeRouting.cs (no WinForms, no
// window, no audio device). Run via qa/test_volume_routing.py.
static class VolumeRoutingTests {
    static int checks = 0;
    static int failures = 0;

    static void Check(bool ok, string name) {
        checks++;
        if (!ok) {
            failures++;
            Console.WriteLine("FAIL " + name);
        }
    }

    // The same serializer SoundIsle.cs uses in Post(); round-trips a message the
    // way SoundCore's encoding/json would see it on stdin.
    static Dictionary<string, object> RoundTrip(JavaScriptSerializer jss, object message) {
        return jss.Deserialize<Dictionary<string, object>>(jss.Serialize(message));
    }

    static int IntOf(Dictionary<string, object> m, string key) {
        return Convert.ToInt32(m[key]);
    }

    static int Main() {
        JavaScriptSerializer jss = new JavaScriptSerializer();

        // --- defaults: per-peer, per-kind, unmuted, no global state ------------
        Dictionary<string, int> voice = new Dictionary<string, int>();
        Dictionary<string, int> sound = new Dictionary<string, int>();
        Dictionary<string, bool> mutes = new Dictionary<string, bool>();
        Check(VolumeRouting.VolumeOf(voice, "p") == 100, "voice default is 100%");
        Check(VolumeRouting.VolumeOf(sound, "p") == 100, "sound default is 100%");
        Check(!VolumeRouting.MutedOf(mutes, "p"), "sound default is unmuted");
        Check(VolumeRouting.VolumeOf(voice, null) == 100, "voice default for null id");
        Check(VolumeRouting.VolumeOf(null, "p") == 100, "voice default for null map");
        Check(VolumeRouting.VolumeOf(sound, "unknown") == 100, "unknown peer sound default is 100%");
        Check(!VolumeRouting.MutedOf(null, "p"), "null mute map reads unmuted");
        Check(VolumeRouting.EffectiveSound(sound, mutes, "p") == 100, "effective sound default is 100%");

        // --- clamp 0..200 ------------------------------------------------------
        Check(VolumeRouting.Clamp(-5) == 0 && VolumeRouting.Clamp(0) == 0, "clamp lower bound");
        Check(VolumeRouting.Clamp(100) == 100 && VolumeRouting.Clamp(200) == 200, "clamp inside range");
        Check(VolumeRouting.Clamp(201) == 200 && VolumeRouting.Clamp(9999) == 200, "clamp upper bound");
        Check(VolumeRouting.SetVolume(voice, "p", 250) == 200 && VolumeRouting.VolumeOf(voice, "p") == 200, "SetVolume clamps high values to 200");
        Check(VolumeRouting.SetVolume(voice, "p", -30) == 0 && VolumeRouting.VolumeOf(voice, "p") == 0, "SetVolume clamps low values to 0");
        Check(VolumeRouting.SetVolume(null, "p", 50) == 50, "SetVolume clamps even when no map is supplied");

        // --- kind normalization / legacy default ------------------------------
        Check(VolumeRouting.KindOf("sound") == "sound", "kind sound");
        Check(VolumeRouting.KindOf("SOUND") == "sound", "kind sound is case-insensitive");
        Check(VolumeRouting.KindOf("mic") == "mic", "kind mic");
        Check(VolumeRouting.KindOf("") == "mic", "missing kind defaults to mic (legacy)");
        Check(VolumeRouting.KindOf(null) == "mic", "null kind defaults to mic");
        Check(VolumeRouting.KindOf("bogus") == "mic", "unknown kind stays on the voice path");
        Check(VolumeRouting.KindOf("sounds") == "mic", "kind match is exact apart from case");

        // --- independent voice / shared-sound state ----------------------------
        voice.Clear(); sound.Clear(); mutes.Clear();
        VolumeRouting.SaveVoice(voice, "p", 150);
        Check(VolumeRouting.VolumeOf(voice, "p") == 150, "SaveVoice stores voice 150%");
        Check(VolumeRouting.VolumeOf(sound, "p") == 100, "voice save leaves sound at default");
        Check(VolumeRouting.EffectiveSound(sound, mutes, "p") == 100, "voice save leaves effective sound at 100%");
        VolumeRouting.SaveSound(sound, mutes, "p", 60, false);
        Check(VolumeRouting.VolumeOf(sound, "p") == 60, "SaveSound stores sound 60%");
        Check(VolumeRouting.VolumeOf(voice, "p") == 150, "sound save leaves voice at 150%");
        Check(VolumeRouting.EffectiveSound(sound, mutes, "p") == 60, "effective sound after save is 60%");
        VolumeRouting.SaveVoice(voice, "p", 200);
        Check(VolumeRouting.VolumeOf(voice, "p") == 200 && VolumeRouting.VolumeOf(sound, "p") == 60, "later voice change does not touch sound");
        VolumeRouting.SaveVoice(voice, "p", 150);

        // --- mute / unmute remembers the previous volume -----------------------
        VolumeRouting.SetMuted(mutes, "p", true);
        Check(VolumeRouting.MutedOf(mutes, "p"), "sound mute flag set");
        Check(VolumeRouting.EffectiveSound(sound, mutes, "p") == 0, "muted sound effective gain is 0");
        Check(VolumeRouting.VolumeOf(sound, "p") == 60, "muting keeps remembered sound volume 60%");
        Check(VolumeRouting.VolumeOf(voice, "p") == 150, "muting sound does not touch voice");
        VolumeRouting.SetMuted(mutes, "p", false);
        Check(!VolumeRouting.MutedOf(mutes, "p"), "sound mute flag cleared");
        Check(VolumeRouting.EffectiveSound(sound, mutes, "p") == 60, "unmuting restores remembered 60%");

        VolumeRouting.SetSound(sound, mutes, "p", 80, true);
        Check(VolumeRouting.MutedOf(mutes, "p") && VolumeRouting.VolumeOf(sound, "p") == 80, "SetSound stores muted 80%");
        Check(VolumeRouting.EffectiveSound(sound, mutes, "p") == 0, "SetSound muted effective 0");
        Check(VolumeRouting.VolumeOf(voice, "p") == 150, "SetSound muted leaves voice at 150%");
        // A volume change while still muted is remembered for the unmute.
        VolumeRouting.SetVolume(sound, "p", 40);
        Check(VolumeRouting.MutedOf(mutes, "p"), "volume change while muted keeps mute flag");
        Check(VolumeRouting.EffectiveSound(sound, mutes, "p") == 0, "volume change while muted stays silent");
        VolumeRouting.SetMuted(mutes, "p", false);
        Check(VolumeRouting.EffectiveSound(sound, mutes, "p") == 40, "unmute restores the updated remembered 40%");

        // Muting an untouched peer remembers the 100% default; unmute restores it.
        VolumeRouting.SetMuted(mutes, "fresh", true);
        Check(VolumeRouting.EffectiveSound(sound, mutes, "fresh") == 0 && VolumeRouting.VolumeOf(sound, "fresh") == 100, "muting untouched peer keeps 100% remembered");
        VolumeRouting.SetMuted(mutes, "fresh", false);
        Check(VolumeRouting.EffectiveSound(sound, mutes, "fresh") == 100, "unmuting untouched peer restores 100%");

        // 0% without mute is silent but NOT muted: separate concepts.
        VolumeRouting.SetSound(sound, mutes, "zero", 0, false);
        Check(!VolumeRouting.MutedOf(mutes, "zero"), "0% without mute stays unmuted");
        Check(VolumeRouting.EffectiveSound(sound, mutes, "zero") == 0, "0% without mute is silent");
        VolumeRouting.SetMuted(mutes, "zero", true);
        VolumeRouting.SetMuted(mutes, "zero", false);
        Check(VolumeRouting.EffectiveSound(sound, mutes, "zero") == 0, "unmuting a 0% peer stays silent at 0%");

        // --- offline/leave reset ----------------------------------------------
        VolumeRouting.SaveVoice(voice, "p", 150);
        VolumeRouting.SaveSound(sound, mutes, "p", 60, true);
        VolumeRouting.SaveVoice(voice, "keep", 120);
        VolumeRouting.SaveSound(sound, mutes, "keep", 70, true);
        VolumeRouting.ForgetPeer(voice, sound, mutes, "p");
        Check(!voice.ContainsKey("p") && !sound.ContainsKey("p") && !mutes.ContainsKey("p"), "ForgetPeer removes voice/sound/mute entries for the departed member");
        Check(VolumeRouting.VolumeOf(voice, "p") == 100 && VolumeRouting.EffectiveSound(sound, mutes, "p") == 100, "departed member returns to 100% / unmuted defaults");
        Check(VolumeRouting.VolumeOf(voice, "keep") == 120 && VolumeRouting.VolumeOf(sound, "keep") == 70 && VolumeRouting.MutedOf(mutes, "keep"), "ForgetPeer leaves other members and their mute state alone");
        VolumeRouting.ForgetPeer(voice, sound, mutes, null);
        Check(VolumeRouting.VolumeOf(voice, "keep") == 120, "ForgetPeer(null id) is harmless");
        VolumeRouting.ClearAll(voice, sound, mutes);
        Check(voice.Count == 0 && sound.Count == 0 && mutes.Count == 0, "ClearAll (offline/join) empties all per-peer maps");
        Check(VolumeRouting.VolumeOf(voice, "keep") == 100 && VolumeRouting.EffectiveSound(sound, mutes, "keep") == 100, "offline reset restores defaults");
        VolumeRouting.ClearAll(null, null, null);
        Check(true, "ClearAll(null maps) is safe");

        // --- roster label text: voice part unchanged, sound badge additive -----
        Check(VolumeRouting.SoundBadge(false, 100, false) == "", "no badge for default non-casting peer");
        Check(VolumeRouting.SoundBadge(true, 100, false) == "    · 共享声音 100%", "casting peer shows default sound 100%");
        Check(VolumeRouting.SoundBadge(false, 60, false) == "    · 共享声音 60%", "non-default sound shows even when not casting");
        Check(VolumeRouting.SoundBadge(true, 60, true) == "    · 共享声音 静音", "muted sound shows 静音 badge");

        Check(VolumeRouting.RosterLabel("小红", 100, false, true, false, 100, false) == "小红   · 100%    开麦", "rc.14 voice label unchanged for default non-casting peer");
        Check(VolumeRouting.RosterLabel("小红", 150, true, false, false, 100, false) == "小红   · 150%    共享中    · 共享声音 100%    静音", "casting row keeps rc.14 voice fields and adds default sound badge");
        Check(VolumeRouting.RosterLabel("小红", 100, false, false, true, 100, false) == "小红   · 100%    静音    闭耳", "rc.14 mic/deaf labels unchanged");
        Check(VolumeRouting.RosterLabel("小红", 100, true, true, false, 100, false) == "小红   · 100%    共享中    · 共享声音 100%    开麦", "casting row adds shared-sound 100%");
        Check(VolumeRouting.RosterLabel("小红", 100, true, true, false, 60, false) == "小红   · 100%    共享中    · 共享声音 60%    开麦", "casting row shows custom sound 60%");
        Check(VolumeRouting.RosterLabel("小红", 100, true, true, false, 60, true) == "小红   · 100%    共享中    · 共享声音 静音    开麦", "casting row shows muted sound");
        Check(VolumeRouting.RosterLabel("小红", 100, false, false, true, 60, true) == "小红   · 100%    · 共享声音 静音    静音    闭耳", "non-casting row shows remembered mute badge and keeps old labels");
        Check(VolumeRouting.RosterLabel(null, 100, false, true, false, 100, false) == "   · 100%    开麦", "null name is handled");
        Check(VolumeRouting.RosterLabel("小红", 999, false, true, false, 100, false) == "小红   · 200%    开麦", "roster clamps an out-of-range voice value");

        // --- dialog label / button enablement ----------------------------------
        Check(VolumeRouting.SoundDialogLabel(100, false) == "共享声音音量   100%", "dialog label default");
        Check(VolumeRouting.SoundDialogLabel(0, false) == "共享声音音量   0%   （0% 无声）", "dialog label 0% unmuted");
        Check(VolumeRouting.SoundDialogLabel(80, true) == "共享声音音量   80%   （已静音，保留画面）", "dialog label muted keeps remembered volume");
        Check(VolumeRouting.SoundDialogLabel(999, false) == "共享声音音量   200%", "dialog label clamps high values");
        Check(VolumeRouting.SoundDialogLabel(-3, false) == "共享声音音量   0%   （0% 无声）", "dialog label clamps low values");

        Check(VolumeRouting.CanAdjustSound(true, true, false, true), "shared-sound button enabled for a selected casting peer");
        Check(!VolumeRouting.CanAdjustSound(false, true, false, true), "shared-sound button disabled offline");
        Check(!VolumeRouting.CanAdjustSound(true, false, false, true), "shared-sound button disabled without selection");
        Check(!VolumeRouting.CanAdjustSound(true, true, true, true), "shared-sound button disabled for self");
        Check(!VolumeRouting.CanAdjustSound(true, true, false, false), "shared-sound button disabled for a non-casting peer");

        // --- JSON message shape / kind -----------------------------------------
        Dictionary<string, object> vm = VolumeRouting.VolumeMessage("peer1", "mic", 150);
        Check((string)vm["t"] == "volume" && (string)vm["id"] == "peer1" && (string)vm["kind"] == "mic" && IntOf(vm, "volume") == 150, "voice message fields are t/id/kind/volume");
        Check(jss.Serialize(vm) == "{\"t\":\"volume\",\"id\":\"peer1\",\"kind\":\"mic\",\"volume\":150}", "voice JSON is {t,id,kind:mic,volume}");
        Dictionary<string, object> svm = VolumeRouting.VolumeMessage("peer1", "sound", 80);
        Check(jss.Serialize(svm) == "{\"t\":\"volume\",\"id\":\"peer1\",\"kind\":\"sound\",\"volume\":80}", "sound JSON is {t,id,kind:sound,volume}");
        Check(jss.Serialize(VolumeRouting.VolumeMessage("peer1", "", 50)) == "{\"t\":\"volume\",\"id\":\"peer1\",\"kind\":\"mic\",\"volume\":50}", "volume message without kind emits kind:mic");
        Check(IntOf(VolumeRouting.VolumeMessage("peer1", "sound", 999), "volume") == 200, "volume message clamps high value to 200");
        Check(IntOf(VolumeRouting.VolumeMessage("peer1", "sound", -5), "volume") == 0, "volume message clamps low value to 0");
        Dictionary<string, object> mm = VolumeRouting.MuteMessage("peer1", "sound", true);
        Check((string)mm["t"] == "mute" && (string)mm["id"] == "peer1" && (string)mm["kind"] == "sound" && (bool)mm["muted"], "mute message fields are t/id/kind/muted");
        Check(jss.Serialize(mm) == "{\"t\":\"mute\",\"id\":\"peer1\",\"kind\":\"sound\",\"muted\":true}", "sound mute JSON is {t,id,kind:sound,muted:true}");
        Check(jss.Serialize(VolumeRouting.MuteMessage("peer1", "SOUND", false)) == "{\"t\":\"mute\",\"id\":\"peer1\",\"kind\":\"sound\",\"muted\":false}", "sound unmute JSON is {t,id,kind:sound,muted:false}");
        Check(jss.Serialize(VolumeRouting.MuteMessage("peer1", "", true)) == "{\"t\":\"mute\",\"id\":\"peer1\",\"kind\":\"mic\",\"muted\":true}", "mute message without kind emits kind:mic");

        // Round-trip through the real serializer used by Post().
        Dictionary<string, object> vj = RoundTrip(jss, VolumeRouting.VolumeMessage("peer2", "sound", 85));
        Check((string)vj["t"] == "volume" && (string)vj["id"] == "peer2" && (string)vj["kind"] == "sound" && IntOf(vj, "volume") == 85, "volume message round-trips as a JSON object");
        Dictionary<string, object> mj = RoundTrip(jss, VolumeRouting.MuteMessage("peer2", "sound", true));
        Check((string)mj["t"] == "mute" && (string)mj["id"] == "peer2" && (string)mj["kind"] == "sound" && (bool)mj["muted"], "mute message round-trips as a JSON object");

        // SaveSound emits volume then mute, both kind:sound, and remembers state.
        voice.Clear(); sound.Clear(); mutes.Clear();
        List<Dictionary<string, object>> saved = VolumeRouting.SaveSound(sound, mutes, "peer2", 85, true);
        Check(saved.Count == 2, "SaveSound emits exactly volume + mute");
        Check(jss.Serialize(saved[0]) == "{\"t\":\"volume\",\"id\":\"peer2\",\"kind\":\"sound\",\"volume\":85}", "SaveSound first message is sound volume");
        Check(jss.Serialize(saved[1]) == "{\"t\":\"mute\",\"id\":\"peer2\",\"kind\":\"sound\",\"muted\":true}", "SaveSound second message is sound mute");
        Check(VolumeRouting.VolumeOf(sound, "peer2") == 85 && VolumeRouting.MutedOf(mutes, "peer2"), "SaveSound remembers 85% + muted");
        Check(VolumeRouting.EffectiveSound(sound, mutes, "peer2") == 0, "SaveSound result is effectively muted");
        Check(VolumeRouting.VolumeOf(voice, "peer2") == 100, "SaveSound leaves voice default");

        // SaveVoice emits an explicit kind:mic message and only updates voice.
        Dictionary<string, object> voiceMsg = VolumeRouting.SaveVoice(voice, "peer2", 120);
        Check(jss.Serialize(voiceMsg) == "{\"t\":\"volume\",\"id\":\"peer2\",\"kind\":\"mic\",\"volume\":120}", "SaveVoice emits kind:mic volume JSON");
        Check(VolumeRouting.VolumeOf(voice, "peer2") == 120, "SaveVoice stores voice 120%");
        Check(VolumeRouting.VolumeOf(sound, "peer2") == 85 && VolumeRouting.MutedOf(mutes, "peer2"), "SaveVoice does not change sound state");
        Check(IntOf(VolumeRouting.SaveVoice(voice, "peer2", 999), "volume") == 200 && VolumeRouting.VolumeOf(voice, "peer2") == 200, "SaveVoice clamps to 200");

        // --- incoming control events (confirmations) update the right map ------
        Dictionary<string, int> evVoice = new Dictionary<string, int>();
        Dictionary<string, int> evSound = new Dictionary<string, int>();
        Dictionary<string, bool> evMutes = new Dictionary<string, bool>();
        Check(VolumeRouting.ApplyEvent(evVoice, evSound, evMutes, "p", "sound", true, 55, false, false), "ApplyEvent reports a handled sound volume event");
        Check(VolumeRouting.VolumeOf(evSound, "p") == 55 && VolumeRouting.VolumeOf(evVoice, "p") == 100, "sound volume event updates only sound");
        Check(VolumeRouting.ApplyEvent(evVoice, evSound, evMutes, "p", "mic", true, 130, false, false), "ApplyEvent handles a mic volume event");
        Check(VolumeRouting.VolumeOf(evVoice, "p") == 130 && VolumeRouting.VolumeOf(evSound, "p") == 55, "mic volume event updates only voice");
        Check(VolumeRouting.ApplyEvent(evVoice, evSound, evMutes, "p", "", true, 70, false, false), "ApplyEvent handles a legacy event without kind");
        Check(VolumeRouting.VolumeOf(evVoice, "p") == 70 && VolumeRouting.VolumeOf(evSound, "p") == 55, "legacy event updates only voice");
        Check(VolumeRouting.ApplyEvent(evVoice, evSound, evMutes, "p", "sound", false, 0, true, true), "ApplyEvent handles a sound mute event");
        Check(VolumeRouting.MutedOf(evMutes, "p") && VolumeRouting.VolumeOf(evSound, "p") == 55, "mute event keeps remembered sound volume");
        Check(VolumeRouting.EffectiveSound(evSound, evMutes, "p") == 0, "mute event makes sound effective 0");
        Check(VolumeRouting.ApplyEvent(evVoice, evSound, evMutes, "p", "sound", true, 55, true, false), "ApplyEvent handles sound volume + unmute confirmation");
        Check(!VolumeRouting.MutedOf(evMutes, "p") && VolumeRouting.EffectiveSound(evSound, evMutes, "p") == 55, "unmute confirmation restores remembered sound volume");
        Check(VolumeRouting.VolumeOf(evVoice, "p") == 70, "sound confirmations never touch voice");
        Check(!VolumeRouting.ApplyEvent(evVoice, evSound, evMutes, "", "sound", true, 10, false, false), "ApplyEvent ignores an empty id");
        Check(VolumeRouting.VolumeOf(evSound, "unknown") == 100, "ignored event leaves state at defaults");
        // An old-core event only carries "value": the caller passes it as volume
        // and hasMuted=false, which must update voice only.
        Check(VolumeRouting.ApplyEvent(evVoice, evSound, evMutes, "p", "", true, 90, false, false), "ApplyEvent handles legacy value-only event");
        Check(VolumeRouting.VolumeOf(evVoice, "p") == 90 && VolumeRouting.VolumeOf(evSound, "p") == 55, "legacy value-only event leaves sound untouched");

        // --- full rc.15 dialog flow simulation ---------------------------------
        voice.Clear(); sound.Clear(); mutes.Clear();
        VolumeRouting.SaveVoice(voice, "peer3", 130);                 // voice dialog
        List<Dictionary<string, object>> first = VolumeRouting.SaveSound(sound, mutes, "peer3", 75, true);  // mute shared sound
        Check(first.Count == 2 && VolumeRouting.EffectiveSound(sound, mutes, "peer3") == 0, "flow: sound muted keeps picture, voice 130%");
        Check(VolumeRouting.VolumeOf(voice, "peer3") == 130, "flow: muting shared sound leaves voice 130%");
        List<Dictionary<string, object>> second = VolumeRouting.SaveSound(sound, mutes, "peer3", 75, false); // unmute shared sound
        Check(second.Count == 2 && VolumeRouting.EffectiveSound(sound, mutes, "peer3") == 75, "flow: unmute restores 75%");
        Check(VolumeRouting.VolumeOf(voice, "peer3") == 130, "flow: unmute leaves voice 130%");
        // Core echo of the sound volume/mute events must be idempotent for the UI.
        Check(VolumeRouting.ApplyEvent(voice, sound, mutes, "peer3", "sound", true, 75, true, false), "flow: echo of volume/mute event handled");
        Check(VolumeRouting.VolumeOf(sound, "peer3") == 75 && !VolumeRouting.MutedOf(mutes, "peer3") && VolumeRouting.VolumeOf(voice, "peer3") == 130, "flow: echoed events are idempotent");
        VolumeRouting.ForgetPeer(voice, sound, mutes, "peer3");
        Check(VolumeRouting.VolumeOf(voice, "peer3") == 100 && VolumeRouting.EffectiveSound(sound, mutes, "peer3") == 100, "flow: peer leaving resets both kinds");

        Console.WriteLine("{\"checks\":" + checks + ",\"failures\":" + failures + "}");
        return failures == 0 ? 0 : 1;
    }
}
