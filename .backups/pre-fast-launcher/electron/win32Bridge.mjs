import { execFile } from 'node:child_process';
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

  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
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
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] public static extern short VkKeyScanEx(char ch, IntPtr dwhkl);
  [DllImport("user32.dll")] public static extern IntPtr GetKeyboardLayout(uint idThread);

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
    SetProcessDPIAware();
    int vx = GetSystemMetrics(76); // SM_XVIRTUALSCREEN
    int vy = GetSystemMetrics(77); // SM_YVIRTUALSCREEN
    int vw = Math.Max(1, GetSystemMetrics(78)); // SM_CXVIRTUALSCREEN
    int vh = Math.Max(1, GetSystemMetrics(79)); // SM_CYVIRTUALSCREEN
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

  public static void MouseButtonFlag(uint flags, uint data) {
    INPUT[] inp = new INPUT[1];
    inp[0].type = INPUT_MOUSE;
    inp[0].u.mi.mouseData = data;
    inp[0].u.mi.dwFlags = flags;
    SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
  }

  public static void SendUnicodeText(string text) {
    if (string.IsNullOrEmpty(text)) return;
    var list = new List<INPUT>();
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
    if (list.Count > 0) {
      SendInput((uint)list.Count, list.ToArray(), Marshal.SizeOf(typeof(INPUT)));
    }
  }

  public static void KeyVk(ushort vk, bool keyUp) {
    INPUT[] inp = new INPUT[1];
    inp[0].type = INPUT_KEYBOARD;
    inp[0].u.ki.wVk = vk;
    inp[0].u.ki.dwFlags = keyUp ? KEYEVENTF_KEYUP : 0;
    SendInput(1, inp, Marshal.SizeOf(typeof(INPUT)));
  }

  public static void ReleaseModifiersAndMouse() {
    ushort[] vks = new ushort[] { 0x10, 0x11, 0x12, 0x5B, 0x5C }; // Shift, Ctrl, Alt, LWin, RWin
    foreach (var vk in vks) { KeyVk(vk, true); }
    MouseButtonFlag(MOUSEEVENTF_LEFTUP, 0);
    MouseButtonFlag(MOUSEEVENTF_RIGHTUP, 0);
    MouseButtonFlag(MOUSEEVENTF_MIDDLEUP, 0);
  }
}
"@
[JarvisWin32]::SetProcessDPIAware() | Out-Null
`;

export function isWindowsHost() {
  return process.platform === 'win32';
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

export function buildListWindowsScript() {
  return `${WIN32_COMMON_HEADER}
$fg = [JarvisWin32]::GetForegroundWindow()
$results = New-Object System.Collections.ArrayList
[JarvisWin32]::EnumWindows({
  param($hWnd, $lParam)
  if (-not [JarvisWin32]::IsWindowVisible($hWnd)) { return $true }
  $len = [JarvisWin32]::GetWindowTextLength($hWnd)
  if ($len -le 0) { return $true }
  $sb = New-Object System.Text.StringBuilder ($len + 1)
  [JarvisWin32]::GetWindowText($hWnd, $sb, $sb.Capacity) | Out-Null
  $title = $sb.ToString().Trim()
  if ([string]::IsNullOrWhiteSpace($title)) { return $true }
  $rect = New-Object JarvisWin32+RECT
  [JarvisWin32]::GetWindowRect($hWnd, [ref]$rect) | Out-Null
  $w = $rect.Right - $rect.Left
  $h = $rect.Bottom - $rect.Top
  if ($w -le 10 -or $h -le 10) { return $true }
  [uint32]$procId = 0
  [JarvisWin32]::GetWindowThreadProcessId($hWnd, [ref]$procId) | Out-Null
  $procName = 'unknown'
  try { $procName = (Get-Process -Id $procId -ErrorAction Stop).ProcessName } catch {}
  $null = $results.Add([PSCustomObject]@{
    handle = $hWnd.ToInt64().ToString()
    title = $title
    processName = $procName
    pid = [int]$procId
    bounds = @{ x = $rect.Left; y = $rect.Top; width = $w; height = $h }
    isMinimized = [JarvisWin32]::IsIconic($hWnd)
    isMaximized = [JarvisWin32]::IsZoomed($hWnd)
    isForeground = ($hWnd -eq $fg)
    isResponding = (-not [JarvisWin32]::IsHungAppWindow($hWnd))
  })
  return $true
}, [IntPtr]::Zero) | Out-Null
$results | ConvertTo-Json -Depth 5 -Compress
`;
}

export function buildUiaElementsScript(maxElements = 75) {
  return `${WIN32_COMMON_HEADER}
$fg = [JarvisWin32]::GetForegroundWindow()
if ($fg -eq [IntPtr]::Zero) { '[]'; exit 0 }
$root = [System.Windows.Automation.AutomationElement]::FromHandle($fg)
if ($null -eq $root) { '[]'; exit 0 }
$cond = [System.Windows.Automation.Condition]::TrueCondition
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
$raw = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${payloadB64}'))
$p = $raw | ConvertFrom-Json
$x = if ($null -ne $p.x) { [int][Math]::Round([double]$p.x) } else { $null }
$y = if ($null -ne $p.y) { [int][Math]::Round([double]$p.y) } else { $null }

if ($p.action -eq 'move') {
  [JarvisWin32]::MoveAbs($x, $y)
} elseif ($p.action -eq 'click') {
  [JarvisWin32]::MoveAbs($x, $y)
  Start-Sleep -Milliseconds 35
  if ($p.button -eq 'right') {
    [JarvisWin32]::MouseButtonFlag([JarvisWin32]::MOUSEEVENTF_RIGHTDOWN, 0)
    Start-Sleep -Milliseconds 20
    [JarvisWin32]::MouseButtonFlag([JarvisWin32]::MOUSEEVENTF_RIGHTUP, 0)
  } elseif ($p.button -eq 'middle') {
    [JarvisWin32]::MouseButtonFlag([JarvisWin32]::MOUSEEVENTF_MIDDLEDOWN, 0)
    Start-Sleep -Milliseconds 20
    [JarvisWin32]::MouseButtonFlag([JarvisWin32]::MOUSEEVENTF_MIDDLEUP, 0)
  } else {
    [JarvisWin32]::MouseButtonFlag([JarvisWin32]::MOUSEEVENTF_LEFTDOWN, 0)
    Start-Sleep -Milliseconds 20
    [JarvisWin32]::MouseButtonFlag([JarvisWin32]::MOUSEEVENTF_LEFTUP, 0)
  }
} elseif ($p.action -eq 'double_click') {
  [JarvisWin32]::MoveAbs($x, $y)
  Start-Sleep -Milliseconds 30
  [JarvisWin32]::MouseButtonFlag([JarvisWin32]::MOUSEEVENTF_LEFTDOWN, 0)
  [JarvisWin32]::MouseButtonFlag([JarvisWin32]::MOUSEEVENTF_LEFTUP, 0)
  Start-Sleep -Milliseconds 65
  [JarvisWin32]::MouseButtonFlag([JarvisWin32]::MOUSEEVENTF_LEFTDOWN, 0)
  [JarvisWin32]::MouseButtonFlag([JarvisWin32]::MOUSEEVENTF_LEFTUP, 0)
} elseif ($p.action -eq 'right_click') {
  [JarvisWin32]::MoveAbs($x, $y)
  Start-Sleep -Milliseconds 30
  [JarvisWin32]::MouseButtonFlag([JarvisWin32]::MOUSEEVENTF_RIGHTDOWN, 0)
  Start-Sleep -Milliseconds 20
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
  [JarvisWin32]::MoveAbs($x, $y)
  Start-Sleep -Milliseconds 40
  [JarvisWin32]::MouseButtonFlag([JarvisWin32]::MOUSEEVENTF_LEFTDOWN, 0)
  Start-Sleep -Milliseconds 60
  $steps = 12
  for ($i = 1; $i -le $steps; $i++) {
    $ix = [int]($x + (($tx - $x) * $i / $steps))
    $iy = [int]($y + (($ty - $y) * $i / $steps))
    [JarvisWin32]::MoveAbs($ix, $iy)
    Start-Sleep -Milliseconds 14
  }
  [JarvisWin32]::MouseButtonFlag([JarvisWin32]::MOUSEEVENTF_LEFTUP, 0)
}

$pt = New-Object JarvisWin32+POINT
[JarvisWin32]::GetCursorPos([ref]$pt) | Out-Null
@{ ok = $true; cursor = @{ x = $pt.X; y = $pt.Y } } | ConvertTo-Json -Compress
`;
}

export function buildKeyboardActionScript(params) {
  const payloadB64 = Buffer.from(JSON.stringify(params || {}), 'utf8').toString('base64');
  return `${WIN32_COMMON_HEADER}
$raw = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${payloadB64}'))
$p = $raw | ConvertFrom-Json

$vkMap = @{
  'ctrl' = 0x11; 'control' = 0x11; 'shift' = 0x10; 'alt' = 0x12; 'win' = 0x5B; 'meta' = 0x5B;
  'enter' = 0x0D; 'return' = 0x0D; 'tab' = 0x09; 'esc' = 0x1B; 'escape' = 0x1B;
  'backspace' = 0x08; 'delete' = 0x2E; 'del' = 0x2E; 'space' = 0x20;
  'up' = 0x26; 'down' = 0x28; 'left' = 0x25; 'right' = 0x27;
  'home' = 0x24; 'end' = 0x23; 'pageup' = 0x21; 'pagedown' = 0x22;
  'f1' = 0x70; 'f2' = 0x71; 'f3' = 0x72; 'f4' = 0x73; 'f5' = 0x74; 'f6' = 0x75;
  'f7' = 0x76; 'f8' = 0x77; 'f9' = 0x78; 'f10' = 0x79; 'f11' = 0x7A; 'f12' = 0x7B
}

function Resolve-Vk([string]$name) {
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

if ($p.action -eq 'type_text') {
  [JarvisWin32]::SendUnicodeText([string]$p.text)
} elseif ($p.action -eq 'press_key') {
  $vk = Resolve-Vk([string]$p.key)
  if ($vk -gt 0) {
    [JarvisWin32]::KeyVk($vk, $false)
    Start-Sleep -Milliseconds 15
    [JarvisWin32]::KeyVk($vk, $true)
  }
} elseif ($p.action -eq 'hotkey') {
  $vks = New-Object System.Collections.Generic.List[uint16]
  foreach ($kn in $p.keys) {
    $vk = Resolve-Vk([string]$kn)
    if ($vk -gt 0) { $vks.Add($vk) }
  }
  foreach ($vk in $vks) {
    [JarvisWin32]::KeyVk($vk, $false)
    Start-Sleep -Milliseconds 12
  }
  for ($i = $vks.Count - 1; $i -ge 0; $i--) {
    [JarvisWin32]::KeyVk($vks[$i], $true)
    Start-Sleep -Milliseconds 10
  }
}
@{ ok = $true } | ConvertTo-Json -Compress
`;
}

export function buildAppControlScript(params) {
  const payloadB64 = Buffer.from(JSON.stringify(params || {}), 'utf8').toString('base64');
  return `${WIN32_COMMON_HEADER}
$raw = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${payloadB64}'))
$p = $raw | ConvertFrom-Json

if ($p.action -eq 'list_apps') {
  $apps = New-Object System.Collections.ArrayList
  $null = $apps.Add(@{ name = 'Notepad'; command = 'notepad.exe'; source = 'common' })
  $null = $apps.Add(@{ name = 'Calculator'; command = 'calc.exe'; source = 'common' })
  $null = $apps.Add(@{ name = 'File Explorer'; command = 'explorer.exe'; source = 'common' })
  $null = $apps.Add(@{ name = 'Microsoft Edge'; command = 'msedge.exe'; source = 'common' })
  try {
    Get-StartApps | Select-Object -First 40 | ForEach-Object {
      $null = $apps.Add(@{ name = $_.Name; command = "shell:AppsFolder\\$($_.AppID)"; source = 'uwp' })
    }
  } catch {}
  $apps | ConvertTo-Json -Depth 4 -Compress
  exit 0
}

if ($p.action -eq 'launch_app') {
  $target = [string]$p.target
  if ($target.StartsWith('shell:AppsFolder\\')) {
    $proc = Start-Process 'explorer.exe' -ArgumentList $target -PassThru
    @{ ok = $true; launched = $target; pid = $proc.Id } | ConvertTo-Json -Compress
  } else {
    $proc = if ($p.args -and $p.args.Count -gt 0) {
      Start-Process $target -ArgumentList $p.args -PassThru
    } else {
      Start-Process $target -PassThru
    }
    @{ ok = $true; launched = $target; pid = $proc.Id } | ConvertTo-Json -Compress
  }
  exit 0
}

if ($p.action -eq 'open_url') {
  $url = [string]$p.target
  if ($url -notmatch '^https?://') { throw 'Only http/https URLs allowed' }
  Start-Process $url | Out-Null
  @{ ok = $true; url = $url } | ConvertTo-Json -Compress
  exit 0
}

$targetHwnd = [IntPtr]::Zero
if ($p.handle) {
  $targetHwnd = [IntPtr]([int64]$p.handle)
} elseif ($p.target) {
  $needle = ([string]$p.target).ToLowerInvariant()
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
  if ($script:foundHwnd) { $targetHwnd = $script:foundHwnd }
}

if ($targetHwnd -eq [IntPtr]::Zero) {
  @{ ok = $false; error = 'Target window not found' } | ConvertTo-Json -Compress
  exit 0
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

@{ ok = $true; handle = $targetHwnd.ToInt64().ToString() } | ConvertTo-Json -Compress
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
  async listWindows() {
    const { stdout } = await runPowerShellEncoded(buildListWindowsScript(), 10000);
    if (!stdout) return [];
    const parsed = JSON.parse(stdout);
    return Array.isArray(parsed) ? parsed : [parsed];
  },
  async queryUiaElements(maxElements = 75) {
    const { stdout } = await runPowerShellEncoded(buildUiaElementsScript(maxElements), 12000);
    if (!stdout) return [];
    const parsed = JSON.parse(stdout);
    return Array.isArray(parsed) ? parsed : [parsed];
  },
  async mouseAction(params) {
    const { stdout } = await runPowerShellEncoded(buildMouseActionScript(params), 10000);
    return stdout ? JSON.parse(stdout) : { ok: true };
  },
  async keyboardAction(params) {
    const { stdout } = await runPowerShellEncoded(buildKeyboardActionScript(params), 10000);
    return stdout ? JSON.parse(stdout) : { ok: true };
  },
  async appControl(params) {
    if (params.action === 'list_windows') {
      return this.listWindows();
    }
    const { stdout } = await runPowerShellEncoded(buildAppControlScript(params), 12000);
    if (!stdout) return { ok: true };
    const parsed = JSON.parse(stdout);
    return parsed;
  },
  async releaseInputs() {
    const { stdout } = await runPowerShellEncoded(buildReleaseInputsScript(), 5000);
    return stdout ? JSON.parse(stdout) : { ok: true };
  },
};
