@echo off
echo Dang mo Windows Firewall cho TunLink (Private va Public LAN)...
netsh advfirewall firewall delete rule name="TunLink HTTP (LAN)" >nul 2>&1
netsh advfirewall firewall delete rule name="TunLink Discovery (LAN)" >nul 2>&1
netsh advfirewall firewall add rule name="TunLink HTTP (LAN)" dir=in action=allow protocol=TCP localport=48788 profile=private,public >nul 2>&1
netsh advfirewall firewall add rule name="TunLink Discovery (LAN)" dir=in action=allow protocol=UDP localport=48787 profile=private,public >nul 2>&1
if errorlevel 1 (
    echo [Luu y] Hay chuot phai vao file nay va chon "Run as administrator"!
) else (
    echo [OK] Da mo cong 48788 (TCP) va 48787 (UDP) cho mang LAN (Private & Public)!
)
pause
