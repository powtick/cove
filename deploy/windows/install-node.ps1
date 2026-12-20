# The hub supplies the version, signing key, pinned addresses and download limits.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false

function Read-JoinCode {
    $code = $env:COVE_JOIN_TOKEN
    Remove-Item Env:COVE_JOIN_TOKEN -ErrorAction SilentlyContinue
    if (!$code) {
        if ([Console]::IsInputRedirected) { throw 'Run in a PowerShell window or set COVE_JOIN_TOKEN.' }
        $secure = Read-Host 'cove: join code' -AsSecureString
        $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
        try { $code = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
        finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
    }
    if ([string]::IsNullOrWhiteSpace($code)) { throw 'No join code was given.' }
    return $code
}

function Find-Hc {
    $file = Join-Path $env:LOCALAPPDATA 'Programs\herdr-core\hc.exe'
    if ([IO.File]::Exists($file)) { return $file }
    return (Get-Command hc.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
}

function Check-Hc {
    $hc = Find-Hc
    if (!$hc) {
        Write-Host 'cove: installing herdr-core'
        $script = curl.exe -q -fsSL 'https://releases.herdr.dev/core/install.ps1' | Out-String
        if ($LASTEXITCODE -eq 0) { & { Invoke-Expression $script } }
        $hc = Find-Hc
        if (!$hc) { throw 'Could not install herdr-core.' }
    }
    $reported = & $hc --version | Out-String
    if ($reported -match '\d+\.\d+\.\d+' -and [version]$Matches[0] -ge [version]$minimumHc) { return }
    $user = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
    if (!$env:SSH_CONNECTION -and !$user.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -and ![Console]::IsInputRedirected) {
        if ((Read-Host "cove: hc $minimumHc or newer is required. Run hc update now? [y/N]") -match '^y(es)?$') {
            & $hc update
            if ($LASTEXITCODE -eq 0) { return }
        }
    }
    Write-Warning "Run hc update in a regular, non-elevated PowerShell window before starting sessions. Cove needs hc $minimumHc or newer."
}

function Fetch-From($addr, $name, $dest) {
    $speedTime = $stallSeconds
    for ($i = 1; $i -le $attempts; $i++) {
        Write-Host "cove: downloading $name from $addr (attempt $i/$attempts)"
        [IO.File]::WriteAllBytes($dest, [byte[]]@())
        $reply = curl.exe -q -f -k --pinnedpubkey "sha256//$fp" --connect-timeout $connectSeconds --progress-bar `
            --speed-limit $speedLimit --speed-time $speedTime -w '%{http_code}:%{time_appconnect}' -o $dest "https://$addr$release/$name"
        $rc = $LASTEXITCODE
        $status = ([string]$reply).Split(':')[0]
        switch -Regex ("$rc`:$status") {
            '^0:200$' { if ((Get-Item -LiteralPath $dest).Length -gt 0) { return $true }; $reason = 'empty reply'; break }
            '^(0:204$|52:)' { $reason = 'empty reply'; break }
            '^[56]:' { $reason = 'could not resolve host'; break }
            '^7:' { $reason = 'could not connect'; break }
            '^28:' {
                if ($reply -notmatch '[1-9]') { Write-Warning "$addr connection timed out"; return $false }
                $reason = 'transfer stalled'
                break
            }
            '^(16|18|35|55|56|92):' { $reason = "transfer interrupted (curl $rc)"; break }
            '^22:503$' { $reason = 'HTTP 503 (release unavailable at the hub)'; break }
            '^22:(408|429|5..)$' { $reason = "HTTP $status"; break }
            '^90:' { Write-Warning "$addr failed the hub public key check"; return $false }
            '^(0|22):' { Write-Warning "$addr returned HTTP $status"; return $false }
            default { Write-Warning "$addr failed (curl $rc)"; return $false }
        }
        if ($rc -eq 28 -and $status -eq '000' -and $speedTime -eq $stallSeconds) {
            $speedTime = $releaseSeconds
            $reason = 'timed out waiting for the hub to send release headers'
        } else { $speedTime = $stallSeconds }
        Write-Warning "$addr`: $reason"
    }
    return $false
}

function Fetch-Release($name, $dest, $preferred) {
    if ($preferred -and (Fetch-From $preferred $name $dest)) { return $preferred }
    foreach ($addr in $addresses) {
        if ($addr -ne $preferred -and (Fetch-From $addr $name $dest)) { return $addr }
    }
    throw "Could not download $name for $version (windows-x64). Check the LAN or VPN, hub addresses and release source. Retry with the same join code if it has not expired."
}

function Verify-Release($binary, $signature) {
    $keygen = Join-Path $env:SystemRoot 'System32\OpenSSH\ssh-keygen.exe'
    if (![IO.File]::Exists($keygen)) {
        $keygen = (Get-Command ssh-keygen.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
    }
    if (!$keygen) { throw 'Install OpenSSH Client in Windows Optional Features, then retry.' }
    $signers = Join-Path $tmp 'allowed_signers'
    [IO.File]::WriteAllText($signers, "$signer`n", [Text.UTF8Encoding]::new($false))
    # cmd redirects the bytes unchanged. Pass paths only in the child environment, expanded once.
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $env:ComSpec
    $start.UseShellExecute = $false
    $start.EnvironmentVariables['COVE_KEYGEN'] = $keygen
    $start.EnvironmentVariables['COVE_SIGNERS'] = $signers
    $start.EnvironmentVariables['COVE_SIGNATURE'] = $signature
    $start.EnvironmentVariables['COVE_BINARY'] = $binary
    $start.EnvironmentVariables['COVE_NAMESPACE'] = $namespace
    $start.Arguments = '/d /s /v:off /c ""%COVE_KEYGEN%" -Y verify -f "%COVE_SIGNERS%" -I cove -n "%COVE_NAMESPACE%" -s "%COVE_SIGNATURE%" < "%COVE_BINARY%""'
    $process = [Diagnostics.Process]::Start($start)
    try {
        $process.WaitForExit()
        if ($process.ExitCode -ne 0) { throw 'Invalid Cove signature. Check the hub release and OpenSSH Client version.' }
    } finally { $process.Dispose() }
}

function Move-Binary($source, $target) {
    for ($attempt = 0; ; $attempt++) {
        try { [IO.File]::Move($source, $target); return }
        catch {
            if ($attempt -ge 4) { throw }
            Start-Sleep -Milliseconds 250
        }
    }
}

function Install-Binary($binary, $cli) {
    $dir = [IO.Path]::GetDirectoryName($cli)
    [IO.Directory]::CreateDirectory($dir) | Out-Null
    $temp = Join-Path $dir ('cove-' + [guid]::NewGuid().ToString('N') + '.new.exe')
    try {
        [IO.File]::Copy($binary, $temp)
        $reported = & $temp version
        if ($LASTEXITCODE -ne 0 -or $reported -ne $version) { throw 'The downloaded executable did not report the expected version.' }
        if (![IO.File]::Exists($cli)) {
            Move-Binary $temp $cli
            return
        }
        $old = & $cli version
        if ($LASTEXITCODE -ne 0 -or $old -isnot [string] -or $old -notmatch '^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$' -or $old.Contains('..')) {
            throw 'Could not read the installed Cove version. Check cove.exe before reinstalling.'
        }
        $backup = Join-Path $dir "cove-$old.exe"
        for ($n = 1; Test-Path -LiteralPath $backup; $n++) {
            $backup = Join-Path $dir "cove-${old}_$n.exe"
        }
        Move-Binary $cli $backup
        try { Move-Binary $temp $cli }
        catch {
            Move-Binary $backup $cli
            throw
        }
        Remove-Item -LiteralPath $backup -Force -ErrorAction SilentlyContinue
    } finally {
        Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue
    }
}

$token = Read-JoinCode
$arch = $env:PROCESSOR_ARCHITEW6432
if (!$arch) { $arch = $env:PROCESSOR_ARCHITECTURE }
if ($arch -ne 'AMD64') { throw 'Cove requires Windows x64. Windows on Arm is unsupported.' }
try { Check-Hc } catch { Write-Warning "Install herdr-core $minimumHc or newer before starting sessions." }
$tmp = Join-Path ([IO.Path]::GetTempPath()) ('cove-' + [guid]::NewGuid())
[IO.Directory]::CreateDirectory($tmp) | Out-Null
try {
    $binary = Join-Path $tmp 'cove.exe'
    $hub = Fetch-Release $binaryName $binary
    if ($signer) {
        $signature = Join-Path $tmp $signatureName
        $hub = Fetch-Release $signatureName $signature $hub
        Verify-Release $binary $signature
    }
    $cli = Join-Path $env:USERPROFILE $relativeCli
    Install-Binary $binary $cli
    $token | & $cli node join --token-stdin --hub $hub --fp $fp
    if ($LASTEXITCODE -ne 0) { throw 'Cove node join failed.' }
    & $cli node service install
    if ($LASTEXITCODE -ne 0) { throw 'Cove node service installation failed. If a previous task was registered as administrator and access was denied, run node service install from an elevated window under the same account.'  }
    Write-Host "cove: installed $version and joined $hub"
} finally {
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
