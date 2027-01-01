@echo off
title Cabinet Salima Smile - Serveur securise (reseau + Internet)
cd /d "%~dp0"
rem Remplace Demarrer-Cabinet.bat : memes donnees (dossier donnees), connexion verifiee par le serveur.
rem Le tunnel Cloudflare (dz-com.com) pointe vers http://localhost:8080.
netstat -ano | findstr /R /C:":8080 .*LISTENING" >nul
if not errorlevel 1 (
  echo.
  echo  Le port 8080 est deja utilise : fermez d'abord la fenetre "Cabinet Salima Smile - Serveur"
  echo  ^(ancien Demarrer-Cabinet.bat^), puis relancez ce fichier.
  echo.
  pause
  exit /b 1
)
where node >nul 2>nul || (echo Node.js est introuvable. Installez-le depuis nodejs.org puis relancez. & pause & exit /b 1)
set "APP_DIR=%~dp0."
set "DATA_DIR=%~dp0donnees"
set "HOST=0.0.0.0"
set "PORT=8080"
set "WA_URL=http://127.0.0.1:8081"
start "" "http://localhost:8080"
node "%~dp0cloud\serveur-cloud.mjs"
echo.
echo Le serveur s'est arrete.
pause
