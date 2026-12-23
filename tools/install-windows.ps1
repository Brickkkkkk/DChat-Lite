#Requires -Version 5.1
<#
Run from a trusted checkout of DeepChat, as the current Windows user.
  .\tools\install-windows.ps1
  .\tools\install-windows.ps1 -Target DSH
This installs a WorkBuddy skill or a DSH plugin. It never opens the chat,
starts the included executable, or reads credentials or pairing data.
#>
[CmdletBinding()]
param(
    [ValidateSet('WorkBuddy', 'DSH')]
    [string] $Target = 'WorkBuddy'
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT' -or -not [Environment]::Is64BitOperatingSystem) {
    throw 'This installer requires 64-bit Windows.'
}
$version = 'v0.7.1'
$isDSH = $Target -eq 'DSH'
if ($isDSH) { $Target = 'DSH' } else { $Target = 'WorkBuddy' }
$name = "DeepChat-$Target-Windows-x64"
$asset = "$name.zip"
$release = Join-Path (Split-Path -Parent $PSScriptRoot) 'release'
$manifest = Join-Path $release 'SHA256SUMS'
$pattern = '^([0-9a-fA-F]{64})\s+\*?' + [regex]::Escape($asset) + '$'
$digests = @(Get-Content -LiteralPath $manifest | ForEach-Object {
    if ($_ -cmatch $pattern) { $Matches[1] }
})
if ($digests.Count -ne 1) { throw "Missing or duplicate SHA256SUMS entry for $asset." }

if ($isDSH) {
    $dsh = (Get-Command dsh -CommandType Application,ExternalScript -ErrorAction Stop |
        Select-Object -First 1).Source
    $dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
    $profileFile = Join-Path $dshHome 'profiles\desktop\package.json'
    if (-not (Test-Path -LiteralPath $profileFile -PathType Leaf)) {
        throw 'Start DSH Desktop once to initialize the profile, quit DSH and retry.'
    } else {
        if ((Get-Content -LiteralPath $profileFile -Raw) -match '"dsh-plugin-dchat-lite"') {
            throw 'DeepChat is already registered in DSH. Existing registration left intact.'
        }
    }
    $parent = Join-Path $env:LOCALAPPDATA 'DeepChat'
    $destination = Join-Path $parent "DSH-$version"
    $prefix = "$name/"
    $files = @('package.json', 'cordis.patch.yml', 'index.js', 'client.js', 'locale/en.json', 'locale/zh.json', 'bin/dchat-lite.exe', 'mobile/dsh-wallet.mjs', 'mobile/wallet-link.mjs', 'README.md')
} else {
    $parent = Join-Path $env:USERPROFILE '.workbuddy'
    if (-not (Test-Path -LiteralPath $parent -PathType Container)) {
        throw 'Start WorkBuddy once to initialize the current user profile, then retry.'
    }
    $destination = Join-Path $parent 'skills\dchat-lite'
    $prefix = "$name/plugins/dchat-lite/skills/dchat-lite/"
    $files = @('SKILL.md', 'bin/dchat-lite.exe')
}

# Keep the stage outside the skill search path, on the destination volume.
$stage = Join-Path $parent ('install-' + [guid]::NewGuid().ToString('N'))
$payload = Join-Path $stage 'payload'
[void][IO.Directory]::CreateDirectory($stage)
try {
    $archive = Join-Path $stage $asset
    $localZip = Join-Path $release $asset
    if (Test-Path -LiteralPath $localZip -PathType Leaf) {
        Copy-Item -LiteralPath $localZip -Destination $archive
    } else {
        $url = "https://github.com/Brickkkkkk/DeepChat/releases/download/$version/$asset"
        Invoke-WebRequest -Uri $url -UseBasicParsing -OutFile $archive
    }
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash -ne $digests[0]) {
        throw "SHA-256 mismatch for $asset. Installation stopped."
    }

    # Only write the fixed paths above, never archive-supplied destination names.
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [IO.Compression.ZipFile]::OpenRead($archive)
    try {
        foreach ($file in $files) {
            $entry = $zip.GetEntry($prefix + $file)
            if (-not $entry -or $entry.Length -le 0 -or $entry.Length -gt 64MB) {
                throw "Missing or invalid package file: $file"
            }
            $path = Join-Path $payload $file
            [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path))
            [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $path, $false)
        }
    } finally {
        $zip.Dispose()
    }
    if (Test-Path -LiteralPath $destination) {
        foreach ($file in $files) {
            $existing = Join-Path $destination $file
            $incoming = Join-Path $payload $file
            if (-not (Test-Path -LiteralPath $existing -PathType Leaf) -or
                (Get-FileHash -LiteralPath $existing -Algorithm SHA256).Hash -ne
                (Get-FileHash -LiteralPath $incoming -Algorithm SHA256).Hash) {
                throw "An existing installation differs. No files replaced in $destination."
            }
        }
    } else {
        [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($destination))
        [IO.Directory]::Move($payload, $destination)
    }
    if ($isDSH) {
        & $dsh plugin --profile desktop add $destination
        if ($LASTEXITCODE -ne 0) {
            throw "DSH registration failed. Initialize the desktop profile, quit DSH and retry. Files are in $destination."
        }
        Write-Output "Installed DeepChat. Keep $destination and restart DSH."
    } else {
        Write-Output "DeepChat skill ready in $destination. Restart WorkBuddy and ask to open DeepChat."
        Write-Output "If the skill is not listed, use Add skill > Upload skill with DeepChat-Skill.zip from the $asset release."
    }
} finally {
    Remove-Item -LiteralPath $stage -Recurse -Force
}
