@echo off
setlocal
set "REPO=Shawdown/claude-agent-acp-plus"
set "PACKAGE=%TEMP%\claude-agent-acp-plus.tgz"

where npm >nul 2>nul || (echo Node.js 22 or newer is required: https://nodejs.org & goto :fail)
where gh >nul 2>nul || (echo The GitHub CLI is required: https://cli.github.com & goto :fail)
gh auth status >nul 2>nul || gh auth login || goto :fail

echo Downloading the latest release of %REPO%...
gh release download --repo %REPO% --pattern "*.tgz" --output "%PACKAGE%" --clobber || goto :fail

echo Installing...
call npm install -g "%PACKAGE%" || goto :fail
del "%PACKAGE%" >nul 2>nul

echo.
call npm ls -g @agentclientprotocol/claude-agent-acp
echo Done. Restart any open Claude Code Plus threads in Zed to use the new version.
pause
exit /b 0

:fail
echo.
echo Installation failed.
pause
exit /b 1
