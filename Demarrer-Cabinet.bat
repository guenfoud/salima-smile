@echo off
title Cabinet Salima Smile - Serveur
start "" "http://localhost:8080"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0serveur.ps1"
