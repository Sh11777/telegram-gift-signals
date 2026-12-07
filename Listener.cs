using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Security.Cryptography;

public static class Listener {
    static readonly string Root=AppDomain.CurrentDomain.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar);
    static readonly string Data=Path.Combine(Root,"data");
    static readonly JavaScriptSerializer Json=new JavaScriptSerializer();
    static readonly string Instance=Guid.NewGuid().ToString("N");
    static string lastError="";
    static bool Locked() {
        try {using(var f=new FileStream(Path.Combine(Data,"watch.lock"),FileMode.OpenOrCreate,FileAccess.ReadWrite,FileShare.None)){}return false;}
        catch(IOException){return true;}
    }
    static void WriteState() {
        string target=Path.Combine(Data,"listener-status.json"),tmp=target+"."+Instance+".tmp";
        File.WriteAllText(tmp,Json.Serialize(new {instanceId=Instance,processId=Process.GetCurrentProcess().Id,at=DateTime.UtcNow.ToString("o"),workerRunning=Locked(),lastError=lastError}),Encoding.UTF8);
        if(File.Exists(target))File.Replace(tmp,target,null);else File.Move(tmp,target);
    }
    static void EnsureStarted() {
        if(Locked()){lastError="";return;}
        string result=Path.Combine(Data,"listener-result-"+Instance+".json");
        if(File.Exists(result))File.Delete(result);
        var info=new ProcessStartInfo {
            FileName=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System),@"WindowsPowerShell\v1.0\powershell.exe"),
            Arguments="-NoProfile -ExecutionPolicy Bypass -File \""+Path.Combine(Root,"control.ps1")+"\" -Action Start -ResultFile \""+result+"\"",
            WorkingDirectory=Root,UseShellExecute=false,CreateNoWindow=true
        };
        info.EnvironmentVariables.Remove("PSModulePath");
        using(var proc=Process.Start(info)) {
            DateTime end=DateTime.UtcNow.AddSeconds(50);
            while(DateTime.UtcNow<end && !File.Exists(result))Thread.Sleep(250);
        }
        if(File.Exists(result)) {
            var answer=Json.DeserializeObject(File.ReadAllText(result)) as System.Collections.Generic.Dictionary<string,object>;
            lastError=answer!=null && answer.ContainsKey("ok") && (bool)answer["ok"]?"":Convert.ToString(answer["message"]);
            File.Delete(result);
        } else lastError="Нет ответа запуска. Следующая попытка будет автоматически.";
    }
    [STAThread] public static int Main() {
        Directory.CreateDirectory(Data);
        string key;
        using(var hash=SHA256.Create())key=BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(Root.ToLowerInvariant()))).Replace("-","");
        using(var mutex=new Mutex(false,"Local\\GiftBotListener-"+key)) {
            bool owned;
            try{owned=mutex.WaitOne(0);}catch(AbandonedMutexException){owned=true;}
            if(!owned)return 0;
            try {
                while(true) {
                    try {
                        string stopFile=Path.Combine(Data,"listener-stop.json");
                        if(File.Exists(stopFile)) {
                            var request=Json.DeserializeObject(File.ReadAllText(stopFile)) as System.Collections.Generic.Dictionary<string,object>;
                            if(request!=null && request.ContainsKey("instanceId") && Convert.ToString(request["instanceId"])==Instance)return 0;
                        }
                        EnsureStarted();WriteState();
                    } catch(Exception error){lastError=error.Message;try{WriteState();}catch{}}
                    Thread.Sleep(10000);
                }
            } finally {mutex.ReleaseMutex();}
        }
    }
}
