@echo off
chcp 65001 >nul
title Salima Smile - WhatsApp automatique
cd /d "%~dp0whatsapp-auto"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  Node.js n'est pas installe sur ce PC.
  echo  1. Installez la version LTS depuis https://nodejs.org  ^(bouton vert "LTS"^)
  echo  2. Relancez ce fichier.
  echo.
  start "" "https://nodejs.org/fr/download"
  pause
  exit /b 1
)
if not exist "node_modules\baileys" (
  echo  Premiere utilisation : installation du module WhatsApp ^(1 a 2 minutes^)...
  call npm install --omit=dev --no-audit --no-fund
  if errorlevel 1 (
    echo  ERREUR pendant l'installation. Verifiez la connexion Internet puis relancez.
    pause
    exit /b 1
  )
)
:boucle
node service.mjs
echo.
echo  Le service s'est arrete. Redemarrage dans 5 secondes ^(fermez la fenetre pour arreter^)...
timeout /t 5 >nul
goto boucle