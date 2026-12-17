@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0" || goto fail
where node.exe >nul 2>nul || (echo 请先安装 Node.js 22 或更高版本：https://nodejs.org & goto fail)
if exist "node_modules\vite\bin\vite.js" goto run
where pnpm.cmd >nul 2>nul && (call pnpm.cmd install) || (call npm.cmd install)
if not exist "node_modules\vite\bin\vite.js" goto fail
:run
echo 正在启动千夏绘卷，请保留此窗口。地址：http://localhost:5188/
node "node_modules\vite\bin\vite.js" --configLoader runner --strictPort --open
if not errorlevel 1 exit /b 0
:fail
echo 启动失败，请查看上面的错误信息。如果端口已占用，请检查是否已经启动。
pause
exit /b 1
