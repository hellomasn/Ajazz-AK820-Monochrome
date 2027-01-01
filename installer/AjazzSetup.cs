using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

namespace AjazzAK820Setup
{
    static class Program
    {
        public const string AppName = "Ajazz AK820 Monochrome";
        public const string DisplayTitle = "Ajazz AK820 Monochrome by hellomasn";
        public const string AppVersion = "2.1.55";
        public const string Publisher = "hellomasn";
        public const string UninstallRegKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\AjazzAK820Studio";
        public const string PayloadResourceName = "AjazzSetup.payload.zip";
        public const string LogoResourceName = "AjazzSetup.logo.png";

        public static readonly string[] LegacyAppNames = new string[]
        {
            "Ajazz AK820 Studio",
            "Ajazz AK820 Monochrome Studio"
        };

        public static readonly string[] LegacyShortcutNames = new string[]
        {
            "Ajazz AK820 Studio",
            "Ajazz AK820 Monochrome Studio",
            "Ajazz AK820 Monochrome Studio by hellomasn",
            "Ajazz AK820 Monochrome"
        };

        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        [STAThread]
        static void Main(string[] args)
        {
            bool silent = false;
            bool noLaunch = false;
            bool createDesktop = false;
            string customDir = null;
            foreach (string a in args)
            {
                if (a.Equals("--silent", StringComparison.OrdinalIgnoreCase) || a.Equals("/S", StringComparison.OrdinalIgnoreCase))
                    silent = true;
                else if (a.Equals("--no-launch", StringComparison.OrdinalIgnoreCase))
                    noLaunch = true;
                else if (a.Equals("--desktop", StringComparison.OrdinalIgnoreCase))
                    createDesktop = true;
                else if (a.StartsWith("--dir=", StringComparison.OrdinalIgnoreCase) && a.Length > 6)
                    customDir = a.Substring(6).Trim('"');
            }

            if (silent)
            {
                try
                {
                    string installDir = !string.IsNullOrWhiteSpace(customDir)
                        ? NormalizeInstallDir(customDir)
                        : GetExistingInstallDirOrDefault();
                    InstallCore(installDir, true, createDesktop, null);
                    if (!noLaunch)
                    {
                        string exe = Path.Combine(installDir, AppName + ".exe");
                        if (File.Exists(exe)) Process.Start(new ProcessStartInfo { FileName = exe, WorkingDirectory = installDir, UseShellExecute = true });
                    }
                }
                catch (Exception ex)
                {
                    Environment.ExitCode = 1;
                    try { File.WriteAllText(Path.Combine(Path.GetTempPath(), "ajazz_setup_err.txt"), ex.ToString()); } catch { }
                }
                return;
            }

            try { SetProcessDPIAware(); } catch { }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new SetupForm());
        }

        public static string GetDefaultInstallDir()
        {
            return Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Programs",
                AppName
            );
        }

        public static string GetExistingInstallDirOrDefault()
        {
            try
            {
                using (RegistryKey rk = Registry.CurrentUser.OpenSubKey(UninstallRegKey))
                {
                    if (rk != null)
                    {
                        string loc = rk.GetValue("InstallLocation") as string;
                        if (!string.IsNullOrWhiteSpace(loc))
                        {
                            string norm = NormalizeInstallDir(loc);
                            if (Directory.Exists(norm)) return norm;
                        }
                    }
                }
            }
            catch { }
            return GetDefaultInstallDir();
        }

        public static bool IsWebView2Installed()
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
                    using (RegistryKey rk = Registry.LocalMachine.OpenSubKey(k))
                    {
                        if (rk != null && rk.GetValue("pv") != null) return true;
                    }
                    using (RegistryKey rk = Registry.CurrentUser.OpenSubKey(k))
                    {
                        if (rk != null && rk.GetValue("pv") != null) return true;
                    }
                }
                catch { }
            }
            return false;
        }

        public static string NormalizeInstallDir(string rawPath)
        {
            if (string.IsNullOrWhiteSpace(rawPath))
                throw new InvalidOperationException("Destination folder cannot be empty.");

            string full = Path.GetFullPath(rawPath.Trim()).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            string root = (Path.GetPathRoot(full) ?? string.Empty).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            if (string.IsNullOrEmpty(full) || string.Equals(full, root, StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("Destination folder cannot be a drive root.");

            string winDir = Environment.GetFolderPath(Environment.SpecialFolder.Windows).TrimEnd(Path.DirectorySeparatorChar);
            if (!string.IsNullOrEmpty(winDir) &&
                (string.Equals(full, winDir, StringComparison.OrdinalIgnoreCase) ||
                 full.StartsWith(winDir + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)))
                throw new InvalidOperationException("Destination folder cannot be inside the Windows directory.");

            if (!string.Equals(Path.GetFileName(full), AppName, StringComparison.OrdinalIgnoreCase))
            {
                string[] protectedParents = new string[]
                {
                    Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments),
                    Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
                    Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
                    Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86)
                };
                bool isProtectedParent = false;
                foreach (string pp in protectedParents)
                {
                    if (!string.IsNullOrEmpty(pp) &&
                        string.Equals(full, pp.TrimEnd(Path.DirectorySeparatorChar), StringComparison.OrdinalIgnoreCase))
                    {
                        isProtectedParent = true;
                        break;
                    }
                }

                bool hasForeignEntries = false;
                if (Directory.Exists(full))
                {
                    foreach (string entry in Directory.GetFileSystemEntries(full))
                    {
                        string name = Path.GetFileName(entry);
                        if (!string.Equals(name, AppName + ".exe", StringComparison.OrdinalIgnoreCase) &&
                            !string.Equals(name, "WebView2Loader.dll", StringComparison.OrdinalIgnoreCase) &&
                            !string.Equals(name, "Uninstall " + AppName + ".exe", StringComparison.OrdinalIgnoreCase) &&
                            !string.Equals(name, "selftest_output.json", StringComparison.OrdinalIgnoreCase))
                        {
                            hasForeignEntries = true;
                            break;
                        }
                    }
                }

                if (isProtectedParent || hasForeignEntries)
                {
                    full = Path.Combine(full, AppName);
                }
            }

            return full;
        }

        public static void InstallCore(string installDir, bool createStartMenu, bool createDesktop, Action<int, string> progress)
        {
            installDir = NormalizeInstallDir(installDir);
            string fullInstallPrefix = installDir.TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;

            if (progress != null) progress(10, "closing");
            try
            {
                int selfPid = Process.GetCurrentProcess().Id;
                foreach (string procName in new string[] { AppName, LegacyAppNames[0], LegacyAppNames[1], "ajazz-ak820-studio" })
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
                Thread.Sleep(300);
            }
            catch { }

            if (progress != null) progress(30, "preparing");
            Directory.CreateDirectory(installDir);

            if (progress != null) progress(55, "extracting");
            long totalBytes = 0;
            Assembly asm = Assembly.GetExecutingAssembly();
            using (Stream stream = asm.GetManifestResourceStream(PayloadResourceName))
            {
                if (stream == null)
                    throw new InvalidOperationException("Internal installer payload is missing.");

                using (ZipArchive archive = new ZipArchive(stream, ZipArchiveMode.Read))
                {
                    foreach (ZipArchiveEntry entry in archive.Entries)
                    {
                        if (string.IsNullOrEmpty(entry.Name)) continue;
                        string destPath = Path.GetFullPath(Path.Combine(installDir, entry.FullName.Replace('/', Path.DirectorySeparatorChar)));
                        if (!destPath.StartsWith(fullInstallPrefix, StringComparison.OrdinalIgnoreCase))
                            throw new InvalidOperationException("Invalid installer archive entry: " + entry.FullName);
                        string destParent = Path.GetDirectoryName(destPath);
                        if (!string.IsNullOrEmpty(destParent)) Directory.CreateDirectory(destParent);

                        using (Stream entryStream = entry.Open())
                        using (FileStream fs = new FileStream(destPath, FileMode.Create, FileAccess.Write, FileShare.None))
                        {
                            entryStream.CopyTo(fs);
                        }
                        totalBytes += entry.Length;
                    }
                }
            }

            string exePath = Path.Combine(installDir, AppName + ".exe");
            string uninstPath = Path.Combine(installDir, "Uninstall " + AppName + ".exe");

            // Remove legacy shortcuts to prevent duplicates
            try
            {
                string programsDir = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
                string desktopDir = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                foreach (string oldName in LegacyShortcutNames)
                {
                    string p1 = Path.Combine(programsDir, oldName + ".lnk");
                    if (File.Exists(p1)) try { File.Delete(p1); } catch { }
                    string p2 = Path.Combine(desktopDir, oldName + ".lnk");
                    if (File.Exists(p2)) try { File.Delete(p2); } catch { }
                }
            }
            catch { }

            // Clean up ONLY known legacy app files in previous install folders (never touches WebView2 user data)
            try
            {
                string programsRoot = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "Programs"
                );
                string targetFull = Path.GetFullPath(installDir).TrimEnd(Path.DirectorySeparatorChar);
                foreach (string legacy in LegacyAppNames)
                {
                    string legacyDir = Path.Combine(programsRoot, legacy);
                    if (string.Equals(Path.GetFullPath(legacyDir).TrimEnd(Path.DirectorySeparatorChar), targetFull, StringComparison.OrdinalIgnoreCase))
                        continue;
                    if (!Directory.Exists(legacyDir)) continue;

                    string[] legacyFiles = new string[]
                    {
                        legacy + ".exe",
                        "WebView2Loader.dll",
                        "Uninstall " + legacy + ".exe",
                        "selftest_output.json"
                    };
                    foreach (string lf in legacyFiles)
                    {
                        string fp = Path.Combine(legacyDir, lf);
                        if (File.Exists(fp)) try { File.Delete(fp); } catch { }
                    }
                    if (Directory.GetFileSystemEntries(legacyDir).Length == 0)
                    {
                        try { Directory.Delete(legacyDir, false); } catch { }
                    }
                }
            }
            catch { }

            if (progress != null) progress(80, "shortcuts");
            if (createStartMenu)
            {
                string startLnk = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.Programs),
                    DisplayTitle + ".lnk"
                );
                CreateShortcut(startLnk, exePath, installDir, DisplayTitle);
            }

            if (createDesktop)
            {
                string desktopLnk = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
                    DisplayTitle + ".lnk"
                );
                CreateShortcut(desktopLnk, exePath, installDir, DisplayTitle);
            }

            if (progress != null) progress(92, "registering");
            using (RegistryKey key = Registry.CurrentUser.CreateSubKey(UninstallRegKey))
            {
                if (key != null)
                {
                    key.SetValue("DisplayName", DisplayTitle, RegistryValueKind.String);
                    key.SetValue("DisplayVersion", AppVersion, RegistryValueKind.String);
                    key.SetValue("Publisher", Publisher, RegistryValueKind.String);
                    key.SetValue("DisplayIcon", exePath, RegistryValueKind.String);
                    key.SetValue("InstallLocation", installDir, RegistryValueKind.String);
                    key.SetValue("UninstallString", "\"" + uninstPath + "\"", RegistryValueKind.String);
                    key.SetValue("QuietUninstallString", "\"" + uninstPath + "\" --silent", RegistryValueKind.String);
                    key.SetValue("InstallDate", DateTime.Now.ToString("yyyyMMdd"), RegistryValueKind.String);
                    key.SetValue("EstimatedSize", (int)Math.Max(1, totalBytes / 1024), RegistryValueKind.DWord);
                    key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                    key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                }
            }

            if (progress != null) progress(100, "done");
        }

        private static void CreateShortcut(string shortcutPath, string targetPath, string workingDir, string description)
        {
            Type shellType = Type.GetTypeFromProgID("WScript.Shell");
            if (shellType == null) return;
            object shell = null;
            object shortcut = null;
            try
            {
                shell = Activator.CreateInstance(shellType);
                shortcut = shellType.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { shortcutPath });
                Type scType = shortcut.GetType();
                scType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, shortcut, new object[] { targetPath });
                scType.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, shortcut, new object[] { workingDir });
                scType.InvokeMember("IconLocation", BindingFlags.SetProperty, null, shortcut, new object[] { targetPath + ",0" });
                scType.InvokeMember("Description", BindingFlags.SetProperty, null, shortcut, new object[] { description });
                scType.InvokeMember("Save", BindingFlags.InvokeMethod, null, shortcut, null);
            }
            finally
            {
                if (shortcut != null && Marshal.IsComObject(shortcut)) Marshal.FinalReleaseComObject(shortcut);
                if (shell != null && Marshal.IsComObject(shell)) Marshal.FinalReleaseComObject(shell);
            }
        }
    }

    static class DrawUtil
    {
        public static GraphicsPath RoundedRect(RectangleF r, float radius)
        {
            GraphicsPath path = new GraphicsPath();
            float d = radius * 2f;
            if (d <= 0.1f)
            {
                path.AddRectangle(r);
                return path;
            }
            if (d > r.Width) d = r.Width;
            if (d > r.Height) d = r.Height;
            path.AddArc(r.X, r.Y, d, d, 180, 90);
            path.AddArc(r.Right - d, r.Y, d, d, 270, 90);
            path.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
            path.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
            path.CloseFigure();
            return path;
        }

        public static void DrawGlobeIcon(Graphics g, float x, float y, float sz, Color color, float stroke)
        {
            using (Pen p = new Pen(color, stroke))
            {
                p.StartCap = LineCap.Round;
                p.EndCap = LineCap.Round;
                g.DrawEllipse(p, x, y, sz, sz);
                g.DrawEllipse(p, x + sz * 0.27f, y, sz * 0.46f, sz);
                g.DrawLine(p, x + sz * 0.05f, y + sz * 0.5f, x + sz * 0.95f, y + sz * 0.5f);
            }
        }

        public static void DrawFolderIcon(Graphics g, float x, float y, float sz, Color color, float stroke)
        {
            using (Pen p = new Pen(color, stroke))
            {
                p.LineJoin = LineJoin.Round;
                p.StartCap = LineCap.Round;
                p.EndCap = LineCap.Round;
                GraphicsPath path = new GraphicsPath();
                float r = sz * 0.12f;
                path.AddLine(x + r, y + sz * 0.18f, x + sz * 0.39f, y + sz * 0.18f);
                path.AddLine(x + sz * 0.39f, y + sz * 0.18f, x + sz * 0.50f, y + sz * 0.32f);
                path.AddLine(x + sz * 0.50f, y + sz * 0.32f, x + sz - r, y + sz * 0.32f);
                path.AddArc(x + sz - r * 2f, y + sz * 0.32f, r * 2f, r * 2f, 270, 90);
                path.AddLine(x + sz, y + sz * 0.32f + r, x + sz, y + sz * 0.86f - r);
                path.AddArc(x + sz - r * 2f, y + sz * 0.86f - r * 2f, r * 2f, r * 2f, 0, 90);
                path.AddLine(x + sz - r, y + sz * 0.86f, x + r, y + sz * 0.86f);
                path.AddArc(x, y + sz * 0.86f - r * 2f, r * 2f, r * 2f, 90, 90);
                path.AddLine(x, y + sz * 0.86f - r, x, y + sz * 0.18f + r);
                path.AddArc(x, y + sz * 0.18f, r * 2f, r * 2f, 180, 90);
                path.CloseFigure();
                g.DrawPath(p, path);
                path.Dispose();
            }
        }

        public static void DrawSlidersIcon(Graphics g, float x, float y, float sz, Color color, float stroke)
        {
            using (Pen p = new Pen(color, stroke))
            {
                p.StartCap = LineCap.Round;
                p.EndCap = LineCap.Round;
                float y1 = y + sz * 0.24f;
                float y2 = y + sz * 0.52f;
                float y3 = y + sz * 0.80f;
                g.DrawLine(p, x, y1, x + sz, y1);
                g.DrawLine(p, x, y2, x + sz, y2);
                g.DrawLine(p, x, y3, x + sz, y3);
                float[] kx = new float[] { x + sz * 0.32f, x + sz * 0.68f, x + sz * 0.44f };
                float[] ky = new float[] { y1, y2, y3 };
                float d = Math.Max(3f, sz * 0.22f);
                using (SolidBrush br = new SolidBrush(Color.FromArgb(22, 22, 22)))
                {
                    for (int i = 0; i < 3; i++)
                    {
                        g.FillEllipse(br, kx[i] - d / 2f, ky[i] - d / 2f, d, d);
                        g.DrawEllipse(p, kx[i] - d / 2f, ky[i] - d / 2f, d, d);
                    }
                }
            }
        }
    }

    class MonoButton : Control
    {
        public bool IsPrimary { get; set; }
        public bool IsClose { get; set; }
        public bool IsWindowGlyph { get; set; }
        public bool IsMinimize { get; set; }
        public bool HasGlobeIcon { get; set; }
        public float ScaleFactor { get; set; }
        public int CornerRadius { get; set; }
        public Color IdleBack { get; set; }
        public Color HoverBack { get; set; }
        public Color IdleBorder { get; set; }
        public Color HoverBorder { get; set; }
        public Color IdleFore { get; set; }
        public Color HoverFore { get; set; }
        public bool DrawBorder { get; set; }
        private bool _hover;
        private bool _pressed;

        public MonoButton()
        {
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
            BackColor = Color.FromArgb(16, 16, 16);
            Cursor = Cursors.Hand;
            ScaleFactor = 1f;
            CornerRadius = 6;
            DrawBorder = true;
            IdleBack = Color.FromArgb(30, 30, 30);
            HoverBack = Color.FromArgb(44, 44, 44);
            IdleBorder = Color.FromArgb(92, 92, 92);
            HoverBorder = Color.FromArgb(124, 124, 124);
            IdleFore = Color.FromArgb(230, 230, 230);
            HoverFore = Color.White;
        }

        protected override void OnMouseEnter(EventArgs e) { _hover = true; Invalidate(); base.OnMouseEnter(e); }
        protected override void OnMouseLeave(EventArgs e) { _hover = false; _pressed = false; Invalidate(); base.OnMouseLeave(e); }
        protected override void OnMouseDown(MouseEventArgs e) { if (e.Button == MouseButtons.Left) { _pressed = true; Invalidate(); } base.OnMouseDown(e); }
        protected override void OnMouseUp(MouseEventArgs e) { _pressed = false; Invalidate(); base.OnMouseUp(e); }
        protected override void OnEnabledChanged(EventArgs e) { Cursor = Enabled ? Cursors.Hand : Cursors.Default; Invalidate(); base.OnEnabledChanged(e); }
        protected override void OnTextChanged(EventArgs e) { Invalidate(); base.OnTextChanged(e); }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.Clear(BackColor);
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;

            Color bg = !Enabled ? Color.FromArgb(IdleBack.R / 2 + 12, IdleBack.G / 2 + 12, IdleBack.B / 2 + 12)
                : IsClose && _hover ? Color.FromArgb(196, 43, 28)
                : _hover ? HoverBack : IdleBack;
            if (_pressed && Enabled && !IsClose)
                bg = IsPrimary ? Color.FromArgb(218, 218, 218) : Color.FromArgb(Math.Max(0, bg.R - 10), Math.Max(0, bg.G - 10), Math.Max(0, bg.B - 10));
            Color fg = !Enabled ? Color.FromArgb(120, 120, 120) : _hover ? HoverFore : IdleFore;
            Color bd = !Enabled ? Color.FromArgb(62, 62, 62) : _hover ? HoverBorder : IdleBorder;

            if (IsWindowGlyph)
            {
                if (_hover || _pressed)
                {
                    using (SolidBrush br = new SolidBrush(bg)) g.FillRectangle(br, ClientRectangle);
                }
                float cx = Width / 2f;
                float cy = Height / 2f;
                using (Pen p = new Pen(fg, Math.Max(1.1f, 1.25f * ScaleFactor)))
                {
                    p.StartCap = LineCap.Round;
                    p.EndCap = LineCap.Round;
                    if (IsMinimize)
                    {
                        float half = 5.5f * ScaleFactor;
                        g.DrawLine(p, cx - half, cy, cx + half, cy);
                    }
                    else
                    {
                        float half = 4.8f * ScaleFactor;
                        g.DrawLine(p, cx - half, cy - half, cx + half, cy + half);
                        g.DrawLine(p, cx + half, cy - half, cx - half, cy + half);
                    }
                }
                return;
            }

            RectangleF rect = new RectangleF(0.5f, 0.5f, Width - 1.5f, Height - 1.5f);
            using (GraphicsPath path = DrawUtil.RoundedRect(rect, CornerRadius))
            {
                using (SolidBrush br = new SolidBrush(bg)) g.FillPath(br, path);
                if (DrawBorder)
                {
                    using (Pen pen = new Pen(bd, 1f)) g.DrawPath(pen, path);
                }
            }

            if (HasGlobeIcon)
            {
                float iconSz = 14f * ScaleFactor;
                Size txtSz = TextRenderer.MeasureText(g, Text, Font, new Size(Width, Height), TextFormatFlags.SingleLine | TextFormatFlags.NoPadding);
                float gap = 6f * ScaleFactor;
                float totalW = iconSz + gap + txtSz.Width;
                float startX = (Width - totalW) / 2f;
                float iy = (Height - iconSz) / 2f;
                DrawUtil.DrawGlobeIcon(g, startX, iy, iconSz, fg, Math.Max(1f, 1.15f * ScaleFactor));
                Rectangle tr = new Rectangle((int)Math.Round(startX + iconSz + gap), 0, Width - (int)Math.Round(startX + iconSz + gap), Height);
                TextRenderer.DrawText(g, Text, Font, tr, fg,
                    TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine | TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix);
                return;
            }

            TextRenderer.DrawText(g, Text, Font, ClientRectangle, fg,
                TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine | TextFormatFlags.NoPrefix);
        }
    }

    class MonoCheckBox : Control
    {
        private bool _checked;
        private bool _hover;
        private float _scale = 1f;

        public event EventHandler CheckedChanged;

        public bool Checked
        {
            get { return _checked; }
            set
            {
                if (_checked == value) return;
                _checked = value;
                Invalidate();
                if (CheckedChanged != null) CheckedChanged(this, EventArgs.Empty);
            }
        }

        public MonoCheckBox(float scale)
        {
            _scale = scale;
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
            BackColor = Color.FromArgb(22, 22, 22);
            Cursor = Cursors.Hand;
            TabStop = true;
        }

        protected override void OnMouseEnter(EventArgs e) { _hover = true; Invalidate(); base.OnMouseEnter(e); }
        protected override void OnMouseLeave(EventArgs e) { _hover = false; Invalidate(); base.OnMouseLeave(e); }
        protected override void OnClick(EventArgs e) { if (Enabled) Checked = !Checked; base.OnClick(e); }
        protected override void OnKeyDown(KeyEventArgs e)
        {
            if (Enabled && (e.KeyCode == Keys.Space || e.KeyCode == Keys.Enter))
            {
                Checked = !Checked;
                e.Handled = true;
            }
            base.OnKeyDown(e);
        }
        protected override void OnEnabledChanged(EventArgs e) { Cursor = Enabled ? Cursors.Hand : Cursors.Default; Invalidate(); base.OnEnabledChanged(e); }
        protected override void OnTextChanged(EventArgs e) { Invalidate(); base.OnTextChanged(e); }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.Clear(BackColor);
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;

            if (_hover && Enabled)
            {
                using (GraphicsPath rowPath = DrawUtil.RoundedRect(new RectangleF(0f, 0f, Width - 1f, Height - 1f), 6f * _scale))
                using (SolidBrush rowBr = new SolidBrush(Color.FromArgb(33, 33, 33)))
                {
                    g.FillPath(rowBr, rowPath);
                }
            }

            float boxSz = 17f * _scale;
            float bx = 8f * _scale;
            float by = (Height - boxSz) / 2f;
            RectangleF boxRect = new RectangleF(bx, by, boxSz, boxSz);

            Color fill = !Enabled ? Color.FromArgb(46, 46, 46)
                : _checked ? Color.FromArgb(239, 239, 239)
                : Color.FromArgb(30, 30, 30);
            Color border = !Enabled ? Color.FromArgb(66, 66, 66)
                : _checked ? Color.FromArgb(239, 239, 239)
                : _hover ? Color.FromArgb(140, 140, 140)
                : Color.FromArgb(92, 92, 92);

            using (GraphicsPath path = DrawUtil.RoundedRect(boxRect, 4f * _scale))
            {
                using (SolidBrush br = new SolidBrush(fill)) g.FillPath(br, path);
                using (Pen pen = new Pen(border, 1f)) g.DrawPath(pen, path);
            }

            if (_checked)
            {
                using (Pen p = new Pen(Enabled ? Color.FromArgb(17, 17, 17) : Color.FromArgb(120, 120, 120), Math.Max(1.7f, 1.95f * _scale)))
                {
                    p.StartCap = LineCap.Round;
                    p.EndCap = LineCap.Round;
                    p.LineJoin = LineJoin.Round;
                    PointF[] pts = new PointF[]
                    {
                        new PointF(bx + boxSz * 0.22f, by + boxSz * 0.53f),
                        new PointF(bx + boxSz * 0.43f, by + boxSz * 0.74f),
                        new PointF(bx + boxSz * 0.79f, by + boxSz * 0.29f)
                    };
                    g.DrawLines(p, pts);
                }
            }

            int textX = (int)Math.Round(bx + boxSz + 11f * _scale);
            Rectangle textRect = new Rectangle(textX, 0, Math.Max(1, Width - textX - (int)Math.Round(8f * _scale)), Height);
            Color textColor = !Enabled ? Color.FromArgb(128, 128, 128) : Color.FromArgb(232, 232, 232);
            TextRenderer.DrawText(g, Text, Font, textRect, textColor,
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine | TextFormatFlags.NoPrefix | TextFormatFlags.NoPadding);
        }
    }

    class MonoProgressBar : Control
    {
        private int _value;
        public bool IsComplete { get; set; }

        public int Value
        {
            get { return _value; }
            set
            {
                int v = Math.Min(100, Math.Max(0, value));
                if (_value == v) return;
                _value = v;
                Invalidate();
            }
        }

        public MonoProgressBar()
        {
            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
            BackColor = Color.FromArgb(22, 22, 22);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.Clear(BackColor);
            g.SmoothingMode = SmoothingMode.AntiAlias;

            float rad = (Height - 1f) / 2f;
            RectangleF track = new RectangleF(0.5f, 0.5f, Width - 1.5f, Height - 1.5f);
            using (GraphicsPath tp = DrawUtil.RoundedRect(track, rad))
            {
                using (SolidBrush br = new SolidBrush(Color.FromArgb(31, 31, 31))) g.FillPath(br, tp);
                using (Pen pen = new Pen(Color.FromArgb(62, 62, 62), 1f)) g.DrawPath(pen, tp);
            }

            if (_value > 0)
            {
                float fw = Math.Max(Height - 2f, (Width - 2f) * (_value / 100f));
                if (fw > Width - 2f) fw = Width - 2f;
                RectangleF fillRect = new RectangleF(1f, 1f, fw, Height - 2f);
                Color fc = IsComplete ? Color.FromArgb(245, 245, 245) : Color.FromArgb(239, 239, 239);
                using (GraphicsPath fp = DrawUtil.RoundedRect(fillRect, (Height - 2f) / 2f))
                using (SolidBrush br = new SolidBrush(fc))
                {
                    g.FillPath(br, fp);
                }
            }
        }
    }

    class SetupForm : Form
    {
        [DllImport("dwmapi.dll")]
        private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);
        [DllImport("user32.dll")]
        private static extern bool ReleaseCapture();
        [DllImport("user32.dll")]
        private static extern IntPtr SendMessage(IntPtr hWnd, int msg, int wParam, int lParam);

        private float _dpi = 1f;
        private bool _isWin11 = false;
        private string _lang = "en";
        private string _statusKey = "ready";
        private int _pct = 0;
        private bool _done = false;
        private bool _installing = false;
        private bool _error = false;
        private bool _pathFocused = false;
        private string _errorMsg = "";

        private Image _logoImg;
        private TextBox _pathBox;
        private MonoButton _langBtn;
        private MonoButton _minBtn;
        private MonoButton _closeBtn;
        private MonoButton _browseBtn;
        private MonoButton _installBtn;
        private MonoButton _cancelBtn;
        private MonoCheckBox _chkStart;
        private MonoCheckBox _chkDesktop;
        private MonoCheckBox _chkLaunch;
        private MonoProgressBar _progress;

        private Rectangle _cardLocRect;
        private Rectangle _pathWrapRect;
        private Rectangle _cardOptRect;
        private Rectangle _footerRect;

        private HashSet<string> _installedFonts;
        private Font _fTitleBar;
        private Font _fHero;
        private Font _fHeroSub;
        private Font _fLabel;
        private Font _fInput;
        private Font _fBody;
        private Font _fSmall;
        private Font _fBtnBold;
        private Font _fBtn;

        private int S(int px) { return (int)Math.Round(px * _dpi); }

        private void CenterOnActiveScreen()
        {
            Screen scr = Screen.FromPoint(Cursor.Position) ?? Screen.PrimaryScreen;
            Rectangle wa = scr.WorkingArea;
            Location = new Point(
                wa.Left + (wa.Width - Width) / 2,
                wa.Top + (wa.Height - Height) / 2
            );
        }

        private Font PickFont(string[] candidates, int pixelSize, FontStyle style)
        {
            foreach (string fam in candidates)
            {
                if (_installedFonts.Contains(fam))
                    return new Font(fam, S(pixelSize), style, GraphicsUnit.Pixel);
            }
            return new Font("Segoe UI", S(pixelSize), style, GraphicsUnit.Pixel);
        }

        public SetupForm()
        {
            using (Graphics g = CreateGraphics())
            {
                _dpi = Math.Max(1f, g.DpiX / 96f);
            }
            _isWin11 = Environment.OSVersion.Version.Build >= 22000;

            _installedFonts = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            using (InstalledFontCollection ifc = new InstalledFontCollection())
            {
                foreach (FontFamily ff in ifc.Families)
                    _installedFonts.Add(ff.Name);
            }

            SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
            Text = Program.AppName + " Setup";
            FormBorderStyle = FormBorderStyle.None;
            MaximizeBox = false;
            StartPosition = FormStartPosition.Manual;
            BackColor = Color.FromArgb(16, 16, 16);
            ForeColor = Color.FromArgb(239, 239, 239);
            ClientSize = new Size(S(600), S(510));
            CenterOnActiveScreen();

            try { Icon = Icon.ExtractAssociatedIcon(Assembly.GetExecutingAssembly().Location); } catch { }
            LoadLogo();

            // Win11 Segoe UI Variable hierarchy (graceful Win10 Segoe UI fallback, no double-bold!)
            _fTitleBar = PickFont(new string[] { "Segoe UI Variable Text Semibold", "Segoe UI Semibold" }, 14, FontStyle.Regular);
            _fHero = PickFont(new string[] { "Segoe UI Variable Display", "Segoe UI" }, 23, FontStyle.Bold);
            _fHeroSub = PickFont(new string[] { "Segoe UI Variable Text", "Segoe UI" }, 14, FontStyle.Regular);
            _fLabel = PickFont(new string[] { "Segoe UI Variable Text Semibold", "Segoe UI Semibold" }, 14, FontStyle.Regular);
            _fInput = PickFont(new string[] { "Segoe UI Variable Text", "Segoe UI" }, 14, FontStyle.Regular);
            _fBody = PickFont(new string[] { "Segoe UI Variable Text", "Segoe UI" }, 15, FontStyle.Regular);
            _fSmall = PickFont(new string[] { "Segoe UI Variable Text", "Segoe UI" }, 14, FontStyle.Regular);
            _fBtnBold = PickFont(new string[] { "Segoe UI Variable Text Semibold", "Segoe UI Semibold" }, 15, FontStyle.Regular);
            _fBtn = PickFont(new string[] { "Segoe UI Variable Text Semibold", "Segoe UI Semibold" }, 14, FontStyle.Regular);

            int w = ClientSize.Width;
            int tbH = S(42);
            int padX = S(22);

            _closeBtn = new MonoButton
            {
                IsWindowGlyph = true,
                IsClose = true,
                ScaleFactor = _dpi,
                BackColor = Color.FromArgb(16, 16, 16),
                IdleFore = Color.FromArgb(182, 182, 182),
                HoverFore = Color.White,
                Bounds = new Rectangle(w - S(44), 0, S(44), tbH)
            };
            _closeBtn.Click += (s, e) => { if (!_installing) Close(); };
            Controls.Add(_closeBtn);

            _minBtn = new MonoButton
            {
                IsWindowGlyph = true,
                IsMinimize = true,
                ScaleFactor = _dpi,
                BackColor = Color.FromArgb(16, 16, 16),
                IdleFore = Color.FromArgb(182, 182, 182),
                HoverBack = Color.FromArgb(36, 36, 36),
                HoverFore = Color.White,
                Bounds = new Rectangle(w - S(88), 0, S(44), tbH)
            };
            _minBtn.Click += (s, e) => WindowState = FormWindowState.Minimized;
            Controls.Add(_minBtn);

            // Card 1 — Destination Folder
            int cardW = w - padX * 2;
            _cardLocRect = new Rectangle(padX, S(120), cardW, S(92));
            int browseW = S(98);
            int inputH = S(38);
            int innerX = _cardLocRect.X + S(16);
            int inputY = S(158);
            int pathWrapW = cardW - S(32) - browseW - S(10);
            _pathWrapRect = new Rectangle(innerX, inputY, pathWrapW, inputH);

            _pathBox = new TextBox
            {
                Text = Program.GetExistingInstallDirOrDefault(),
                Font = _fInput,
                BorderStyle = BorderStyle.None,
                BackColor = Color.FromArgb(30, 30, 30),
                ForeColor = Color.FromArgb(232, 232, 232),
                Location = new Point(_pathWrapRect.X + S(12), _pathWrapRect.Y + (_pathWrapRect.Height - _fInput.Height) / 2),
                Width = _pathWrapRect.Width - S(24)
            };
            _pathBox.GotFocus += (s, e) => { _pathFocused = true; Invalidate(_cardLocRect); };
            _pathBox.LostFocus += (s, e) => { _pathFocused = false; Invalidate(_cardLocRect); };
            Controls.Add(_pathBox);

            _browseBtn = new MonoButton
            {
                ScaleFactor = _dpi,
                Font = _fBtn,
                CornerRadius = S(6),
                BackColor = Color.FromArgb(22, 22, 22),
                IdleBack = Color.FromArgb(36, 36, 36),
                HoverBack = Color.FromArgb(48, 48, 48),
                IdleBorder = Color.FromArgb(74, 74, 74),
                HoverBorder = Color.FromArgb(118, 118, 118),
                IdleFore = Color.FromArgb(239, 239, 239),
                HoverFore = Color.White,
                Bounds = new Rectangle(_pathWrapRect.Right + S(10), inputY, browseW, inputH)
            };
            _browseBtn.Click += (s, e) =>
            {
                using (FolderBrowserDialog dlg = new FolderBrowserDialog())
                {
                    dlg.SelectedPath = _pathBox.Text;
                    if (dlg.ShowDialog() == DialogResult.OK)
                    {
                        string picked = (dlg.SelectedPath ?? string.Empty).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
                        if (!string.IsNullOrEmpty(picked))
                        {
                            _pathBox.Text = string.Equals(Path.GetFileName(picked), Program.AppName, StringComparison.OrdinalIgnoreCase)
                                ? picked
                                : Path.Combine(picked, Program.AppName);
                        }
                    }
                }
            };
            Controls.Add(_browseBtn);

            // Card 2 — Options
            _cardOptRect = new Rectangle(padX, S(226), cardW, S(136));
            int chkW = cardW - S(16);
            int chkX = _cardOptRect.X + S(8);
            int chkH = S(30);

            _chkStart = new MonoCheckBox(_dpi) { Checked = true, Font = _fBody, Bounds = new Rectangle(chkX, S(264), chkW, chkH) };
            _chkDesktop = new MonoCheckBox(_dpi) { Checked = false, Font = _fBody, Bounds = new Rectangle(chkX, S(295), chkW, chkH) };
            _chkLaunch = new MonoCheckBox(_dpi) { Checked = true, Font = _fBody, Bounds = new Rectangle(chkX, S(326), chkW, chkH) };
            Controls.Add(_chkStart);
            Controls.Add(_chkDesktop);
            Controls.Add(_chkLaunch);

            // Card 3 — Progress & Actions (matches Cards 1 & 2, 22px bottom canvas margin)
            int footerTop = S(376);
            int footerInnerW = cardW - S(32);
            _footerRect = new Rectangle(padX, footerTop, cardW, S(112));

            _progress = new MonoProgressBar
            {
                Bounds = new Rectangle(innerX, S(416), footerInnerW, S(7))
            };
            Controls.Add(_progress);

            int btnY = S(436);
            int btnH = S(38);
            int installW = S(122);
            int cancelW = S(98);

            _langBtn = new MonoButton
            {
                Text = "EN",
                HasGlobeIcon = true,
                ScaleFactor = _dpi,
                Font = _fBtn,
                CornerRadius = S(6),
                BackColor = Color.FromArgb(22, 22, 22),
                IdleBack = Color.FromArgb(30, 30, 30),
                HoverBack = Color.FromArgb(46, 46, 46),
                IdleBorder = Color.FromArgb(88, 88, 88),
                HoverBorder = Color.FromArgb(128, 128, 128),
                IdleFore = Color.FromArgb(228, 228, 228),
                HoverFore = Color.White,
                Bounds = new Rectangle(innerX, btnY, S(78), btnH)
            };
            _langBtn.Click += (s, e) => { _lang = _lang == "en" ? "id" : "en"; ApplyLang(); };
            Controls.Add(_langBtn);

            _installBtn = new MonoButton
            {
                IsPrimary = true,
                ScaleFactor = _dpi,
                Font = _fBtnBold,
                CornerRadius = S(6),
                BackColor = Color.FromArgb(22, 22, 22),
                IdleBack = Color.FromArgb(239, 239, 239),
                HoverBack = Color.White,
                IdleBorder = Color.FromArgb(239, 239, 239),
                HoverBorder = Color.White,
                IdleFore = Color.FromArgb(17, 17, 17),
                HoverFore = Color.Black,
                Bounds = new Rectangle(w - padX - S(16) - installW, btnY, installW, btnH)
            };
            _installBtn.Click += OnInstallClick;
            Controls.Add(_installBtn);

            _cancelBtn = new MonoButton
            {
                ScaleFactor = _dpi,
                Font = _fBtn,
                CornerRadius = S(6),
                BackColor = Color.FromArgb(22, 22, 22),
                IdleBack = Color.FromArgb(30, 30, 30),
                HoverBack = Color.FromArgb(46, 46, 46),
                IdleBorder = Color.FromArgb(88, 88, 88),
                HoverBorder = Color.FromArgb(128, 128, 128),
                IdleFore = Color.FromArgb(230, 230, 230),
                HoverFore = Color.White,
                Bounds = new Rectangle(_installBtn.Left - S(10) - cancelW, btnY, cancelW, btnH)
            };
            _cancelBtn.Click += (s, e) => Close();
            Controls.Add(_cancelBtn);

            ApplyLang();
        }

        private void LoadLogo()
        {
            try
            {
                using (Stream st = Assembly.GetExecutingAssembly().GetManifestResourceStream(Program.LogoResourceName))
                {
                    if (st != null)
                    {
                        using (Bitmap raw = new Bitmap(st))
                        {
                            _logoImg = new Bitmap(raw);
                        }
                    }
                }
            }
            catch { }
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            try
            {
                int cornerPref = 2; // DWMWCP_ROUND
                DwmSetWindowAttribute(Handle, 33, ref cornerPref, 4);
                int dark = 1; // DWMWA_USE_IMMERSIVE_DARK_MODE
                DwmSetWindowAttribute(Handle, 20, ref dark, 4);
                if (_isWin11)
                {
                    int borderCol = 0x004A4A4A; // DWMWA_BORDER_COLOR (#4A4A4A)
                    DwmSetWindowAttribute(Handle, 34, ref borderCol, 4);
                }
            }
            catch { }
        }

        protected override void OnLoad(EventArgs e)
        {
            base.OnLoad(e);
            CenterOnActiveScreen();
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            if (e.Button == MouseButtons.Left && e.Y <= S(118))
            {
                ReleaseCapture();
                SendMessage(Handle, 0xA1, 0x2, 0);
                return;
            }
            base.OnMouseDown(e);
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (_installing) { e.Cancel = true; return; }
            base.OnFormClosing(e);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                if (_logoImg != null) _logoImg.Dispose();
                if (_fTitleBar != null) _fTitleBar.Dispose();
                if (_fHero != null) _fHero.Dispose();
                if (_fHeroSub != null) _fHeroSub.Dispose();
                if (_fLabel != null) _fLabel.Dispose();
                if (_fInput != null) _fInput.Dispose();
                if (_fBody != null) _fBody.Dispose();
                if (_fSmall != null) _fSmall.Dispose();
                if (_fBtnBold != null) _fBtnBold.Dispose();
                if (_fBtn != null) _fBtn.Dispose();
            }
            base.Dispose(disposing);
        }

        private string GetStatusText()
        {
            if (_error) return (_lang == "id" ? "Gagal: " : "Error: ") + _errorMsg;
            bool id = _lang == "id";
            switch (_statusKey)
            {
                case "closing": return id ? "Menutup aplikasi sebelumnya..." : "Closing previous instance...";
                case "preparing": return id ? "Menyiapkan folder instalasi..." : "Preparing destination folder...";
                case "extracting": return id ? "Mengekstrak file aplikasi..." : "Extracting application files...";
                case "shortcuts": return id ? "Membuat shortcut..." : "Creating shortcuts...";
                case "registering": return id ? "Mendaftarkan ke Windows..." : "Registering application...";
                case "done": return id ? "Instalasi selesai." : "Installation complete.";
                default: return id ? "Siap dipasang" : "Ready to install";
            }
        }

        private void ApplyLang()
        {
            bool id = _lang == "id";
            _langBtn.Text = _lang.ToUpperInvariant();
            _browseBtn.Text = id ? "Ubah..." : "Browse...";
            _chkStart.Text = id ? "Tambahkan ke Start Menu" : "Create Start Menu shortcut";
            _chkDesktop.Text = id ? "Tambahkan shortcut di Desktop" : "Create Desktop shortcut";
            _chkLaunch.Text = id ? "Buka Ajazz AK820 Monochrome" : "Launch Ajazz AK820 Monochrome";
            _cancelBtn.Text = id ? "Batal" : "Cancel";
            _installBtn.Text = _done ? (id ? "Selesai" : "Finish") : (id ? "Pasang" : "Install");
            Invalidate(true);
            Update();
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.TextRenderingHint = TextRenderingHint.ClearTypeGridFit;

            int w = ClientSize.Width;
            int h = ClientSize.Height;
            int tbH = S(42);
            int padX = S(22);

            // Titlebar separator, refined logo & readable formal title
            using (Pen sep = new Pen(Color.FromArgb(38, 38, 38), 1f))
                g.DrawLine(sep, 0, tbH, w, tbH);
            int tbLogoSz = S(19);
            if (_logoImg != null)
                g.DrawImage(_logoImg, new Rectangle(padX, (tbH - tbLogoSz) / 2, tbLogoSz, tbLogoSz));
            TextRenderer.DrawText(g, "Ajazz AK820 Monochrome Setup", _fTitleBar,
                new Rectangle(padX + tbLogoSz + S(9), 0, w - padX - tbLogoSz - S(108), tbH), Color.FromArgb(207, 207, 207),
                TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine | TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix);

            // Formal Hero Header (single Ajazz logo + title, no version badge, no hm logo)
            int heroLogoSz = S(42);
            if (_logoImg != null)
                g.DrawImage(_logoImg, new Rectangle(padX, S(58), heroLogoSz, heroLogoSz));
            int heroTextX = padX + heroLogoSz + S(15);

            TextRenderer.DrawText(g, Program.AppName, _fHero,
                new Rectangle(heroTextX, S(55), w - heroTextX - padX, S(28)),
                Color.FromArgb(242, 242, 242), TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine | TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix);
            TextRenderer.DrawText(g, "by hellomasn", _fHeroSub,
                new Rectangle(heroTextX, S(84), w - heroTextX - padX, S(20)),
                Color.FromArgb(148, 148, 148), TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine | TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix);

            // Card 1 — Destination Folder
            using (GraphicsPath pLoc = DrawUtil.RoundedRect(new RectangleF(_cardLocRect.X, _cardLocRect.Y, _cardLocRect.Width, _cardLocRect.Height), S(10)))
            {
                using (SolidBrush br = new SolidBrush(Color.FromArgb(22, 22, 22))) g.FillPath(br, pLoc);
                using (Pen pen = new Pen(Color.FromArgb(58, 58, 58), 1f)) g.DrawPath(pen, pLoc);
            }
            DrawUtil.DrawFolderIcon(g, _cardLocRect.X + S(16), S(132), S(15), Color.FromArgb(164, 164, 164), Math.Max(1.1f, 1.3f * _dpi));
            TextRenderer.DrawText(g, _lang == "id" ? "Lokasi Instalasi" : "Destination Folder", _fLabel,
                new Rectangle(_cardLocRect.X + S(38), S(129), _cardLocRect.Width - S(54), S(21)),
                Color.FromArgb(204, 204, 204), TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine | TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix);

            // Rounded Path Input Wrapper (brightens on focus)
            Color inputBorder = _pathFocused ? Color.FromArgb(124, 124, 124) : Color.FromArgb(68, 68, 68);
            using (GraphicsPath pIn = DrawUtil.RoundedRect(new RectangleF(_pathWrapRect.X, _pathWrapRect.Y, _pathWrapRect.Width, _pathWrapRect.Height), S(6)))
            {
                using (SolidBrush br = new SolidBrush(Color.FromArgb(30, 30, 30))) g.FillPath(br, pIn);
                using (Pen pen = new Pen(inputBorder, 1f)) g.DrawPath(pen, pIn);
            }

            // Card 2 — Options
            using (GraphicsPath pOpt = DrawUtil.RoundedRect(new RectangleF(_cardOptRect.X, _cardOptRect.Y, _cardOptRect.Width, _cardOptRect.Height), S(10)))
            {
                using (SolidBrush br = new SolidBrush(Color.FromArgb(22, 22, 22))) g.FillPath(br, pOpt);
                using (Pen pen = new Pen(Color.FromArgb(58, 58, 58), 1f)) g.DrawPath(pen, pOpt);
            }
            DrawUtil.DrawSlidersIcon(g, _cardOptRect.X + S(16), S(238), S(15), Color.FromArgb(164, 164, 164), Math.Max(1.1f, 1.3f * _dpi));
            TextRenderer.DrawText(g, _lang == "id" ? "Opsi" : "Options", _fLabel,
                new Rectangle(_cardOptRect.X + S(38), S(235), _cardOptRect.Width - S(54), S(21)),
                Color.FromArgb(204, 204, 204), TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine | TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix);

            // Card 3 — Progress & Actions (matching rounded card)
            using (GraphicsPath pFoot = DrawUtil.RoundedRect(new RectangleF(_footerRect.X, _footerRect.Y, _footerRect.Width, _footerRect.Height), S(10)))
            {
                using (SolidBrush br = new SolidBrush(Color.FromArgb(22, 22, 22))) g.FillPath(br, pFoot);
                using (Pen pen = new Pen(Color.FromArgb(58, 58, 58), 1f)) g.DrawPath(pen, pFoot);
            }

            // Status & Percentage aligned with inner card rail
            int footInnerX = _footerRect.X + S(16);
            int footInnerW = _footerRect.Width - S(32);
            Color statusCol = _error ? Color.FromArgb(248, 113, 113)
                : _done ? Color.FromArgb(242, 242, 242)
                : Color.FromArgb(178, 178, 178);
            TextRenderer.DrawText(g, GetStatusText(), _fSmall,
                new Rectangle(footInnerX, S(390), footInnerW - S(60), S(20)),
                statusCol, TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix);
            TextRenderer.DrawText(g, _pct + "%", _fLabel,
                new Rectangle(_footerRect.Right - S(16) - S(56), S(390), S(56), S(20)),
                Color.FromArgb(226, 226, 226), TextFormatFlags.Right | TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine | TextFormatFlags.NoPadding | TextFormatFlags.NoPrefix);

            // Windows 10 fallback border (Win11 uses crisp native rounded DWMWA_BORDER_COLOR)
            if (!_isWin11)
            {
                using (Pen border = new Pen(Color.FromArgb(66, 66, 66), 1f))
                    g.DrawRectangle(border, 0, 0, w - 1, h - 1);
            }
        }

        private void SafeBeginInvoke(Action action)
        {
            if (!IsDisposed && IsHandleCreated)
            {
                try { BeginInvoke(action); } catch { }
            }
        }

        private void OnInstallClick(object sender, EventArgs e)
        {
            if (_done) { Close(); return; }

            if (!Program.IsWebView2Installed())
            {
                string msg = _lang == "id"
                    ? "PC ini belum memiliki Microsoft Edge WebView2 Runtime.\nAplikasi tetap bisa dipasang, namun memerlukan WebView2 Runtime gratis dari Microsoft.\n\nLanjutkan?"
                    : "Microsoft Edge WebView2 Runtime is not installed on this PC.\nSetup can continue, but the app requires WebView2 Runtime from Microsoft.\n\nContinue?";
                if (MessageBox.Show(msg, Program.AppName, MessageBoxButtons.YesNo, MessageBoxIcon.Warning) != DialogResult.Yes)
                    return;
            }

            string installDir;
            try
            {
                installDir = Program.NormalizeInstallDir(_pathBox.Text);
                _pathBox.Text = installDir;
            }
            catch (Exception ex)
            {
                MessageBox.Show(ex.Message, Program.AppName, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }

            _error = false;
            _errorMsg = "";
            _installing = true;
            _installBtn.Enabled = false;
            _cancelBtn.Enabled = false;
            _browseBtn.Enabled = false;
            _langBtn.Enabled = false;
            _pathBox.Enabled = false;
            _chkStart.Enabled = false;
            _chkDesktop.Enabled = false;
            _chkLaunch.Enabled = false;
            bool startMenu = _chkStart.Checked;
            bool desktop = _chkDesktop.Checked;
            bool launch = _chkLaunch.Checked;

            Thread worker = new Thread(() =>
            {
                try
                {
                    Program.InstallCore(installDir, startMenu, desktop, (pct, key) =>
                    {
                        SafeBeginInvoke(() =>
                        {
                            _pct = Math.Min(100, Math.Max(0, pct));
                            _statusKey = key;
                            _progress.Value = _pct;
                            Invalidate(_footerRect);
                        });
                    });

                    SafeBeginInvoke(() =>
                    {
                        _installing = false;
                        _done = true;
                        _progress.IsComplete = true;
                        _progress.Value = 100;
                        _pct = 100;
                        _statusKey = "done";
                        _installBtn.Enabled = true;
                        _langBtn.Enabled = true;
                        ApplyLang();

                        if (launch)
                        {
                            try
                            {
                                string exe = Path.Combine(installDir, Program.AppName + ".exe");
                                Process.Start(new ProcessStartInfo { FileName = exe, WorkingDirectory = installDir, UseShellExecute = true });
                            }
                            catch { }
                            Close();
                        }
                    });
                }
                catch (Exception ex)
                {
                    SafeBeginInvoke(() =>
                    {
                        _installing = false;
                        _error = true;
                        _errorMsg = ex.Message;
                        _installBtn.Enabled = true;
                        _cancelBtn.Enabled = true;
                        _browseBtn.Enabled = true;
                        _langBtn.Enabled = true;
                        _pathBox.Enabled = true;
                        _chkStart.Enabled = true;
                        _chkDesktop.Enabled = true;
                        _chkLaunch.Enabled = true;
                        Invalidate(_footerRect);
                        MessageBox.Show(ex.Message, Program.AppName, MessageBoxButtons.OK, MessageBoxIcon.Error);
                    });
                }
            });
            worker.IsBackground = true;
            worker.Start();
        }
    }
}
