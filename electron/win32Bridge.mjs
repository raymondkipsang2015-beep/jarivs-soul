import { execFile, spawn } from 'node:child_process';
import readline from 'node:readline';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const WIN32_COMMON_HEADER = `
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type @"
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class JarvisWin32 {
  [StructLayout(LayoutKind.Sequential)]
  public struct POINT {
    public int X;
    public int Y;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct RECT {
    public int Left;
    public int Top;
    public int Right;
    public int Bottom;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct MOUSEINPUT {
    public int dx;
    public int dy;
    public uint mouseData;
    public uint dwFlags;
    public uint time;
    public IntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct KEYBDINPUT {
    public ushort wVk;
    public ushort wScan;
    public uint dwFlags;
    public uint time;
    public IntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Explicit)]
  public struct INPUTUNION {
    [FieldOffset(0)] public MOUSEINPUT mi;
    [FieldOffset(0)] public KEYBDINPUT ki;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct INPUT {
    public uint type;
    public INPUTUNION u;
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct MSG {
    public IntPtr hwnd;
    public uint message;
    public IntPtr wParam;
    public IntPtr lParam;
    public uint time;
    public POINT pt;
  }

  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  public delegate void WinEventDelegate(IntPtr hWinEventHook, uint eventType, IntPtr hwnd, int idObject, int idChild, uint dwEventThread, uint dwmsEventTime);

  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT lpPoint);
  [DllImport("user32.dll")] public static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int nIndex);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsHungAppWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  private static bool _dpiInitialized = false;
  public static void EnsurePerMonitorDpiAware() {
    if (_dpiInitialized) return;
    _dpiInitialized = true;
    try {
      // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4 (Windows 10 1703+ / Windows 11)
      if (!SetProcessDpiAwarenessContext(new IntPtr(-4))) {
        SetProcessDPIAware();
      }
    } catch {
      try { SetProcessDPIAware(); } catch {}
    }
  }
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] public static extern short VkKeyScanEx(char ch, IntPtr dwhkl);
  [DllImport("user32.dll")] public static extern IntPtr GetKeyboardLayout(uint idThread);
  [DllImport("user32.dll")] public static extern IntPtr SetWinEventHook(uint eventMin, uint eventMax, IntPtr hmodWinEventProc, WinEventDelegate lpfnWinEventProc, uint idProcess, uint idThread, uint dwFlags);
  [DllImport("user32.dll")] public static extern bool UnhookWinEvent(IntPtr hWinEventHook);
  [DllImport("user32.dll")] public static extern bool PeekMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax, uint wRemoveMsg);
  [DllImport("user32.dll")] public static extern uint MsgWaitForMultipleObjects(uint nCount, IntPtr[] pHandles, bool fWaitAll, uint dwMilliseconds, uint dwWakeMask);
  [DllImport("user32.dll")] public static extern bool TranslateMessage(ref MSG lpMsg);
  [DllImport("user32.dll")] public static extern IntPtr DispatchMessage(ref MSG lpMsg);

  public static void FocusWindow(IntPtr hWnd) {
    if (IsIconic(hWnd)) { ShowWindow(hWnd, 9); }
    IntPtr fg = GetForegroundWindow();
    uint dummy = 0;
    uint fgThread = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out dummy) : 0;
    uint curThread = GetCurrentThreadId();
    if (fgThread != 0 && fgThread != curThread) {
      AttachThreadInput(curThread, fgThread, true);
    }
    BringWindowToTop(hWnd);
    SetForegroundWindow(hWnd);
    if (fgThread != 0 && fgThread != curThread) {
      AttachThreadInput(curThread, fgThread, false);
    }
  }

  public const uint INPUT_MOUSE = 0;
  public const uint INPUT_KEYBOARD = 1;
  public const uint MOUSEEVENTF_MOVE = 0x0001;
  public const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
  public const uint MOUSEEVENTF_LEFTUP = 0x0004;
  public const uint MOUSEEVENTF_RIGHTDOWN = 0x0008;
  public const uint MOUSEEVENTF_RIGHTUP = 0x0010;
  public const uint MOUSEEVENTF_MIDDLEDOWN = 0x0020;
  public const uint MOUSEEVENTF_MIDDLEUP = 0x0040;
  public const uint MOUSEEVENTF_WHEEL = 0x0800;
  public const uint MOUSEEVENTF_HWHEEL = 0x01000;
  public const uint MOUSEEVENTF_ABSOLUTE = 0x8000;
  public const uint MOUSEEVENTF_VIRTUALDESK = 0x4000;
  public const uint KEYEVENTF_KEYUP = 0x0002;
  public const uint KEYEVENTF_UNICODE = 0x0004;
  public const uint WM_CLOSE = 0x0010;

  public static void MoveAbs(int x, int y) {
    EnsurePerMonitorDpiAware();
    int vx = GetSystemMetrics(76);
    int vy = GetSystemMetrics(77);
    int vw = Math.Max(1, GetSystemMetrics(78));
    int vh = Math.Max(1, GetSystemMetrics(79));
    int nx = (int)Math.Round(((double)(x - vx) * 65535.0) / Math.Max(1, vw - 1));
    int ny = (int)Math.Round(((double)(y - vy) * 65535.0) / Math.Max(1, vh - 1));
    INPUT[] inp = new INPUT[1];
    inp[0].type = INPUT_MOUSE;
    inp[0].u.mi.dx = nx;
    inp[0].u.mi.dy = ny;
    inp[0].u.mi.dwFlags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
    SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
    SetCursorPos(x, y);
  }

  public static void MoveSmooth(int x, int y, int steps, int stepDelayMs) {
    EnsurePerMonitorDpiAware();
    POINT cur;
    GetCursorPos(out cur);
    int dx = x - cur.X;
    int dy = y - cur.Y;
    double dist = Math.Sqrt(dx * dx + dy * dy);
    if (dist < 24 || steps <= 1) {
      MoveAbs(x, y);
      return;
    }
    int clamped = Math.Max(2, Math.Min(16, steps));
    for (int i = 1; i <= clamped; i++) {
      double t = (double)i / clamped;
      double ease = t * t * (3.0 - 2.0 * t);
      int ix = (int)Math.Round(cur.X + dx * ease);
      int iy = (int)Math.Round(cur.Y + dy * ease);
      MoveAbs(ix, iy);
      if (stepDelayMs > 0) System.Threading.Thread.Sleep(stepDelayMs);
    }
  }

  public static void MouseButtonFlag(uint flags, uint data) {
    INPUT[] inp = new INPUT[1];
    inp[0].type = INPUT_MOUSE;
    inp[0].u.mi.mouseData = data;
    inp[0].u.mi.dwFlags = flags;
    SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
  }

  public static void SendUnicodeText(string text) {
    if (string.IsNullOrEmpty(text)) return;
    // Chunk SendInput calls to avoid dropped characters on long Windows paths/dialogs
    const int chunkChars = 16;
    for (int offset = 0; offset < text.Length; offset += chunkChars) {
      int end = Math.Min(text.Length, offset + chunkChars);
      var list = new List<INPUT>();
      for (int idx = offset; idx < end; idx++) {
        char c = text[idx];
        if (c == '\\r') continue;
        if (c == '\\n') {
          INPUT kd = new INPUT(); kd.type = INPUT_KEYBOARD; kd.u.ki.wVk = 0x0D;
          INPUT ku = new INPUT(); ku.type = INPUT_KEYBOARD; ku.u.ki.wVk = 0x0D; ku.u.ki.dwFlags = KEYEVENTF_KEYUP;
          list.Add(kd); list.Add(ku);
          continue;
        }
        INPUT down = new INPUT();
        down.type = INPUT_KEYBOARD;
        down.u.ki.wScan = (ushort)c;
        down.u.ki.dwFlags = KEYEVENTF_UNICODE;
        INPUT up = new INPUT();
        up.type = INPUT_KEYBOARD;
        up.u.ki.wScan = (ushort)c;
        up.u.ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;
        list.Add(down);
        list.Add(up);
      }
      if (list.Count > 0) {
        SendInput((uint)list.Count, list.ToArray(), Marshal.SizeOf(typeof(INPUT)));
      }
      if (end < text.Length) {
        System.Threading.Thread.Sleep(6);
      }
    }
  }

  public static void SendUnicodeTextAndEnter(string text) {
    var list = new List<INPUT>();
    if (!string.IsNullOrEmpty(text)) {
      foreach (char c in text) {
        if (c == '\\r') continue;
        if (c == '\\n') {
          INPUT kd = new INPUT(); kd.type = INPUT_KEYBOARD; kd.u.ki.wVk = 0x0D;
          INPUT ku = new INPUT(); ku.type = INPUT_KEYBOARD; ku.u.ki.wVk = 0x0D; ku.u.ki.dwFlags = KEYEVENTF_KEYUP;
          list.Add(kd); list.Add(ku);
          continue;
        }
        INPUT down = new INPUT();
        down.type = INPUT_KEYBOARD;
        down.u.ki.wScan = (ushort)c;
        down.u.ki.dwFlags = KEYEVENTF_UNICODE;
        INPUT up = new INPUT();
        up.type = INPUT_KEYBOARD;
        up.u.ki.wScan = (ushort)c;
        up.u.ki.dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP;
        list.Add(down);
        list.Add(up);
      }
    }
    INPUT enterDown = new INPUT(); enterDown.type = INPUT_KEYBOARD; enterDown.u.ki.wVk = 0x0D;
    INPUT enterUp = new INPUT(); enterUp.type = INPUT_KEYBOARD; enterUp.u.ki.wVk = 0x0D; enterUp.u.ki.dwFlags = KEYEVENTF_KEYUP;
    list.Add(enterDown);
    list.Add(enterUp);
    SendInput((uint)list.Count, list.ToArray(), Marshal.SizeOf(typeof(INPUT)));
  }

  public static void KeyVk(ushort vk, bool keyUp) {
    INPUT[] inp = new INPUT[1];
    inp[0].type = INPUT_KEYBOARD;
    inp[0].u.ki.wVk = vk;
    inp[0].u.ki.dwFlags = keyUp ? KEYEVENTF_KEYUP : 0;
    SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
  }

  public static void ReleaseModifiersAndMouse() {
    ushort[] vks = new ushort[] { 0x10, 0x11, 0x12, 0x5B, 0x5C };
    foreach (var vk in vks) { KeyVk(vk, true); }
    MouseButtonFlag(MOUSEEVENTF_LEFTUP, 0);
    MouseButtonFlag(MOUSEEVENTF_RIGHTUP, 0);
    MouseButtonFlag(MOUSEEVENTF_MIDDLEUP, 0);
  }

  public static bool WaitForWinEventOrTimeout(int timeoutMs) {
    bool signaled = false;
    WinEventDelegate proc = (hHook, evt, hwnd, idObj, idChild, thread, time) => {
      if (idObj == 0 && hwnd != IntPtr.Zero) { signaled = true; }
    };
    IntPtr h1 = SetWinEventHook(0x0003, 0x0003, IntPtr.Zero, proc, 0, 0, 0);
    IntPtr h2 = SetWinEventHook(0x8002, 0x8002, IntPtr.Zero, proc, 0, 0, 0);
    int start = Environment.TickCount;
    try {
      while (!signaled) {
        int elapsed = unchecked(Environment.TickCount - start);
        if (elapsed >= timeoutMs) break;
        uint waitMs = (uint)Math.Max(1, Math.Min(35, timeoutMs - elapsed));
        MsgWaitForMultipleObjects(0, null, false, waitMs, 0x04FF);
        MSG msg;
        while (PeekMessage(out msg, IntPtr.Zero, 0, 0, 1)) {
          TranslateMessage(ref msg);
          DispatchMessage(ref msg);
        }
      }
    } finally {
      if (h1 != IntPtr.Zero) UnhookWinEvent(h1);
      if (h2 != IntPtr.Zero) UnhookWinEvent(h2);
    }
    return signaled;
  }
}
"@
[JarvisWin32]::SetProcessDPIAware() | Out-Null
`;

const PS_FUNCTIONS_BLOCK = `
$vkMap = @{
  'ctrl' = 0x11; 'control' = 0x11; 'shift' = 0x10; 'alt' = 0x12; 'win' = 0x5B; 'lwin' = 0x5B; 'meta' = 0x5B;
  'enter' = 0x0D; 'return' = 0x0D; 'tab' = 0x09; 'esc' = 0x1B; 'escape' = 0x1B;
  'backspace' = 0x08; 'delete' = 0x2E; 'del' = 0x2E; 'space' = 0x20;
  'up' = 0x26; 'down' = 0x28; 'left' = 0x25; 'right' = 0x27;
  'home' = 0x24; 'end' = 0x23; 'pageup' = 0x21; 'pagedown' = 0x22;
  'f1' = 0x70; 'f2' = 0x71; 'f3' = 0x72; 'f4' = 0x73; 'f5' = 0x74; 'f6' = 0x75;
  'f7' = 0x76; 'f8' = 0x77; 'f9' = 0x78; 'f10' = 0x79; 'f11' = 0x7A; 'f12' = 0x7B;
  'volume_mute' = 0xAD; 'volume_down' = 0xAE; 'volume_up' = 0xAF;
  'media_next' = 0xB0; 'media_next_track' = 0xB0;
  'media_prev' = 0xB1; 'media_prev_track' = 0xB1;
  'media_stop' = 0xB2; 'media_play_pause' = 0xB3
}

function Resolve-Vk([string]$name) {
  if ([string]::IsNullOrWhiteSpace($name)) { return [uint16]0 }
  $k = $name.Trim().ToLowerInvariant()
  if ($vkMap.ContainsKey($k)) { return [uint16]$vkMap[$k] }
  if ($k.Length -eq 1) {
    $ch = $k.ToUpperInvariant()[0]
    $code = [int][char]$ch
    if (($code -ge 65 -and $code -le 90) -or ($code -ge 48 -and $code -le 57)) {
      return [uint16]$code
    }
    $scan = [JarvisWin32]::VkKeyScanEx($name[0], [JarvisWin32]::GetKeyboardLayout(0))
    return [uint16]($scan -band 0xFF)
  }
  return [uint16]0
}

function Get-WindowEntry($hWnd, $fg) {
  $len = [JarvisWin32]::GetWindowTextLength($hWnd)
  if ($len -le 0) { return $null }
  $sb = New-Object System.Text.StringBuilder ($len + 1)
  [JarvisWin32]::GetWindowText($hWnd, $sb, $sb.Capacity) | Out-Null
  $title = $sb.ToString().Trim()
  if ([string]::IsNullOrWhiteSpace($title)) { return $null }
  $rect = New-Object JarvisWin32+RECT
  [JarvisWin32]::GetWindowRect($hWnd, [ref]$rect) | Out-Null
  $w = $rect.Right - $rect.Left
  $h = $rect.Bottom - $rect.Top
  if ($w -le 10 -or $h -le 10) { return $null }
  [uint32]$procId = 0
  [JarvisWin32]::GetWindowThreadProcessId($hWnd, [ref]$procId) | Out-Null
  $procName = 'unknown'
  try { $procName = (Get-Process -Id $procId -ErrorAction Stop).ProcessName } catch {}
  $clsSb = New-Object System.Text.StringBuilder 256
  [JarvisWin32]::GetClassName($hWnd, $clsSb, $clsSb.Capacity) | Out-Null
  $clsName = $clsSb.ToString()
  return [PSCustomObject]@{
    handle = $hWnd.ToInt64().ToString()
    title = $title
    className = $clsName
    processName = $procName
    pid = [int]$procId
    bounds = @{ x = $rect.Left; y = $rect.Top; width = $w; height = $h }
    isMinimized = [JarvisWin32]::IsIconic($hWnd)
    isMaximized = [JarvisWin32]::IsZoomed($hWnd)
    isForeground = ($hWnd -eq $fg)
    isResponding = (-not [JarvisWin32]::IsHungAppWindow($hWnd))
  }
}

function Invoke-ListWindows {
  $fg = [JarvisWin32]::GetForegroundWindow()
  $results = New-Object System.Collections.ArrayList
  [JarvisWin32]::EnumWindows({
    param($hWnd, $lParam)
    if (-not [JarvisWin32]::IsWindowVisible($hWnd)) { return $true }
    $entry = Get-WindowEntry $hWnd $fg
    if ($null -ne $entry) { $null = $results.Add($entry) }
    return $true
  }, [IntPtr]::Zero) | Out-Null
  return ,$results
}

function Invoke-InspectForegroundWindow {
  $fg = [JarvisWin32]::GetForegroundWindow()
  if ($fg -eq [IntPtr]::Zero) { return $null }
  return (Get-WindowEntry $fg $fg)
}

function Invoke-InspectFocusedControl {
  $el = $null
  try { $el = [System.Windows.Automation.AutomationElement]::FocusedElement } catch {}
  $fg = Invoke-InspectForegroundWindow
  if ($null -eq $el) {
    return @{
      name = ''; automationId = ''; controlType = 'none'; className = '';
      processName = if ($fg) { $fg.processName } else { '' };
      windowTitle = if ($fg) { $fg.title } else { '' };
      hasKeyboardFocus = $false; isEnabled = $false; isPassword = $false
    }
  }
  $name = ''
  $aid = ''
  $ctype = 'unknown'
  $cls = ''
  $focus = $false
  $enabled = $false
  $isPwd = $false
  $bounds = $null
  $procName = if ($fg) { $fg.processName } else { '' }
  try {
    $name = [string]$el.Current.Name
    $aid = [string]$el.Current.AutomationId
    $ctype = $el.Current.ControlType.ProgrammaticName.Replace('ControlType.', '').ToLowerInvariant()
    $cls = [string]$el.Current.ClassName
    $focus = [bool]$el.Current.HasKeyboardFocus
    $enabled = [bool]$el.Current.IsEnabled
    $isPwd = [bool]$el.Current.IsPassword
    $rect = $el.Current.BoundingRectangle
    if (-not [double]::IsInfinity($rect.Width) -and $rect.Width -gt 0) {
      $bounds = @{ x = [int][Math]::Round($rect.X); y = [int][Math]::Round($rect.Y); width = [int][Math]::Round($rect.Width); height = [int][Math]::Round($rect.Height) }
    }
    if ($el.Current.ProcessId -gt 0) {
      try { $procName = (Get-Process -Id $el.Current.ProcessId -ErrorAction Stop).ProcessName } catch {}
    }
  } catch {}
  $valPreview = $null
  try {
    $vp = $null
    if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
      $valPreview = if ($isPwd) { '[REDACTED]' } else { [string]$vp.Current.Value }
      if ($valPreview.Length -gt 80) { $valPreview = $valPreview.Substring(0, 80) }
    }
  } catch {}
  return @{
    name = $name; automationId = $aid; controlType = $ctype; className = $cls;
    processName = $procName; windowTitle = if ($fg) { $fg.title } else { '' };
    hasKeyboardFocus = $focus; isEnabled = $enabled; isPassword = $isPwd;
    valuePreview = $valPreview; bounds = $bounds
  }
}

function Invoke-InspectSearchState {
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $fc = Invoke-InspectFocusedControl
  $fg = [JarvisWin32]::GetForegroundWindow()
  $searchProcs = @('searchhost', 'searchapp', 'startmenuexperiencehost', 'shellexperiencehost', 'searchui')
  $procLower = ([string]$fc.processName).ToLowerInvariant()
  $titleLower = ([string]$fc.windowTitle).ToLowerInvariant()
  $isSearchShell = ($searchProcs -contains $procLower) -or $titleLower.Contains('search') -or $titleLower.Contains('start')
  $isEditFocused = ($fc.controlType -eq 'edit') -and $fc.hasKeyboardFocus -and $fc.isEnabled
  $results = New-Object System.Collections.ArrayList
  $searchInputBounds = $fc.bounds
  $noResults = $false

  if ($fg -ne [IntPtr]::Zero -and $isSearchShell) {
    try {
      $root = [System.Windows.Automation.AutomationElement]::FromHandle($fg)
      if ($null -ne $root) {
        $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
        $q = New-Object System.Collections.Queue
        $q.Enqueue(@($root, 0))
        $visited = 0
        while ($q.Count -gt 0 -and $visited -lt 90) {
          $pair = $q.Dequeue()
          $node = $pair[0]; $d = $pair[1]; $visited++
          try {
            $nt = $node.Current.ControlType.ProgrammaticName.Replace('ControlType.', '').ToLowerInvariant()
            $nn = [string]$node.Current.Name
            $na = [string]$node.Current.AutomationId
            if ($nt -eq 'edit' -and $null -eq $searchInputBounds) {
              $r = $node.Current.BoundingRectangle
              if (-not [double]::IsInfinity($r.Width) -and $r.Width -gt 10) {
                $searchInputBounds = @{ x = [int][Math]::Round($r.X); y = [int][Math]::Round($r.Y); width = [int][Math]::Round($r.Width); height = [int][Math]::Round($r.Height) }
              }
            }
            if (($nt -eq 'listitem' -or $nt -eq 'button' -or $nt -eq 'text') -and -not [string]::IsNullOrWhiteSpace($nn)) {
              $nl = $nn.ToLowerInvariant()
              if ($nl.Contains('no results found') -or $nl.Contains('couldn''t find')) { $noResults = $true }
              if ($results.Count -lt 8 -and ($nt -eq 'listitem' -or $na.ToLowerInvariant().Contains('result'))) {
                $rb = $null
                $rr = $node.Current.BoundingRectangle
                if (-not [double]::IsInfinity($rr.Width) -and $rr.Width -gt 4) {
                  $rb = @{ x = [int][Math]::Round($rr.X); y = [int][Math]::Round($rr.Y); width = [int][Math]::Round($rr.Width); height = [int][Math]::Round($rr.Height) }
                }
                $null = $results.Add(@{ name = $nn; type = $nt; bounds = $rb })
              }
            }
            if ($d -lt 5) {
              $ch = $walker.GetFirstChild($node)
              $sib = 0
              while ($null -ne $ch -and $sib -lt 25) {
                $q.Enqueue(@($ch, ($d + 1)))
                $ch = $walker.GetNextSibling($ch)
                $sib++
              }
            }
          } catch {}
        }
      }
    } catch {}
  }

  $sw.Stop()
  return @{
    startVisible = [bool]$isSearchShell
    searchReady = [bool]($isSearchShell -and ($isEditFocused -or $fc.isEnabled))
    focusedInSearch = [bool]($isSearchShell -and $isEditFocused)
    searchInputName = $fc.name
    searchQueryText = $fc.valuePreview
    searchInputBounds = $searchInputBounds
    results = @($results)
    noResultsDetected = $noResults
    searchWindowTitle = $fc.windowTitle
    detectionSource = if ($isSearchShell) { 'uia' } else { 'none' }
    durationMs = [int]$sw.ElapsedMilliseconds
  }
}

function Invoke-WaitForWindowEvent($p) {
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $timeoutMs = if ($p.timeoutMs) { [int]$p.timeoutMs } else { 1500 }
  $targets = @()
  if ($p.targetTitles) { $targets += @($p.targetTitles) }
  if ($p.target) { $targets += [string]$p.target }
  $excludeHandles = @{}
  if ($p.excludeHandles) {
    foreach ($eh in $p.excludeHandles) { $excludeHandles[[string]$eh] = $true }
  }
  $searchProcs = @('searchhost', 'searchapp', 'startmenuexperiencehost', 'shellexperiencehost', 'searchui')

  function Match-Window($win) {
    if ($null -eq $win) { return $false }
    if ($searchProcs -contains $win.processName.ToLowerInvariant()) { return $false }
    if ($excludeHandles.ContainsKey([string]$win.handle) -and -not $win.isForeground) { return $false }
    $tLower = $win.title.ToLowerInvariant()
    $pLower = $win.processName.ToLowerInvariant()
    if ($targets.Count -eq 0) {
      return (-not $excludeHandles.ContainsKey([string]$win.handle))
    }
    foreach ($needle in $targets) {
      $nl = ([string]$needle).Trim().ToLowerInvariant()
      if ([string]::IsNullOrWhiteSpace($nl)) { continue }
      if ($tLower.Contains($nl) -or $pLower.Contains($nl)) { return $true }
    }
    return $false
  }

  while ($sw.ElapsedMilliseconds -lt $timeoutMs) {
    $fg = Invoke-InspectForegroundWindow
    if (Match-Window $fg) {
      $sw.Stop()
      return @{
        matched = $true; timedOut = $false;
        reason = "Foreground window matched: $($fg.title) ($($fg.processName))";
        window = $fg; foregroundWindow = $fg;
        eventType = 'foreground_change'; elapsedMs = [int]$sw.ElapsedMilliseconds
      }
    }
    $all = Invoke-ListWindows
    foreach ($w in $all) {
      if (Match-Window $w) {
        $sw.Stop()
        return @{
          matched = $true; timedOut = $false;
          reason = "Window created/visible: $($w.title) ($($w.processName))";
          window = $w; foregroundWindow = $fg;
          eventType = 'window_created'; elapsedMs = [int]$sw.ElapsedMilliseconds
        }
      }
    }
    $rem = [int]($timeoutMs - $sw.ElapsedMilliseconds)
    if ($rem -le 0) { break }
    $null = [JarvisWin32]::WaitForWinEventOrTimeout([Math]::Min(140, $rem))
  }

  $sw.Stop()
  $lastFg = Invoke-InspectForegroundWindow
  return @{
    matched = $false; timedOut = $true;
    reason = "Timed out after $($sw.ElapsedMilliseconds)ms waiting for matching application window.";
    window = $null; foregroundWindow = $lastFg;
    eventType = 'timeout'; elapsedMs = [int]$sw.ElapsedMilliseconds
  }
}

function Invoke-KeyboardAction($p) {
  if ($p.action -eq 'type_and_enter') {
    [JarvisWin32]::SendUnicodeTextAndEnter([string]$p.text)
    return @{ ok = $true }
  }
  if ($p.action -eq 'open_start_menu') {
    [JarvisWin32]::KeyVk(0x5B, $false)
    Start-Sleep -Milliseconds 12
    [JarvisWin32]::KeyVk(0x5B, $true)
    return @{ ok = $true }
  }
  if ($p.action -eq 'type_text') {
    [JarvisWin32]::SendUnicodeText([string]$p.text)
    return @{ ok = $true }
  }
  if ($p.action -eq 'paste_text') {
    $textToPaste = [string]$p.text
    $prevClip = $null
    try { $prevClip = [System.Windows.Forms.Clipboard]::GetText() } catch {}
    try {
      Add-Type -AssemblyName System.Windows.Forms -ErrorAction SilentlyContinue | Out-Null
      [System.Windows.Forms.Clipboard]::SetText($textToPaste)
      Start-Sleep -Milliseconds 35
      [JarvisWin32]::KeyVk(0x11, $false) # Ctrl down
      Start-Sleep -Milliseconds 12
      [JarvisWin32]::KeyVk(0x56, $false) # V down
      Start-Sleep -Milliseconds 12
      [JarvisWin32]::KeyVk(0x56, $true)  # V up
      Start-Sleep -Milliseconds 12
      [JarvisWin32]::KeyVk(0x11, $true)  # Ctrl up
      Start-Sleep -Milliseconds 60
      return @{ ok = $true; method = 'clipboard_paste'; length = $textToPaste.Length }
    } finally {
      if ($p.restoreClipboard -eq $true -and $null -ne $prevClip) {
        try { Start-Sleep -Milliseconds 80; [System.Windows.Forms.Clipboard]::SetText($prevClip) } catch {}
      }
    }
  }
  if ($p.action -eq 'press_key') {
    $vk = Resolve-Vk([string]$p.key)
    if ($vk -gt 0) {
      [JarvisWin32]::KeyVk($vk, $false)
      Start-Sleep -Milliseconds 10
      [JarvisWin32]::KeyVk($vk, $true)
    }
    return @{ ok = $true }
  }
  if ($p.action -eq 'hotkey') {
    $vks = New-Object System.Collections.Generic.List[uint16]
    foreach ($kn in $p.keys) {
      $vk = Resolve-Vk([string]$kn)
      if ($vk -gt 0) { $vks.Add($vk) }
    }
    foreach ($vk in $vks) { [JarvisWin32]::KeyVk($vk, $false); Start-Sleep -Milliseconds 10 }
    for ($i = $vks.Count - 1; $i -ge 0; $i--) { [JarvisWin32]::KeyVk($vks[$i], $true); Start-Sleep -Milliseconds 8 }
    return @{ ok = $true }
  }
  return @{ ok = $true }
}

function Invoke-QueryUiaElements($p) {
  $maxEls = 75
  if ($p -and $p.maxElements) {
    $maxEls = [Math]::Max(10, [Math]::Min(180, [int]$p.maxElements))
  }
  $fg = [JarvisWin32]::GetForegroundWindow()
  if ($fg -eq [IntPtr]::Zero) { return @() }
  $root = $null
  try { $root = [System.Windows.Automation.AutomationElement]::FromHandle($fg) } catch {}
  if ($null -eq $root) { return @() }
  $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  $queue = New-Object System.Collections.Queue
  $queue.Enqueue(@($root, 0))
  $out = New-Object System.Collections.ArrayList
  $idx = 0
  $visited = 0
  $fgClsSb = New-Object System.Text.StringBuilder 256
  [JarvisWin32]::GetClassName($fg, $fgClsSb, $fgClsSb.Capacity) | Out-Null
  $isNativeDialog = ($fgClsSb.ToString() -eq '#32770')
  $maxDepth = if ($isNativeDialog) { 10 } else { 7 }
  $maxVisited = if ($isNativeDialog) { 750 } else { 450 }
  while ($queue.Count -gt 0 -and $out.Count -lt $maxEls -and $visited -lt $maxVisited) {
    $pair = $queue.Dequeue()
    $el = $pair[0]
    $depth = $pair[1]
    $visited++
    try {
      $rect = $el.Current.BoundingRectangle
      if (-not [double]::IsInfinity($rect.Width) -and $rect.Width -gt 2 -and $rect.Height -gt 2) {
        $ctype = $el.Current.ControlType.ProgrammaticName.Replace('ControlType.', '')
        $name = $el.Current.Name
        $aid = $el.Current.AutomationId
        $isScrollable = $false
        try {
          $sp = $null
          if ($el.TryGetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern, [ref]$sp)) {
            $isScrollable = ([bool]$sp.Current.VerticallyScrollable -or [bool]$sp.Current.HorizontallyScrollable)
          }
        } catch {}
        if (-not [string]::IsNullOrWhiteSpace($name) -or -not [string]::IsNullOrWhiteSpace($aid) -or $isScrollable) {
          $valPreview = $null
          try {
            $vp = $null
            if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
              $isPwd = $el.Current.IsPassword
              $valPreview = if ($isPwd) { '[REDACTED]' } else { [string]$vp.Current.Value }
              if ($valPreview.Length -gt 120) { $valPreview = $valPreview.Substring(0, 120) }
            }
          } catch {}
          $idx++
          $null = $out.Add([PSCustomObject]@{
            id = "uia_$idx"
            type = $ctype.ToLowerInvariant()
            label = if ([string]::IsNullOrWhiteSpace($name)) { if ([string]::IsNullOrWhiteSpace($aid)) { $ctype.ToLowerInvariant() } else { $aid } } else { $name }
            bounds = @{
              x = [int][Math]::Round($rect.X)
              y = [int][Math]::Round($rect.Y)
              width = [int][Math]::Round($rect.Width)
              height = [int][Math]::Round($rect.Height)
            }
            confidence = 0.98
            source = 'uia'
            automationId = $aid
            enabled = [bool]$el.Current.IsEnabled
            focused = [bool]$el.Current.HasKeyboardFocus
            valuePreview = $valPreview
            isScrollable = $isScrollable
          })
        }
      }
      if ($depth -lt $maxDepth) {
        $child = $walker.GetFirstChild($el)
        $sib = 0
        while ($null -ne $child -and $sib -lt 45) {
          $queue.Enqueue(@($child, ($depth + 1)))
          $child = $walker.GetNextSibling($child)
          $sib++
        }
      }
    } catch {}
  }
  return ,$out
}

function Invoke-DriveNativeFileDialog($p) {
  $fg = [JarvisWin32]::GetForegroundWindow()
  if ($fg -eq [IntPtr]::Zero) { return @{ ok = $false; method = 'none'; error = 'No foreground window.' } }
  $clsSb = New-Object System.Text.StringBuilder 256
  [JarvisWin32]::GetClassName($fg, $clsSb, $clsSb.Capacity) | Out-Null
  $clsName = $clsSb.ToString()
  $root = $null
  try { $root = [System.Windows.Automation.AutomationElement]::FromHandle($fg) } catch {}
  if ($null -eq $root) { return @{ ok = $false; method = 'none'; error = 'UIA root unavailable for dialog.' } }

  $valueToSet = [string]$p.selectedValue
  $confirm = ($p.confirm -ne $false)

  $fileInput = $null
  $confirmBtn = $null
  $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  $queue = New-Object System.Collections.Queue
  $queue.Enqueue(@($root, 0))
  $visited = 0
  while ($queue.Count -gt 0 -and $visited -lt 700) {
    $pair = $queue.Dequeue()
    $el = $pair[0]; $depth = $pair[1]; $visited++
    try {
      $aid = [string]$el.Current.AutomationId
      $nm = ([string]$el.Current.Name).Trim()
      $ct = $el.Current.ControlType.ProgrammaticName.Replace('ControlType.', '').ToLowerInvariant()
      if ($null -eq $fileInput -and ($ct -eq 'edit' -or $ct -eq 'combobox')) {
        if ($aid -eq '1148' -or $aid -eq '1152' -or $nm -match '^(file name|filename|folder):?$') {
          $fileInput = $el
        }
      }
      if ($null -eq $confirmBtn -and $ct -eq 'button') {
        if ($aid -eq '1' -or $nm -match '^(open|save|select folder|choose|upload|ok)$') {
          $confirmBtn = $el
        }
      }
      if ($null -ne $fileInput -and $null -ne $confirmBtn) { break }
      if ($depth -lt 10) {
        $ch = $walker.GetFirstChild($el); $sib = 0
        while ($null -ne $ch -and $sib -lt 45) {
          $queue.Enqueue(@($ch, ($depth + 1)))
          $ch = $walker.GetNextSibling($ch); $sib++
        }
      }
    } catch {}
  }

  $valueSet = $false
  $invoked = $false
  if ($null -ne $fileInput -and -not [string]::IsNullOrWhiteSpace($valueToSet)) {
    try {
      $vp = $null
      if ($fileInput.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
        $vp.SetValue($valueToSet)
        $valueSet = $true
      }
    } catch {}
  }
  if ($valueSet -and $confirm -and $null -ne $confirmBtn) {
    Start-Sleep -Milliseconds 120
    try {
      $ip = $null
      if ($confirmBtn.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$ip)) {
        $ip.Invoke()
        $invoked = $true
      }
    } catch {}
  }

  return @{
    ok = ($valueSet -and (-not $confirm -or $invoked))
    method = if ($valueSet -and $invoked) { 'uia_value_and_invoke' } elseif ($valueSet) { 'uia_value_only' } else { 'uia_unavailable' }
    className = $clsName
    valueSet = $valueSet
    invoked = $invoked
  }
}

function Invoke-InspectBrowserContext {
  $wins = Invoke-ListWindows
  $contexts = New-Object System.Collections.ArrayList
  $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  $nowIso = [DateTime]::UtcNow.ToString('o')
  $inspected = 0

  foreach ($w in $wins) {
    $pl = ([string]$w.processName).ToLowerInvariant()
    $browser = $null
    if ($pl -eq 'msedge' -or $pl.Contains('edge')) { $browser = 'edge' }
    elseif ($pl -eq 'chrome') { $browser = 'chrome' }
    elseif ($pl -eq 'firefox') { $browser = 'firefox' }
    if ($null -eq $browser) { continue }

    $tabs = New-Object System.Collections.ArrayList
    $activeUrl = ''
    $activeTabTitle = [string]$w.title

    if ($inspected -lt 4 -and -not $w.isMinimized) {
      $inspected++
      try {
        $hwnd = [IntPtr]([int64]$w.handle)
        $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
        if ($null -ne $root) {
          $q = New-Object System.Collections.Queue
          $q.Enqueue(@($root, 0))
          $visited = 0
          $tabIdx = 0
          while ($q.Count -gt 0 -and $visited -lt 110) {
            $pair = $q.Dequeue()
            $el = $pair[0]; $d = $pair[1]; $visited++
            try {
              $ct = $el.Current.ControlType.ProgrammaticName.Replace('ControlType.', '').ToLowerInvariant()
              $nm = [string]$el.Current.Name
              $aid = ([string]$el.Current.AutomationId).ToLowerInvariant()
              if ($ct -eq 'tabitem' -and -not [string]::IsNullOrWhiteSpace($nm) -and $tabs.Count -lt 12) {
                $tabIdx++
                $isSel = $false
                try {
                  $sp = $null
                  if ($el.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$sp)) {
                    $isSel = [bool]$sp.Current.IsSelected
                  }
                } catch {}
                if ($isSel) { $activeTabTitle = $nm }
                $rb = $null
                $r = $el.Current.BoundingRectangle
                if (-not [double]::IsInfinity($r.Width) -and $r.Width -gt 4) {
                  $rb = @{ x = [int][Math]::Round($r.X); y = [int][Math]::Round($r.Y); width = [int][Math]::Round($r.Width); height = [int][Math]::Round($r.Height) }
                }
                $null = $tabs.Add(@{ index = $tabIdx; title = $nm; isActive = $isSel; bounds = $rb })
              } elseif ($ct -eq 'edit' -and [string]::IsNullOrWhiteSpace($activeUrl)) {
                $nLower = $nm.ToLowerInvariant()
                if ($nLower.Contains('address') -or $nLower.Contains('search') -or $nLower.Contains('url') -or $aid.Contains('omnibox') -or $aid.Contains('address')) {
                  try {
                    $vp = $null
                    if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
                      $val = [string]$vp.Current.Value
                      if (-not [string]::IsNullOrWhiteSpace($val)) { $activeUrl = $val }
                    }
                  } catch {}
                }
              }
              if ($d -lt 5) {
                $ch = $walker.GetFirstChild($el)
                $sib = 0
                while ($null -ne $ch -and $sib -lt 25) {
                  $q.Enqueue(@($ch, ($d + 1)))
                  $ch = $walker.GetNextSibling($ch)
                  $sib++
                }
              }
            } catch {}
          }
        }
      } catch {}
    }

    $null = $contexts.Add([PSCustomObject]@{
      handle = [string]$w.handle
      browser = $browser
      windowTitle = [string]$w.title
      processName = [string]$w.processName
      activeTabTitle = $activeTabTitle
      activeUrl = $activeUrl
      tabs = @($tabs)
      lastActiveAt = $nowIso
    })
  }

  return ,$contexts
}

function Invoke-MouseAction($p) {
  $x = if ($null -ne $p.x) { [int][Math]::Round([double]$p.x) } else { $null }
  $y = if ($null -ne $p.y) { [int][Math]::Round([double]$p.y) } else { $null }
  if ($p.action -eq 'move') {
    if ($p.smooth -eq $false) {
      [JarvisWin32]::MoveAbs($x, $y)
    } else {
      [JarvisWin32]::MoveSmooth($x, $y, 7, 6)
    }
  } elseif ($p.action -eq 'click') {
    if ($p.smooth -eq $true) { [JarvisWin32]::MoveSmooth($x, $y, 6, 5) } else { [JarvisWin32]::MoveAbs($x, $y) }
    Start-Sleep -Milliseconds 20
    if ($p.button -eq 'right') {
      [JarvisWin32]::MouseButtonFlag([JarvisWin32]::MOUSEEVENTF_RIGHTDOWN, 0)
      Start-Sleep -Milliseconds 12
      [JarvisWin32]::MouseButtonFlag([JarvisWin32]::MOUSEEVENTF_RIGHTUP, 0)
    } elseif ($p.button -eq 'middle') {
      [JarvisWin32]::MouseButtonFlag([JarvisWin32]::MOUSEEVENTF_MIDDLEDOWN, 0)
      Start-Sleep -Milliseconds 12
      [JarvisWin32]::MouseButtonFlag([JarvisWin32]::MOUSEEVENTF_MIDDLEUP, 0)
    } else {
      [JarvisWin32]::MouseButtonFlag([JarvisWin32]::MOUSEEVENTF_LEFTDOWN, 0)
      Start-Sleep -Milliseconds 12
      [JarvisWin32]::MouseButtonFlag([JarvisWin32]::MOUSEEVENTF_LEFTUP, 0)
    }
  } elseif ($p.action -eq 'double_click') {
    [JarvisWin32]::MoveAbs($x, $y)
    Start-Sleep -Milliseconds 20
    [JarvisWin32]::MouseButtonFlag([JarvisWin32]::MOUSEEVENTF_LEFTDOWN, 0)
    [JarvisWin32]::MouseButtonFlag([JarvisWin32]::MOUSEEVENTF_LEFTUP, 0)
    Start-Sleep -Milliseconds 45
    [JarvisWin32]::MouseButtonFlag([JarvisWin32]::MOUSEEVENTF_LEFTDOWN, 0)
    [JarvisWin32]::MouseButtonFlag([JarvisWin32]::MOUSEEVENTF_LEFTUP, 0)
  } elseif ($p.action -eq 'right_click') {
    [JarvisWin32]::MoveAbs($x, $y)
    Start-Sleep -Milliseconds 20
    [JarvisWin32]::MouseButtonFlag([JarvisWin32]::MOUSEEVENTF_RIGHTDOWN, 0)
    Start-Sleep -Milliseconds 12
    [JarvisWin32]::MouseButtonFlag([JarvisWin32]::MOUSEEVENTF_RIGHTUP, 0)
  } elseif ($p.action -eq 'mouse_down') {
    if ($null -ne $x -and $null -ne $y) { [JarvisWin32]::MoveAbs($x, $y) }
    [JarvisWin32]::MouseButtonFlag([JarvisWin32]::MOUSEEVENTF_LEFTDOWN, 0)
  } elseif ($p.action -eq 'mouse_up') {
    if ($null -ne $x -and $null -ne $y) { [JarvisWin32]::MoveAbs($x, $y) }
    [JarvisWin32]::MouseButtonFlag([JarvisWin32]::MOUSEEVENTF_LEFTUP, 0)
  } elseif ($p.action -eq 'scroll') {
    if ($null -ne $x -and $null -ne $y) { [JarvisWin32]::MoveAbs($x, $y) }
    $dy = if ($null -ne $p.deltaY) { [int]$p.deltaY } else { 0 }
    $dx = if ($null -ne $p.deltaX) { [int]$p.deltaX } else { 0 }
    if ($dy -ne 0) {
      $wheel = [uint32]([BitConverter]::ToUInt32([BitConverter]::GetBytes([int]($dy * 120)), 0))
      [JarvisWin32]::MouseButtonFlag([JarvisWin32]::MOUSEEVENTF_WHEEL, $wheel)
    }
    if ($dx -ne 0) {
      $hwheel = [uint32]([BitConverter]::ToUInt32([BitConverter]::GetBytes([int]($dx * 120)), 0))
      [JarvisWin32]::MouseButtonFlag([JarvisWin32]::MOUSEEVENTF_HWHEEL, $hwheel)
    }
  } elseif ($p.action -eq 'drag_drop') {
    $tx = [int][Math]::Round([double]$p.toX)
    $ty = [int][Math]::Round([double]$p.toY)
    [JarvisWin32]::MoveSmooth($x, $y, 5, 5)
    Start-Sleep -Milliseconds 30
    [JarvisWin32]::MouseButtonFlag([JarvisWin32]::MOUSEEVENTF_LEFTDOWN, 0)
    Start-Sleep -Milliseconds 45
    [JarvisWin32]::MoveSmooth($tx, $ty, 10, 10)
    Start-Sleep -Milliseconds 25
    [JarvisWin32]::MouseButtonFlag([JarvisWin32]::MOUSEEVENTF_LEFTUP, 0)
  }
  $pt = New-Object JarvisWin32+POINT
  [JarvisWin32]::GetCursorPos([ref]$pt) | Out-Null
  return @{ ok = $true; cursor = @{ x = $pt.X; y = $pt.Y } }
}

function Invoke-AppControl($p) {
  if ($p.action -eq 'list_windows') { return (Invoke-ListWindows) }
  if ($p.action -eq 'list_apps') {
    $apps = New-Object System.Collections.ArrayList
    $null = $apps.Add(@{ name = 'Notepad'; command = 'Notepad'; source = 'common' })
    $null = $apps.Add(@{ name = 'Calculator'; command = 'Calculator'; source = 'common' })
    $null = $apps.Add(@{ name = 'File Explorer'; command = 'File Explorer'; source = 'common' })
    $null = $apps.Add(@{ name = 'Google Chrome'; command = 'Google Chrome'; source = 'common' })
    $null = $apps.Add(@{ name = 'Microsoft Edge'; command = 'Microsoft Edge'; source = 'common' })
    try {
      Get-StartApps | Select-Object -First 60 | ForEach-Object {
        $null = $apps.Add(@{ name = $_.Name; command = $_.Name; source = 'uwp' })
      }
    } catch {}
    return ,$apps
  }
  if ($p.action -eq 'launch_app') {
    throw 'Hidden Start-Process application launching is disabled. Use the visible Windows Start Search GUI tools.'
  }
  if ($p.action -eq 'open_url') {
    $url = [string]$p.target
    if ($url -notmatch '^https?://') { throw 'Only http/https URLs allowed' }
    Start-Process $url | Out-Null
    return @{ ok = $true; url = $url }
  }
  $targetHwnd = [IntPtr]::Zero
  if ($p.handle) {
    $targetHwnd = [IntPtr]([int64]$p.handle)
  } elseif ($p.target) {
    $needle = ([string]$p.target).ToLowerInvariant()
    $script:foundHwnd = [IntPtr]::Zero
    [JarvisWin32]::EnumWindows({
      param($hWnd, $lParam)
      if (-not [JarvisWin32]::IsWindowVisible($hWnd)) { return $true }
      $len = [JarvisWin32]::GetWindowTextLength($hWnd)
      if ($len -le 0) { return $true }
      $sb = New-Object System.Text.StringBuilder ($len + 1)
      [JarvisWin32]::GetWindowText($hWnd, $sb, $sb.Capacity) | Out-Null
      if ($sb.ToString().ToLowerInvariant().Contains($needle)) {
        $script:foundHwnd = $hWnd
        return $false
      }
      return $true
    }, [IntPtr]::Zero) | Out-Null
    if ($script:foundHwnd -ne [IntPtr]::Zero) { $targetHwnd = $script:foundHwnd }
  }
  if ($targetHwnd -eq [IntPtr]::Zero) {
    return @{ ok = $false; error = 'Target window not found' }
  }
  if ($p.action -eq 'focus_window') {
    [JarvisWin32]::FocusWindow($targetHwnd) | Out-Null
  } elseif ($p.action -eq 'minimize_window') {
    [JarvisWin32]::ShowWindow($targetHwnd, 6) | Out-Null
  } elseif ($p.action -eq 'maximize_window') {
    [JarvisWin32]::ShowWindow($targetHwnd, 3) | Out-Null
  } elseif ($p.action -eq 'restore_window') {
    [JarvisWin32]::ShowWindow($targetHwnd, 9) | Out-Null
  } elseif ($p.action -eq 'close_window') {
    [JarvisWin32]::PostMessage($targetHwnd, [JarvisWin32]::WM_CLOSE, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null
  }
  return @{ ok = $true; handle = $targetHwnd.ToInt64().ToString() }
}

function Invoke-RunPowerShell($p) {
  $cmd = [string]$p.command
  if ([string]::IsNullOrWhiteSpace($cmd)) {
    throw 'PowerShell command is required.'
  }
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $sb = [scriptblock]::Create($cmd)
  $errOut = New-Object System.Collections.ArrayList
  $stdOut = ''
  $ok = $true
  try {
    $res = & $sb 2>&1
    $lines = New-Object System.Collections.ArrayList
    foreach ($item in @($res)) {
      if ($item -is [System.Management.Automation.ErrorRecord]) {
        $ok = $false
        $null = $errOut.Add($item.ToString())
      } else {
        $null = $lines.Add(($item | Out-String).TrimEnd())
      }
    }
    $stdOut = ($lines -join [Environment]::NewLine).Trim()
    if ($stdOut.Length -gt 24000) { $stdOut = $stdOut.Substring(0, 24000) }
  } catch {
    $ok = $false
    $null = $errOut.Add($_.Exception.Message)
  }
  $sw.Stop()
  $stderrText = ($errOut -join [Environment]::NewLine).Trim()
  if ($stderrText.Length -gt 8000) { $stderrText = $stderrText.Substring(0, 8000) }
  return @{
    ok = $ok
    stdout = $stdOut
    stderr = $stderrText
    durationMs = [int]$sw.ElapsedMilliseconds
    transport = 'warm_worker'
  }
}

function Invoke-DiscoverInstalledApps {
  $apps = New-Object System.Collections.ArrayList
  $seen = @{}

  function Add-AppEntry($name, $command, $source, $appId) {
    $n = ([string]$name).Trim()
    if ([string]::IsNullOrWhiteSpace($n) -or $n.Length -lt 2) { return }
    $k = $n.ToLowerInvariant()
    if ($seen.ContainsKey($k)) { return }
    $seen[$k] = $true
    $null = $apps.Add(@{
      name = $n
      command = [string]$command
      source = [string]$source
      appId = if ($appId) { [string]$appId } else { $null }
    })
  }

  # 1. Start Apps (UWP, Store, PWA, pinned Windows apps)
  try {
    Get-StartApps | ForEach-Object {
      Add-AppEntry $_.Name $_.Name 'uwp' $_.AppID
    }
  } catch {}

  # 2. Start Menu .lnk shortcuts (All Users + Current User)
  $lnkRoots = @(
    [Environment]::GetFolderPath('CommonPrograms'),
    [Environment]::GetFolderPath('Programs')
  )
  foreach ($root in $lnkRoots) {
    if ([string]::IsNullOrWhiteSpace($root) -or -not (Test-Path $root)) { continue }
    try {
      Get-ChildItem -Path $root -Filter '*.lnk' -Recurse -ErrorAction SilentlyContinue | Select-Object -First 400 | ForEach-Object {
        $base = $_.BaseName
        if ($base -notmatch '^(uninstall|remove|help|readme|manual)\b') {
          Add-AppEntry $base $_.FullName 'start_menu' $null
        }
      }
    } catch {}
  }

  # 3. Registry App Paths (HKLM + HKCU)
  $regRoots = @(
    'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\*',
    'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\*'
  )
  foreach ($rr in $regRoots) {
    try {
      Get-ItemProperty -Path $rr -ErrorAction SilentlyContinue | ForEach-Object {
        $exePath = [string]$_.'(default)'
        $keyName = [System.IO.Path]::GetFileNameWithoutExtension([string]$_.PSChildName)
        if (-not [string]::IsNullOrWhiteSpace($exePath) -and -not [string]::IsNullOrWhiteSpace($keyName)) {
          $cleaned = $exePath.Trim('"')
          Add-AppEntry $keyName $cleaned 'registry' $null
        }
      }
    } catch {}
  }

  return ,$apps
}

function Invoke-FastLaunchInstalledApp($p) {
  $query = ([string]$p.appName).Trim()
  if ([string]::IsNullOrWhiteSpace($query)) {
    throw 'appName is required.'
  }
  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $ql = $query.ToLowerInvariant()
  $apps = Invoke-DiscoverInstalledApps

  $best = $null
  $bestScore = 0
  foreach ($a in $apps) {
    $nl = ([string]$a.name).ToLowerInvariant()
    $score = 0
    if ($nl -eq $ql) { $score = 100 }
    elseif ($nl.StartsWith($ql)) { $score = 85 }
    elseif ($nl.Contains($ql)) { $score = 70 }
    elseif ($ql.Contains($nl) -and $nl.Length -ge 4) { $score = 55 }
    else {
      $tokens = $ql -split '\s+' | Where-Object { $_.Length -ge 2 }
      if ($tokens.Count -gt 0) {
        $hits = 0
        foreach ($t in $tokens) { if ($nl.Contains($t)) { $hits++ } }
        if ($hits -eq $tokens.Count) { $score = 60 }
        elseif ($hits -gt 0) { $score = [int](40 * ($hits / $tokens.Count)) }
      }
    }
    if ($score -gt $bestScore) {
      $bestScore = $score
      $best = $a
    }
  }

  if ($null -eq $best -or $bestScore -lt 40) {
    $sw.Stop()
    return @{
      launched = $false
      reason = "No installed application matched '$query'."
      durationMs = [int]$sw.ElapsedMilliseconds
    }
  }

  $launchTarget = ''
  if ($best.appId) {
    $launchTarget = "shell:AppsFolder\$($best.appId)"
    Start-Process -FilePath 'explorer.exe' -ArgumentList $launchTarget | Out-Null
  } else {
    $launchTarget = [string]$best.command
    Start-Process -FilePath $launchTarget | Out-Null
  }

  $waitTimeout = if ($p.timeoutMs) { [int]$p.timeoutMs } else { 2200 }
  $waitRes = Invoke-WaitForWindowEvent @{
    target = $best.name
    targetTitles = @($query, $best.name)
    timeoutMs = $waitTimeout
  }
  $sw.Stop()
  return @{
    launched = $true
    matchedApp = $best
    matchScore = $bestScore
    launchTarget = $launchTarget
    windowMatched = [bool]$waitRes.matched
    window = $waitRes.window
    foregroundWindow = $waitRes.foregroundWindow
    durationMs = [int]$sw.ElapsedMilliseconds
  }
}

function Invoke-GetSystemStats {
  $batPct = $null
  $batCharging = $null
  try {
    $bat = Get-CimInstance -ClassName Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -ne $bat) {
      if ($null -ne $bat.EstimatedChargeRemaining) { $batPct = [int]$bat.EstimatedChargeRemaining }
      # BatteryStatus 2 = AC/charging
      if ($null -ne $bat.BatteryStatus) { $batCharging = ([int]$bat.BatteryStatus -eq 2 -or [int]$bat.BatteryStatus -eq 6 -or [int]$bat.BatteryStatus -eq 7 -or [int]$bat.BatteryStatus -eq 8 -or [int]$bat.BatteryStatus -eq 9) }
    }
  } catch {}

  $diskFreeGb = $null
  $diskTotalGb = $null
  $diskUsedPct = $null
  try {
    $disk = Get-CimInstance -ClassName Win32_LogicalDisk -Filter "DeviceID='C:'" -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -ne $disk -and $disk.Size -gt 0) {
      $diskTotalGb = [Math]::Round($disk.Size / 1GB, 1)
      $diskFreeGb = [Math]::Round($disk.FreeSpace / 1GB, 1)
      $diskUsedPct = [int][Math]::Round((($disk.Size - $disk.FreeSpace) / $disk.Size) * 100)
    }
  } catch {}

  return @{
    batteryPercent = $batPct
    batteryCharging = $batCharging
    diskFreeGb = $diskFreeGb
    diskTotalGb = $diskTotalGb
    diskUsedPct = $diskUsedPct
  }
}
`;

export function isWindowsHost() {
  return process.platform === 'win32';
}

export function buildWarmWorkerBootstrapScript() {
  return `${WIN32_COMMON_HEADER}
${PS_FUNCTIONS_BLOCK}
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[JarvisWin32]::EnsurePerMonitorDpiAware()
Write-Output '@@JARVIS_READY@@'
while (($line = [Console]::In.ReadLine()) -ne $null) {
  if ([string]::IsNullOrWhiteSpace($line)) { continue }
  $req = $null
  try {
    $raw = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($line.Trim()))
    $req = $raw | ConvertFrom-Json
    $cmd = [string]$req.cmd
    $p = $req.payload
    $res = $null
    if ($cmd -eq 'ping') { $res = @{ ok = $true; warm = $true } }
    elseif ($cmd -eq 'listWindows') { $res = @(Invoke-ListWindows) }
    elseif ($cmd -eq 'inspectForegroundWindow') { $res = (Invoke-InspectForegroundWindow) }
    elseif ($cmd -eq 'inspectFocusedControl') { $res = (Invoke-InspectFocusedControl) }
    elseif ($cmd -eq 'inspectSearchState') { $res = (Invoke-InspectSearchState) }
    elseif ($cmd -eq 'inspectBrowserContext') { $res = @(Invoke-InspectBrowserContext) }
    elseif ($cmd -eq 'queryUia') { $res = @(Invoke-QueryUiaElements $p) }
    elseif ($cmd -eq 'driveNativeFileDialog') { $res = (Invoke-DriveNativeFileDialog $p) }
    elseif ($cmd -eq 'waitForWindowEvent') { $res = (Invoke-WaitForWindowEvent $p) }
    elseif ($cmd -eq 'mouseAction') { $res = (Invoke-MouseAction $p) }
    elseif ($cmd -eq 'keyboardAction') { $res = (Invoke-KeyboardAction $p) }
    elseif ($cmd -eq 'appControl') { $res = (Invoke-AppControl $p) }
    elseif ($cmd -eq 'runPowerShell') { $res = (Invoke-RunPowerShell $p) }
    elseif ($cmd -eq 'discoverInstalledApps') { $res = @(Invoke-DiscoverInstalledApps) }
    elseif ($cmd -eq 'fastLaunchInstalledApp') { $res = (Invoke-FastLaunchInstalledApp $p) }
    elseif ($cmd -eq 'getSystemStats') { $res = (Invoke-GetSystemStats) }
    elseif ($cmd -eq 'releaseInputs') { [JarvisWin32]::ReleaseModifiersAndMouse(); $res = @{ ok = $true } }
    else { throw "Unknown worker command: $cmd" }
    $out = @{ id = $req.id; ok = $true; result = $res } | ConvertTo-Json -Depth 7 -Compress
    Write-Output ('@@JARVIS_RES@@' + $out)
  } catch {
    $errId = if ($req -and $req.id) { $req.id } else { '' }
    $out = @{ id = $errId; ok = $false; error = $_.Exception.Message } | ConvertTo-Json -Compress
    Write-Output ('@@JARVIS_RES@@' + $out)
  }
}
`;
}

export async function runPowerShellEncoded(scriptBody, timeoutMs = 15000) {
  if (!isWindowsHost()) {
    throw new Error('Windows PowerShell bridge is only available when running on Windows.');
  }
  const encoded = Buffer.from(scriptBody, 'utf16le').toString('base64');
  const { stdout, stderr } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 },
  );
  return { stdout: stdout.trim(), stderr: stderr.trim() };
}

class WarmWin32Worker {
  constructor() {
    this.proc = null;
    this.rl = null;
    this.readyPromise = null;
    this.pending = new Map();
    this.reqSeq = 0;
  }

  ensureStarted() {
    if (!isWindowsHost()) {
      return Promise.reject(new Error('Warm Win32 worker requires Windows host.'));
    }
    if (this.readyPromise) return this.readyPromise;

    this.readyPromise = new Promise((resolve, reject) => {
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-STA', '-Command', '-'],
        { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
      );
      this.proc = child;
      let resolved = false;
      const bootTimer = setTimeout(() => {
        if (!resolved) {
          this.dispose();
          reject(new Error('Warm Win32 STA worker timed out initializing.'));
        }
      }, 15000);

      const rl = readline.createInterface({ input: child.stdout });
      this.rl = rl;
      rl.on('line', (line) => {
        const trimmed = line.trim();
        if (trimmed === '@@JARVIS_READY@@') {
          resolved = true;
          clearTimeout(bootTimer);
          resolve();
          return;
        }
        if (trimmed.startsWith('@@JARVIS_RES@@')) {
          try {
            const parsed = JSON.parse(trimmed.slice('@@JARVIS_RES@@'.length));
            const entry = this.pending.get(parsed.id);
            if (!entry) return;
            this.pending.delete(parsed.id);
            clearTimeout(entry.timer);
            if (parsed.ok) {
              entry.resolve(parsed.result);
            } else {
              entry.reject(new Error(parsed.error || 'Win32 worker command failed.'));
            }
          } catch {
            // ignore unparseable framing
          }
        }
      });

      child.on('exit', () => {
        clearTimeout(bootTimer);
        if (!resolved) reject(new Error('Warm Win32 worker exited during startup.'));
        this.dispose();
      });

      child.stdin.write(buildWarmWorkerBootstrapScript() + '\n');
    });

    return this.readyPromise;
  }

  async call(cmd, payload = {}, timeoutMs = 8000) {
    await this.ensureStarted();
    if (!this.proc || !this.proc.stdin.writable) {
      throw new Error('Warm Win32 worker pipe is unavailable.');
    }
    const id = `w_${++this.reqSeq}`;
    const lineB64 = Buffer.from(JSON.stringify({ id, cmd, payload }), 'utf8').toString('base64');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        // If a PowerShell script hangs the STA pipeline, reset the worker so future commands and emergency input release never stay wedged.
        this.dispose();
        reject(new Error(`Warm Win32 command "${cmd}" timed out after ${timeoutMs}ms. Worker reset for recovery.`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.proc.stdin.write(lineB64 + '\n');
    });
  }

  dispose() {
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error('Warm Win32 worker closed.'));
    }
    this.pending.clear();
    this.rl?.close();
    this.rl = null;
    if (this.proc) {
      try {
        this.proc.kill();
      } catch {
        // ignore
      }
      this.proc = null;
    }
    this.readyPromise = null;
  }
}

export const warmWin32Worker = new WarmWin32Worker();

export function buildListWindowsScript() {
  return `${WIN32_COMMON_HEADER}
${PS_FUNCTIONS_BLOCK}
@(Invoke-ListWindows) | ConvertTo-Json -Depth 5 -Compress
`;
}

export function buildSearchStateScript() {
  return `${WIN32_COMMON_HEADER}
${PS_FUNCTIONS_BLOCK}
Invoke-InspectSearchState | ConvertTo-Json -Depth 6 -Compress
`;
}

export function buildUiaElementsScript(maxElements = 75) {
  return `${WIN32_COMMON_HEADER}
$fg = [JarvisWin32]::GetForegroundWindow()
if ($fg -eq [IntPtr]::Zero) { '[]'; exit 0 }
$root = [System.Windows.Automation.AutomationElement]::FromHandle($fg)
if ($null -eq $root) { '[]'; exit 0 }
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$queue = New-Object System.Collections.Queue
$queue.Enqueue(@($root, 0))
$out = New-Object System.Collections.ArrayList
$idx = 0
while ($queue.Count -gt 0 -and $out.Count -lt ${Math.max(10, Math.min(180, Number(maxElements) || 75))}) {
  $pair = $queue.Dequeue()
  $el = $pair[0]
  $depth = $pair[1]
  try {
    $rect = $el.Current.BoundingRectangle
    if (-not [double]::IsInfinity($rect.Width) -and $rect.Width -gt 2 -and $rect.Height -gt 2) {
      $ctype = $el.Current.ControlType.ProgrammaticName.Replace('ControlType.', '')
      $name = $el.Current.Name
      $aid = $el.Current.AutomationId
      if (-not [string]::IsNullOrWhiteSpace($name) -or -not [string]::IsNullOrWhiteSpace($aid)) {
        $valPreview = $null
        try {
          $vp = $null
          if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
            $isPwd = $el.Current.IsPassword
            $valPreview = if ($isPwd) { '[REDACTED]' } else { [string]$vp.Current.Value }
            if ($valPreview.Length -gt 80) { $valPreview = $valPreview.Substring(0, 80) }
          }
        } catch {}
        $idx++
        $null = $out.Add([PSCustomObject]@{
          id = "uia_$idx"
          type = $ctype.ToLowerInvariant()
          label = if ([string]::IsNullOrWhiteSpace($name)) { $aid } else { $name }
          bounds = @{
            x = [int][Math]::Round($rect.X)
            y = [int][Math]::Round($rect.Y)
            width = [int][Math]::Round($rect.Width)
            height = [int][Math]::Round($rect.Height)
          }
          confidence = 0.98
          source = 'uia'
          automationId = $aid
          enabled = [bool]$el.Current.IsEnabled
          focused = [bool]$el.Current.HasKeyboardFocus
          valuePreview = $valPreview
        })
      }
    }
    if ($depth -lt 7) {
      $child = $walker.GetFirstChild($el)
      $sib = 0
      while ($null -ne $child -and $sib -lt 45) {
        $queue.Enqueue(@($child, ($depth + 1)))
        $child = $walker.GetNextSibling($child)
        $sib++
      }
    }
  } catch {}
}
$out | ConvertTo-Json -Depth 4 -Compress
`;
}

export function buildMouseActionScript(params) {
  const payloadB64 = Buffer.from(JSON.stringify(params || {}), 'utf8').toString('base64');
  return `${WIN32_COMMON_HEADER}
${PS_FUNCTIONS_BLOCK}
$raw = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${payloadB64}'))
$p = $raw | ConvertFrom-Json
Invoke-MouseAction $p | ConvertTo-Json -Compress
`;
}

export function buildKeyboardActionScript(params) {
  const payloadB64 = Buffer.from(JSON.stringify(params || {}), 'utf8').toString('base64');
  return `${WIN32_COMMON_HEADER}
${PS_FUNCTIONS_BLOCK}
$raw = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${payloadB64}'))
$p = $raw | ConvertFrom-Json
Invoke-KeyboardAction $p | ConvertTo-Json -Compress
`;
}

export function buildAppControlScript(params) {
  const payloadB64 = Buffer.from(JSON.stringify(params || {}), 'utf8').toString('base64');
  return `${WIN32_COMMON_HEADER}
${PS_FUNCTIONS_BLOCK}
$raw = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${payloadB64}'))
$p = $raw | ConvertFrom-Json
Invoke-AppControl $p | ConvertTo-Json -Depth 4 -Compress
`;
}

export function buildReleaseInputsScript() {
  return `${WIN32_COMMON_HEADER}
[JarvisWin32]::ReleaseModifiersAndMouse()
@{ ok = $true } | ConvertTo-Json -Compress
`;
}

export const win32Driver = {
  isWindowsHost,
  async warmUp() {
    if (!isWindowsHost()) return { ok: false, reason: 'Non-Windows host' };
    return warmWin32Worker.call('ping', {}, 15000);
  },
  disposeWorker() {
    warmWin32Worker.dispose();
  },
  async listWindows() {
    const res = await warmWin32Worker.call('listWindows', {}, 5000);
    return Array.isArray(res) ? res : res ? [res] : [];
  },
  async inspectForegroundWindow() {
    return warmWin32Worker.call('inspectForegroundWindow', {}, 3000);
  },
  async inspectFocusedControl() {
    return warmWin32Worker.call('inspectFocusedControl', {}, 3000);
  },
  async inspectSearchState() {
    return warmWin32Worker.call('inspectSearchState', {}, 4000);
  },
  async inspectBrowserContext() {
    const res = await warmWin32Worker.call('inspectBrowserContext', {}, 5000);
    return Array.isArray(res) ? res : res ? [res] : [];
  },
  async waitForWindowEvent(params) {
    const timeoutMs = Math.max(250, Math.min(15000, Number(params?.timeoutMs || 1500)));
    return warmWin32Worker.call('waitForWindowEvent', params || {}, timeoutMs + 2500);
  },
  async queryUiaElements(maxElements = 75) {
    const res = await warmWin32Worker.call('queryUia', { maxElements }, 6000);
    return Array.isArray(res) ? res : res ? [res] : [];
  },
  async driveNativeFileDialog(params) {
    if (!isWindowsHost()) {
      return { ok: false, method: 'non_windows', error: 'Native #32770 file dialog UIA requires Windows.' };
    }
    return warmWin32Worker.call('driveNativeFileDialog', params || {}, 7000);
  },
  async mouseAction(params) {
    return warmWin32Worker.call('mouseAction', params || {}, 5000);
  },
  async keyboardAction(params) {
    return warmWin32Worker.call('keyboardAction', params || {}, 5000);
  },
  async appControl(params) {
    if (params?.action === 'launch_app') {
      throw new Error(
        'Hidden Start-Process application launching is disabled. Use visible Windows Start Search GUI tools.',
      );
    }
    return warmWin32Worker.call('appControl', params || {}, 8000);
  },
  async releaseInputs() {
    return warmWin32Worker.call('releaseInputs', {}, 3000);
  },
  async runPowerShell(command, timeoutMs = 10000) {
    const safeTimeout = Math.max(1000, Math.min(30000, Number(timeoutMs || 10000)));
    try {
      return await warmWin32Worker.call('runPowerShell', { command: String(command || '') }, safeTimeout);
    } catch {
      const t0 = Date.now();
      const { stdout, stderr } = await runPowerShellEncoded(String(command || ''), safeTimeout);
      return {
        ok: !stderr,
        stdout,
        stderr,
        durationMs: Date.now() - t0,
        transport: 'cold_encoded_fallback',
      };
    }
  },
  async discoverInstalledApps() {
    const res = await warmWin32Worker.call('discoverInstalledApps', {}, 12000);
    return Array.isArray(res) ? res : res ? [res] : [];
  },
  async fastLaunchInstalledApp(appName, timeoutMs = 2200) {
    return warmWin32Worker.call(
      'fastLaunchInstalledApp',
      { appName: String(appName || ''), timeoutMs },
      Math.max(4000, timeoutMs + 5000),
    );
  },
  async getSystemStats() {
    return warmWin32Worker.call('getSystemStats', {}, 5000);
  },
};
