# Inicia o mesmo programa de `npm start`, com o modo sombra e a API configurados.
# O Agendador executa este script somente na sessão interativa do usuário.
$ErrorActionPreference = 'Stop'
$projectDir = $PSScriptRoot
$node = 'C:\Program Files\nodejs\node.exe'
$entry = Join-Path $projectDir 'index.js'
$logDir = Join-Path $projectDir 'logs'
New-Item -ItemType Directory -Path $logDir -Force | Out-Null
$schedulerLog = Join-Path $logDir ('agendador-' + (Get-Date -Format 'yyyy-MM-dd') + '.log')

function Write-SchedulerLog([string]$message) {
  Add-Content -LiteralPath $schedulerLog -Value ('[' + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '] ' + $message) -Encoding UTF8
}

$now = Get-Date
if ($now.DayOfWeek -eq [DayOfWeek]::Sunday -or
    $now.TimeOfDay -lt [TimeSpan]::Parse('07:00:00') -or
    $now.TimeOfDay -ge [TimeSpan]::Parse('15:00:00')) {
  Write-SchedulerLog 'Fora da janela de início (segunda a sábado, 07:00–15:00); nenhum processo iniciado.'
  exit 0
}

if (-not (Test-Path -LiteralPath $entry) -or -not (Test-Path -LiteralPath $node)) {
  Write-SchedulerLog 'Node.js ou index.js não encontrado.'
  exit 1
}

# Se o usuário já iniciou o robô manualmente, não abre outra sessão WhatsApp.
try {
  $panel = Invoke-RestMethod -Uri 'http://127.0.0.1:3737/api/status' -TimeoutSec 2
  if ($null -ne $panel.groups) {
    Write-SchedulerLog 'Robô já ativo; inicialização duplicada evitada.'
    exit 0
  }
} catch { }

Set-Location -LiteralPath $projectDir
Write-SchedulerLog 'Iniciando PetLove Report Bot, incluindo modo sombra e API.'
& $node $entry
$code = $LASTEXITCODE
Write-SchedulerLog ('Processo finalizado com código ' + $code + '.')
exit $code
