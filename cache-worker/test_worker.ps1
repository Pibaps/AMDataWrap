<#
.SYNOPSIS
    Test de bout en bout du Cloudflare Worker AMDataWrap (Health, Auth 401, PUT/GET R2, Immutabilite 409, Validation WebP 415).
#>

param(
    [string]$Url = "https://amdatawrap-cache.pbapicot.workers.dev"
)

$ErrorActionPreference = "Stop"
$Url = $Url.TrimEnd("/")

$secToken = Read-Host -Prompt "Entre ton SHARED_CACHE_TOKEN" -AsSecureString
$bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($secToken)
$Token = [System.Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
[System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)

if ([string]::IsNullOrWhiteSpace($Token)) {
    Write-Host "Erreur: jeton vide." -ForegroundColor Red
    exit 1
}

$ts = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
$testKey = "norm/test_ping_$ts.json"
$headers = @{ "X-AMDW-Token" = $Token }

function Test-Step {
    param([string]$Name, [scriptblock]$Block)
    try {
        $msg = & $Block
        Write-Host "[OK] $Name - $msg" -ForegroundColor Green
    } catch {
        Write-Host "[FAIL] $Name - $($_.Exception.Message)" -ForegroundColor Red
        exit 1
    }
}

Write-Host "`n--- Test du Worker : $Url ---`n" -ForegroundColor Cyan

# 1. Health check
Test-Step "GET /health" {
    $res = Invoke-RestMethod -Uri "$Url/health" -Method Get
    if ($res.status -ne "ok") { throw "Reponse inattendue: $($res | ConvertTo-Json -Compress)" }
    return "status=$($res.status)"
}

# 2. Rejet sans jeton (401)
Test-Step "Rejet sans jeton (401)" {
    try {
        Invoke-WebRequest -Uri "$Url/v1/asset/meta/$testKey" -Method Get | Out-Null
        throw "Aurait du echouer en 401"
    } catch {
        $code = [int]$_.Exception.Response.StatusCode
        if ($code -ne 401) { throw "Attendu 401, recu $code" }
        return "HTTP 401 recu comme attendu"
    }
}

# 3. Ecriture JSON dans R2 + compteur D1 (201)
Test-Step "PUT JSON dans R2 ($testKey)" {
    $putHeaders = @{ "X-AMDW-Token" = $Token; "Content-Type" = "application/json" }
    $res = Invoke-RestMethod -Uri "$Url/v1/asset/meta/$testKey" -Method Put -Headers $putHeaders -Body '{"hello":"amdatawrap","test":true}'
    if (-not $res.ok) { throw "Ecriture echouee" }
    return "ecrit ($($res.bytes) octets)"
}

# 4. Lecture JSON depuis R2 (200)
Test-Step "GET JSON depuis R2" {
    $res = Invoke-RestMethod -Uri "$Url/v1/asset/meta/$testKey" -Method Get -Headers $headers
    if ($res.hello -ne "amdatawrap") { throw "Contenu inattendu" }
    return "hello=$($res.hello)"
}

# 5. Immutabilite Write-Once (409)
Test-Step "Immutabilite Write-Once (409)" {
    $putHeaders = @{ "X-AMDW-Token" = $Token; "Content-Type" = "application/json" }
    try {
        Invoke-WebRequest -Uri "$Url/v1/asset/meta/$testKey" -Method Put -Headers $putHeaders -Body '{"overwrite":true}' | Out-Null
        throw "Aurait du refuser l'ecrasement en 409"
    } catch {
        $code = [int]$_.Exception.Response.StatusCode
        if ($code -ne 409) { throw "Attendu 409, recu $code" }
        return "HTTP 409 Conflict recu (ecrasement bloque)"
    }
}

# 6. Validation binaire WebP (415)
Test-Step "Rejet faux WebP (415)" {
    $putHeaders = @{ "X-AMDW-Token" = $Token; "Content-Type" = "image/webp" }
    try {
        Invoke-WebRequest -Uri "$Url/v1/asset/covers/norm/fake_$ts.webp" -Method Put -Headers $putHeaders -Body "NOT_A_WEBP_IMAGE" | Out-Null
        throw "Aurait du rejeter le faux WebP en 415"
    } catch {
        $code = [int]$_.Exception.Response.StatusCode
        if ($code -ne 415) { throw "Attendu 415, recu $code" }
        return "HTTP 415 recu (signature WebP verifiee)"
    }
}

Write-Host "`nTous les tests du Worker + R2 + D1 sont passes avec succes !`n" -ForegroundColor Green
