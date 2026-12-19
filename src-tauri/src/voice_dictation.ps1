$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
try {
  Add-Type -ReferencedAssemblies 'System.Speech' -TypeDefinition @'
using System;
using System.Globalization;
using System.Speech.Recognition;
using System.Text;
using System.Threading;

namespace DevHudVoice {
  public static class Dictation {
    private static readonly object Gate = new object();

    private static void Send(string line) {
      lock (Gate) {
        Console.Out.WriteLine(line);
        Console.Out.Flush();
      }
    }

    private static string Esc(string value) {
      if (value == null) return "";
      StringBuilder sb = new StringBuilder(value.Length + 8);
      foreach (char c in value) {
        if (c == '\\') sb.Append("\\\\");
        else if (c == '"') sb.Append("\\\"");
        else if (c == '\n') sb.Append("\\n");
        else if (c == '\r') sb.Append("\\r");
        else if (c == '\t') sb.Append("\\t");
        else if (c < ' ') sb.Append(" ");
        else sb.Append(c);
      }
      return sb.ToString();
    }

    private static void Error(string message) {
      Send("{\"kind\":\"error\",\"message\":\"" + Esc(message) + "\"}");
    }

    public static int Run() {
      SpeechRecognitionEngine engine = null;
      try {
        RecognizerInfo info = null;
        foreach (RecognizerInfo candidate in SpeechRecognitionEngine.InstalledRecognizers()) {
          if (info == null) info = candidate;
          if (string.Equals(candidate.Culture.Name, "en-US", StringComparison.OrdinalIgnoreCase)) {
            info = candidate;
            break;
          }
        }
        if (info == null) {
          Error("No Windows speech recognizer is installed.");
          return 1;
        }
        engine = new SpeechRecognitionEngine(info);
        engine.LoadGrammar(new DictationGrammar());
        engine.SpeechHypothesized += delegate(object sender, SpeechHypothesizedEventArgs e) {
          if (e.Result != null && e.Result.Text.Length > 0) {
            Send("{\"kind\":\"partial\",\"text\":\"" + Esc(e.Result.Text) + "\"}");
          }
        };
        engine.SpeechRecognized += delegate(object sender, SpeechRecognizedEventArgs e) {
          if (e.Result != null && e.Result.Text.Trim().Length > 0) {
            Send("{\"kind\":\"final\",\"text\":\"" + Esc(e.Result.Text) + "\",\"confidence\":" + e.Result.Confidence.ToString("0.###", CultureInfo.InvariantCulture) + "}");
          }
        };
        engine.RecognizeCompleted += delegate(object sender, RecognizeCompletedEventArgs e) {
          if (e.Error != null) Error(e.Error.Message);
          Send("{\"kind\":\"closed\"}");
        };
        engine.SetInputToDefaultAudioDevice();
        engine.RecognizeAsync(RecognizeMode.Multiple);
        Send("{\"kind\":\"ready\"}");
        Thread.Sleep(Timeout.Infinite);
      } catch (Exception ex) {
        Error(ex.Message);
        return 1;
      } finally {
        if (engine != null) {
          try { engine.Dispose(); } catch { }
        }
      }
      return 0;
    }
  }
}
'@
  [DevHudVoice.Dictation]::Run()
} catch {
  $msg = $_.Exception.Message.Replace('\', '\\').Replace('"', '\"').Replace("`r", ' ').Replace("`n", ' ')
  [Console]::Out.WriteLine('{"kind":"error","message":"' + $msg + '"}')
  exit 1
}
