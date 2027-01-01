# Serveur local du cabinet Salima Smile
# Partage l'application et les donnees entre les postes du cabinet (reseau local).
# Aucun logiciel a installer : utilise uniquement Windows PowerShell.
param([int]$Port = 8080)

$ErrorActionPreference = 'Stop'
$root    = Split-Path -Parent $MyInvocation.MyCommand.Path
$dataDir = Join-Path $root 'donnees'
$bakDir  = Join-Path $dataDir 'sauvegardes'
New-Item -ItemType Directory -Force $dataDir, $bakDir | Out-Null
$dbFile  = Join-Path $dataDir 'cabinet.json'
$verFile = Join-Path $dataDir 'version.txt'
$utf8    = New-Object System.Text.UTF8Encoding $false

$script:version = 0
if (Test-Path $verFile) { $script:version = [int]([IO.File]::ReadAllText($verFile).Trim()) }

function Send-Response($stream, [int]$code, [string]$type, [byte[]]$body) {
    $status = @{ 200 = 'OK'; 400 = 'Bad Request'; 404 = 'Not Found'; 405 = 'Method Not Allowed'; 409 = 'Conflict'; 500 = 'Internal Server Error' }[$code]
    $head = "HTTP/1.1 $code $status`r`nContent-Type: $type`r`nContent-Length: $($body.Length)`r`nCache-Control: no-store`r`nConnection: close`r`n`r`n"
    $hb = [Text.Encoding]::ASCII.GetBytes($head)
    $stream.Write($hb, 0, $hb.Length)
    if ($body.Length -gt 0) { $stream.Write($body, 0, $body.Length) }
    $stream.Flush()
}
function Send-Json($stream, [int]$code, [string]$json) { Send-Response $stream $code 'application/json; charset=utf-8' $utf8.GetBytes($json) }

function Read-Request($stream) {
    $buf = New-Object byte[] 65536
    $ms = New-Object System.IO.MemoryStream
    $headerEnd = -1
    while ($headerEnd -lt 0) {
        $n = $stream.Read($buf, 0, $buf.Length)
        if ($n -le 0) { return $null }
        $ms.Write($buf, 0, $n)
        $headerEnd = [Text.Encoding]::ASCII.GetString($ms.ToArray()).IndexOf("`r`n`r`n")
        if ($ms.Length -gt 1MB -and $headerEnd -lt 0) { return $null }
    }
    $all = $ms.ToArray()
    $lines = [Text.Encoding]::ASCII.GetString($all, 0, $headerEnd) -split "`r`n"
    $parts = $lines[0] -split ' '
    $len = 0
    foreach ($l in $lines[1..($lines.Length - 1)]) {
        if ($l -match '^(?i)content-length:\s*(\d+)') { $len = [int]$matches[1] }
    }
    $body = New-Object System.IO.MemoryStream
    $start = $headerEnd + 4
    if ($all.Length -gt $start) { $body.Write($all, $start, $all.Length - $start) }
    while ($body.Length -lt $len) {
        $n = $stream.Read($buf, 0, $buf.Length)
        if ($n -le 0) { break }
        $body.Write($buf, 0, $n)
    }
    return @{ Method = $parts[0]; Target = $parts[1]; Body = $body.ToArray() }
}

function Get-Db { if (Test-Path $dbFile) { return [IO.File]::ReadAllText($dbFile, $utf8) } return 'null' }

function Handle($req, $stream) {
    $path = ($req.Target -split '\?')[0]
    $query = if ($req.Target -match '\?(.*)$') { $matches[1] } else { '' }

    if ($path -eq '/api/version') { return Send-Json $stream 200 "{`"version`":$($script:version)}" }

    if ($path -eq '/api/db') {
        if ($req.Method -eq 'GET') { return Send-Json $stream 200 "{`"version`":$($script:version),`"db`":$(Get-Db)}" }
        if ($req.Method -eq 'PUT') {
            $base = -1
            if ($query -match '(^|&)base=(\d+)') { $base = [int]$matches[2] }
            if ($base -ne $script:version) {
                return Send-Json $stream 409 "{`"version`":$($script:version),`"db`":$(Get-Db)}"
            }
            $text = $utf8.GetString($req.Body)
            if (-not $text.TrimStart().StartsWith('{')) { return Send-Json $stream 400 '{"error":"invalid"}' }
            $tmp = "$dbFile.tmp"
            [IO.File]::WriteAllText($tmp, $text, $utf8)
            Move-Item -Force $tmp $dbFile
            $script:version++
            [IO.File]::WriteAllText($verFile, "$($script:version)", $utf8)
            Copy-Item -Force $dbFile (Join-Path $bakDir ("cabinet-" + (Get-Date -Format 'yyyy-MM-dd') + ".json"))
            return Send-Json $stream 200 "{`"version`":$($script:version)}"
        }
        return Send-Json $stream 405 '{}'
    }

    if ($req.Method -eq 'GET' -and ($path -eq '/' -or $path -eq '/index.html')) {
        return Send-Response $stream 200 'text/html; charset=utf-8' ([IO.File]::ReadAllBytes((Join-Path $root 'index.html')))
    }
    # base publique des medicaments algeriens (aucune donnee patient)
    if ($req.Method -eq 'GET' -and $path -eq '/medicaments-dz.js' -and (Test-Path (Join-Path $root 'medicaments-dz.js'))) {
        return Send-Response $stream 200 'text/javascript; charset=utf-8' ([IO.File]::ReadAllBytes((Join-Path $root 'medicaments-dz.js')))
    }
    Send-Response $stream 404 'text/plain' ([Text.Encoding]::ASCII.GetBytes('Not found'))
}

# Adresses du PC sur le reseau local
$ips = [Net.Dns]::GetHostAddresses([Net.Dns]::GetHostName()) |
    Where-Object { $_.AddressFamily -eq 'InterNetwork' -and -not $_.ToString().StartsWith('127.') -and -not $_.ToString().StartsWith('169.254.') } |
    ForEach-Object { $_.ToString() }

$listener = New-Object System.Net.Sockets.TcpListener ([Net.IPAddress]::Any, $Port)
try { $listener.Start() } catch {
    Write-Host "Impossible de demarrer sur le port $Port (deja utilise ?). Le serveur tourne peut-etre deja." -ForegroundColor Red
    Read-Host 'Appuyez sur Entree pour fermer' | Out-Null
    exit 1
}

Clear-Host
Write-Host '=============================================================' -ForegroundColor Cyan
Write-Host '   CABINET DENTAIRE SALIMA SMILE - serveur demarre' -ForegroundColor Cyan
Write-Host '=============================================================' -ForegroundColor Cyan
Write-Host ''
Write-Host "  Sur CE PC          :  http://localhost:$Port" -ForegroundColor Green
foreach ($ip in $ips) { Write-Host "  Sur les autres PC  :  http://${ip}:$Port" -ForegroundColor Green }
Write-Host ''
Write-Host "  Donnees : $dataDir"
Write-Host '  Laissez cette fenetre OUVERTE pendant toute la journee.'
Write-Host '  (Si Windows demande l autorisation du pare-feu : cochez "Reseaux prives" puis Autoriser.)'
Write-Host ''

$pending = New-Object System.Collections.ArrayList
while ($true) {
    while ($listener.Pending()) {
        $c = $listener.AcceptTcpClient()
        $c.ReceiveTimeout = 5000; $c.SendTimeout = 5000
        [void]$pending.Add(@{ Client = $c; Since = [DateTime]::UtcNow })
    }
    foreach ($item in @($pending)) {
        $c = $item.Client
        $drop = $false
        try {
            if ($c.Available -gt 0) {
                $s = $c.GetStream()
                $req = Read-Request $s
                if ($req) { Handle $req $s }
                $drop = $true
            } elseif (([DateTime]::UtcNow - $item.Since).TotalSeconds -gt 15 -or -not $c.Connected) {
                $drop = $true
            }
        } catch {
            Write-Host ("Erreur : " + $_.Exception.Message) -ForegroundColor Yellow
            $drop = $true
        }
        if ($drop) { try { $c.Close() } catch {}; $pending.Remove($item) }
    }
    Start-Sleep -Milliseconds 15
}
