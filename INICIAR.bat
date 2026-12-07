@echo off
chcp 65001 >nul
title Panel Movil
cd /d "%~dp0"
if not exist node_modules\qrcode (
  echo Instalando por primera vez, espera un momento...
  call npm install
)
node server.js
pause
