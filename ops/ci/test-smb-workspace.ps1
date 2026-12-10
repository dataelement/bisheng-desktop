$ErrorActionPreference = 'Stop'
$id = [Guid]::NewGuid().ToString('N').Substring(0, 10)
$user = "ppt$id"
$share = "ppt-$id"
$dir = Join-Path $env:RUNNER_TEMP $share
$parent = Join-Path $dir 'private'
$workspace = Join-Path $parent 'workspace'
$sibling = Join-Path $parent 'sibling'
$password = [Guid]::NewGuid().ToString('N') + 'aA!7'
$credential = ConvertTo-SecureString $password -AsPlainText -Force
$account = "$env:COMPUTERNAME\$user"
$remote = "\\127.0.0.1\$share"
function Check-Native { if ($LASTEXITCODE -ne 0) { throw "Native command failed ($LASTEXITCODE)" } }
try {
  New-LocalUser $user -Password $credential | Out-Null
  New-Item -ItemType Directory -Path $workspace,$sibling | Out-Null
  # Explicit child ACEs permit access even when the parent cannot be listed or queried.
  foreach ($folder in @($dir,$parent,$workspace,$sibling)) {
    $rights = if ($folder -eq $parent) { '(X)' } else { '(OI)(CI)M' }
    icacls $folder /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' "$($account):$rights" | Out-Null
    Check-Native
  }
  New-Item -ItemType Junction -Path (Join-Path $workspace 'outside-link') -Target $sibling | Out-Null
  New-SmbShare -Name $share -Path $dir -FullAccess $account | Out-Null
  New-SmbMapping -LocalPath 'R:' -RemotePath $remote -UserName $account -Password $password -Persistent $false | Out-Null
  node ops/ci/test-smb-workspace.mjs 'R:\private' $remote
  Check-Native
} finally {
  Get-SmbMapping -LocalPath 'R:' -ErrorAction SilentlyContinue | Where-Object RemotePath -eq $remote | Remove-SmbMapping -Force
  if (Get-SmbShare -Name $share -ErrorAction SilentlyContinue) { Remove-SmbShare -Name $share -Force }
  if (Get-LocalUser -Name $user -ErrorAction SilentlyContinue) { Remove-LocalUser -Name $user }
  if (Test-Path -LiteralPath $dir) { Remove-Item -LiteralPath $dir -Recurse -Force }
}
