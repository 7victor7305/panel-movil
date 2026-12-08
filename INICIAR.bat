@echo off
chcp 65001 >nul
title Panel Movil
cd /d "%~dp0"
set FALTA=0
if not exist node_modules\qrcode set FALTA=1
if not exist node_modules\@supabase\supabase-js set FALTA=1
if %FALTA%==1 (
  echo Instalando por primera vez, espera un momento...
  call npm install
)
node server.js
pause
