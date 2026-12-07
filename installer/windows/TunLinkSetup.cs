using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Reflection;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("TunLink Desktop Windows Setup")]
[assembly: AssemblyProduct("TunLink")]
[assembly: AssemblyVersion("5.17.48.0")]

namespace TunLinkDesktop
{
    public class SetupWizardForm : Form
    {
        private TextBox _txtInstallDir;
        private TextBox _txtHubUrl;
        private CheckBox _chkInstallNode;
        private CheckBox _chkInstallGit;
        private CheckBox _chkInstallWebView2;
        private CheckBox _chkInstallCloudflared;
        private CheckBox _chkInstallPython;
        private CheckBox _chkAutoStart;
        private CheckBox _chkLaunchNow;
        private Label _lblPrereqSummary;
        private ProgressBar _progress;
        private TextBox _txtLog;
        private Button _btnInstall;
        private Button _btnClose;

        private string _initialJoinUrl;
        private bool _hasNode;
        private bool _hasGit;
        private bool _hasWebView2;
        private bool _hasCloudflared;
        private bool _hasPythonPil;

        public SetupWizardForm(string joinUrl)
        {
            _initialJoinUrl = joinUrl ?? "";
            Text = "Cài đặt TunLink Desktop v5.17.48 — Phần mềm Độc lập Windows";
            Size = new Size(670, 600);
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            BackColor = Color.FromArgb(15, 23, 42);
            ForeColor = Color.FromArgb(226, 232, 240);
            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

            var lblHeader = new Label();
            lblHeader.Text = "TunLink Desktop v5.17.48 — Cài đặt Phần mềm Độc lập";
            lblHeader.Font = new Font("Segoe UI", 13f, FontStyle.Bold);
            lblHeader.ForeColor = Color.FromArgb(56, 189, 248);
            lblHeader.Location = new Point(20, 14);
            lblHeader.Size = new Size(620, 28);
            Controls.Add(lblHeader);

            var lblSub = new Label();
            lblSub.Text = "Chạy cửa sổ Desktop riêng (không cần trình duyệt), tự chủ điều khiển máy, tạo Tunnel & Auto-Update.";
            lblSub.Font = new Font("Segoe UI", 9f);
            lblSub.ForeColor = Color.FromArgb(148, 163, 184);
            lblSub.Location = new Point(20, 44);
            lblSub.Size = new Size(620, 20);
            Controls.Add(lblSub);

            var lblDir = new Label();
            lblDir.Text = "Thư mục cài đặt:";
            lblDir.Location = new Point(20, 76);
            lblDir.Size = new Size(125, 22);
            Controls.Add(lblDir);

            _txtInstallDir = new TextBox();
            _txtInstallDir.Text = DetectDefaultInstallDir();
            _txtInstallDir.Location = new Point(150, 74);
            _txtInstallDir.Size = new Size(405, 24);
            _txtInstallDir.BackColor = Color.FromArgb(30, 41, 59);
            _txtInstallDir.ForeColor = Color.White;
            Controls.Add(_txtInstallDir);

            var btnBrowse = new Button();
            btnBrowse.Text = "Chọn...";
            btnBrowse.Location = new Point(562, 73);
            btnBrowse.Size = new Size(76, 26);
            btnBrowse.BackColor = Color.FromArgb(51, 65, 85);
            btnBrowse.ForeColor = Color.White;
            btnBrowse.FlatStyle = FlatStyle.Flat;
            btnBrowse.Click += delegate
            {
                using (var dlg = new FolderBrowserDialog())
                {
                    dlg.SelectedPath = _txtInstallDir.Text;
                    if (dlg.ShowDialog() == DialogResult.OK) _txtInstallDir.Text = dlg.SelectedPath;
                }
            };
            Controls.Add(btnBrowse);

            var lblHub = new Label();
            lblHub.Text = "Gia nhập Swarm (tùy chọn):";
            lblHub.Location = new Point(20, 108);
            lblHub.Size = new Size(165, 22);
            Controls.Add(lblHub);

            _txtHubUrl = new TextBox();
            _txtHubUrl.Text = _initialJoinUrl;
            _txtHubUrl.Location = new Point(188, 106);
            _txtHubUrl.Size = new Size(450, 24);
            _txtHubUrl.BackColor = Color.FromArgb(30, 41, 59);
            _txtHubUrl.ForeColor = Color.White;
            Controls.Add(_txtHubUrl);

            _lblPrereqSummary = new Label();
            _lblPrereqSummary.Text = "Đang kiểm tra phần mềm sẵn có trên máy...";
            _lblPrereqSummary.Location = new Point(20, 140);
            _lblPrereqSummary.Size = new Size(620, 20);
            _lblPrereqSummary.ForeColor = Color.FromArgb(125, 211, 252);
            Controls.Add(_lblPrereqSummary);

            _chkInstallNode = new CheckBox();
            _chkInstallNode.Location = new Point(24, 166);
            _chkInstallNode.Size = new Size(300, 22);
            Controls.Add(_chkInstallNode);

            _chkInstallGit = new CheckBox();
            _chkInstallGit.Location = new Point(332, 166);
            _chkInstallGit.Size = new Size(305, 22);
            Controls.Add(_chkInstallGit);

            _chkInstallWebView2 = new CheckBox();
            _chkInstallWebView2.Location = new Point(24, 192);
            _chkInstallWebView2.Size = new Size(300, 22);
            Controls.Add(_chkInstallWebView2);

            _chkInstallCloudflared = new CheckBox();
            _chkInstallCloudflared.Location = new Point(332, 192);
            _chkInstallCloudflared.Size = new Size(305, 22);
            Controls.Add(_chkInstallCloudflared);

            _chkInstallPython = new CheckBox();
            _chkInstallPython.Location = new Point(24, 218);
            _chkInstallPython.Size = new Size(300, 22);
            Controls.Add(_chkInstallPython);

            _chkAutoStart = new CheckBox();
            _chkAutoStart.Text = "Tự chạy TunLink Desktop cùng Windows & mở Firewall (48788)";
            _chkAutoStart.Checked = true;
            _chkAutoStart.Location = new Point(24, 248);
            _chkAutoStart.Size = new Size(410, 22);
            Controls.Add(_chkAutoStart);

            _chkLaunchNow = new CheckBox();
            _chkLaunchNow.Text = "Mở App Desktop ngay";
            _chkLaunchNow.Checked = true;
            _chkLaunchNow.Location = new Point(445, 248);
            _chkLaunchNow.Size = new Size(195, 22);
            Controls.Add(_chkLaunchNow);

            _progress = new ProgressBar();
            _progress.Location = new Point(20, 280);
            _progress.Size = new Size(618, 20);
            Controls.Add(_progress);

            _txtLog = new TextBox();
            _txtLog.Multiline = true;
            _txtLog.ScrollBars = ScrollBars.Vertical;
            _txtLog.ReadOnly = true;
            _txtLog.Location = new Point(20, 310);
            _txtLog.Size = new Size(618, 190);
            _txtLog.BackColor = Color.FromArgb(2, 6, 23);
            _txtLog.ForeColor = Color.FromArgb(203, 213, 225);
            _txtLog.Font = new Font("Consolas", 8.5f);
            Controls.Add(_txtLog);

            _btnInstall = new Button();
            _btnInstall.Text = "⚡ Cài đặt & Mở App Desktop";
            _btnInstall.BackColor = Color.FromArgb(14, 165, 233);
            _btnInstall.ForeColor = Color.White;
            _btnInstall.Font = new Font("Segoe UI", 9.5f, FontStyle.Bold);
            _btnInstall.FlatStyle = FlatStyle.Flat;
            _btnInstall.Location = new Point(342, 512);
            _btnInstall.Size = new Size(204, 34);
            _btnInstall.Click += OnStartInstall;
            Controls.Add(_btnInstall);

            _btnClose = new Button();
            _btnClose.Text = "Đóng";
            _btnClose.BackColor = Color.FromArgb(51, 65, 85);
            _btnClose.ForeColor = Color.White;
            _btnClose.FlatStyle = FlatStyle.Flat;
            _btnClose.Location = new Point(554, 512);
            _btnClose.Size = new Size(84, 34);
            _btnClose.Click += delegate { Close(); };
            Controls.Add(_btnClose);

            Shown += delegate { DetectPrerequisites(); };
        }

        private static string DetectDefaultInstallDir()
        {
            try
            {
                string instPath = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "TunLink",
                    "instance.json"
                );
                if (File.Exists(instPath))
                {
                    string raw = File.ReadAllText(instPath);
                    var m = Regex.Match(raw, "\"canonicalDataDir\"\\s*:\\s*\"([^\"]+)\"");
                    if (m.Success)
                    {
                        string dataDir = m.Groups[1].Value.Replace("\\\\", "\\").TrimEnd('\\');
                        string parent = Path.GetDirectoryName(dataDir);
                        if (!string.IsNullOrEmpty(parent) && Directory.Exists(parent))
                        {
                            return parent;
                        }
                    }
                }
            }
            catch { }
            return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "TunLink");
        }

        private static bool HasWebView2Runtime()
        {
            string[] keys = new string[]
            {
                @"SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
                @"SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
            };
            foreach (string k in keys)
            {
                try
                {
                    using (var rk = Registry.LocalMachine.OpenSubKey(k))
                    {
                        if (rk != null && !string.IsNullOrEmpty(Convert.ToString(rk.GetValue("pv")))) return true;
                    }
                }
                catch { }
                try
                {
                    using (var rk = Registry.CurrentUser.OpenSubKey(k))
                    {
                        if (rk != null && !string.IsNullOrEmpty(Convert.ToString(rk.GetValue("pv")))) return true;
                    }
                }
                catch { }
            }
            return false;
        }

        private void DetectPrerequisites()
        {
            _hasNode = CommandSucceeds("node.exe", "-v") || File.Exists(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe"));
            _hasGit = CommandSucceeds("git.exe", "--version");
            _hasWebView2 = HasWebView2Runtime();
            _hasCloudflared = CommandSucceeds("cloudflared.exe", "--version") || File.Exists(@"C:\Program Files (x86)\cloudflared\cloudflared.exe");
            _hasPythonPil = CommandSucceeds("python.exe", "-c \"import PIL\"") || CommandSucceeds("py.exe", "-3 -c \"import PIL\"");

            _chkInstallNode.Text = _hasNode ? "✅ Node.js LTS (Đã cài)" : "⬜ Cài Node.js LTS (Bắt buộc)";
            _chkInstallNode.Checked = !_hasNode;
            _chkInstallNode.Enabled = !_hasNode;

            _chkInstallGit.Text = _hasGit ? "✅ Git (Đã cài)" : "⬜ Cài Git (Auto-Update)";
            _chkInstallGit.Checked = !_hasGit;

            _chkInstallWebView2.Text = _hasWebView2 ? "✅ WebView2 Runtime (Đã cài)" : "⬜ Cài WebView2 (Bắt buộc cho App)";
            _chkInstallWebView2.Checked = !_hasWebView2;

            _chkInstallCloudflared.Text = _hasCloudflared ? "✅ Cloudflared (Đã cài)" : "⬜ Cài Cloudflared (Tunnel từ xa)";
            _chkInstallCloudflared.Checked = !_hasCloudflared;

            _chkInstallPython.Text = _hasPythonPil ? "✅ Python + Pillow (Đã cài)" : "⬜ Cài Python + Pillow (Remote 60fps)";
            _chkInstallPython.Checked = false;

            _lblPrereqSummary.Text = (_hasNode && _hasWebView2)
                ? "✅ Máy đã đủ Node.js & WebView2. Bấm Cài đặt để hoàn tất TunLink Desktop."
                : "⚠️ Bộ cài sẽ tự tải & cài thành phần còn thiếu để TunLink Desktop chạy độc lập.";
        }

        private void AppendLog(string line)
        {
            if (InvokeRequired)
            {
                Invoke(new Action<string>(AppendLog), line);
                return;
            }
            _txtLog.AppendText(line + Environment.NewLine);
        }

        private void SetProgress(int pct)
        {
            if (InvokeRequired)
            {
                Invoke(new Action<int>(SetProgress), pct);
                return;
            }
            _progress.Value = Math.Max(0, Math.Min(100, pct));
        }

        private void OnStartInstall(object sender, EventArgs e)
        {
            string targetDir = _txtInstallDir.Text.Trim();
            string hubUrl = _txtHubUrl.Text.Trim();
            bool doNode = _chkInstallNode.Checked && !_hasNode;
            bool doGit = _chkInstallGit.Checked && !_hasGit;
            bool doWebView2 = _chkInstallWebView2.Checked && !_hasWebView2;
            bool doCf = _chkInstallCloudflared.Checked && !_hasCloudflared;
            bool doPy = _chkInstallPython.Checked && !_hasPythonPil;
            bool doAutoStart = _chkAutoStart.Checked;
            bool doLaunch = _chkLaunchNow.Checked;

            if (string.IsNullOrEmpty(targetDir))
            {
                MessageBox.Show("Vui lòng chọn thư mục cài đặt.", "TunLink Setup", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }

            _btnInstall.Enabled = false;
            _btnClose.Enabled = false;

            Thread t = new Thread(delegate ()
            {
                try
                {
                    InstallWorker(targetDir, hubUrl, doNode, doGit, doWebView2, doCf, doPy, doAutoStart, doLaunch);
                }
                catch (Exception ex)
                {
                    AppendLog("[LỖI] " + ex.Message);
                    Invoke(new Action(delegate ()
                    {
                        MessageBox.Show("Cài đặt gặp lỗi: " + ex.Message, "TunLink Setup", MessageBoxButtons.OK, MessageBoxIcon.Error);
                        _btnInstall.Enabled = true;
                        _btnClose.Enabled = true;
                    }));
                }
            });
            t.IsBackground = true;
            t.Start();
        }

        private void InstallWorker(string targetDir, string hubUrl, bool doNode, bool doGit, bool doWebView2, bool doCf, bool doPy, bool doAutoStart, bool doLaunch)
        {
            bool hasWinget = CommandSucceeds("winget.exe", "--version");
            SetProgress(5);

            // 1. Node.js
            if (doNode)
            {
                AppendLog("[1/6] Đang cài đặt Node.js LTS...");
                if (hasWinget)
                {
                    RunCommand("winget.exe", "install -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements --silent", 300000);
                }
                if (!CommandSucceeds("node.exe", "-v") && !File.Exists(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe")))
                {
                    AppendLog("  -> Tải gói cài Node.js LTS chính thức...");
                    string msiPath = Path.Combine(Path.GetTempPath(), "node-lts-x64.msi");
                    using (var wc = new WebClient())
                    {
                        wc.DownloadFile("https://nodejs.org/dist/v22.14.0/node-v22.14.0-x64.msi", msiPath);
                    }
                    RunCommand("msiexec.exe", string.Format("/i \"{0}\" /qn /norestart", msiPath), 300000);
                    try { File.Delete(msiPath); } catch { }
                }
                AppendLog("  [OK] Node.js đã sẵn sàng.");
            }
            else
            {
                AppendLog("[1/6] Node.js đã có sẵn.");
            }
            SetProgress(18);

            // 2. Git, WebView2 Runtime, Cloudflared, Python+Pillow
            AppendLog("[2/6] Đang kiểm tra & cài nền tảng App Desktop / Tunnel...");
            if (doGit && hasWinget)
            {
                AppendLog("  -> Cài Git (Auto-Update)...");
                RunCommand("winget.exe", "install -e --id Git.Git --accept-package-agreements --accept-source-agreements --silent", 240000);
            }
            if (doWebView2)
            {
                AppendLog("  -> Cài Microsoft Edge WebView2 Runtime...");
                string wvSetup = Path.Combine(Path.GetTempPath(), "MicrosoftEdgeWebview2Setup.exe");
                try
                {
                    using (var wc = new WebClient())
                    {
                        wc.DownloadFile("https://go.microsoft.com/fwlink/p/?LinkId=2124703", wvSetup);
                    }
                    RunCommand(wvSetup, "/silent /install", 240000);
                }
                finally
                {
                    try { if (File.Exists(wvSetup)) File.Delete(wvSetup); } catch { }
                }
            }
            if (doCf)
            {
                AppendLog("  -> Cài Cloudflared (Tự động tạo Tunnel)...");
                if (hasWinget)
                {
                    RunCommand("winget.exe", "install -e --id Cloudflare.cloudflared --accept-package-agreements --accept-source-agreements --silent", 180000);
                }
                if (!CommandSucceeds("cloudflared.exe", "--version") && !File.Exists(@"C:\Program Files (x86)\cloudflared\cloudflared.exe"))
                {
                    try
                    {
                        string cfDir = @"C:\Program Files (x86)\cloudflared";
                        Directory.CreateDirectory(cfDir);
                        using (var wc = new WebClient())
                        {
                            wc.Headers.Add("User-Agent", "TunLink-Setup");
                            wc.DownloadFile("https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe", Path.Combine(cfDir, "cloudflared.exe"));
                        }
                    }
                    catch { }
                }
            }
            if (doPy)
            {
                if (!CommandSucceeds("python.exe", "--version") && !CommandSucceeds("py.exe", "-3 --version") && hasWinget)
                {
                    AppendLog("  -> Cài Python 3.12...");
                    RunCommand("winget.exe", "install -e --id Python.Python.3.12 --accept-package-agreements --accept-source-agreements --silent", 240000);
                }
                AppendLog("  -> Cài Pillow cho Remote Desktop 60fps...");
                if (CommandSucceeds("python.exe", "--version"))
                    RunCommand("python.exe", "-m pip install --upgrade pillow", 120000);
                else if (CommandSucceeds("py.exe", "-3 --version"))
                    RunCommand("py.exe", "-3 -m pip install --upgrade pillow", 120000);
            }
            SetProgress(46);

            // 3. Stop old running desktop processes cleanly and deploy TunLink repo
            AppendLog("[3/6] Đang đồng bộ TunLink Core vào: " + targetDir);
            RunCommand("taskkill.exe", "/F /IM TunLink-Desktop.exe /T", 8000);
            RunCommand("taskkill.exe", "/F /IM TunLink.exe /T", 8000);
            Directory.CreateDirectory(targetDir);

            string gitExe = FindGitExe();
            if (Directory.Exists(Path.Combine(targetDir, ".git")) && !string.IsNullOrEmpty(gitExe))
            {
                AppendLog("  -> Cập nhật bản mới nhất từ GitHub (giữ nguyên data/)...");
                RunCommand(gitExe, string.Format("-C \"{0}\" fetch origin main", targetDir), 120000);
                RunCommand(gitExe, string.Format("-C \"{0}\" reset --hard origin/main", targetDir), 60000);
                RunCommand(gitExe, string.Format("-C \"{0}\" config core.fileMode false", targetDir), 10000);
            }
            else if (!File.Exists(Path.Combine(targetDir, "src", "launcher.mjs")))
            {
                if (!string.IsNullOrEmpty(gitExe))
                {
                    AppendLog("  -> Tải từ GitHub (git clone cho Auto-Update)...");
                    RunCommand(gitExe, string.Format("clone --depth 1 https://github.com/tungstalker/tunlink.git \"{0}\"", targetDir), 180000);
                    if (Directory.Exists(Path.Combine(targetDir, ".git")))
                    {
                        RunCommand(gitExe, string.Format("-C \"{0}\" config core.fileMode false", targetDir), 10000);
                        RunCommand(gitExe, string.Format("config --global --add safe.directory \"{0}\"", targetDir), 10000);
                    }
                }
                if (!File.Exists(Path.Combine(targetDir, "src", "launcher.mjs")))
                {
                    string localRepoRoot = FindAdjacentRepoRoot();
                    if (!string.IsNullOrEmpty(localRepoRoot) && !Path.GetFullPath(localRepoRoot).Equals(Path.GetFullPath(targetDir), StringComparison.OrdinalIgnoreCase))
                    {
                        AppendLog("  -> Sao chép từ gói cục bộ: " + localRepoRoot);
                        CopyRepoContents(localRepoRoot, targetDir);
                    }
                    else
                    {
                        AppendLog("  -> Tải bản ZIP từ GitHub...");
                        DownloadAndExtractRepoZip(targetDir);
                    }
                }
            }
            if (!File.Exists(Path.Combine(targetDir, "src", "launcher.mjs")))
            {
                throw new Exception("Không thể tải mã nguồn TunLink vào " + targetDir);
            }
            SetProgress(68);

            // 4. Write Standalone Desktop App + Launcher + Uninstaller
            AppendLog("[4/6] Đang cài đặt phần mềm TunLink-Desktop.exe (Độc lập)...");
            string desktopDistDir = Path.Combine(targetDir, "desktop", "dist");
            Directory.CreateDirectory(desktopDistDir);
            string desktopExe = Path.Combine(desktopDistDir, "TunLink-Desktop.exe");
            string webviewDll = Path.Combine(desktopDistDir, "WebView2Loader.dll");
            string launcherExe = Path.Combine(targetDir, "TunLink.exe");
            string uninstallExe = Path.Combine(targetDir, "TunLink-Uninstall.exe");

            ExtractEmbeddedGz("TunLink-Desktop.exe.gz", desktopExe);
            ExtractEmbeddedGz("WebView2Loader.dll.gz", webviewDll);
            ExtractEmbeddedOrSibling("TunLink.exe", launcherExe);
            ExtractEmbeddedOrSibling("TunLink-Uninstall.exe", uninstallExe);
            if (!File.Exists(desktopExe))
            {
                throw new Exception("Không giải nén được TunLink-Desktop.exe!");
            }
            SetProgress(82);

            // 5. Firewall, Uninstall registry, Shortcuts & Scheduled Task
            AppendLog("[5/6] Cấu hình Firewall, Shortcut Desktop & Tự khởi động...");
            RunCommand("netsh.exe", "advfirewall firewall delete rule name=\"TunLink HTTP (LAN)\"", 10000);
            RunCommand("netsh.exe", "advfirewall firewall add rule name=\"TunLink HTTP (LAN)\" dir=in action=allow protocol=TCP localport=48788 profile=private,public", 10000);

            RegisterUninstallEntry(targetDir, uninstallExe, desktopExe);
            CreateShortcut(
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "TunLink.lnk"),
                desktopExe,
                "",
                desktopDistDir,
                desktopExe + ",0",
                "TunLink Desktop — AI Swarm & Remote Portal"
            );
            string startDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonPrograms), "TunLink");
            Directory.CreateDirectory(startDir);
            CreateShortcut(
                Path.Combine(startDir, "TunLink.lnk"),
                desktopExe,
                "",
                desktopDistDir,
                desktopExe + ",0",
                "TunLink Desktop — AI Swarm & Remote Portal"
            );
            CreateShortcut(
                Path.Combine(startDir, "Gỡ cài đặt TunLink.lnk"),
                uninstallExe,
                "",
                targetDir,
                uninstallExe + ",0",
                "Gỡ cài đặt TunLink"
            );

            if (doAutoStart)
            {
                string psTask = string.Format(
                    "$q=[char]34; $uid=[System.Security.Principal.WindowsIdentity]::GetCurrent().Name; " +
                    "$act=New-ScheduledTaskAction -Execute ($q+'{0}'+$q) -Argument '--tray' -WorkingDirectory ($q+'{1}'+$q); " +
                    "$trg=New-ScheduledTaskTrigger -AtLogOn -User $uid; " +
                    "$set=New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Days 365) -MultipleInstances IgnoreNew; " +
                    "$pri=New-ScheduledTaskPrincipal -UserId $uid -LogonType Interactive -RunLevel Highest; " +
                    "Register-ScheduledTask -TaskName 'TunLink' -Action $act -Trigger $trg -Settings $set -Principal $pri -Force | Out-Null",
                    desktopExe.Replace("'", "''"),
                    desktopDistDir.Replace("'", "''")
                );
                int rc = RunCommand("powershell.exe", "-NoProfile -ExecutionPolicy Bypass -Command \"" + psTask.Replace("\"", "\\\"") + "\"", 20000);
                if (rc != 0)
                {
                    try
                    {
                        using (var rk = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run", true))
                        {
                            if (rk != null) rk.SetValue("TunLink", string.Format("\"{0}\" --tray", desktopExe));
                        }
                    }
                    catch { }
                }
            }
            SetProgress(92);

            // 6. Launch TunLink Desktop standalone window immediately!
            if (doLaunch && File.Exists(desktopExe))
            {
                AppendLog("[6/6] Đang mở phần mềm TunLink Desktop...");
                string launchArgs = !string.IsNullOrEmpty(hubUrl)
                    ? string.Format("--join \"{0}\"", hubUrl)
                    : "";
                Process.Start(new ProcessStartInfo(desktopExe, launchArgs)
                {
                    WorkingDirectory = desktopDistDir,
                    UseShellExecute = true
                });
                AppendLog("  -> Chờ dịch vụ TunLink Core sẵn sàng tại 127.0.0.1:48788 ...");
                WaitForHealth(18000);
            }

            SetProgress(100);
            AppendLog("✅ Cài đặt TunLink Desktop hoàn tất! Không cần trình duyệt web.");
            Invoke(new Action(delegate ()
            {
                _btnClose.Enabled = true;
                MessageBox.Show(
                    "Cài đặt TunLink Desktop v5.17.48 thành công!\nPhần mềm đang chạy độc lập với biểu tượng ở khay hệ thống & tự động cập nhật từ GitHub.",
                    "TunLink Desktop Setup",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Information
                );
            }));
        }

        private static string FindGitExe()
        {
            if (CommandSucceeds("git.exe", "--version")) return "git.exe";
            string pfGit = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Git", "cmd", "git.exe");
            if (File.Exists(pfGit)) return pfGit;
            string localGit = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Git", "cmd", "git.exe");
            if (File.Exists(localGit)) return localGit;
            return null;
        }

        private static void ExtractEmbeddedGz(string resName, string destPath)
        {
            var asm = Assembly.GetExecutingAssembly();
            using (var stream = asm.GetManifestResourceStream(resName))
            {
                if (stream != null)
                {
                    Directory.CreateDirectory(Path.GetDirectoryName(destPath));
                    using (var gz = new GZipStream(stream, CompressionMode.Decompress))
                    using (var fs = File.Create(destPath))
                    {
                        gz.CopyTo(fs);
                    }
                }
            }
        }

        private static void ExtractEmbeddedOrSibling(string resName, string destPath)
        {
            var asm = Assembly.GetExecutingAssembly();
            using (var stream = asm.GetManifestResourceStream(resName))
            {
                if (stream != null)
                {
                    using (var fs = File.Create(destPath))
                    {
                        stream.CopyTo(fs);
                    }
                    return;
                }
            }
            string sibling = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, resName);
            if (File.Exists(sibling))
            {
                File.Copy(sibling, destPath, true);
            }
        }

        private static string FindAdjacentRepoRoot()
        {
            string cur = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
            DirectoryInfo d = new DirectoryInfo(cur);
            for (int i = 0; i < 5 && d != null; i++)
            {
                if (File.Exists(Path.Combine(d.FullName, "src", "launcher.mjs")) &&
                    File.Exists(Path.Combine(d.FullName, "package.json")))
                {
                    return d.FullName;
                }
                d = d.Parent;
            }
            return null;
        }

        private static void CopyRepoContents(string srcDir, string dstDir)
        {
            foreach (string dirPath in Directory.GetDirectories(srcDir, "*", SearchOption.AllDirectories))
            {
                string rel = dirPath.Substring(srcDir.Length).TrimStart('\\');
                if (rel.StartsWith(".git", StringComparison.OrdinalIgnoreCase) ||
                    rel.StartsWith("data", StringComparison.OrdinalIgnoreCase) ||
                    rel.StartsWith("node_modules", StringComparison.OrdinalIgnoreCase) ||
                    rel.StartsWith(@"desktop\src-tauri\target", StringComparison.OrdinalIgnoreCase))
                    continue;
                Directory.CreateDirectory(Path.Combine(dstDir, rel));
            }
            foreach (string filePath in Directory.GetFiles(srcDir, "*.*", SearchOption.AllDirectories))
            {
                string rel = filePath.Substring(srcDir.Length).TrimStart('\\');
                if (rel.StartsWith(".git", StringComparison.OrdinalIgnoreCase) ||
                    rel.StartsWith("data", StringComparison.OrdinalIgnoreCase) ||
                    rel.StartsWith("node_modules", StringComparison.OrdinalIgnoreCase) ||
                    rel.StartsWith(@"desktop\src-tauri\target", StringComparison.OrdinalIgnoreCase))
                    continue;
                string destFile = Path.Combine(dstDir, rel);
                Directory.CreateDirectory(Path.GetDirectoryName(destFile));
                File.Copy(filePath, destFile, true);
            }
        }

        private static void DownloadAndExtractRepoZip(string targetDir)
        {
            string zipPath = Path.Combine(Path.GetTempPath(), "tunlink-main-" + Guid.NewGuid().ToString("N") + ".zip");
            string extractDir = Path.Combine(Path.GetTempPath(), "tunlink-ext-" + Guid.NewGuid().ToString("N"));
            try
            {
                using (var wc = new WebClient())
                {
                    wc.DownloadFile("https://github.com/tungstalker/tunlink/archive/refs/heads/main.zip", zipPath);
                }
                ZipFile.ExtractToDirectory(zipPath, extractDir);
                string[] dirs = Directory.GetDirectories(extractDir);
                if (dirs.Length > 0)
                {
                    CopyRepoContents(dirs[0], targetDir);
                }
            }
            finally
            {
                try { if (File.Exists(zipPath)) File.Delete(zipPath); } catch { }
                try { if (Directory.Exists(extractDir)) Directory.Delete(extractDir, true); } catch { }
            }
        }

        private static void RegisterUninstallEntry(string targetDir, string uninstallExe, string displayIcon)
        {
            try
            {
                using (var key = Registry.LocalMachine.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\TunLink"))
                {
                    if (key == null) return;
                    key.SetValue("DisplayName", "TunLink Desktop — Multi-Machine AI Swarm & Remote Portal");
                    key.SetValue("DisplayVersion", "5.17.48");
                    key.SetValue("Publisher", "TunLink");
                    key.SetValue("InstallLocation", targetDir);
                    key.SetValue("DisplayIcon", displayIcon);
                    key.SetValue("UninstallString", "\"" + uninstallExe + "\"");
                    key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                    key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                }
            }
            catch { }
        }

        private static void CreateShortcut(string lnkPath, string targetPath, string args, string workDir, string iconLoc, string desc)
        {
            try
            {
                Type t = Type.GetTypeFromProgID("WScript.Shell");
                if (t == null) return;
                object shell = Activator.CreateInstance(t);
                object sc = t.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { lnkPath });
                Type scType = sc.GetType();
                scType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, sc, new object[] { targetPath });
                if (!string.IsNullOrEmpty(args))
                    scType.InvokeMember("Arguments", BindingFlags.SetProperty, null, sc, new object[] { args });
                scType.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, sc, new object[] { workDir });
                if (!string.IsNullOrEmpty(iconLoc))
                    scType.InvokeMember("IconLocation", BindingFlags.SetProperty, null, sc, new object[] { iconLoc });
                scType.InvokeMember("Description", BindingFlags.SetProperty, null, sc, new object[] { desc });
                scType.InvokeMember("Save", BindingFlags.InvokeMethod, null, sc, null);
            }
            catch { }
        }

        private static bool CommandSucceeds(string exe, string args)
        {
            try
            {
                var p = Process.Start(new ProcessStartInfo(exe, args)
                {
                    CreateNoWindow = true,
                    UseShellExecute = false,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    WindowStyle = ProcessWindowStyle.Hidden
                });
                if (p == null) return false;
                p.WaitForExit(5000);
                return p.ExitCode == 0;
            }
            catch
            {
                return false;
            }
        }

        private static int RunCommand(string exe, string args, int timeoutMs)
        {
            try
            {
                var p = Process.Start(new ProcessStartInfo(exe, args)
                {
                    CreateNoWindow = true,
                    UseShellExecute = false,
                    WindowStyle = ProcessWindowStyle.Hidden
                });
                if (p == null) return -1;
                p.WaitForExit(timeoutMs);
                return p.ExitCode;
            }
            catch
            {
                return -1;
            }
        }

        private static void WaitForHealth(int timeoutMs)
        {
            var sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < timeoutMs)
            {
                try
                {
                    var req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:48788/api/health");
                    req.Timeout = 1200;
                    using (var resp = (HttpWebResponse)req.GetResponse())
                    {
                        if ((int)resp.StatusCode == 200) return;
                    }
                }
                catch { }
                Thread.Sleep(500);
            }
        }
    }

    internal static class TunLinkSetup
    {
        [STAThread]
        private static void Main(string[] args)
        {
            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12 | SecurityProtocolType.Tls11 | SecurityProtocolType.Tls;
            string joinUrl = "";
            for (int i = 0; i < args.Length; i++)
            {
                if (string.Equals(args[i], "--join", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                {
                    joinUrl = args[i + 1];
                    i++;
                }
            }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new SetupWizardForm(joinUrl));
        }
    }
}
