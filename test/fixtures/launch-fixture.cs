using System;
using System.Diagnostics;
using System.IO;
using System.Threading;
using System.Windows.Forms;

internal class LaunchFixture {
    private sealed class Sample : Form {
        protected override bool ShowWithoutActivation { get { return true; } }
    }
    [STAThread] static void Main() {
        string name = Path.GetFileNameWithoutExtension(Application.ExecutablePath);
        if (name.StartsWith("EnvCheck")) {
            string leaked = "";
            foreach (string key in new[] {"ELECTRON_RUN_AS_NODE","ELECTRON_NO_ASAR","NODE_OPTIONS","NODE_PATH"})
                if (Environment.GetEnvironmentVariable(key) != null) leaked += key + " ";
            File.WriteAllText(Application.ExecutablePath + ".result", leaked == "" ? "clean" : leaked);
            return;
        }
        if (name == "Exit") return;
        if (name == "Headless") { Thread.Sleep(20500); return; }
        if (name == "Silent") { Thread.Sleep(1600); return; }
        if (name == "ViaLauncher" || name == "CrashLauncher") {
            var child = Process.Start(Path.Combine(Application.StartupPath, name=="ViaLauncher" ? "Actual.exe" : "CrashReporter.exe"));
            child.Dispose();
            return;
        }
        if (name == "Late") Thread.Sleep(3450);
        if (name == "ColdStart") Thread.Sleep(8600);
        using (var window = new Sample { Text = name == "Untitled" ? "" : "Skydive disposable launch test", ShowInTaskbar = false, Width=180, Height=55 }) {
            if (name == "Tray" || name == "Minimized") {
                window.ShowInTaskbar = true;
                window.Height = 160;
                if (name == "Tray") {
                    // Create the main window hidden, then pump messages.
                    var handle = window.Handle;
                    var quit = new System.Windows.Forms.Timer { Interval = 3500 };
                    quit.Tick += delegate { Application.ExitThread(); };
                    quit.Start();
                    Application.Run();
                    return;
                }
                window.WindowState = FormWindowState.Minimized;
            }
            var timer = new System.Windows.Forms.Timer { Interval = 1800 };
            timer.Tick += delegate { window.Close(); };
            timer.Start();
            Application.Run(window);
        }
    }
}
