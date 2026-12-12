// The console entry point preserves the original argument quoting and SSH stdio.
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;

static class Cli {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr GetCommandLineW();

    static int Main() {
        string app = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, @"..\resources\app\runtime"));
        string command = Marshal.PtrToStringUni(GetCommandLineW()).TrimStart();
        int index = 0;
        bool quoted = false;
        while (index < command.Length) {
            if (command[index] == '"') quoted = !quoted;
            if (!quoted && Char.IsWhiteSpace(command[index])) break;
            index++;
        }
        var start = new ProcessStartInfo(Path.Combine(app, @"node\bin\node.exe"),
            "\"" + Path.Combine(app, @"desktop\cli.mjs") + "\"" + command.Substring(index));
        start.UseShellExecute = false;
        using (var child = Process.Start(start)) {
            child.WaitForExit();
            return child.ExitCode;
        }
    }
}
