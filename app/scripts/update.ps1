<#
    The updater helper (Windows PowerShell 5.1, no extra tooling).

    WHY A POWERSHELLSCRIPT AND NOT A LIBRARY:
    - It must reach GitHub through whatever proxy the machine has. PowerShell
      uses the WinINET settings (including the PAC script), Node does not.
    - It must replace the running application. The application cannot do that
      itself (Windows locks the running exe), so a second process takes over
      after the first one exits.
    - Everything it needs is on Windows already - no download, no installer.

    The script speaks JSON on stdout; the human readable wording is produced
    by the main process (src/main/updater.ts). Keep this file ASCII only:
    PowerShell 5.1 reads a BOM-less UTF-8 file as ANSI and Chinese comments
    would break the parser.

    Modes:
      Check    - read the manifest, compare with the current version
      Download - download the package and verify its SHA256
      Apply    - wait for the app to exit, unpack over the app folder, restart
#>
param(
    [ValidateSet('Check', 'Download', 'Apply')]
    [string]$Mode = 'Check',
    [string]$ManifestUrl = 'https://github.com/upquark-dev/BatchOfUpgrade/releases/latest/download/update.json',
    [string]$CurrentVersion = '',
    [string]$Url = '',
    [string]$Out = '',
    [string]$Sha256 = '',
    [string]$ZipPath = '',
    [string]$TargetDir = '',
    [string]$TargetExe = '',
    [int]$ParentPid = 0,
    [string]$WorkDir = '',
    [string]$ReadyFile = '',
    [switch]$RemoveZip
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
# The main process reads stdout as UTF-8. PowerShell 5.1 would write the
# console code page (GBK on a Chinese system), which would turn every Chinese
# error message into mojibake.
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

function Write-Json($obj) {
    Write-Output ($obj | ConvertTo-Json -Compress)
}

function Compare-Version($a, $b) {
    # returns 1 when $a is newer, 0 when equal, -1 when older
    $pa = ($a -replace '[^0-9.]', '').Split('.')
    $pb = ($b -replace '[^0-9.]', '').Split('.')
    for ($i = 0; $i -lt [Math]::Max($pa.Count, $pb.Count); $i++) {
        $x = 0
        $y = 0
        if ($i -lt $pa.Count) { [void][int]::TryParse($pa[$i], [ref]$x) }
        if ($i -lt $pb.Count) { [void][int]::TryParse($pb[$i], [ref]$y) }
        if ($x -gt $y) { return 1 }
        if ($x -lt $y) { return -1 }
    }
    return 0
}

function Get-Manifest($url) {
    # GitHub serves a release asset as "application/octet-stream" - without a
    # charset .NET would decode the answer with the code page of the system
    # (GBK on a Chinese Windows) and every Chinese character in the release
    # notes would turn into garbage. Read the bytes and decode them ourselves.
    $response = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 20
    $bytes = $response.RawContentStream.ToArray()
    $text = [System.Text.Encoding]::UTF8.GetString($bytes)
    $manifest = $text | ConvertFrom-Json
    if (-not $manifest.version -or -not $manifest.url) {
        throw 'the update manifest is malformed (version or url missing)'
    }
    return $manifest
}

try {
    if ($Mode -eq 'Check') {
        $manifest = Get-Manifest $ManifestUrl
        $cmp = Compare-Version $manifest.version $CurrentVersion
        Write-Json @{
            ok         = $true
            current    = $CurrentVersion
            latest     = $manifest.version
            hasUpdate  = ($cmp -gt 0)
            url        = $manifest.url
            sha256     = $manifest.sha256
            size       = $manifest.size
            notes      = $manifest.notes
            publishedAt = $manifest.publishedAt
        }
        exit 0
    }

    if ($Mode -eq 'Download') {
        if (-not (Test-Path (Split-Path $Out))) {
            New-Item -ItemType Directory -Path (Split-Path $Out) -Force | Out-Null
        }
        # BITS first: it resumes and does not buffer the whole file in memory.
        # It cannot handle a loopback address, so that case goes straight to
        # Invoke-WebRequest.
        $isLocal = $Url -match '^(https?://)(127\.0\.0\.1|localhost)'
        if (-not $isLocal) {
            try {
                $job = Start-BitsTransfer -Source $Url -Destination $Out -Asynchronous -ErrorAction Stop
                $deadline = (Get-Date).AddMinutes(30)
                while ($job.JobState -in @('Connecting', 'Transferring', 'Queued')) {
                    if ((Get-Date) -gt $deadline) {
                        Remove-BitsTransfer -BitsJob $job -ErrorAction SilentlyContinue
                        throw 'the transfer did not finish in time'
                    }
                    $job = Get-BitsTransfer -JobId $job.JobId
                    [Console]::Out.WriteLine("PROGRESS " + $job.BytesTransferred)
                    Start-Sleep -Milliseconds 700
                }
                if ($job.JobState -eq 'Error') { throw $job.ErrorDescription }
                Complete-BitsTransfer -BitsJob $job
            } catch {
                if (Test-Path $Out) { Remove-Item $Out -Force -ErrorAction SilentlyContinue }
            }
        }
        if (-not (Test-Path $Out)) {
            Invoke-WebRequest -Uri $Url -OutFile $Out -UseBasicParsing -TimeoutSec 3600
        }
        $fi = Get-Item $Out
        $hash = (Get-FileHash $Out -Algorithm SHA256).Hash.ToLower()
        $okHash = $true
        if ($Sha256) { $okHash = ($hash -eq $Sha256.ToLower()) }
        Write-Json @{ ok = $okHash; file = $fi.FullName; bytes = $fi.Length; sha256 = $hash }
        exit 0
    }

    if ($Mode -eq 'Apply') {
        if (-not (Test-Path $ZipPath)) { throw "the downloaded package is missing: $ZipPath" }
        if (-not (Test-Path $TargetDir)) { throw "the target folder is missing: $TargetDir" }

        # 0. tell the application that this helper is up and running.
        #    The application waits for this file before it exits - it must be
        #    sure the helper really started, otherwise nobody would replace
        #    anything.
        if ($ReadyFile) {
            Set-Content -LiteralPath $ReadyFile -Value 'ready' -Encoding ASCII
        }

        # 1. wait for the application to exit (it cannot replace itself)
        if ($ParentPid -gt 0) {
            try { Wait-Process -Id $ParentPid -Timeout 120 -ErrorAction Stop } catch { }
        }
        Start-Sleep -Seconds 2

        # 2. unpack next to the target, never inside it
        $staging = Join-Path $WorkDir 'staging'
        if (Test-Path $staging) { Remove-Item $staging -Recurse -Force }
        New-Item -ItemType Directory -Path $staging -Force | Out-Null
        Expand-Archive -Path $ZipPath -DestinationPath $staging -Force

        # 3. the archive holds one folder (the app); find it instead of
        #    assuming a name
        $roots = Get-ChildItem $staging -Directory
        if ($roots.Count -ne 1) { throw 'the package does not contain exactly one folder' }
        $src = $roots[0].FullName

        # 4. replace the application folder
        $replaced = 0
        foreach ($item in Get-ChildItem $TargetDir -Force) {
            for ($try = 1; $try -le 5; $try++) {
                try {
                    Remove-Item $item.FullName -Recurse -Force -ErrorAction Stop
                    break
                } catch {
                    if ($try -eq 5) { throw }
                    Start-Sleep -Seconds 2
                }
            }
            $replaced++
        }
        foreach ($item in Get-ChildItem $src -Force) {
            Copy-Item $item.FullName -Destination $TargetDir -Recurse -Force
        }

        # 5. start the new version.
        #    "cmd /c start" creates a program that is NOT a child of this
        #    helper: a child would go down together with this helper, and then
        #    the new program would be gone before it ever showed a window.
        if ($TargetExe -and (Test-Path $TargetExe)) {
            $cmdArgs = '/c start "" "{0}"' -f $TargetExe
            Start-Process -FilePath 'cmd.exe' -ArgumentList $cmdArgs -WorkingDirectory $TargetDir -WindowStyle Hidden | Out-Null
        }

        Write-Json @{ ok = $true; replaced = $replaced; target = $TargetDir }
        # The package is a few hundred megabytes - it has served its purpose.
        if ($RemoveZip) {
            Remove-Item $ZipPath -Force -ErrorAction SilentlyContinue
        }
        exit 0
    }
} catch {
    Write-Json @{ ok = $false; error = $_.Exception.Message }
    exit 1
}
