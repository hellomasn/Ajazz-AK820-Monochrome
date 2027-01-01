using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

namespace AjazzAK820Uninstaller
{
    static class Program
    {
        private const string AppName = "Ajazz AK820 Monochrome";
        private const string DisplayTitle = "Ajazz AK820 Monochrome by hellomasn";
        private const string UninstallRegKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\AjazzAK820Studio";
        private static readonly string[] LegacyNames = new string[]
        {
            "Ajazz AK820 Studio",
            "Ajazz AK820 Monochrome Studio"
        };
        private static readonly string[] LegacyShortcutNames = new string[]
        {
            "Ajazz AK820 Studio",
            "Ajazz AK820 Monochrome Studio",
            "Ajazz AK820 Monochrome Studio by hellomasn",
            "Ajazz AK820 Monochrome",
            "Ajazz AK820 Monochrome by hellomasn"
        };

        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        [STAThread]
        static void Main(string[] args)
        {
            bool silent = false;
            bool isId = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName.Equals("id", StringComparison.OrdinalIgnoreCase);
            foreach (string a in args)
            {
                if (a.Equals("--silent", StringComparison.OrdinalIgnoreCase) || a.Equals("/S", StringComparison.OrdinalIgnoreCase))
                    silent = true;
                else if (a.Equals("--lang=id", StringComparison.OrdinalIgnoreCase))
                    isId = true;
                else if (a.Equals("--lang=en", StringComparison.OrdinalIgnoreCase))
                    isId = false;
            }

            try { SetProcessDPIAware(); } catch { }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            if (!silent)
            {
                string confirmMsg = isId
                    ? "Apakah kamu yakin ingin mencopot pemasangan " + DisplayTitle + " beserta shortcut dan cache-nya?\n\n(Pengaturan yang sudah disimpan di memori keyboard tidak akan hilang.)"
                    : "Are you sure you want to uninstall " + DisplayTitle + " along with its shortcuts and local cache?\n\n(Settings already saved to your keyboard's onboard memory will remain intact.)";
                DialogResult res = MessageBox.Show(
                    confirmMsg,
                    "Uninstall " + DisplayTitle,
                    MessageBoxButtons.YesNo,
                    MessageBoxIcon.Question
                );
                if (res != DialogResult.Yes) return;
            }

            // 1. Close running app cleanly (never kill self)
            try
            {
                int selfPid = Process.GetCurrentProcess().Id;
                string[] procNames = new string[] { AppName, LegacyNames[0], LegacyNames[1], "ajazz-ak820-studio" };
                foreach (string procName in procNames)
                {
                    foreach (Process p in Process.GetProcessesByName(procName))
                    {
                        using (p)
                        {
                            if (p.Id == selfPid) continue;
                            try { p.Kill(); p.WaitForExit(3000); } catch { }
                        }
                    }
                }
                Thread.Sleep(400);
            }
            catch { }

            // 2. Delete Start Menu & Desktop shortcuts
            try
            {
                string programsDir = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
                string desktopDir = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                foreach (string lnk in LegacyShortcutNames)
                {
                    string startLnk = Path.Combine(programsDir, lnk + ".lnk");
                    if (File.Exists(startLnk)) File.Delete(startLnk);

                    string desktopLnk = Path.Combine(desktopDir, lnk + ".lnk");
                    if (File.Exists(desktopLnk)) File.Delete(desktopLnk);
                }
            }
            catch { }

            // 3. Remove Uninstall registry entry
            try
            {
                Registry.CurrentUser.DeleteSubKeyTree(UninstallRegKey, false);
            }
            catch { }

            // 4. Remove WebView2 user data cache
            try
            {
                string wvData = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "id.ajazz.ak820.studio"
                );
                if (Directory.Exists(wvData)) Directory.Delete(wvData, true);
            }
            catch { }

            // 5. Delete ONLY known application files (never delete user files!)
            string installDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            string[] appFiles = new string[]
            {
                AppName + ".exe",
                "WebView2Loader.dll",
                "selftest_output.json"
            };
            try
            {
                foreach (string name in appFiles)
                {
                    string f = Path.Combine(installDir, name);
                    if (File.Exists(f))
                    {
                        try { File.Delete(f); } catch { }
                    }
                }
            }
            catch { }

            if (!silent)
            {
                string doneMsg = isId
                    ? DisplayTitle + " berhasil dihapus sepenuhnya dari komputermu."
                    : DisplayTitle + " has been completely uninstalled from your computer.";
                string doneTitle = isId ? "Uninstall Selesai" : "Uninstall Complete";
                MessageBox.Show(
                    doneMsg,
                    doneTitle,
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Information
                );
            }

            // Self-delete uninstaller & remove install directory ONLY if empty (no /s), using env vars to avoid cmd %/%/quote injection
            try
            {
                string uninstExe = Path.Combine(installDir, "Uninstall " + AppName + ".exe");
                ProcessStartInfo psi = new ProcessStartInfo
                {
                    FileName = "cmd.exe",
                    WorkingDirectory = Path.GetTempPath(),
                    Arguments = "/d /c ping 127.0.0.1 -n 3 > nul & del /f /q \"%AJAZZ_UNINST_EXE%\" & rmdir \"%AJAZZ_INST_DIR%\"",
                    WindowStyle = ProcessWindowStyle.Hidden,
                    CreateNoWindow = true,
                    UseShellExecute = false
                };
                psi.EnvironmentVariables["AJAZZ_UNINST_EXE"] = uninstExe;
                psi.EnvironmentVariables["AJAZZ_INST_DIR"] = installDir;
                Process.Start(psi);
            }
            catch { }
        }
    }
}
