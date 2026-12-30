using System;

// Pure device-selection rules shared by SoundIsle.cs and exercised by
// qa/DeviceRoutingTests.cs without creating any window. Keys come from the
// optional inputKeys/outputKeys fields of the core's devices event:
//   ""             system default (always list index 0)
//   "ep:<id>"      stable Core Audio endpoint id
//   "idx:<n>"      fallback when the endpoint cannot be resolved; index-based
//                  and therefore never matched across a device-list refresh.
static class DeviceRouting {
    public static bool IsStableKey(string key) {
        return key != null && key.StartsWith("ep:", StringComparison.Ordinal);
    }

    public static int KeyIndex(object[] keys, string key) {
        if (!IsStableKey(key) || keys == null) return -1;
        for (int i = 0; i < keys.Length; i++) {
            if (Convert.ToString(keys[i]) == key) return i;
        }
        return -1;
    }

    // Resolve the selection index after a devices event rebuilt the list.
    // oldKeys/oldIndex are the previous selection. newKeys is null for an old
    // core which did not send keys; that legacy path preserves the old index if
    // it still exists. With keys, only a stable ep: key is followed across a
    // list change; a missing/idx:/default selection resolves to the default (0).
    public static int ResolveSelection(object[] oldKeys, int oldIndex, object[] newKeys, int newCount) {
        if (newCount <= 0) return -1;
        if (newKeys == null) {
            if (oldIndex >= 0 && oldIndex < newCount) return oldIndex;
            return 0;
        }
        string oldKey = null;
        if (oldIndex >= 0 && oldKeys != null && oldIndex < oldKeys.Length) {
            oldKey = Convert.ToString(oldKeys[oldIndex]);
        }
        if (IsStableKey(oldKey)) {
            int moved = KeyIndex(newKeys, oldKey);
            if (moved >= 0) return moved;
        }
        return 0;
    }

    // Remember the last explicit user selection. Default (index 0) and idx:
    // fallback keys clear the pending intent.
    public static string IntentKey(object[] keys, int selectedIndex) {
        if (keys == null || selectedIndex < 0 || selectedIndex >= keys.Length) return "";
        string key = Convert.ToString(keys[selectedIndex]);
        return IsStableKey(key) ? key : "";
    }

    // Index of the remembered explicit device in the current list, or -1.
    public static int RetryTarget(object[] currentKeys, string pendingKey) {
        return KeyIndex(currentKeys, pendingKey);
    }
}
