# Makes the LUDYN phone app's own release key, outside the repo, in the folder LUDYN_SIGNING_DIR names:
#   <LUDYN_SIGNING_DIR>\ludyn-release.p12   the key (PKCS12, RSA 4096, alias "ludyn", valid 30 years)
#   <LUDYN_SIGNING_DIR>\signing.properties  its password, read by Gradle when it signs (with LUDYN_SIGNING_DIR set)
# The user runs this in their own terminal and types the password; it is never shown, never written to a log, and
# reaches keytool through an environment variable that only keytool's process sees. Nothing is downloaded: keytool comes
# with the JDK 17 already installed. It refuses to run if a key is already there, so it can never overwrite one.
# The certificate's name is "CN=LUDYN" only: no person's name, e-mail or place goes into the app.
#   $env:LUDYN_SIGNING_DIR = '<a folder outside the repo>'; powershell -ExecutionPolicy Bypass -File mobile\scripts\make-signing-key.ps1
$ErrorActionPreference = 'Stop'

$dir = $env:LUDYN_SIGNING_DIR
if (-not $dir) {
  Write-Host '請先設定 LUDYN_SIGNING_DIR（放金鑰的資料夾，要在 repo 外面）。什麼都沒有建立。'
  exit 1
}
$key = Join-Path $dir 'ludyn-release.p12'
$props = Join-Path $dir 'signing.properties'
$keytool = 'C:\Program Files\Microsoft\jdk-17.0.20.101-hotspot\bin\keytool.exe'

if ((Test-Path $key) -or (Test-Path $props)) {
  Write-Host "已經有金鑰了：$dir。這個腳本不會覆蓋它。"
  exit 1
}
if (-not (Test-Path $keytool)) {
  Write-Host "找不到 keytool：$keytool"
  exit 1
}

function Read-Secret([string]$prompt) {
  $secure = Read-Host -Prompt $prompt -AsSecureString
  $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
}

$first = Read-Secret '請輸入金鑰密碼（至少 12 個字，畫面上不會顯示）'
if ($first.Length -lt 12) { Write-Host '密碼太短，至少 12 個字。什麼都沒有建立。'; exit 1 }
if ($first -match '[\\\r\n]' -or $first -match '^\s') { Write-Host '密碼不能有反斜線、換行，也不能用空白開頭。什麼都沒有建立。'; exit 1 }
$second = Read-Secret '再輸入一次'
if ($first -ne $second) { Write-Host '兩次不一樣。什麼都沒有建立。'; exit 1 }

New-Item -ItemType Directory -Force -Path $dir | Out-Null
# Only this Windows account may open the folder.
icacls $dir /inheritance:r /grant:r "$($env:USERNAME):(OI)(CI)F" | Out-Null

$env:LUDYN_KEY_PASSWORD = $first
try {
  & $keytool -genkeypair -alias ludyn -keyalg RSA -keysize 4096 -validity 10950 -dname 'CN=LUDYN' `
    -storetype PKCS12 -keystore $key -storepass:env LUDYN_KEY_PASSWORD -keypass:env LUDYN_KEY_PASSWORD | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "keytool 失敗（結束碼 $LASTEXITCODE）" }
  [IO.File]::WriteAllText($props, "storePassword=$first`n", (New-Object Text.UTF8Encoding $false))
} catch {
  Remove-Item -Force -ErrorAction SilentlyContinue $key, $props
  Write-Host "沒有建成：$($_.Exception.Message)。什麼都沒有留下。"
  exit 1
} finally {
  Remove-Item Env:\LUDYN_KEY_PASSWORD -ErrorAction SilentlyContinue
  $first = $null; $second = $null
}

# What was made, without the password: the certificate's fingerprint, to check the APK against later.
$env:LUDYN_KEY_PASSWORD = (Get-Content $props -Raw).Substring('storePassword='.Length).TrimEnd("`n")
try {
  $sha = (& $keytool -list -alias ludyn -keystore $key -storetype PKCS12 -storepass:env LUDYN_KEY_PASSWORD -v) |
    Select-String 'SHA256:' | Select-Object -First 1
} finally { Remove-Item Env:\LUDYN_KEY_PASSWORD -ErrorAction SilentlyContinue }
Write-Host "建好了：$key"
Write-Host "憑證指紋 $($sha.Line.Trim())"
Write-Host '提醒：這把金鑰還沒有備份。弄丟就不能更新已經裝好的 App。'
