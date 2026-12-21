$ErrorActionPreference = 'Stop'
# 66 MB of game data becomes about 92 MB of text, so each file stays under 100 MB
$chunkSize = 66MB
$sourceDir = Join-Path $PSScriptRoot '..\..\..\Stuff to add'
$encoding = New-Object System.Text.UTF8Encoding($false)

$loader = @'
<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<title>__TITLE__</title>
<style>body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;background:#111;color:#eee;font:20px sans-serif}</style>
</head>
<body>
<div id="status">Loading...</div>
<script>
const total = __COUNT__;
const status = document.getElementById('status');
const blobs = [];
window.GAMS_PART = null;

function loadPart(n) {
  return new Promise((resolve, reject) => {
    const name = 'part' + String(n).padStart(3, '0') + '.js';
    const script = document.createElement('script');
    script.src = name;
    script.onload = () => {
      const text = atob(window.GAMS_PART);
      window.GAMS_PART = null;
      const bytes = new Uint8Array(text.length);
      for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
      blobs.push(new Blob([bytes]));
      script.remove();
      resolve();
    };
    script.onerror = () => reject(new Error('could not load ' + name));
    document.body.appendChild(script);
  });
}

(async () => {
  try {
    for (let n = 1; n <= total; n++) {
      status.textContent = 'Loading part ' + n + ' of ' + total + '...';
      await loadPart(n);
    }
    status.textContent = 'Starting game...';
    location.replace(URL.createObjectURL(new Blob(blobs, { type: 'text/html;charset=utf-8' })));
  } catch (e) {
    status.textContent = 'Could not load the game: ' + e.message;
  }
})();
</script>
</body>
</html>
'@

$games = @(
    @{ Folder = 'brawlsim';   File = 'Brawl Simulator 3D.html'; Title = 'Brawl Simulator 3D' },
    @{ Folder = 'hollowgame'; File = 'hollow game.html';        Title = 'Hollow Game' }
)

foreach ($game in $games) {
    $dir = Join-Path $PSScriptRoot $game.Folder
    $source = Join-Path $sourceDir $game.File
    if (-not (Test-Path -LiteralPath $source)) { Write-Host "Skipping $($game.File): not found in 'Stuff to add'"; continue }

    Write-Host "Converting $($game.File)..."
    $count = 0
    $written = 0
    $buffer = New-Object byte[] $chunkSize
    $stream = [System.IO.File]::OpenRead($source)
    try {
        $expected = $stream.Length
        while (($read = $stream.Read($buffer, 0, $buffer.Length)) -gt 0) {
            $count++
            $name = 'part{0:D3}.js' -f $count
            $writer = New-Object System.IO.StreamWriter((Join-Path $dir $name), $false, $encoding)
            try {
                $writer.Write('window.GAMS_PART="')
                $writer.Write([System.Convert]::ToBase64String($buffer, 0, $read))
                $writer.Write('";')
            } finally { $writer.Close() }
            $written += $read
            Write-Host "  $name"
        }
    } finally { $stream.Close() }

    if ($written -ne $expected) { throw "Size mismatch for $($game.File). Old files left in place." }

    $html = $loader.Replace('__TITLE__', $game.Title).Replace('__COUNT__', "$count")
    Set-Content -LiteralPath (Join-Path $dir 'index.html') -Value $html -Encoding UTF8

    # the old .bin pieces are no longer used
    Get-ChildItem -LiteralPath $dir -Filter 'part*.bin' | Remove-Item
    Write-Host '  Done.'
}
