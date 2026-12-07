using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("TunLink Desktop Launcher")]
[assembly: AssemblyProduct("TunLink")]
[assembly: AssemblyVersion("5.17.46.0")]

namespace TunLinkDesktop
{
    internal static class TunLinkLauncher
    {
        private static NotifyIcon _trayIcon;
        private static Process _nodeProc;
        private static volatile bool _exiting;
        private static string _appDir;
        private static int _port = 48788;

        [STAThread]
        private static void Main(string[] args)
        {
            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12 | SecurityProtocolType.Tls11 | SecurityProtocolType.Tls;
            bool createdNew;
            using (var mutex = new Mutex(true, "Global\\TunLinkDesktopLauncher", out createdNew))
            {
                bool openBrowser = false;
                string joinHubUrl = "";
                for (int i = 0; i < args.Length; i++)
                {
                    string a = (args[i] ?? "").Trim();
                    if (a.Equals("--open", StringComparison.OrdinalIgnoreCase)) openBrowser = true;
                    else if (a.Equals("--join", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                    {
                        joinHubUrl = (args[i + 1] ?? "").Trim();
                        i++;
                    }
                }

                if (!createdNew)
                {
                    _appDir = ResolveAppDirectory();
                    if (!string.IsNullOrEmpty(joinHubUrl))
                    {
                        OpenNativeApp(string.Format("http://127.0.0.1:{0}/join-swarm?hubUrl={1}", _port, Uri.EscapeDataString(joinHubUrl)));
                    }
                    else
                    {
                        OpenNativeApp(string.Format("http://127.0.0.1:{0}", _port));
                    }
                    return;
                }

                _appDir = ResolveAppDirectory();
                if (string.IsNullOrEmpty(_appDir))
                {
                    MessageBox.Show(
                        "Không tìm thấy src\\launcher.mjs trong thư mục TunLink.",
                        "TunLink",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                    return;
                }

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);

                SetupTrayIcon();
                Thread worker = new Thread(RunNodeSupervisorLoop);
                worker.IsBackground = true;
                worker.Start();

                if (openBrowser || !string.IsNullOrEmpty(joinHubUrl))
                {
                    Thread opener = new Thread(delegate ()
                    {
                        WaitForHealth(18000);
                        if (!string.IsNullOrEmpty(joinHubUrl))
                        {
                            OpenNativeApp(string.Format("http://127.0.0.1:{0}/join-swarm?hubUrl={1}", _port, Uri.EscapeDataString(joinHubUrl)));
                        }
                        else
                        {
                            OpenNativeApp(string.Format("http://127.0.0.1:{0}", _port));
                        }
                    });
                    opener.IsBackground = true;
                    opener.Start();
                }

                Application.Run();
                ShutdownChild();
            }
        }

        private static string ResolveAppDirectory()
        {
            string exeDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
            if (File.Exists(Path.Combine(exeDir, "src", "launcher.mjs"))) return exeDir;
            DirectoryInfo cur = new DirectoryInfo(exeDir);
            for (int i = 0; i < 4 && cur != null; i++)
            {
                if (File.Exists(Path.Combine(cur.FullName, "src", "launcher.mjs"))) return cur.FullName;
                cur = cur.Parent;
            }
            return null;
        }

        private static string FindNodeExe()
        {
            string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            string pfNode = Path.Combine(pf, "nodejs", "node.exe");
            if (File.Exists(pfNode)) return pfNode;
            string localNode = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "nodejs", "node.exe");
            if (File.Exists(localNode)) return localNode;
            return "node.exe";
        }

        private static void RunNodeSupervisorLoop()
        {
            while (!_exiting)
            {
                try
                {
                    string nodeExe = FindNodeExe();
                    var psi = new ProcessStartInfo();
                    psi.FileName = nodeExe;
                    psi.Arguments = "\"" + Path.Combine(_appDir, "src", "launcher.mjs") + "\"";
                    psi.WorkingDirectory = _appDir;
                    psi.UseShellExecute = false;
                    psi.CreateNoWindow = true;
                    psi.WindowStyle = ProcessWindowStyle.Hidden;

                    _nodeProc = Process.Start(psi);
                    if (_nodeProc != null)
                    {
                        _nodeProc.WaitForExit();
                    }
                }
                catch
                {
                    // Retry after delay
                }

                if (_exiting) break;
                Thread.Sleep(2500);
            }
        }

        private static void ShutdownChild()
        {
            _exiting = true;
            try
            {
                if (_nodeProc != null && !_nodeProc.HasExited)
                {
                    _nodeProc.Kill();
                }
            }
            catch { }
            if (_trayIcon != null)
            {
                try { _trayIcon.Visible = false; _trayIcon.Dispose(); } catch { }
            }
        }

        private static void SetupTrayIcon()
        {
            var menu = new ContextMenuStrip();
            menu.Items.Add("🖥️ Mở TunLink (App độc lập)", null, delegate { OpenNativeApp(string.Format("http://127.0.0.1:{0}", _port)); });
            menu.Items.Add("🔍 Kiểm tra sẵn sàng Swarm", null, delegate { OpenNativeApp(string.Format("http://127.0.0.1:{0}/?tab=tab-workflow", _port)); });
            menu.Items.Add("🌍 Mở trên Trình duyệt ngoài", null, delegate { OpenUrl(string.Format("http://127.0.0.1:{0}", _port)); });
            menu.Items.Add("🔄 Khởi động lại TunLink", null, delegate { RestartNodeProcess(); });
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("🚪 Thoát TunLink", null, delegate
            {
                ShutdownChild();
                Application.Exit();
            });

            _trayIcon = new NotifyIcon();
            try
            {
                _trayIcon.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath) ?? SystemIcons.Application;
            }
            catch
            {
                _trayIcon.Icon = SystemIcons.Application;
            }
            _trayIcon.Text = "TunLink AI Swarm & Remote Portal";
            _trayIcon.ContextMenuStrip = menu;
            _trayIcon.Visible = true;
            _trayIcon.DoubleClick += delegate { OpenNativeApp(string.Format("http://127.0.0.1:{0}", _port)); };
        }

        private static void RestartNodeProcess()
        {
            try
            {
                if (_nodeProc != null && !_nodeProc.HasExited)
                {
                    _nodeProc.Kill();
                }
            }
            catch { }
        }

        private static bool WaitForHealth(int timeoutMs)
        {
            var sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < timeoutMs && !_exiting)
            {
                try
                {
                    var req = (HttpWebRequest)WebRequest.Create(string.Format("http://127.0.0.1:{0}/api/health", _port));
                    req.Timeout = 1200;
                    using (var resp = (HttpWebResponse)req.GetResponse())
                    {
                        if ((int)resp.StatusCode == 200) return true;
                    }
                }
                catch { }
                Thread.Sleep(450);
            }
            return false;
        }

        private static string FindDesktopAppExe()
        {
            var candidates = new string[]
            {
                string.IsNullOrEmpty(_appDir) ? "" : Path.Combine(_appDir, "TunLink-Desktop.exe"),
                string.IsNullOrEmpty(_appDir) ? "" : Path.Combine(_appDir, "desktop", "dist", "TunLink-Desktop.exe"),
                Path.Combine(AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\'), "TunLink-Desktop.exe")
            };
            foreach (string c in candidates)
            {
                if (!string.IsNullOrEmpty(c) && File.Exists(c)) return c;
            }
            return null;
        }

        private static void OpenNativeApp(string url)
        {
            try
            {
                string desktopExe = FindDesktopAppExe();
                if (!string.IsNullOrEmpty(desktopExe))
                {
                    var psi = new ProcessStartInfo();
                    psi.FileName = desktopExe;
                    psi.Arguments = string.Format("--url \"{0}\"", url);
                    psi.WorkingDirectory = Path.GetDirectoryName(desktopExe);
                    psi.UseShellExecute = true;
                    Process.Start(psi);
                    return;
                }
            }
            catch { }
            OpenUrl(url);
        }

        private static void OpenUrl(string url)
        {
            try
            {
                Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
            }
            catch { }
        }
    }
}
