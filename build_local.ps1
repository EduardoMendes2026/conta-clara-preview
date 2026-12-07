param($ProjectPath)
$ProjectPath = "C:\Users\Eduar\Downloads\Saas Financeiro - Copia"
Write-Host "=== Iniciando build local ===" -ForegroundColor Cyan
Set-Location $ProjectPath
Write-Host "Removendo dists anteriores..." -ForegroundColor Yellow
Remove-Item -Recurse -Force dist dist-server 2>$null
Write-Host "Instalando dependências..." -ForegroundColor Yellow
npm ci
Write-Host "Rodando build..." -ForegroundColor Yellow
npm run build
Write-Host "=== Build concluído com sucesso! ===" -ForegroundColor Green