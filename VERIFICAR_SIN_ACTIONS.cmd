@echo off
setlocal EnableExtensions
title BIO BEAT TRACKER - VERIFICAR SIN GITHUB ACTIONS
pushd "%~dp0"
if errorlevel 1 (
  echo ERROR: No se pudo abrir la carpeta del proyecto.
  pause
  exit /b 1
)
echo ==================================================
echo   BIO BEAT TRACKER - VALIDACION LOCAL GRATUITA
echo   GitHub Actions NO es necesario
echo ==================================================
echo.
where node >nul 2>&1
if errorlevel 1 (
  echo ERROR: Instala Node.js LTS desde https://nodejs.org/
  goto :failed
)
where npm >nul 2>&1
if errorlevel 1 (
  echo ERROR: No se encontro npm.
  goto :failed
)
if not exist "package.json" (
  echo ERROR: Falta package.json en esta carpeta.
  goto :failed
)
echo Node:
node --version
echo NPM:
call npm --version
echo.
if not exist "node_modules\vitest\package.json" (
  echo Instalando las dependencias del proyecto...
  call npm ci --no-audit --no-fund
  if errorlevel 1 (
    echo ERROR: Fallo la instalacion. No se modifico GitHub.
    goto :failed
  )
)
echo.
echo Verificando lint, tipos, arquitectura, tests y build...
call npm run check:all
if errorlevel 1 (
  echo.
  echo ERROR: Alguna validacion no paso. Revisa los mensajes anteriores.
  goto :failed
)
echo.
echo RESULTADO: TODAS LAS COMPROBACIONES LOCALES PASARON.
echo Esto NO implica validacion de precision con un sensor real.
popd
pause
exit /b 0
:failed
echo.
echo Esta comprobacion solo modifica archivos locales, no el repositorio remoto.
popd
pause
exit /b 1
