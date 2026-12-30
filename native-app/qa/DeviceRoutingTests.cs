using System;

// Offline tests for the pure C# device-selection rules used by SoundIsle.cs.
// Compile together with native/DeviceRouting.cs (no WinForms, no window, no
// audio device). Run via qa/test_device_routing.py.
static class DeviceRoutingTests {
    static int checks = 0;
    static int failures = 0;

    static void Check(bool ok, string name) {
        checks++;
        if (!ok) {
            failures++;
            Console.WriteLine("FAIL " + name);
        }
    }

    static object[] Keys(params string[] items) {
        object[] result = new object[items.Length];
        for (int i = 0; i < items.Length; i++) result[i] = items[i];
        return result;
    }

    static int Main() {
        // --- stable endpoint key follows a moved device -----------------------
        object[] oldKeys = Keys("", "ep:a", "ep:b");
        object[] newKeys = Keys("", "ep:b", "ep:a", "ep:c");
        Check(DeviceRouting.ResolveSelection(oldKeys, 2, newKeys, 4) == 1,
            "stable ep:b moves from old index 2 to new index 1");
        Check(DeviceRouting.ResolveSelection(oldKeys, 1, newKeys, 4) == 2,
            "stable ep:a moves from old index 1 to new index 2");
        Check(DeviceRouting.ResolveSelection(oldKeys, 1, newKeys, 4) != 1,
            "moved selection must not keep the stale index");

        // --- vanished / unstable / default selections fall back to default ----
        Check(DeviceRouting.ResolveSelection(oldKeys, 2, Keys("", "ep:a"), 2) == 0,
            "vanished explicit device selects system default");
        Check(DeviceRouting.ResolveSelection(Keys("", "idx:1"), 1, Keys("", "idx:1"), 2) == 0,
            "idx: fallback key is never matched across a refresh, even if identical");
        Check(DeviceRouting.ResolveSelection(Keys("", "ep:a"), 0, Keys("", "ep:b"), 2) == 0,
            "system default stays default");
        Check(DeviceRouting.ResolveSelection(Keys("", "ep:a"), -1, Keys("", "ep:b"), 2) == 0,
            "initial empty selection resolves to default");
        Check(DeviceRouting.ResolveSelection(null, 1, Keys("", "ep:a"), 2) == 0,
            "missing old keys default to system default");
        Check(DeviceRouting.ResolveSelection(oldKeys, 1, newKeys, 0) == -1,
            "empty new list is reported as no selection");

        // --- old core without keys: legacy index preservation -----------------
        Check(DeviceRouting.ResolveSelection(null, 2, null, 4) == 2,
            "old core without keys keeps the old index when still in range");
        Check(DeviceRouting.ResolveSelection(null, 5, null, 4) == 0,
            "old core without keys falls back to 0 when the old index is out of range");
        Check(DeviceRouting.ResolveSelection(null, -1, null, 4) == 0,
            "old core without keys starts at 0");

        // --- KeyIndex ---------------------------------------------------------
        Check(DeviceRouting.KeyIndex(newKeys, "ep:a") == 2, "KeyIndex finds stable ep:a at new index 2");
        Check(DeviceRouting.KeyIndex(newKeys, "ep:missing") == -1, "KeyIndex reports missing stable key");
        Check(DeviceRouting.KeyIndex(newKeys, "idx:1") == -1, "KeyIndex refuses idx: keys");
        Check(DeviceRouting.KeyIndex(newKeys, "") == -1, "KeyIndex refuses the default empty key");
        Check(DeviceRouting.KeyIndex(newKeys, null) == -1, "KeyIndex refuses null");
        Check(DeviceRouting.KeyIndex(null, "ep:a") == -1, "KeyIndex is null-safe");

        // --- stable-key predicate ---------------------------------------------
        Check(DeviceRouting.IsStableKey("ep:abc"), "ep:abc is stable");
        Check(!DeviceRouting.IsStableKey("idx:1"), "idx:1 is not stable");
        Check(!DeviceRouting.IsStableKey(""), "empty key is not stable");
        Check(!DeviceRouting.IsStableKey(null), "null key is not stable");
        Check(!DeviceRouting.IsStableKey("EP:ABC"), "uppercase prefix is not accepted");

        // --- pending intent remember / restore --------------------------------
        object[] intents = Keys("", "ep:a", "idx:1");
        Check(DeviceRouting.IntentKey(intents, 1) == "ep:a", "remember explicit ep:a");
        Check(DeviceRouting.IntentKey(intents, 0) == "", "choosing default clears pending intent");
        Check(DeviceRouting.IntentKey(intents, 2) == "", "idx: choice cannot be remembered as stable intent");
        Check(DeviceRouting.IntentKey(intents, -1) == "", "no selection yields no intent");
        Check(DeviceRouting.IntentKey(intents, 9) == "", "out-of-range selection yields no intent");
        Check(DeviceRouting.IntentKey(null, 1) == "", "missing keys yield no intent");

        object[] current = Keys("", "ep:b", "ep:a");
        Check(DeviceRouting.RetryTarget(current, "ep:a") == 2, "retry target finds restored ep:a");
        Check(DeviceRouting.RetryTarget(current, "ep:z") == -1, "retry target missing");
        Check(DeviceRouting.RetryTarget(current, "") == -1, "empty pending intent has no target");
        Check(DeviceRouting.RetryTarget(current, "idx:1") == -1, "idx: pending key is never a retry target");
        Check(DeviceRouting.RetryTarget(current, null) == -1, "null pending intent has no target");
        Check(DeviceRouting.RetryTarget(null, "ep:a") == -1, "retry target is null-safe");

        // --- full list-reset -> replug -> retry scenario ----------------------
        object[] beforeUnplug = Keys("", "ep:a", "ep:b");
        string pending = DeviceRouting.IntentKey(beforeUnplug, 2); // user picked ep:b
        object[] whileUnplugged = Keys("", "ep:a");
        int afterUnplug = DeviceRouting.ResolveSelection(beforeUnplug, 2, whileUnplugged, 2);
        Check(afterUnplug == 0, "unplug resets the selection to default");
        Check(pending == "ep:b", "pending intent survives the list reset");
        object[] afterReplug = Keys("", "ep:b", "ep:a");
        int target = DeviceRouting.RetryTarget(afterReplug, pending);
        Check(target == 1, "retry button finds the replugged ep:b at its new index");
        Check(DeviceRouting.ResolveSelection(afterReplug, 0, afterReplug, 3) == 0,
            "without the retry button the UI stays on the default");

        Console.WriteLine("{\"checks\":" + checks + ",\"failures\":" + failures + "}");
        return failures == 0 ? 0 : 1;
    }
}
