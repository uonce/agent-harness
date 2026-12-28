param(
    [ValidateSet("claude", "codex", "gemini")]
    [string]$Target = "claude",
    [int]$IntervalMinutes = 15
)

Write-Host "[$Target] 한도 리셋 감시 시작 (${IntervalMinutes}분 간격, 중지: Ctrl+C)"

while ($true) {
    $now = Get-Date -Format "HH:mm:ss"
    switch ($Target) {
        "claude" { claude -p "ok" *>$null }
        "codex"  { codex exec "ok" *>$null }
        "gemini" { gemini -p "ok" *>$null }
    }

    if ($LASTEXITCODE -eq 0) {
        Write-Host "[$now] $Target 호출 가능! 리셋 완료." -ForegroundColor Green
        [console]::Beep(800, 300)
        [console]::Beep(1000, 400)
        $wshell = New-Object -ComObject WScript.Shell
        $wshell.Popup("$Target 사용량 한도가 리셋되었습니다. 작업을 재개하세요.", 0, "CLI 리셋 알림", 64) | Out-Null
        break
    }

    Write-Host "[$now] 아직 제한 중. ${IntervalMinutes}분 후 재확인..." -ForegroundColor Yellow
    Start-Sleep -Seconds ($IntervalMinutes * 60)
}
