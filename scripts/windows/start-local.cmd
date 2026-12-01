@echo off
rem Builds and starts the FinCore stack with Docker Desktop. Output goes to docker-start.log.
cd /d "%~dp0..\.."
if not exist .env copy .env.example .env
docker compose up -d --build > docker-start.log 2>&1
docker compose ps >> docker-start.log 2>&1
echo Done. See docker-start.log
