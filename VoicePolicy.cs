using System;

internal static class VoicePolicy {
    internal static readonly string[] Denials = {
        "拒绝","不允许","不同意","不授权","不确认","取消","不用","不要","不行","驳回"
    };
    internal const string Grant = "确认授权";

    // Null means no decision. Never infer consent from a substring or an ordinary reply.
    internal static bool? Decide(string text, float confidence, bool secure, bool active, bool fresh) {
        if (!secure || !fresh || !(confidence >= 0.55f)) return null;
        if (Array.IndexOf(Denials, text) >= 0) return false;
        if (active && confidence >= 0.90f && text == Grant) return true;
        return null;
    }

    internal static bool CanSend(string draft, string recognized, float score, bool active, bool idle) {
        return active && idle && score >= 0.80f && !String.IsNullOrWhiteSpace(recognized)
            && draft == recognized && recognized != Grant && Array.IndexOf(Denials, recognized) < 0;
    }

    internal static bool ShouldListen(bool optedIn, bool visible, bool dictating, bool welcome) {
        return optedIn && visible && !dictating && !welcome;
    }
}
