using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("TunLink Uninstaller")]
[assembly: AssemblyProduct("TunLink")]
[assembly: AssemblyVersion("5.17.47.0")]

namespace TunLinkDesktop
{
    public class UninstallForm : Form
    {
        private CheckBox _chkKeepData;
        private Button _btnUninstall;
        private Button _btnCancel;
        private Label _lblStatus;
        private string _installDir;

        public UninstallForm(string installDir)
        {
            _installDir = installDir;
            Text = "Gỡ cài đặt TunLink";
            Size = new Size(460, 230);
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            BackColor = Color.FromArgb(15, 23, 42);
            ForeColor = Color.FromArgb(226, 232, 240);

            var lblTitle = new Label();
            lblTitle.Text = "Bạn có chắc muốn gỡ cài đặt TunLink khỏi máy tính này?";
            lblTitle.Font = new Font("Segoe UI", 10.5f, FontStyle.Bold);
            lblTitle.Location = new Point(20, 20);
            lblTitle.Size = new Size(410, 28);
            Controls.Add(lblTitle);

            var lblPath = new Label();
            lblPath.Text = "Thư mục cài đặt: " + _installDir;
            lblPath.Font = new Font("Segoe UI", 8.5f);
            lblPath.ForeColor = Color.FromArgb(148, 163, 184);
            lblPath.Location = new Point(20, 52);
            lblPath.Size = new Size(410, 22);
            Controls.Add(lblPath);

            _chkKeepData = new CheckBox();
            _chkKeepData.Text = "Giữ lại cấu hình & dữ liệu Swarm (thư mục data/)";
            _chkKeepData.Checked = true;
            _chkKeepData.Location = new Point(20, 86);
            _chkKeepData.Size = new Size(400, 24);
            Controls.Add(_chkKeepData);

            _lblStatus = new Label();
            _lblStatus.Text = "";
            _lblStatus.Location = new Point(20, 118);
            _lblStatus.Size = new Size(410, 22);
            _lblStatus.ForeColor = Color.FromArgb(56, 189, 248);
            Controls.Add(_lblStatus);

            _btnUninstall = new Button();
            _btnUninstall.Text = "Gỡ cài đặt";
            _btnUninstall.BackColor = Color.FromArgb(220, 38, 38);
            _btnUninstall.ForeColor = Color.White;
            _btnUninstall.FlatStyle = FlatStyle.Flat;
            _btnUninstall.Location = new Point(210, 148);
            _btnUninstall.Size = new Size(108, 32);
            _btnUninstall.Click += OnUninstallClick;
            Controls.Add(_btnUninstall);

            _btnCancel = new Button();
            _btnCancel.Text = "Hủy";
            _btnCancel.BackColor = Color.FromArgb(51, 65, 85);
            _btnCancel.ForeColor = Color.White;
            _btnCancel.FlatStyle = FlatStyle.Flat;
            _btnCancel.Location = new Point(328, 148);
            _btnCancel.Size = new Size(96, 32);
            _btnCancel.Click += delegate { Close(); };
            Controls.Add(_btnCancel);
        }

        private void OnUninstallClick(object sender, EventArgs e)
        {
            _btnUninstall.Enabled = false;
            _lblStatus.Text = "Đang dừng TunLink và dọn dẹp hệ thống...";
            Application.DoEvents();

            RunQuiet("taskkill.exe", "/F /IM TunLink-Desktop.exe /T");
            RunQuiet("taskkill.exe", "/F /IM TunLink.exe /T");
            RunQuiet("powershell.exe", "-NoProfile -Command \"Get-CimInstance Win32_Process -Filter \\\"Name='node.exe'\\\" | Where-Object { $_.CommandLine -like '*tunlink*' -or $_.CommandLine -like '*launcher.mjs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }\"");

            string appRuntimeDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "TunLink", "app-runtime");
            try { if (Directory.Exists(appRuntimeDir)) Directory.Delete(appRuntimeDir, true); } catch { }

            RunQuiet("schtasks.exe", "/Delete /TN \"TunLink\" /F");
            RunQuiet("netsh.exe", "advfirewall firewall delete rule name=\"TunLink HTTP (LAN)\"");
            RunQuiet("netsh.exe", "advfirewall firewall delete rule name=\"TunLink Discovery (LAN)\"");

            try
            {
                using (var rk = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run", true))
                {
                    if (rk != null) rk.DeleteValue("TunLink", false);
                }
            }
            catch { }

            try
            {
                Registry.LocalMachine.DeleteSubKeyTree(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\TunLink", false);
            }
            catch { }

            TryDeleteFile(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "TunLink.lnk"));
            TryDeleteFile(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonDesktopDirectory), "TunLink.lnk"));
            string startMenuDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonPrograms), "TunLink");
            try { if (Directory.Exists(startMenuDir)) Directory.Delete(startMenuDir, true); } catch { }

            bool keepData = _chkKeepData.Checked;
            string dataBackup = "";
            string dataPath = Path.Combine(_installDir, "data");
            if (keepData && Directory.Exists(dataPath))
            {
                dataBackup = Path.Combine(Path.GetTempPath(), "TunLink-Data-Backup-" + DateTime.Now.ToString("yyyyMMddHHmmss"));
                try { Directory.Move(dataPath, dataBackup); } catch { dataBackup = ""; }
            }

            // Schedule self-cleanup after exit using ping + rmdir
            string cmdArg = string.Format("/c ping 127.0.0.1 -n 3 >nul & rmdir /s /q \"{0}\"", _installDir);
            if (!string.IsNullOrEmpty(dataBackup))
            {
                cmdArg += string.Format(" & mkdir \"{0}\" & move \"{1}\" \"{2}\"", _installDir, dataBackup, dataPath);
            }
            try
            {
                Process.Start(new ProcessStartInfo("cmd.exe", cmdArg)
                {
                    CreateNoWindow = true,
                    UseShellExecute = false,
                    WindowStyle = ProcessWindowStyle.Hidden
                });
            }
            catch { }

            MessageBox.Show(
                keepData
                    ? "Đã gỡ cài đặt TunLink. Thư mục data/ được giữ nguyên."
                    : "Đã gỡ cài đặt hoàn toàn TunLink khỏi máy tính.",
                "TunLink Uninstaller",
                MessageBoxButtons.OK,
                MessageBoxIcon.Information
            );
            Close();
        }

        private static void TryDeleteFile(string path)
        {
            try { if (File.Exists(path)) File.Delete(path); } catch { }
        }

        private static void RunQuiet(string exe, string args)
        {
            try
            {
                var p = Process.Start(new ProcessStartInfo(exe, args)
                {
                    CreateNoWindow = true,
                    UseShellExecute = false,
                    WindowStyle = ProcessWindowStyle.Hidden
                });
                if (p != null) p.WaitForExit(8000);
            }
            catch { }
        }
    }

    internal static class TunLinkUninstall
    {
        [STAThread]
        private static void Main()
        {
            string dir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new UninstallForm(dir));
        }
    }
}
