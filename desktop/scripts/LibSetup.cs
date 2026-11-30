using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("Lib Setup")]
[assembly: AssemblyDescription("Lib Desktop Installer")]
[assembly: AssemblyCompany("Lib")]
[assembly: AssemblyProduct("Lib")]
[assembly: AssemblyVersion("1.0.6.0")]
[assembly: AssemblyFileVersion("1.0.6.0")]

internal static class LibSetupProgram
{
    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    [DllImport("gdi32.dll")]
    private static extern IntPtr CreateRoundRectRgn(int x1, int y1, int x2, int y2, int cx, int cy);

    [STAThread]
    private static int Main(string[] args)
    {
        bool silent = false;
        bool noLaunch = false;
        bool noStop = false;
        bool relaunch = false;
        int waitPid = 0;
        string customInstallDir = null;
        string cleanupDir = null;

        foreach (string raw in args)
        {
            if (string.Equals(raw, "--silent", StringComparison.OrdinalIgnoreCase) || string.Equals(raw, "/S", StringComparison.OrdinalIgnoreCase))
                silent = true;
            else if (string.Equals(raw, "--no-launch", StringComparison.OrdinalIgnoreCase))
                noLaunch = true;
            else if (string.Equals(raw, "--no-stop", StringComparison.OrdinalIgnoreCase))
                noStop = true;
            else if (string.Equals(raw, "--relaunch", StringComparison.OrdinalIgnoreCase))
                relaunch = true;
            else if (raw.StartsWith("--wait-pid=", StringComparison.OrdinalIgnoreCase))
                int.TryParse(raw.Substring("--wait-pid=".Length), out waitPid);
            else if (raw.StartsWith("--install-dir=", StringComparison.OrdinalIgnoreCase))
                customInstallDir = raw.Substring("--install-dir=".Length).Trim('"');
            else if (raw.StartsWith("--cleanup-dir=", StringComparison.OrdinalIgnoreCase))
                cleanupDir = raw.Substring("--cleanup-dir=".Length).Trim('"');
        }

        string installDir = !string.IsNullOrWhiteSpace(customInstallDir)
            ? Path.GetFullPath(customInstallDir)
            : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Lib");

        bool shouldLaunch = silent ? relaunch && !noLaunch : !noLaunch;

        if (silent)
        {
            try
            {
                RunInstall(installDir, waitPid, cleanupDir, shouldLaunch, !noStop, null);
                return 0;
            }
            catch
            {
                return 1;
            }
        }

        try { SetProcessDPIAware(); } catch { }
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);

        using (InstallerForm form = new InstallerForm(installDir, waitPid, cleanupDir, shouldLaunch, !noStop))
        {
            Application.Run(form);
            return form.ExitCode;
        }
    }

    internal static string ReadEmbeddedVersion()
    {
        try
        {
            using (Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream("LibVersion.txt"))
            {
                if (s == null) return "1.0.6";
                using (StreamReader r = new StreamReader(s))
                {
                    return r.ReadToEnd().Trim();
                }
            }
        }
        catch
        {
            return "1.0.6";
        }
    }

    internal static void RunInstall(string installDir, int waitPid, string cleanupDir, bool launchAfter, bool stopRunning, Action<int, string> onProgress)
    {
        string version = ReadEmbeddedVersion();
        if (onProgress != null) onProgress(4, "Preparing installation…");

        if (waitPid > 0)
        {
            for (int i = 0; i < 120; i++)
            {
                try
                {
                    Process p = Process.GetProcessById(waitPid);
                    if (p.HasExited) break;
                }
                catch
                {
                    break;
                }
                Thread.Sleep(250);
            }
        }

        string targetExe = Path.Combine(installDir, "Lib.exe");
        if (stopRunning)
        {
            StopOurLibInstances(targetExe);
        }

        Directory.CreateDirectory(installDir);

        string appSubDir = Path.Combine(installDir, "resources", "app");
        if (Directory.Exists(appSubDir))
        {
            try { Directory.Delete(appSubDir, true); } catch { }
        }

        using (Stream resStream = Assembly.GetExecutingAssembly().GetManifestResourceStream("LibPayload.zip"))
        {
            if (resStream == null)
                throw new InvalidOperationException("Embedded LibPayload.zip is missing.");

            using (ZipArchive archive = new ZipArchive(resStream, ZipArchiveMode.Read))
            {
                int total = Math.Max(1, archive.Entries.Count);
                int done = 0;
                string fullInstallRoot = Path.GetFullPath(installDir);
                if (!fullInstallRoot.EndsWith(Path.DirectorySeparatorChar.ToString()))
                    fullInstallRoot += Path.DirectorySeparatorChar;

                foreach (ZipArchiveEntry entry in archive.Entries)
                {
                    done++;
                    if (string.IsNullOrEmpty(entry.Name)) continue;

                    string rel = entry.FullName.Replace('/', Path.DirectorySeparatorChar);
                    string destPath = Path.GetFullPath(Path.Combine(installDir, rel));
                    if (!destPath.StartsWith(fullInstallRoot, StringComparison.OrdinalIgnoreCase))
                        continue;

                    string parent = Path.GetDirectoryName(destPath);
                    if (!string.IsNullOrEmpty(parent))
                        Directory.CreateDirectory(parent);

                    for (int attempt = 0; attempt < 8; attempt++)
                    {
                        try
                        {
                            entry.ExtractToFile(destPath, true);
                            break;
                        }
                        catch
                        {
                            if (attempt == 7) throw;
                            Thread.Sleep(250);
                        }
                    }

                    int pct = 8 + (int)Math.Round(done * 80.0 / total);
                    if (onProgress != null) onProgress(pct, string.Format("Installing Lib v{0}…", version));
                }
            }
        }

        if (onProgress != null) onProgress(92, "Creating shortcuts…");
        CreateShortcutsAndRegistry(installDir, targetExe, version);

        if (!string.IsNullOrWhiteSpace(cleanupDir) && Directory.Exists(cleanupDir))
        {
            try { Directory.Delete(cleanupDir, true); } catch { }
        }

        if (onProgress != null) onProgress(100, "Launching Lib…");

        if (launchAfter && File.Exists(targetExe))
        {
            ProcessStartInfo psi = new ProcessStartInfo
            {
                FileName = targetExe,
                WorkingDirectory = installDir,
                UseShellExecute = true
            };
            Process.Start(psi);
        }
    }

    private static bool IsOurLibExecutable(string modPath, string normalizedTarget)
    {
        if (string.IsNullOrEmpty(modPath)) return false;
        string full = Path.GetFullPath(modPath);
        if (string.Equals(full, normalizedTarget, StringComparison.OrdinalIgnoreCase)) return true;
        string dir = Path.GetDirectoryName(full);
        if (string.IsNullOrEmpty(dir)) return false;
        return File.Exists(Path.Combine(dir, "resources", "app", "main.mjs"))
            && File.Exists(Path.Combine(dir, "resources", "app", "updater.mjs"));
    }

    private static void StopOurLibInstances(string exactExePath)
    {
        string normalizedTarget = Path.GetFullPath(exactExePath);

        foreach (Process proc in Process.GetProcessesByName("Lib"))
        {
            using (proc)
            {
                try
                {
                    if (proc.Id == Process.GetCurrentProcess().Id) continue;
                    string modPath = proc.MainModule != null ? proc.MainModule.FileName : null;
                    if (!IsOurLibExecutable(modPath, normalizedTarget))
                        continue;

                    try { proc.CloseMainWindow(); } catch { }
                    if (!proc.WaitForExit(1500))
                    {
                        proc.Kill();
                        proc.WaitForExit(3000);
                    }
                }
                catch
                {
                    // Ignore inaccessible or already-exited child processes
                }
            }
        }
    }

    private static void CreateShortcutsAndRegistry(string installDir, string targetExe, string version)
    {
        try
        {
            string startMenuDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs));
            CreateShortcut(Path.Combine(startMenuDir, "Lib.lnk"), targetExe, installDir);

            string desktopDir = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
            CreateShortcut(Path.Combine(desktopDir, "Lib.lnk"), targetExe, installDir);
        }
        catch { }

        try
        {
            string uninstallCmd = Path.Combine(installDir, "Uninstall Lib.cmd");
            string script = string.Join("\r\n", new[]
            {
                "@echo off",
                "setlocal",
                "set \"DIR=%~dp0\"",
                "if \"%DIR:~-1%\"==\"\\\" set \"DIR=%DIR:~0,-1%\"",
                "del /f /q \"%APPDATA%\\Microsoft\\Windows\\Start Menu\\Programs\\Lib.lnk\" >nul 2>&1",
                "del /f /q \"%USERPROFILE%\\Desktop\\Lib.lnk\" >nul 2>&1",
                "reg delete \"HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Lib\" /f >nul 2>&1",
                "start \"\" /b cmd /c \"ping 127.0.0.1 -n 2 >nul & rmdir /s /q \"\"%DIR%\"\"\"",
                "exit /b 0"
            });
            File.WriteAllText(uninstallCmd, script);

            using (RegistryKey key = Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\Lib"))
            {
                if (key != null)
                {
                    key.SetValue("DisplayName", "Lib");
                    key.SetValue("DisplayVersion", version);
                    key.SetValue("Publisher", "Lib");
                    key.SetValue("DisplayIcon", targetExe);
                    key.SetValue("InstallLocation", installDir);
                    key.SetValue("UninstallString", "\"" + uninstallCmd + "\"");
                    key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                    key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                }
            }
        }
        catch { }
    }

    private static void CreateShortcut(string shortcutPath, string targetExe, string workingDir)
    {
        Type shellType = Type.GetTypeFromProgID("WScript.Shell");
        if (shellType == null) return;
        object shell = Activator.CreateInstance(shellType);
        object shortcut = shellType.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { shortcutPath });
        Type scType = shortcut.GetType();
        scType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, shortcut, new object[] { targetExe });
        scType.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, shortcut, new object[] { workingDir });
        scType.InvokeMember("IconLocation", BindingFlags.SetProperty, null, shortcut, new object[] { targetExe + ",0" });
        scType.InvokeMember("Description", BindingFlags.SetProperty, null, shortcut, new object[] { "Lib — Personal Study Library" });
        scType.InvokeMember("Save", BindingFlags.InvokeMethod, null, shortcut, null);
    }

    private sealed class InstallerForm : Form
    {
        private readonly Label _statusLabel;
        private readonly Panel _barTrack;
        private readonly Panel _barFill;
        private readonly string _installDir;
        private readonly int _waitPid;
        private readonly string _cleanupDir;
        private readonly bool _launchAfter;
        private readonly bool _stopRunning;
        public int ExitCode { get; private set; }

        public InstallerForm(string installDir, int waitPid, string cleanupDir, bool launchAfter, bool stopRunning)
        {
            _installDir = installDir;
            _waitPid = waitPid;
            _cleanupDir = cleanupDir;
            _launchAfter = launchAfter;
            _stopRunning = stopRunning;

            string ver = ReadEmbeddedVersion();
            Text = "Lib Setup";
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(13, 14, 16);
            ForeColor = Color.FromArgb(242, 244, 247);
            ClientSize = new Size(380, 128);
            ShowInTaskbar = true;

            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }
            try { Region = Region.FromHrgn(CreateRoundRectRgn(0, 0, Width, Height, 18, 18)); } catch { }

            Label titleLabel = new Label
            {
                Text = "Lib",
                Font = new Font("Segoe UI Semibold", 15f, FontStyle.Bold),
                ForeColor = Color.FromArgb(244, 244, 246),
                AutoSize = true,
                Location = new Point(26, 22)
            };

            _statusLabel = new Label
            {
                Text = string.Format("Installing Lib v{0}…", ver),
                Font = new Font("Segoe UI", 9.5f, FontStyle.Regular),
                ForeColor = Color.FromArgb(161, 161, 170),
                AutoSize = false,
                Size = new Size(328, 22),
                Location = new Point(26, 56)
            };

            _barTrack = new Panel
            {
                BackColor = Color.FromArgb(39, 39, 42),
                Location = new Point(26, 90),
                Size = new Size(328, 6)
            };

            _barFill = new Panel
            {
                BackColor = Color.FromArgb(244, 244, 245),
                Location = new Point(0, 0),
                Size = new Size(16, 6)
            };
            _barTrack.Controls.Add(_barFill);

            Controls.Add(titleLabel);
            Controls.Add(_statusLabel);
            Controls.Add(_barTrack);

            Shown += OnShown;
        }

        private void OnShown(object sender, EventArgs e)
        {
            Thread worker = new Thread(() =>
            {
                try
                {
                    RunInstall(_installDir, _waitPid, _cleanupDir, _launchAfter, _stopRunning, UpdateProgress);
                    ExitCode = 0;
                    BeginInvoke((Action)(() => Close()));
                }
                catch (Exception ex)
                {
                    ExitCode = 1;
                    BeginInvoke((Action)(() =>
                    {
                        MessageBox.Show(this, ex.Message, "Lib Setup Error", MessageBoxButtons.OK, MessageBoxIcon.Error);
                        Close();
                    }));
                }
            })
            {
                IsBackground = true
            };
            worker.Start();
        }

        private void UpdateProgress(int pct, string text)
        {
            if (IsDisposed || !IsHandleCreated) return;
            try
            {
                BeginInvoke((Action)(() =>
                {
                    int clamped = Math.Max(4, Math.Min(100, pct));
                    _barFill.Width = (int)Math.Round(_barTrack.Width * (clamped / 100.0));
                    if (!string.IsNullOrEmpty(text)) _statusLabel.Text = text;
                }));
            }
            catch { }
        }
    }
}
