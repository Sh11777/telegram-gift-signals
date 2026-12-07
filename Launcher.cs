using System;
using System.Drawing;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;
using System.Web.Script.Serialization;

public sealed class WatchState {
    public int processId { get; set; }
    public string startUtcTicks { get; set; }
    public string stdout { get; set; }
    public string stderr { get; set; }
}
public sealed class BotStatus {
    public bool running { get; set; }
    public bool ready { get; set; }
    public int processId { get; set; }
    public string message { get; set; }
    public string lastScan { get; set; }
    public string error { get; set; }
}
public sealed class ControlResult {
    public bool ok { get; set; }
    public string message { get; set; }
}
public static class BotControl {
    public static readonly string Root = AppDomain.CurrentDomain.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar);
    public static readonly string Data = Path.Combine(Root, "data");
    public static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    public static void EnsureListener() {
        using(var process=Process.Start(new ProcessStartInfo(Path.Combine(Root,"GiftBotListener.exe")) {
            WorkingDirectory=Root,UseShellExecute=false,CreateNoWindow=true
        })) {}
    }
    public static string LogTail(string filename) {
        if (String.IsNullOrEmpty(filename) || filename != Path.GetFileName(filename)) return "";
        try {
            using (var stream = new FileStream(Path.Combine(Data, filename), FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete)) {
                if (stream.Length > 24000) stream.Seek(-24000, SeekOrigin.End);
                using (var reader = new StreamReader(stream, Encoding.UTF8, true)) return reader.ReadToEnd();
            }
        } catch { return ""; }
    }
    public static BotStatus Status() {
        var result = new BotStatus { message = "Бот остановлен", lastScan = "Нажми «Запустить бота», чтобы начать поиск.", error = "" };
        try {
            var state = Json.Deserialize<WatchState>(File.ReadAllText(Path.Combine(Data, "watch-process.json")));
            bool locked = false;
            try { using (var stream = new FileStream(Path.Combine(Data, "watch.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None)) {} }
            catch (IOException) { locked = true; }
            // The exclusive lock also works across the Codex process boundary;
            // looking up a host PID from an isolated process is not reliable.
            if (!locked) return result;
            result.running = true;
            result.processId = state.processId;
            var output = LogTail(state.stdout);
            var errors = LogTail(state.stderr);
            result.ready = locked && output.Contains("Portals ·");
            result.message = result.ready ? "Бот работает в фоне" : "Подключение к Telegram…";
            result.lastScan = "Ожидаю первую завершённую проверку рынка.";
            foreach (var line in output.Split('\n')) {
                if (line.Contains(": заявок ")) result.lastScan = "Последняя проверка: " + line.Trim();
            }
            try {
                var scan=Json.DeserializeObject(File.ReadAllText(Path.Combine(Data,"scan-control.json"))) as System.Collections.Generic.Dictionary<string,object>;
                if(result.ready && scan!=null && scan.ContainsKey("enabled") && !(bool)scan["enabled"]) {
                    result.message="На связи · поиск остановлен";
                    result.lastScan="Нажми «▶️ Запустить» в личном чате Telegram.";
                }
            } catch {}
            if (!String.IsNullOrWhiteSpace(errors)) {
                var lines = errors.Trim().Split('\n');
                result.error = lines[lines.Length - 1].Trim();
                // Only surface errors newer than the most recent successful output.
                if (File.GetLastWriteTimeUtc(Path.Combine(Data,state.stderr)) > File.GetLastWriteTimeUtc(Path.Combine(Data,state.stdout))) {
                    result.message = "Бот запущен · есть ошибки подключения";
                } else result.error = "";
            }
        } catch { }
        return result;
    }
    public static string Execute(string action) {
        if(action=="Start" && Status().running) return "Бот уже запущен. Вторая копия не требуется.";
        Directory.CreateDirectory(Data);
        string resultFile=Path.Combine(Data,"control-"+Guid.NewGuid().ToString("N")+".json");
        var info = new ProcessStartInfo {
            FileName = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), @"WindowsPowerShell\v1.0\powershell.exe"),
            Arguments = "-NoProfile -ExecutionPolicy Bypass -File \"" + Path.Combine(Root,"control.ps1") + "\" -Action " + action + " -ResultFile \"" + resultFile + "\"",
            WorkingDirectory = Root, UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardOutput = false, RedirectStandardError = false
        };
        // Let native Windows PowerShell use its own standard modules, even when
        // this window was opened from the bundled PowerShell used by Codex.
        info.EnvironmentVariables.Remove("PSModulePath");
        using (var process = Process.Start(info)) {
            // Do not wait on pipes inherited by the detached background worker.
            DateTime deadline=DateTime.UtcNow.AddSeconds(50);
            while(DateTime.UtcNow<deadline) {
                if(File.Exists(resultFile)) {
                    ControlResult result=null;
                    try { result=Json.Deserialize<ControlResult>(File.ReadAllText(resultFile)); } catch(IOException) {} catch(ArgumentException) {}
                    if(result!=null) {
                        try { File.Delete(resultFile); } catch(IOException) {}
                        if(!result.ok) throw new Exception(result.message);
                        return result.message;
                    }
                }
                System.Threading.Thread.Sleep(200);
            }
            throw new Exception("Не получен ответ запуска. Посмотри статус и журнал: повторный запуск не создаст вторую копию.");
        }
    }
}
public sealed class BotWindow : Form {
    readonly Label state = new Label(), detail = new Label(), notice = new Label();
    readonly Button start = new Button(), stop = new Button();
    readonly Timer timer = new Timer();
    bool busy;
    readonly bool autoStart;
    public BotWindow(bool auto) {
        autoStart = auto;
        Text = "Бот по подаркам";
        ClientSize = new Size(620, 420);
        AutoScaleMode = AutoScaleMode.Dpi;
        FormBorderStyle = FormBorderStyle.FixedSingle;
        MaximizeBox = false;
        StartPosition = FormStartPosition.CenterScreen;
        BackColor = Color.FromArgb(245,247,251);
        Font = new Font("Segoe UI", 10);
        var iconPath = Path.Combine(BotControl.Root,"gift.ico");
        if (File.Exists(iconPath)) Icon = new Icon(iconPath);
        AddLabel("Подарки Telegram", 26, 22, 560, 38, 21, Color.FromArgb(24,36,57), true);
        AddLabel("Личный поиск предложений · @giftbid_radar_bot", 28, 65, 560, 28, 10, Color.FromArgb(90,104,121), false);
        state.SetBounds(28,114,564,35); state.Font = new Font("Segoe UI",15,FontStyle.Bold); Controls.Add(state);
        detail.SetBounds(28,156,564,55); detail.ForeColor=Color.FromArgb(70,84,102); Controls.Add(detail);
        ConfigureButton(start,"Открыть Telegram",28,229,351,53,Color.FromArgb(30,108,224),Color.White);
        ConfigureButton(stop,"Закрыть окно",393,229,198,53,Color.FromArgb(228,233,241),Color.FromArgb(35,47,63));
        start.Click += (s,e) => Open("https://t.me/giftbid_radar_bot");
        stop.Click += (s,e) => Close();
        var telegram = new LinkLabel { Text="Открыть бота в Telegram",Left=28,Top=300,Width=260,Height=27,LinkColor=Color.FromArgb(25,92,190) };
        telegram.LinkClicked += (s,e) => Open("https://t.me/giftbid_radar_bot"); Controls.Add(telegram);
        var logs = new LinkLabel { Text="Журнал работы",Left=450,Top=300,Width=142,Height=27,LinkColor=Color.FromArgb(90,104,121) };
        logs.LinkClicked += (s,e) => Open(BotControl.Data); Controls.Add(logs);
        notice.SetBounds(28,342,564,63); notice.Font=new Font("Segoe UI",9); notice.ForeColor=Color.FromArgb(91,104,121);
        notice.Text="Окно можно закрыть — бот продолжит работать.\nКомпьютер должен быть включён, подключён к интернету и не спать.";
        Controls.Add(notice);
        timer.Interval=2500; timer.Tick+=(s,e)=>{if(!busy) RefreshStatus();}; timer.Start();
        Shown+=async (s,e)=>{if(autoStart) await Run("Start");};
        FormClosed+=(s,e)=>timer.Dispose();
        RefreshStatus();
    }
    void AddLabel(string text,int x,int y,int w,int h,int size,Color color,bool bold) {
        Controls.Add(new Label {Text=text,Left=x,Top=y,Width=w,Height=h,ForeColor=color,Font=new Font("Segoe UI",size,bold?FontStyle.Bold:FontStyle.Regular)});
    }
    void ConfigureButton(Button b,string text,int x,int y,int w,int h,Color back,Color fore) {
        b.Text=text; b.SetBounds(x,y,w,h); b.FlatStyle=FlatStyle.Flat; b.FlatAppearance.BorderSize=0;
        b.BackColor=back; b.ForeColor=fore; b.Font=new Font("Segoe UI",12,FontStyle.Bold); b.Cursor=Cursors.Hand; Controls.Add(b);
    }
    void Open(string target) { try { Process.Start(new ProcessStartInfo(target){UseShellExecute=true}); } catch(Exception e) { MessageBox.Show(this,e.Message,"Не удалось открыть"); } }
    void RefreshStatus() {
        var s=BotControl.Status(); state.Text=s.message;
        state.ForeColor=s.running?(s.ready&&String.IsNullOrEmpty(s.error)?Color.FromArgb(24,127,81):Color.FromArgb(157,104,17)):Color.FromArgb(95,106,122);
        detail.Text=String.IsNullOrEmpty(s.error)?s.lastScan:s.error;
        start.Enabled=true; start.Text="Открыть Telegram";
        stop.Enabled=true;
    }
    async Task Run(string action) {
        if(busy)return; busy=true; start.Enabled=false; stop.Enabled=false;
        state.Text=action=="Stop"?"Останавливаю бота…":"Запускаю бота…"; state.ForeColor=Color.FromArgb(30,108,224);
        detail.Text="Подключение может занять до 30 секунд.";
        try { var message=await Task.Run(()=>BotControl.Execute(action)); if(!IsDisposed) detail.Text=message; }
        catch(Exception e) { if(!IsDisposed) MessageBox.Show(this,e.Message,"Бот по подаркам",MessageBoxButtons.OK,MessageBoxIcon.Warning); }
        finally { busy=false; if(!IsDisposed) RefreshStatus(); }
    }
}
public static class Program {
    [STAThread] public static int Main(string[] args) {
        try {
            if(args.Length>0 && args[0]=="--snapshot") {
                Application.EnableVisualStyles();
                using(var window=new BotWindow(false)) { window.Show(); Application.DoEvents(); using(var image=new Bitmap(window.Width,window.Height)) { window.DrawToBitmap(image,new Rectangle(0,0,image.Width,image.Height)); image.Save(args[1]); } window.Close(); }
                return 0;
            }
            if(args.Length>0 && (args[0]=="--start" || args[0]=="--stop" || args[0]=="--status")) {
                string message="";
                int exit=0;
                try { if(args[0]!="--status") message=BotControl.Execute(args[0]=="--start"?"Start":"Stop"); } catch(Exception e) { message=e.Message;exit=1; }
                if(args.Length>1) File.WriteAllText(args[1],BotControl.Json.Serialize(new {ok=exit==0,message=message,status=BotControl.Status()}),Encoding.UTF8);
                return exit;
            }
            BotControl.EnsureListener();
            Application.EnableVisualStyles(); Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new BotWindow(true)); return 0;
        } catch(Exception e) { MessageBox.Show(e.Message,"Бот по подаркам",MessageBoxButtons.OK,MessageBoxIcon.Error); return 1; }
    }
}
