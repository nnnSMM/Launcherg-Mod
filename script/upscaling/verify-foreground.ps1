# Windows PowerShell. Run with Launcherg resident, then press the configured
# shortcut, click the child button and press the shortcut again. No synthetic input.
param([ValidateRange(10, 300)][int]$TimeoutSeconds = 90)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
if (-not ('ForegroundProbe' -as [type])) {
    Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class ForegroundProbe {
    [StructLayout(LayoutKind.Sequential)]
    public struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr FindWindow(string name, string title);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll")] public static extern bool GetClipCursor(out Rect rect);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
}
'@
}

function Get-ScaleWindow {
    return [ForegroundProbe]::FindWindow('Launcherg.GameUpscale', 'Launcherg 超解像')
}

if ((Get-ScaleWindow) -ne [IntPtr]::Zero) { throw '既に全画面表示が有効です。解除してから再実行してください。' }
$oldDpi = [ForegroundProbe]::SetThreadDpiAwarenessContext([IntPtr](-4))
$form = New-Object System.Windows.Forms.Form
$timer = New-Object System.Windows.Forms.Timer
try {
    $form.Text = 'Launcherg foreground test'
    $form.StartPosition = 'CenterScreen'
    $form.ClientSize = New-Object System.Drawing.Size(800, 450)
    $form.BackColor = [Drawing.Color]::MidnightBlue
    $label = New-Object System.Windows.Forms.Label
    $label.Dock = 'Fill'
    $label.TextAlign = 'MiddleCenter'
    $label.ForeColor = [Drawing.Color]::White
    $label.Font = New-Object System.Drawing.Font('Meiryo UI', 17)
    $label.Text = "未登録のウィンドウです。`n超解像のキーを押してください。"
    $form.Controls.Add($label)
    $before = New-Object ForegroundProbe+Rect
    if (-not [ForegroundProbe]::GetClipCursor([ref]$before)) { throw '元のマウス範囲を取得できません。' }
    $result = @{ shown = $false; clicked = $false; passed = $false; error = '全画面化を確認できませんでした。' }
    $button = New-Object System.Windows.Forms.Button
    $button.Text = 'ここをクリック'
    $button.Size = New-Object System.Drawing.Size(180, 56)
    $button.Location = New-Object System.Drawing.Point(600, 374)
    $button.Visible = $false
    $form.Controls.Add($button)
    $button.BringToFront()
    $button.Add_MouseClick({
        param($sender, $eventArgs)
        if (-not $result.shown -or $eventArgs.Button -ne [Windows.Forms.MouseButtons]::Left -or
            -not $sender.ClientRectangle.Contains($eventArgs.Location) -or
            -not $sender.ClientRectangle.Contains($sender.PointToClient([Windows.Forms.Cursor]::Position)) -or
            -not [ForegroundProbe]::IsWindowVisible((Get-ScaleWindow))) { return }
        $result.clicked = $true
        $result.error = 'キーによる解除を確認できませんでした。'
        $label.Text = "クリックを確認しました。`n同じキーをもう一度押してください。"
    })
    $watch = [Diagnostics.Stopwatch]::StartNew()
    $timer.Interval = 80
    $timer.Add_Tick({
        $overlay = Get-ScaleWindow
        if ($watch.Elapsed.TotalSeconds -gt $TimeoutSeconds) {
            $form.Close()
        } elseif ($overlay -ne [IntPtr]::Zero -and [ForegroundProbe]::IsWindowVisible($overlay)) {
            if ($result.shown) { return }
            $rect = New-Object ForegroundProbe+Rect
            $screen = [Windows.Forms.Screen]::FromHandle($form.Handle).Bounds
            if ([ForegroundProbe]::GetForegroundWindow() -ne $form.Handle -or
                -not [ForegroundProbe]::GetWindowRect($overlay, [ref]$rect) -or
                $screen.Left -ne $rect.Left -or $screen.Top -ne $rect.Top -or
                $screen.Right -ne $rect.Right -or $screen.Bottom -ne $rect.Bottom) {
                $result.error = '対象のフォーカスまたはモニターの範囲が一致しません。'
                $form.Close()
                return
            }
            $result.shown = $true
            $result.error = '右下のボタンで左クリックを確認できませんでした。'
            $result.bounds = $screen
            $label.Text = "全画面表示を確認しました。`n右下のボタンをクリックしてください。"
            $button.Visible = $true
        } elseif ($result.shown -and $overlay -eq [IntPtr]::Zero) {
            $after = New-Object ForegroundProbe+Rect
            $restored = [ForegroundProbe]::GetClipCursor([ref]$after) -and $before.Equals($after)
            if (-not $restored) { $result.error = 'マウス移動範囲が戻っていません。' }
            $result.passed = $restored -and $result.clicked -and [ForegroundProbe]::GetForegroundWindow() -eq $form.Handle
            $form.Close()
        }
    })
    $timer.Start()
    [void]$form.ShowDialog()
    if (-not $result.passed) { throw $result.error }
    Write-Output "PASS foreground retained, fullscreen $($result.bounds), child click, mouse restored, overlay destroyed"
} finally {
    $timer.Dispose()
    $form.Dispose()
    [void][ForegroundProbe]::SetThreadDpiAwarenessContext($oldDpi)
}
