/**
 * Two-step, red "Danavam wants to DELETE" confirmation.
 *
 * Before the executor runs any command that deletes, the user must approve
 * it twice in a desktop dialog:
 *   1. "Danavam wants to DELETE"   [Cancel] [Delete]
 *   2. "FINAL WARNING"           [Cancel] [Yes, delete]
 *
 * Cancel is the default button (Enter and Esc both cancel). No answer within
 * the timeout, no desktop, or any error counts as "no".
 *
 * The command text reaches the dialog through an environment variable or an
 * argument array, never through a shell command line, so it cannot inject code.
 */

const { spawn } = require('child_process');
const fs = require('fs');

const STEP_TIMEOUT_MS = 120000;

const TEXT = {
  title1: 'Danavam wants to DELETE',
  question1: 'An AI tool asked to run a command that deletes files or data. Allow it?',
  ok1: 'Delete',
  title2: 'FINAL WARNING',
  question2: 'Deleted files may NOT be recoverable (the Recycle Bin / Trash is skipped). Are you absolutely sure?',
  ok2: 'Yes, delete'
};

// The same red two-step dialog asks before other actions that need approval
// (git push, publish, deploy, credential or security changes, payments).
function actionText(label) {
  return {
    title1: 'Danavam wants approval',
    question1: `An AI tool wants to: ${String(label || 'run a risky action').slice(0, 120)}. Allow it?`,
    ok1: 'Allow',
    title2: 'FINAL WARNING',
    question2: 'This may change systems, accounts or data beyond this folder and may not be reversible. Are you absolutely sure?',
    ok2: 'Yes, allow'
  };
}

// WinForms dialog with a red header. It reads its data from DANAVAM_CONFIRM_JSON.
// PowerShell runs without a console window (windowsHide); see Show-Visible.
const WINDOWS_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
# The process has no console window (windowsHide), so Windows also hides the
# first window it shows. Each dialog shows itself again with ShowWindow,
# called through WinForms' own native methods (no C# compilation needed).
$native = [Windows.Forms.Form].Assembly.GetType('System.Windows.Forms.SafeNativeMethods')
$showWindow = $native.GetMethod('ShowWindow', [Reflection.BindingFlags]'NonPublic,Public,Static')
function Show-Visible($f) {
  try { [void]$showWindow.Invoke($null, @([Runtime.InteropServices.HandleRef]::new($f, $f.Handle), 5)) } catch {}
}
$info = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:DANAVAM_CONFIRM_JSON)) | ConvertFrom-Json
$warn = [string][char]0x26A0
$red = [Drawing.Color]::FromArgb(196, 30, 30)

function Show-Step([int]$step, [string]$headline, [string]$question, [string]$okText) {
  $form = New-Object Windows.Forms.Form
  $form.Text = 'Danavam - delete confirmation ' + $step + ' of 2'
  $form.StartPosition = 'CenterScreen'
  $form.TopMost = $true
  $form.FormBorderStyle = 'FixedDialog'
  $form.MaximizeBox = $false
  $form.MinimizeBox = $false
  $form.ShowInTaskbar = $true
  $form.BackColor = [Drawing.Color]::White
  $form.ClientSize = New-Object Drawing.Size(580, 340)

  $bar = New-Object Windows.Forms.Panel
  $bar.Dock = 'Top'
  $bar.Height = 76
  $bar.BackColor = $red
  $title = New-Object Windows.Forms.Label
  $title.Text = $warn + '  ' + $headline + '   (' + $step + '/2)'
  $title.ForeColor = [Drawing.Color]::White
  $title.Font = New-Object Drawing.Font('Segoe UI', 16, [Drawing.FontStyle]::Bold)
  $title.Dock = 'Fill'
  $title.TextAlign = 'MiddleLeft'
  $title.Padding = New-Object Windows.Forms.Padding(18, 0, 0, 0)
  [void]$bar.Controls.Add($title)

  $q = New-Object Windows.Forms.Label
  $q.Text = $question
  $q.Font = New-Object Drawing.Font('Segoe UI', 10.5)
  $q.ForeColor = $red
  $q.Location = New-Object Drawing.Point(20, 90)
  $q.Size = New-Object Drawing.Size(540, 44)

  $box = New-Object Windows.Forms.TextBox
  $box.Multiline = $true
  $box.ReadOnly = $true
  $box.ScrollBars = 'Vertical'
  $box.BackColor = [Drawing.Color]::FromArgb(255, 238, 238)
  $box.Font = New-Object Drawing.Font('Consolas', 10)
  $box.Location = New-Object Drawing.Point(20, 138)
  $box.Size = New-Object Drawing.Size(540, 120)
  $box.Text = 'Command:' + [Environment]::NewLine + $info.command + [Environment]::NewLine + [Environment]::NewLine + 'Folder: ' + $info.cwd

  $cancel = New-Object Windows.Forms.Button
  $cancel.Text = 'Cancel'
  $cancel.Font = New-Object Drawing.Font('Segoe UI', 10, [Drawing.FontStyle]::Bold)
  $cancel.Location = New-Object Drawing.Point(300, 280)
  $cancel.Size = New-Object Drawing.Size(120, 40)
  $cancel.DialogResult = [Windows.Forms.DialogResult]::Cancel

  $ok = New-Object Windows.Forms.Button
  $ok.Text = $okText
  $ok.Font = New-Object Drawing.Font('Segoe UI', 10)
  $ok.BackColor = $red
  $ok.ForeColor = [Drawing.Color]::White
  $ok.FlatStyle = 'Flat'
  $ok.Location = New-Object Drawing.Point(430, 280)
  $ok.Size = New-Object Drawing.Size(130, 40)
  $ok.DialogResult = [Windows.Forms.DialogResult]::OK

  # Enter and Esc both mean Cancel; only a click on the red button deletes.
  $form.AcceptButton = $cancel
  $form.CancelButton = $cancel
  [void]$form.Controls.Add($q)
  [void]$form.Controls.Add($box)
  [void]$form.Controls.Add($cancel)
  [void]$form.Controls.Add($ok)
  [void]$form.Controls.Add($bar)
  $form.Add_Shown({ Show-Visible $form; $form.Activate(); [void]$cancel.Focus() })

  $timer = New-Object Windows.Forms.Timer
  $timer.Interval = [int]$info.timeoutMs
  $timer.Add_Tick({ $timer.Stop(); $form.DialogResult = [Windows.Forms.DialogResult]::Cancel; $form.Close() })
  $timer.Start()
  [System.Media.SystemSounds]::Hand.Play()
  $result = $form.ShowDialog()
  $timer.Dispose()
  $form.Dispose()
  return [bool]($result -eq [Windows.Forms.DialogResult]::OK)
}

$first = Show-Step 1 $info.title1 $info.question1 $info.ok1
if ($first -ne $true) { exit 1 }
$second = Show-Step 2 $info.title2 $info.question2 $info.ok2
if ($second -ne $true) { exit 1 }
exit 0
`;

// AppleScript: the message arrives as argv, so it is never parsed as code.
const MAC_SCRIPT = [
  'on run argv',
  'set r1 to display alert (item 1 of argv) message (item 2 of argv) as critical buttons {"Cancel", (item 3 of argv)} default button "Cancel" cancel button "Cancel" giving up after (item 7 of argv as integer)',
  'if gave up of r1 or button returned of r1 is not (item 3 of argv) then error number -128',
  'set r2 to display alert (item 4 of argv) message (item 5 of argv) as critical buttons {"Cancel", (item 6 of argv)} default button "Cancel" cancel button "Cancel" giving up after (item 7 of argv as integer)',
  'if gave up of r2 or button returned of r2 is not (item 6 of argv) then error number -128',
  'end run'
];

function run(bin, args, options, totalTimeoutMs) {
  return new Promise(resolve => {
    let child;
    try {
      // No console window. On Windows the dialog makes itself visible (Show-Visible).
      child = spawn(bin, args, { ...options, stdio: 'ignore', windowsHide: true });
    } catch {
      resolve(false);
      return;
    }
    const killer = setTimeout(() => { try { child.kill(); } catch {} resolve(false); }, totalTimeoutMs);
    child.on('error', () => { clearTimeout(killer); resolve(false); });
    child.on('exit', code => { clearTimeout(killer); resolve(code === 0); });
  });
}

function onPath(bin) {
  return (process.env.PATH || '').split(require('path').delimiter)
    .some(dir => dir && fs.existsSync(require('path').join(dir, bin)));
}

const escapePango = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Show both confirmation steps. Resolves true only if the user clicked the
 * red button in both dialogs.
 * @param {{command: string, cwd?: string, timeoutMs?: number}} info
 */
async function confirmDeleteTwice(info = {}) {
  return confirmTwice(info, TEXT);
}

/**
 * Two-step approval for a non-delete action (see actionText). Resolves true
 * only if the user clicked the red button in both dialogs.
 * @param {{command: string, cwd?: string, label?: string, timeoutMs?: number}} info
 */
async function confirmActionTwice(info = {}) {
  return confirmTwice(info, actionText(info.label));
}

async function confirmTwice(info, TEXT) {
  const command = String(info.command || '').slice(0, 4000);
  const cwd = String(info.cwd || '');
  const timeoutMs = Math.min(Math.max(Number(info.timeoutMs) || STEP_TIMEOUT_MS, 1000), 600000);
  const total = timeoutMs * 2 + 20000;
  const details = `Command:\n${command}\n\nFolder: ${cwd}`;

  if (process.platform === 'win32') {
    const payload = Buffer.from(JSON.stringify({ ...TEXT, command, cwd, timeoutMs }), 'utf8').toString('base64');
    const encoded = Buffer.from(WINDOWS_SCRIPT, 'utf16le').toString('base64');
    return run('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
      env: { ...process.env, DANAVAM_CONFIRM_JSON: payload }
    }, total);
  }

  if (process.platform === 'darwin') {
    const args = [];
    for (const line of MAC_SCRIPT) args.push('-e', line);
    args.push(TEXT.title1, `${TEXT.question1}\n\n${details}`, TEXT.ok1, TEXT.title2, `${TEXT.question2}\n\n${details}`, TEXT.ok2, String(Math.round(timeoutMs / 1000)));
    return run('osascript', args, {}, total);
  }

  // Linux / BSD: needs a desktop session and zenity or kdialog.
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return false;
  const seconds = String(Math.round(timeoutMs / 1000));
  if (onPath('zenity')) {
    const step = (title, question, ok) => run('zenity', [
      '--question', '--title', `Danavam: ${title}`, '--default-cancel', '--ok-label', ok, '--cancel-label', 'Cancel',
      '--timeout', seconds, '--width', '560',
      '--text', `<span foreground="#c41e1e" size="large"><b>⚠ ${escapePango(title)}</b></span>\n\n${escapePango(question)}\n\n<tt>${escapePango(details)}</tt>`
    ], {}, timeoutMs + 10000);
    return (await step(TEXT.title1, TEXT.question1, TEXT.ok1)) && (await step(TEXT.title2, TEXT.question2, TEXT.ok2));
  }
  if (onPath('kdialog')) {
    const step = (title, question, ok) => run('kdialog', [
      '--title', `Danavam: ${title}`, '--warningcontinuecancel', `${question}\n\n${details}`, '--continue-label', ok
    ], {}, timeoutMs + 10000);
    return (await step(TEXT.title1, TEXT.question1, TEXT.ok1)) && (await step(TEXT.title2, TEXT.question2, TEXT.ok2));
  }
  return false;
}

module.exports = { confirmDeleteTwice, confirmActionTwice, actionText, WINDOWS_SCRIPT, TEXT };
