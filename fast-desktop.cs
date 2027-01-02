// DSH Skydive persistent fast path for the hot app-switch/open operations.
// One small .NET Framework helper stays alive for the lifetime of its parent
// DSH child and speaks newline-delimited JSON over stdin/stdout.  It is an
// accelerator only: the Node adapter falls back to agent-desktop whenever a
// request is unsupported, uncertain, or unconfirmed.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;

internal static class FastDesktop {
    private delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);
    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);
    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int maxCount);
    [DllImport("user32.dll")]
    private static extern int GetWindowTextLength(IntPtr hwnd);
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr hwnd);
    [DllImport("user32.dll")]
    private static extern bool BringWindowToTop(IntPtr hwnd);
    [DllImport("user32.dll")]
    private static extern bool ShowWindow(IntPtr hwnd, int command);
    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")]
    private static extern bool IsWindowEnabled(IntPtr hwnd);
    [DllImport("user32.dll")]
    private static extern IntPtr GetWindow(IntPtr hwnd, uint cmd);
    [DllImport("user32.dll", EntryPoint="GetWindowLongW")]
    private static extern uint WindowStyle(IntPtr hwnd, int index);
    [DllImport("user32.dll")]
    private static extern bool ShowWindowAsync(IntPtr hwnd, int cmd);
    [StructLayout(LayoutKind.Sequential)]
    private struct Rect { public int left, top, right, bottom; }
    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
    [DllImport("dwmapi.dll")]
    private static extern int DwmGetWindowAttribute(IntPtr hwnd, uint attr, out int value, int size);
    [DllImport("kernel32.dll")]
    private static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")]
    private static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool attach);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint access, bool inheritHandle, uint pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder name, ref uint size);
    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll")]
    private static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);

    [DllImport("kernel32.dll")]
    private static extern bool GetProcessTimes(IntPtr handle, out long created, out long exited, out long kernel, out long user);
    [DllImport("kernel32.dll")]
    private static extern bool ProcessIdToSessionId(uint pid, out uint session);
    [DllImport("kernel32.dll", SetLastError=true)]
    private static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    private struct ProcessEntry {
        public uint size, usage, pid;
        public UIntPtr heap;
        public uint module, threads, parent;
        public int priority;
        public uint flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst=260)]
        public string name;
    }
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode)]
    private static extern bool Process32FirstW(IntPtr snapshot, ref ProcessEntry row);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode)]
    private static extern bool Process32NextW(IntPtr snapshot, ref ProcessEntry row);
    [DllImport("user32.dll", SetLastError=true)]
    private static extern uint SendInput(uint count, INPUT[] inputs, int size);

    [StructLayout(LayoutKind.Sequential)]
    private struct MOUSEINPUT {
        public int dx, dy;
        public uint mouseData, dwFlags, time;
        public IntPtr dwExtraInfo;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct KEYBDINPUT {
        public ushort wVk, wScan;
        public uint dwFlags, time;
        public IntPtr dwExtraInfo;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct HARDWAREINPUT {
        public uint uMsg;
        public ushort wParamL, wParamH;
    }
    [StructLayout(LayoutKind.Explicit)]
    private struct InputUnion {
        [FieldOffset(0)] public MOUSEINPUT mi;
        [FieldOffset(0)] public KEYBDINPUT ki;
        [FieldOffset(0)] public HARDWAREINPUT hi;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct INPUT {
        public uint type;
        public InputUnion U;
    }

    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    private static readonly uint Session = (uint)Process.GetCurrentProcess().SessionId;
    private sealed class NameEntry { public string Name; public IntPtr Process; }
    // Keep a query-only handle on each observed window process. Besides avoiding
    // repeated OpenProcess calls, the live handle prevents that PID being reused;
    // an exited process is detected with WaitForSingleObject and re-read.
    private static readonly Dictionary<uint, NameEntry> NameCache = new Dictionary<uint, NameEntry>();
    private const int MaxLine = 64 * 1024;
    private const uint InputKeyboard = 1, KeyUp = 2, KeyUnicode = 4;
    private const ushort VkA = 0x41, VkControl = 0x11, VkReturn = 0x0D, VkEscape = 0x1B, VkLeftWindows = 0x5B;

    private static INPUT KeyInput(ushort vk, ushort scan, uint flags) {
        var input = new INPUT();
        input.type = InputKeyboard;
        input.U.ki.wVk = vk;
        input.U.ki.wScan = scan;
        input.U.ki.dwFlags = flags;
        return input;
    }
    private static void AddTap(List<INPUT> inputs, ushort vk) {
        inputs.Add(KeyInput(vk, 0, 0));
        inputs.Add(KeyInput(vk, 0, KeyUp));
    }
    private static bool SendKeys(List<INPUT> inputs) {
        if (inputs.Count == 0) return true;
        var array = inputs.ToArray();
        return SendInput((uint)array.Length, array, Marshal.SizeOf(typeof(INPUT))) == array.Length;
    }
    private static void Wait(int milliseconds) { System.Threading.Thread.Sleep(milliseconds); }
    private static string ForegroundProcess() {
        IntPtr window = GetForegroundWindow();
        if (window == IntPtr.Zero) return "";
        uint pid;
        if (GetWindowThreadProcessId(window, out pid) == 0 || pid == 0) return "";
        try { using (var process = Process.GetProcessById((int)pid)) return process.ProcessName; }
        catch { return ""; }
    }
    private static bool IsStartSurface(string name) {
        switch ((name ?? "").ToLowerInvariant()) {
            case "searchhost":
            case "searchapp":
            case "startmenuexperiencehost":
            case "shellexperiencehost":
            case "searchexperiencehost":
                return true;
            default:
                return false;
        }
    }

    // A local Start/Search fallback for indexed Store apps and non-desktop shortcuts.
    // It sends only keyboard input to the Windows shell, never a command line. Once
    // Enter is sent the outcome is marked uncertain on timeout, so callers must not
    // launch a second copy.
    private static Dictionary<string, object> StartSearch(Dictionary<string, object> request) {
        string query = Convert.ToString(request.ContainsKey("query") ? request["query"] : "").Trim();
        if (query.Length == 0 || query.Length > 80 || query.IndexOfAny(new[] { '\r', '\n', '\t', '\0' }) >= 0)
            return Fail("BAD_QUERY", "expected an indexed application name");
        string foreground = ForegroundProcess();
        // Never toggle Start closed under the user and type into an unrelated app.
        for (int attempt = 0; attempt < 3 && IsStartSurface(foreground); attempt++) {
            var dismiss = new List<INPUT>();
            AddTap(dismiss, VkEscape);
            if (!SendKeys(dismiss)) return Fail("INPUT_UNAVAILABLE", "could not dismiss Windows Start");
            Wait(120);
            foreground = ForegroundProcess();
        }
        if (IsStartSurface(foreground)) return Fail("START_BUSY", "Windows Start could not be prepared");
        var open = new List<INPUT>();
        AddTap(open, VkLeftWindows);
        if (!SendKeys(open)) return Fail("INPUT_UNAVAILABLE", "Windows keyboard input unavailable");
        bool shown = false;
        for (int attempt = 0; attempt < 28; attempt++) {
            Wait(25);
            if (IsStartSurface(ForegroundProcess())) { shown = true; break; }
        }
        if (!shown) return Fail("START_UI_UNAVAILABLE", "Windows Start search did not open");

        // Select any retained query, then type the local application name as Unicode.
        var typing = new List<INPUT>();
        typing.Add(KeyInput(VkControl, 0, 0));
        AddTap(typing, VkA);
        typing.Add(KeyInput(VkControl, 0, KeyUp));
        foreach (char character in query) {
            typing.Add(KeyInput(0, character, KeyUnicode));
            typing.Add(KeyInput(0, character, KeyUnicode | KeyUp));
        }
        if (!SendKeys(typing)) {
            if (IsStartSurface(ForegroundProcess())) {
                var clear = new List<INPUT>(); AddTap(clear, VkEscape); SendKeys(clear);
            }
            return Fail("INPUT_UNAVAILABLE", "could not type into Windows search");
        }
        Wait(850);
        if (!IsStartSurface(ForegroundProcess())) return Fail("START_UI_CLOSED", "Windows search lost focus before dispatch");
        var enter = new List<INPUT>();
        AddTap(enter, VkReturn);
        bool sent = SendKeys(enter);
        if (!sent) {
            var result = Fail("START_SEARCH_UNCONFIRMED", "could not confirm Windows search dispatch");
            result["uncertain"] = true;
            return result;
        }
        string next = foreground;
        for (int attempt = 0; attempt < 100; attempt++) {
            Wait(25);
            next = ForegroundProcess();
            if (!String.IsNullOrEmpty(next) && !IsStartSurface(next)) {
                var data = new Dictionary<string, object>();
                data["mode"] = "start-search";
                data["foreground"] = next;
                data["queryLength"] = query.Length;
                var ok = new Dictionary<string, object>();
                ok["ok"] = true;
                ok["data"] = data;
                return ok;
            }
        }
        var timeout = Fail("START_SEARCH_UNCONFIRMED", "Windows search accepted Enter but did not confirm a foreground app");
        timeout["uncertain"] = true;
        return timeout;
    }

    // Enumerating the full process table costs 15-28 ms on Windows 11. The app
    // channel only needs processes that can actually be switched to (a visible,
    // titled top-level window), so enumerate that much smaller set instead.
    private static string[] RunningNames() {
        var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        bool enumerated = EnumWindows(delegate(IntPtr hwnd, IntPtr unused) {
            if (!IsWindowVisible(hwnd) || GetWindowTextLength(hwnd) == 0) return true;
            uint pid;
            GetWindowThreadProcessId(hwnd, out pid);
            if (pid == 0) return true;
            string name = ProcessNameForPid(pid);
            if (!String.IsNullOrEmpty(name)) names.Add(name);
            return true;
        }, IntPtr.Zero);
        if (!enumerated && names.Count == 0) return null;
        var output = new List<string>(names);
        output.Sort(StringComparer.OrdinalIgnoreCase);
        return output.ToArray();
    }

    private static string BaseName(string value) {
        string s = (value ?? "").Trim().Trim('"');
        int slash = Math.Max(s.LastIndexOf('\\'), s.LastIndexOf('/'));
        return slash >= 0 ? s.Substring(slash + 1) : s;
    }

    private static string ProcessNameForPid(uint pid) {
        NameEntry known;
        if (NameCache.TryGetValue(pid, out known)) {
            if (WaitForSingleObject(known.Process, 0) == 0x102) return known.Name; // WAIT_TIMEOUT
            CloseHandle(known.Process);
            NameCache.Remove(pid);
        }
        if (NameCache.Count > 512) {
            foreach (var item in NameCache.Values) CloseHandle(item.Process);
            NameCache.Clear();
        }
        IntPtr process = OpenProcess(0x101000, false, pid); // QUERY_LIMITED_INFORMATION | SYNCHRONIZE
        if (process == IntPtr.Zero) {
            return null;
        }
        var name = new StringBuilder(1024);
        uint size = (uint)name.Capacity;
        if (!QueryFullProcessImageName(process, 0, name, ref size)) {
            CloseHandle(process);
            return null;
        }
        string resolved = BaseName(name.ToString());
        if (String.IsNullOrEmpty(resolved)) {
            CloseHandle(process);
            return null;
        }
        NameCache[pid] = new NameEntry { Name = resolved, Process = process };
        return resolved;
    }

    private static Dictionary<string, object> Fail(string code, string message) {
        var result = new Dictionary<string, object>();
        result["ok"] = false;
        var error = new Dictionary<string, object>();
        error["code"] = code;
        error["message"] = message;
        result["error"] = error;
        return result;
    }

    private static Dictionary<string, object> Focus(string app) {
        string wanted = BaseName(app);
        if (String.IsNullOrEmpty(wanted)) return Fail("APP_NOT_FOUND", "missing app");
        if (wanted.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) wanted = wanted.Substring(0, wanted.Length - 4);
        if (wanted.Length == 0 || wanted.IndexOfAny(new[] { '\\', '/', ':', '"', '\r', '\n' }) >= 0)
            return Fail("APP_NOT_FOUND", "invalid process name");
        IntPtr foreground = GetForegroundWindow();
        var windows = new List<Tuple<IntPtr, uint>>();
        EnumWindows(delegate(IntPtr hwnd, IntPtr unused) {
            if (!IsWindowVisible(hwnd) || GetWindowTextLength(hwnd) == 0) return true;
            uint pid;
            GetWindowThreadProcessId(hwnd, out pid);
            if (pid != 0) windows.Add(Tuple.Create(hwnd, pid));
            return true;
        }, IntPtr.Zero);
        // Process names are immutable for a live PID. Query only processes that
        // actually own a visible window here; a full process-table query costs
        // 10-20 ms on Windows 11 and is unnecessary for an already-known app.
        var names = new Dictionary<uint, string>();
        IntPtr chosen = IntPtr.Zero;
        foreach (var window in windows) {
            uint pid = window.Item2;
            string name;
            if (!names.TryGetValue(pid, out name)) {
                name = ProcessNameForPid(pid);
                names[pid] = name;
            }
            if (String.Equals(BaseName(name ?? ""), wanted + ".exe", StringComparison.OrdinalIgnoreCase)) {
                if (window.Item1 == foreground) { chosen = foreground; break; }
                if (chosen == IntPtr.Zero) chosen = window.Item1;
            }
        }
        if (chosen == IntPtr.Zero) return Fail("APP_NOT_FOUND", "no visible titled window for process");
        return FocusWindow(wanted, chosen);
    }

    private static Dictionary<string, object> FocusWindow(string wanted, IntPtr chosen) {
        // A switch can be rejected while the previous foreground app is still
        // settling. Retry briefly; the caller still requires OS-confirmed focus.
        for (int attempt = 0; attempt < 3; attempt++) {
            IntPtr currentForeground = GetForegroundWindow();
            if (currentForeground == chosen && !IsIconic(chosen)) return Success(wanted, chosen, attempt == 0 ? "already_foreground" : "foreground_verified");
            try {
                // Restoring a minimized window is safe. Calling ShowWindow on an
                // already-visible window is unnecessary and can disturb owned windows.
                if (IsIconic(chosen)) ShowWindow(chosen, 9); // SW_RESTORE
                uint foregroundPid;
                uint foregroundThread = GetWindowThreadProcessId(currentForeground, out foregroundPid);
                uint ignoredPid;
                uint targetThread = GetWindowThreadProcessId(chosen, out ignoredPid);
                uint currentThread = GetCurrentThreadId();
                bool attachedForeground = foregroundThread != 0 && foregroundThread != currentThread && AttachThreadInput(currentThread, foregroundThread, true);
                bool attachedTarget = targetThread != 0 && targetThread != currentThread && targetThread != foregroundThread && AttachThreadInput(currentThread, targetThread, true);
                try {
                    BringWindowToTop(chosen);
                    SetForegroundWindow(chosen);
                } finally {
                    if (attachedTarget) AttachThreadInput(currentThread, targetThread, false);
                    if (attachedForeground) AttachThreadInput(currentThread, foregroundThread, false);
                }
            } catch { return Fail("FOCUS_FAILED", "foreground switch threw"); }
            if (GetForegroundWindow() == chosen && !IsIconic(chosen)) return Success(wanted, chosen, "foreground_verified");
            if (attempt < 2) System.Threading.Thread.Sleep(1);
        }
        return Fail("FOCUS_UNCONFIRMED", "foreground did not change to target");
    }

    private static Dictionary<string, object> Success(string app, IntPtr window, string mode) {
        var data = new Dictionary<string, object>();
        data["app"] = app.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ? app : app + ".exe";
        data["window"] = window.ToInt64();
        data["mode"] = mode;
        var result = new Dictionary<string, object>();
        result["ok"] = true;
        result["data"] = data;
        return result;
    }

    // Read only the identity of a particular live process. No command lines,
    // window text or full process inventory cross the helper boundary.
    private static long Birth(IntPtr handle) {
        long created, exited, kernel, user;
        return GetProcessTimes(handle, out created, out exited, out kernel, out user) ? created : 0;
    }

    private static string Image(uint pid, out long created) {
        created = 0;
        if (pid == 0) return null;
        IntPtr handle = OpenProcess(0x101000, false, pid);
        if (handle == IntPtr.Zero) return null;
        try {
            if (WaitForSingleObject(handle, 0) != 0x102) return null;
            created = Birth(handle);
            var path = new StringBuilder(2048);
            uint size = (uint)path.Capacity;
            return QueryFullProcessImageName(handle, 0, path, ref size) ? path.ToString() : null;
        } finally { CloseHandle(handle); }
    }

    private static bool Same(string a, string b) {
        return String.Equals(a, b, StringComparison.OrdinalIgnoreCase);
    }
    // Probe only a process whose identity was checked by the caller. Never
    // promote utility/message windows or unhide a random owned dialog.
    private static bool FindWindowFor(uint pid, string app, bool activate, bool restoreHidden, out bool foreground) {
        IntPtr front = GetForegroundWindow();
        IntPtr chosen = IntPtr.Zero, hidden = IntPtr.Zero;
        int best = 0, hiddenCount = 0;
        EnumWindows(delegate(IntPtr window, IntPtr unused) {
            uint owner;
            if (GetWindowThreadProcessId(window, out owner) == 0 || owner != pid) return true;
            bool visible = IsWindowVisible(window);
            if (!visible && !restoreHidden) return true;
            uint ex = WindowStyle(window,-20);
            if ((ex & 0x08000080u) != 0 || !IsWindowEnabled(window)) return true; // NOACTIVATE / TOOLWINDOW
            int cloaked;
            if (DwmGetWindowAttribute(window,14,out cloaked,4)==0 && cloaked!=0) return true;
            bool titled = GetWindowTextLength(window)>0;
            bool owned = GetWindow(window,4)!=IntPtr.Zero;
            Rect r;
            if (!GetWindowRect(window,out r)) return true;
            if (!visible) {
                // A tray app can hide its normal main window. Require a unique
                // titled, unowned app window with a normal frame or taskbar flag.
                if (!owned && titled && ((WindowStyle(window,-16)&0x00c00000u)==0x00c00000u || (ex&0x40000u)!=0)
                    && (IsIconic(window) || (r.right-r.left>=120 && r.bottom-r.top>=60))) {
                    hidden=window; hiddenCount++;
                }
                return true;
            }
            if (!IsIconic(window) && (r.right<=r.left || r.bottom<=r.top)) return true;
            int score=window==front?10:1+(titled?2:0)+(owned?0:1)+(IsIconic(window)?0:1);
            if (score>best) { chosen=window; best=score; }
            return score!=10;
        }, IntPtr.Zero);
        foreground=false;
        if (chosen==IntPtr.Zero && activate && hiddenCount==1) chosen=hidden;
        if (chosen==IntPtr.Zero) return false;
        uint actual;
        if (GetWindowThreadProcessId(chosen,out actual)==0 || actual!=pid) return false;
        if (!IsWindowVisible(chosen)) {
            if (activate && restoreHidden) ShowWindowAsync(chosen,IsIconic(chosen)?9:5);
            return false; // verify actual visibility on the next poll
        }
        if (activate && (GetForegroundWindow()!=chosen || IsIconic(chosen))) FocusWindow(app,chosen);
        IntPtr active=GetForegroundWindow();
        foreground=GetWindowThreadProcessId(active,out actual)!=0 && actual==pid && IsWindowVisible(active) && !IsIconic(active);
        return foreground || IsWindowVisible(chosen);
    }
    private static Dictionary<string, object> Evidence(string state, string source, uint pid, string name, bool foreground) {
        return new Dictionary<string, object> {
            {"ok",true}, {"data",new {state,source,pid,app=name,foreground}}
        };
    }

    private static Dictionary<string, object> Probe(Dictionary<string, object> request) {
        string target = Convert.ToString(request["app"]);
        uint root = Convert.ToUInt32(request["pid"]);
        long stamp;
        Int64.TryParse(Convert.ToString(request["instance"]), out stamp);
        if (String.IsNullOrEmpty(target) || !Path.IsPathRooted(target) || !target.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
            return Fail("BAD_TARGET", "expected indexed executable");
        target = Path.GetFullPath(target);
        string name = BaseName(target);
        long created;
        string image = Image(root, out created);
        uint session;
        bool direct = Same(image, target) && (stamp == 0 || created == stamp)
            && ProcessIdToSessionId(root, out session) && session == Session;
        bool foreground;
        bool activate = true.Equals(request["activate"]);
        bool restoreHidden = activate && true.Equals(request["restoreHidden"]);
        if (direct && FindWindowFor(root, name, activate, restoreHidden, out foreground))
            return Evidence("window", "pid", root, name, foreground);
        var best = direct ? Evidence("running","pid",root,name,false) : Evidence("unknown","none",0,null,false);
        if (!true.Equals(request["full"])) return best;

        // Only an unresolved launch pays for a process snapshot. The normal
        // list/focus calls above continue to enumerate windows only.
        IntPtr snap = CreateToolhelp32Snapshot(2, 0);
        if (snap == new IntPtr(-1)) return best;
        var rows = new List<ProcessEntry>();
        try {
            var row = new ProcessEntry { size = (uint)Marshal.SizeOf(typeof(ProcessEntry)) };
            if (Process32FirstW(snap, ref row)) {
                do { rows.Add(row); } while (Process32NextW(snap, ref row));
            }
        } finally { CloseHandle(snap); }
        string folder = Path.GetDirectoryName(target).TrimEnd('\\') + "\\";
        // Follow recent descendants only when we know the exact root instance.
        // A recycled PID or an inaccessible live root cannot establish lineage.
        var family = new Dictionary<uint,long>();
        if (root != 0 && stamp > 0 && (direct || (image == null && !rows.Exists(x=>x.pid==root))))
            family[root] = stamp;
        for (int depth=0; depth<4; depth++) {
            bool added=false;
            foreach (var row in rows) {
                if (row.pid==0 || row.pid==root || family.ContainsKey(row.pid)) continue;
                long parentTime;
                bool child=family.TryGetValue(row.parent, out parentTime);
                if (!child && (depth>0 || !Same(row.name,name))) continue;
                uint otherSession;
                if (!ProcessIdToSessionId(row.pid,out otherSession) || otherSession!=Session) continue;
                string path=Image(row.pid,out created);
                if (path==null) continue;
                bool exact=Same(path,target);
                if (!exact && (!child || created<parentTime || !path.StartsWith(folder,StringComparison.OrdinalIgnoreCase))) continue;
                if (child && created>=parentTime) { family[row.pid]=created; added=true; }
                if (!exact && System.Text.RegularExpressions.Regex.IsMatch(row.name,@"crash|reporter|unins|updat|helper|installer|diagnostic|telemetry|setup|webview",System.Text.RegularExpressions.RegexOptions.IgnoreCase)) continue;
                string source=exact?"path":"child";
                if (FindWindowFor(row.pid,row.name,activate,exact && restoreHidden,out foreground))
                    return Evidence("window",source,row.pid,row.name,foreground);
                // A background helper alone is not proof of a launcher handoff.
                if (exact && !direct) best=Evidence("running",source,row.pid,row.name,false);
            }
            if (!added) break;
        }
        return best;
    }

    private static Dictionary<string, object> Launch(string app, string workingDirectory) {
        try {
            if (String.IsNullOrEmpty(app) || !Path.IsPathRooted(app) || !app.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) || !File.Exists(app))
                return Fail("APP_NOT_FOUND", "launch target is not an existing absolute exe");
            var info = new ProcessStartInfo();
            info.FileName = app;
            info.UseShellExecute = false;
            info.WorkingDirectory = !String.IsNullOrEmpty(workingDirectory) && Directory.Exists(workingDirectory) ? workingDirectory : Path.GetDirectoryName(app);
            var process = Process.Start(info);
            if (process == null) return Fail("LAUNCH_FAILED", "process did not start");
            var data = new Dictionary<string, object>();
            data["app"] = BaseName(app);
            using (process) {
                data["pid"] = process.Id;
                // Optional identity metadata must never turn a dispatched start into a retry.
                try { data["instance"] = Birth(process.Handle).ToString(); } catch { }
            }
            var result = new Dictionary<string, object>();
            result["ok"] = true;
            result["data"] = data;
            return result;
        } catch (Exception error) { return Fail("LAUNCH_FAILED", error.Message); }
    }

    // Whitespace/newline-free Unicode text into the foreground process, guarded by an exact
    // foreground image-name match. Zero clipboard use; caller already verified the launch.
    private static Dictionary<string, object> TypeText(Dictionary<string, object> request) {
        string text = Convert.ToString(request.ContainsKey("text") ? request["text"] : "");
        string expect = Convert.ToString(request.ContainsKey("expect") ? request["expect"] : "").Trim();
        if (string.IsNullOrEmpty(text) || text.Length > 400 || text.IndexOfAny(new[] { '\r', '\n', '\t', '\0' }) >= 0)
            return Fail("BAD_TEXT", "expected single-line text up to 400 chars");
        string want = Path.GetFileNameWithoutExtension(expect).ToLowerInvariant();
        if (string.IsNullOrEmpty(want)) return Fail("EXPECT_REQUIRED", "foreground process guard required");
        string foreground = ForegroundProcess().ToLowerInvariant();
        if (foreground != want) return Fail("FOREGROUND_MISMATCH", "foreground=" + foreground + " expected=" + want);
        var typing = new List<INPUT>();
        foreach (char ch in text) {
            typing.Add(KeyInput(0, ch, KeyUnicode));
            typing.Add(KeyInput(0, ch, KeyUnicode | KeyUp));
        }
        if (!SendKeys(typing)) return Fail("INPUT_UNAVAILABLE", "Windows keyboard input unavailable");
        var data = new Dictionary<string, object>();
        data["chars"] = text.Length;
        data["app"] = foreground;
        var result = new Dictionary<string, object>();
        result["ok"] = true;
        result["data"] = data;
        return result;
    }

    public static int Main() {
        Console.InputEncoding = new UTF8Encoding(false);
        Console.OutputEncoding = new UTF8Encoding(false);
        try {
            string line;
            while ((line = Console.In.ReadLine()) != null) {
                if (line.Length > MaxLine) continue;
                object id = null;
                Dictionary<string, object> response;
                try {
                    var request = Json.Deserialize<Dictionary<string, object>>(line);
                    if (request == null) continue;
                    object rawId;
                    request.TryGetValue("id", out rawId);
                    id = rawId;
                    string command = Convert.ToString(request.ContainsKey("cmd") ? request["cmd"] : "");
                    if (command == "ping") {
                        response = new Dictionary<string, object>();
                        response["ok"] = true;
                        response["data"] = new Dictionary<string, object> { { "pong", true }, { "pid", Process.GetCurrentProcess().Id } };
                    } else if (command == "running") {
                        string[] names = RunningNames();
                        if (names == null) response = Fail("SNAPSHOT_FAILED", "process table unavailable");
                        else {
                            response = new Dictionary<string, object>();
                            response["ok"] = true;
                            response["data"] = new Dictionary<string, object> { { "apps", names } };
                        }
                    } else if (command == "probe") {
                        response = Probe(request);
                    } else if (command == "focus") {
                        response = Focus(Convert.ToString(request.ContainsKey("app") ? request["app"] : ""));
                    } else if (command == "launch") {
                        response = Launch(Convert.ToString(request.ContainsKey("app") ? request["app"] : ""),
                            Convert.ToString(request.ContainsKey("cwd") ? request["cwd"] : ""));
                    } else if (command == "startSearch") {
                        response = StartSearch(request);
                    } else if (command == "typeText") {
                        response = TypeText(request);
                    } else {
                        response = Fail("UNSUPPORTED", "unknown command");
                    }
                } catch (Exception error) { response = Fail("BAD_REQUEST", error.Message); }
                response["id"] = id;
                Console.Out.WriteLine(Json.Serialize(response));
                Console.Out.Flush();
            }
        } catch { return 1; }
        return 0;
    }
}
