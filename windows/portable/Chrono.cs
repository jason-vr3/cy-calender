using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("行历 Chrono")]
[assembly: AssemblyProduct("行历 Chrono")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]

internal static class Chrono
{
    const string Url = "http://127.0.0.1:8765";
    static readonly string Root = AppDomain.CurrentDomain.BaseDirectory;

    static void OpenCalendar()
    {
        try {
            foreach (var folder in new[] { Environment.SpecialFolder.ProgramFilesX86,
                Environment.SpecialFolder.ProgramFiles, Environment.SpecialFolder.LocalApplicationData }) {
                foreach (string app in new[] { @"Microsoft\Edge\Application\msedge.exe",
                                                @"Google\Chrome\Application\chrome.exe" }) {
                    string browser = Path.Combine(Environment.GetFolderPath(folder), app);
                    if (!File.Exists(browser)) continue;
                    Process.Start(browser, "--app=" + Url + " --window-size=1440,860");
                    return;
                }
            }
            Process.Start(Url);
        } catch (Exception) {
            MessageBox.Show("行历已启动，请用浏览器访问 " + Url, "行历");
        }
    }

    static void Run(bool background, EventWaitHandle open, EventWaitHandle quit)
    {
        var start = new ProcessStartInfo(Path.Combine(Root, @"app\runtime\python.exe"), "-B -u -m portable_server") {
            WorkingDirectory = Path.Combine(Root, "app"),
            UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardInput = true, RedirectStandardOutput = true
        };
        using (var server = Process.Start(start)) {
            try {
                var response = server.StandardOutput.ReadLineAsync();
                if (!response.Wait(20000) || response.Result != "READY") {
                    throw new Exception(response.IsCompleted && response.Result == "BUSY"
                        ? "端口 8765 已被占用，请先退出其他版本的行历或占用此端口的程序。"
                        : "无法启动本地服务。请完整解压到可写文件夹，查看 data\\server.log。");
                }
                using (var tray = new NotifyIcon())
                using (var menu = new ContextMenuStrip())
                using (var timer = new System.Windows.Forms.Timer()) {
                    menu.Items.Add("打开行历", null, delegate { OpenCalendar(); });
                    menu.Items.Add("打开数据目录", null, delegate { Process.Start(Path.Combine(Root,"data")); });
                    menu.Items.Add(new ToolStripSeparator());
                    menu.Items.Add("退出行历和提醒", null, delegate { Application.ExitThread(); });
                    tray.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
                    tray.Text = "行历 Chrono · 双击打开，右键退出";
                    tray.ContextMenuStrip = menu;
                    tray.DoubleClick += delegate { OpenCalendar(); };
                    tray.Visible = true;
                    timer.Interval = 600;
                    timer.Tick += delegate {
                        if (server.HasExited || quit.WaitOne(0)) Application.ExitThread();
                        else if (open.WaitOne(0)) OpenCalendar();
                    };
                    timer.Start();
                    if (!background) OpenCalendar();
                    Application.Run();
                    tray.Visible = false;
                    if (server.HasExited) throw new Exception("本地服务已停止，请检查 data\\server.log。");
                }
            } finally {
                server.StandardInput.Close();
                if (!server.WaitForExit(5000)) server.Kill();
            }
        }
    }

    [STAThread]
    static void Main(string[] args)
    {
        Application.EnableVisualStyles();
        bool background = Array.IndexOf(args, "--background") >= 0;
        bool exit = Array.IndexOf(args, "--exit") >= 0;
        string key = @"Local\ChronoPortable-v1-8765-" + Root.ToUpperInvariant().GetHashCode().ToString("X8");
        bool first;
        try {
            using (var guard = new Mutex(false, key, out first))
            using (var open = new EventWaitHandle(false, EventResetMode.AutoReset, key + "-open"))
            using (var quit = new EventWaitHandle(false, EventResetMode.AutoReset, key + "-quit")) {
                if (!first) {
                    if (exit) quit.Set();
                    else if (!background) open.Set();
                } else if (!exit) Run(background, open, quit);
            }
        } catch (Exception error) {
            MessageBox.Show(error.Message, "行历 Chrono", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }
}
