using System;
using System.Drawing;
using System.Windows.Forms;

internal static class WindowFixture {
    [STAThread]
    private static void Main(string[] args) {
        Application.EnableVisualStyles();
        var form = new Form {
            Text = args.Length > 0 ? args[0] : "Skydive measurement fixture",
            ClientSize = new Size(320, 120),
            StartPosition = FormStartPosition.CenterScreen,
            BackColor = Color.FromArgb(20, 90, 120),
            FormBorderStyle = FormBorderStyle.FixedSingle,
            MaximizeBox = false
        };
        Application.Run(form);
    }
}
