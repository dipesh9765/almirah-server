# Writes what an elevated session can see about the Almirah logon task and its process to autostart-report.txt.
$out = Join-Path $PSScriptRoot 'autostart-report.txt'
& {
  "elevated as: $(whoami)"
  "now: $(Get-Date)"
  $t = Get-ScheduledTask -TaskName 'Almirah' -ErrorAction SilentlyContinue
  if (-not $t) { 'NO TASK named Almirah' } else {
    "state: $($t.State)"
    $i = Get-ScheduledTaskInfo -TaskName 'Almirah'
    "last run: $($i.LastRunTime)  last result: 0x$('{0:X}' -f $i.LastTaskResult)  next: $($i.NextRunTime)"
    "principal: user=$($t.Principal.UserId) logon=$($t.Principal.LogonType) runlevel=$($t.Principal.RunLevel)"
    "trigger user: $($t.Triggers.UserId)"
  }
  'almirah processes:'
  Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'main\.js|tray_windows' } | ForEach-Object {
    $o = Invoke-CimMethod -InputObject $_ -MethodName GetOwner
    "{0} {1} session={2} owner={3}\{4}" -f $_.ProcessId, $_.Name, $_.SessionId, $o.Domain, $o.User
  }
} *>&1 | Out-File -Encoding utf8 $out
