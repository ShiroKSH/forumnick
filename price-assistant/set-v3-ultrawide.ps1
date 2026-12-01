param(
    [Parameter(Mandatory)]
    [string] $MoonLoader,
    [ValidateRange(640, 16384)]
    [int] $ScreenWidth = 3440,
    [ValidateRange(480, 8640)]
    [int] $ScreenHeight = 1440
)

$ErrorActionPreference = 'Stop'
$theme = Join-Path (Resolve-Path -LiteralPath $MoonLoader).Path 'ArzMarket/js/theme.json'
if (-not (Test-Path -LiteralPath $theme -PathType Leaf)) {
    throw 'ArzMarket V3 theme.json was not found in the selected MoonLoader directory.'
}

$settings = Get-Content -LiteralPath $theme -Raw -Encoding UTF8 | ConvertFrom-Json
if ($null -eq $settings.marketSize.x -or $null -eq $settings.marketSize.y -or $null -eq $settings.log_windowFont) {
    throw 'This file does not contain the ArzMarket V3 market window settings.'
}

$scale = [Math]::Min($ScreenWidth / 1920, $ScreenHeight / 1080)
$width = [int][Math]::Round([Math]::Min($ScreenWidth * 0.9, 720 * $scale))
$height = [int][Math]::Round([Math]::Min($ScreenHeight * 0.6, 300 * $scale))
$font = [Math]::Round([Math]::Max(0.7, [Math]::Min(2.0, $scale)), 2)
$settings.marketSize.x = $width
$settings.marketSize.y = $height
$settings.log_windowFont = $font

$backup = $theme + '.backup-' + [Guid]::NewGuid().ToString('N')
$temporary = $theme + '.pending-' + [Guid]::NewGuid().ToString('N')
$json = $settings | ConvertTo-Json -Depth 100
[IO.File]::WriteAllText($temporary, $json + [Environment]::NewLine, [Text.UTF8Encoding]::new($false))
[IO.File]::Replace($temporary, $theme, $backup)
Write-Output ("Market window {0}x{1}, font {2}" -f $width, $height, $font)
Write-Output ("Backup {0}" -f $backup)
