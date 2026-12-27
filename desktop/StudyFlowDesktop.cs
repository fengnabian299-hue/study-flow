using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

namespace StudyFlowDesktop
{
    internal static class Program
    {
        private const int PORT = 45732;

        [STAThread]
        private static void Main(string[] args)
        {
            string exeDir = AppDomain.CurrentDomain.BaseDirectory;
            string rootDir = ResolveRootDir(exeDir);
            string webDir = Path.Combine(rootDir, "web");
            if (!Directory.Exists(webDir))
            {
                MessageBox.Show(
                    "未找到前端资源目录: " + webDir,
                    "青雾学时 StudyFlow",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                return;
            }

            string syncCode = ReadSyncCode(Path.Combine(rootDir, "config.json"));
            bool headlessTest = Array.IndexOf(args, "--verify-server") >= 0;

            TcpListener listener = null;
            bool startedServer = false;
            try
            {
                listener = new TcpListener(IPAddress.Loopback, PORT);
                listener.Start();
                startedServer = true;
                Thread serverThread = new Thread(() => ServeLoop(listener, webDir, rootDir))
                {
                    IsBackground = true
                };
                serverThread.Start();
            }
            catch (SocketException)
            {
                // Port already bound by an existing StudyFlow instance; reuse it cleanly.
                startedServer = false;
            }

            if (headlessTest)
            {
                Thread.Sleep(1500);
                if (startedServer && listener != null) listener.Stop();
                return;
            }

            string appUrl = "http://127.0.0.1:" + PORT + "/index.html";
            if (!string.IsNullOrEmpty(syncCode))
            {
                appUrl += "#sync=" + Uri.EscapeDataString(syncCode);
            }

            string browserExe = FindAppBrowser();
            if (!string.IsNullOrEmpty(browserExe))
            {
                string profileDir = Path.Combine(rootDir, "desktop", "userdata");
                Directory.CreateDirectory(profileDir);
                ProcessStartInfo psi = new ProcessStartInfo
                {
                    FileName = browserExe,
                    Arguments = string.Format(
                        "--app=\"{0}\" --user-data-dir=\"{1}\" --window-size=1240,800 --no-first-run --no-default-browser-check",
                        appUrl,
                        profileDir
                    ),
                    UseShellExecute = false
                };
                Process proc = Process.Start(psi);
                if (proc != null && startedServer)
                {
                    proc.WaitForExit();
                }
            }
            else
            {
                Process.Start(new ProcessStartInfo(appUrl) { UseShellExecute = true });
                if (startedServer)
                {
                    Application.Run();
                }
            }

            if (startedServer && listener != null)
            {
                try { listener.Stop(); } catch { }
            }
        }

        private static string ResolveRootDir(string exeDir)
        {
            string d1 = exeDir.TrimEnd('\\', '/');
            if (Directory.Exists(Path.Combine(d1, "web"))) return d1;
            DirectoryInfo parent = Directory.GetParent(d1);
            if (parent != null && Directory.Exists(Path.Combine(parent.FullName, "web")))
            {
                return parent.FullName;
            }
            return d1;
        }

        private static string ReadSyncCode(string configPath)
        {
            try
            {
                if (!File.Exists(configPath)) return "";
                string json = File.ReadAllText(configPath, Encoding.UTF8);
                Match m = Regex.Match(json, "\"syncCode\"\\s*:\\s*\"([^\"]+)\"");
                return m.Success ? m.Groups[1].Value.Trim() : "";
            }
            catch
            {
                return "";
            }
        }

        private static string FindAppBrowser()
        {
            string[] candidates = new string[]
            {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Microsoft\Edge\Application\msedge.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Microsoft\Edge\Application\msedge.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Google\Chrome\Application\chrome.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Google\Chrome\Application\chrome.exe")
            };
            foreach (string c in candidates)
            {
                if (File.Exists(c)) return c;
            }
            return null;
        }

        private static void ServeLoop(TcpListener listener, string webDir, string rootDir)
        {
            while (true)
            {
                TcpClient client = null;
                try
                {
                    client = listener.AcceptTcpClient();
                    TcpClient c = client;
                    ThreadPool.QueueUserWorkItem(_ => HandleClient(c, webDir, rootDir));
                }
                catch
                {
                    if (client != null) { try { client.Close(); } catch { } }
                    break;
                }
            }
        }

        private static void HandleClient(TcpClient client, string webDir, string rootDir)
        {
            using (client)
            {
                try
                {
                    client.ReceiveTimeout = 5000;
                    client.SendTimeout = 5000;
                    using (NetworkStream stream = client.GetStream())
                    using (StreamReader reader = new StreamReader(stream, Encoding.UTF8, false, 4096, true))
                    {
                        string requestLine = reader.ReadLine();
                        if (string.IsNullOrEmpty(requestLine)) return;

                        // Drain headers
                        string line;
                        while (!string.IsNullOrEmpty(line = reader.ReadLine())) { }

                        string[] parts = requestLine.Split(' ');
                        if (parts.Length < 2) return;
                        string rawPath = Uri.UnescapeDataString(parts[1].Split('?')[0]);
                        if (rawPath == "/" || string.IsNullOrEmpty(rawPath)) rawPath = "/index.html";

                        string relPath = rawPath.TrimStart('/').Replace('/', Path.DirectorySeparatorChar);
                        string fullPath = Path.GetFullPath(Path.Combine(webDir, relPath));
                        string fullWebRoot = Path.GetFullPath(webDir);

                        if (!fullPath.StartsWith(fullWebRoot, StringComparison.OrdinalIgnoreCase) || !File.Exists(fullPath))
                        {
                            WriteResponse(stream, "404 Not Found", "text/plain; charset=utf-8", Encoding.UTF8.GetBytes("Not Found"));
                            return;
                        }

                        byte[] body = File.ReadAllBytes(fullPath);
                        string ext = Path.GetExtension(fullPath).ToLowerInvariant();

                        // Inject local default syncCode into index.html dynamically
                        if (ext == ".html")
                        {
                            string syncCode = ReadSyncCode(Path.Combine(rootDir, "config.json"));
                            if (!string.IsNullOrEmpty(syncCode))
                            {
                                string html = Encoding.UTF8.GetString(body);
                                string inject = "<script>window.__STUDYFLOW_DEFAULT_SYNC_CODE__ = \"" + syncCode.Replace("\"", "") + "\";</script></head>";
                                html = html.Replace("</head>", inject);
                                body = Encoding.UTF8.GetBytes(html);
                            }
                        }

                        WriteResponse(stream, "200 OK", GetMimeType(ext), body);
                    }
                }
                catch { }
            }
        }

        private static void WriteResponse(NetworkStream stream, string status, string contentType, byte[] body)
        {
            string header =
                "HTTP/1.1 " + status + "\r\n" +
                "Content-Type: " + contentType + "\r\n" +
                "Content-Length: " + body.Length + "\r\n" +
                "Cache-Control: no-cache\r\n" +
                "Connection: close\r\n\r\n";
            byte[] headerBytes = Encoding.ASCII.GetBytes(header);
            stream.Write(headerBytes, 0, headerBytes.Length);
            stream.Write(body, 0, body.Length);
            stream.Flush();
        }

        private static string GetMimeType(string ext)
        {
            switch (ext)
            {
                case ".html": return "text/html; charset=utf-8";
                case ".css": return "text/css; charset=utf-8";
                case ".js": return "application/javascript; charset=utf-8";
                case ".json":
                case ".webmanifest": return "application/json; charset=utf-8";
                case ".svg": return "image/svg+xml";
                case ".png": return "image/png";
                case ".ico": return "image/x-icon";
                default: return "application/octet-stream";
            }
        }
    }
}
