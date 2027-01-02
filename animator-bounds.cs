// Long-lived helper: prints the extended-frame window rectangle in physical
// screen pixels for each JSON line {"id":N,"hwnd":H}. Matches
// TargetWindow.TryBounds in DSH's CUA animator so the virtual pointer lands on
// the same pixels the animator outlines. One process for the whole SDK worker:
// .NET Framework startup is expensive and must not sit in every click path.
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;

internal static class AnimatorBounds {
	[StructLayout(LayoutKind.Sequential)]
	private struct Rect { public int Left, Top, Right, Bottom; }

	[DllImport("dwmapi.dll")]
	private static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out Rect rect, int size);

	[DllImport("user32.dll")]
	private static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);

	private static readonly JavaScriptSerializer Json = new JavaScriptSerializer();

	private static int Main() {
		try {
			Console.InputEncoding = new UTF8Encoding(false);
			Console.OutputEncoding = new UTF8Encoding(false);
		} catch { }
		string line;
		while ((line = Console.In.ReadLine()) != null) {
			object id = null;
			Dictionary<string, object> response = new Dictionary<string, object>();
			try {
				var request = Json.Deserialize<Dictionary<string, object>>(line);
				if (request == null) continue;
				object rawId;
				request.TryGetValue("id", out rawId);
				id = rawId;
				object rawHwnd;
				if (!request.TryGetValue("hwnd", out rawHwnd)) throw new Exception("hwnd required");
				long handle = Convert.ToInt64(rawHwnd);
				if (handle <= 0) throw new Exception("hwnd required");
				IntPtr hwnd = new IntPtr(handle);
				Rect rect;
				if (DwmGetWindowAttribute(hwnd, 9, out rect, Marshal.SizeOf(typeof(Rect))) != 0)
					if (!GetWindowRect(hwnd, out rect)) throw new Exception("window bounds unavailable");
				if (rect.Right <= rect.Left || rect.Bottom <= rect.Top) throw new Exception("window has no visible bounds");
				response["ok"] = true;
				response["data"] = new Dictionary<string, object> {
					{ "x", rect.Left }, { "y", rect.Top },
					{ "width", rect.Right - rect.Left }, { "height", rect.Bottom - rect.Top }
				};
			} catch (Exception error) {
				response.Clear();
				response["ok"] = false;
				response["error"] = error.Message;
			}
			response["id"] = id;
			Console.Out.WriteLine(Json.Serialize(response));
			Console.Out.Flush();
		}
		return 0;
	}
}
