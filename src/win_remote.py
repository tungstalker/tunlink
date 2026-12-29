import sys
import io
import json
import time
import base64
import ctypes
from ctypes import wintypes

try:
    from PIL import ImageGrab, Image
    HAS_PIL = True
except ImportError:
    HAS_PIL = False

user32 = ctypes.windll.user32
try:
    user32.SetProcessDPIAware()
except Exception:
    pass

INPUT_KEYBOARD = 1
KEYEVENTF_KEYUP = 0x0002
KEYEVENTF_UNICODE = 0x0004


class KEYBDINPUT(ctypes.Structure):
    _fields_ = [
        ("wVk", wintypes.WORD),
        ("wScan", wintypes.WORD),
        ("dwFlags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", ctypes.c_size_t),
    ]


class MOUSEINPUT(ctypes.Structure):
    _fields_ = [
        ("dx", wintypes.LONG),
        ("dy", wintypes.LONG),
        ("mouseData", wintypes.DWORD),
        ("dwFlags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", ctypes.c_size_t),
    ]


class INPUT_UNION(ctypes.Union):
    _fields_ = [("ki", KEYBDINPUT), ("mi", MOUSEINPUT)]


class INPUT(ctypes.Structure):
    _fields_ = [("type", wintypes.DWORD), ("union", INPUT_UNION)]


VK_MAP = {
    "enter": 0x0D, "return": 0x0D, "backspace": 0x08, "tab": 0x09,
    "escape": 0x1B, "esc": 0x1B, "space": 0x20, "delete": 0x2E, "del": 0x2E,
    "home": 0x24, "end": 0x23, "pageup": 0x21, "pagedown": 0x22,
    "left": 0x25, "up": 0x26, "right": 0x27, "down": 0x28,
    "win": 0x5B, "meta": 0x5B, "super": 0x5B,
    "ctrl": 0x11, "control": 0x11, "alt": 0x12, "shift": 0x10,
    "f1": 0x70, "f2": 0x71, "f3": 0x72, "f4": 0x73, "f5": 0x74, "f6": 0x75,
    "f7": 0x76, "f8": 0x77, "f9": 0x78, "f10": 0x79, "f11": 0x7A, "f12": 0x7B,
    "volume_mute": 0xAD, "volume_down": 0xAE, "volume_up": 0xAF,
}


def get_screen_size():
    w = user32.GetSystemMetrics(0)
    h = user32.GetSystemMetrics(1)
    return (w if w > 0 else 1920), (h if h > 0 else 1080)


def capture_screen(quality=60, max_width=1280, monitor_rect=None):
    if not HAS_PIL:
        return {"ok": False, "error": "Chưa cài thư viện Pillow cho Python. Chạy: pip install pillow"}
    try:
        img = ImageGrab.grab(all_screens=bool(monitor_rect))
    except TypeError:
        img = ImageGrab.grab()
    except OSError as exc:
        return {
            "ok": False,
            "error": f"Không chụp được màn hình ({exc}). Nếu máy đang khóa màn hình (Win+L) hoặc chạy trong phiên ngầm không có Desktop, hãy mở TunLink trực tiếp bằng Start-TunLink.bat trên màn hình chính."
        }
    if isinstance(monitor_rect, dict) and monitor_rect.get("width") and monitor_rect.get("height"):
        w0, h0 = img.size
        mx = max(0, int(round(float(monitor_rect.get("x", 0)))))
        my = max(0, int(round(float(monitor_rect.get("y", 0)))))
        mw0 = max(1, int(round(float(monitor_rect.get("width", w0)))))
        mh0 = max(1, int(round(float(monitor_rect.get("height", h0)))))
        x1 = min(w0, mx + mw0)
        y1 = min(h0, my + mh0)
        if x1 > mx and y1 > my:
            img = img.crop((mx, my, x1, y1))
    orig_w, orig_h = img.size
    if max_width > 0 and orig_w > max_width:
        new_h = max(1, int(round(orig_h * (max_width / float(orig_w)))))
        resample = getattr(getattr(Image, "Resampling", Image), "BILINEAR", 2)
        img = img.resize((max_width, new_h), resample)
    if img.mode != "RGB":
        img = img.convert("RGB")
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=max(20, min(92, int(quality))), optimize=False)
    raw = buf.getvalue()
    return {
        "ok": True,
        "width": orig_w,
        "height": orig_h,
        "bytes": len(raw),
        "jpeg": base64.b64encode(raw).decode("ascii"),
    }


def send_unicode_text(text):
    for ch in str(text or ""):
        if ch == "\r":
            continue
        if ch == "\n":
            user32.keybd_event(0x0D, 0, 0, 0)
            user32.keybd_event(0x0D, 0, KEYEVENTF_KEYUP, 0)
            continue
        code = ord(ch)
        down = INPUT(type=INPUT_KEYBOARD, union=INPUT_UNION(ki=KEYBDINPUT(0, code, KEYEVENTF_UNICODE, 0, 0)))
        up = INPUT(type=INPUT_KEYBOARD, union=INPUT_UNION(ki=KEYBDINPUT(0, code, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP, 0, 0)))
        arr = (INPUT * 2)(down, up)
        user32.SendInput(2, arr, ctypes.sizeof(INPUT))


def press_combo(combo_str):
    parts = [p.strip().lower() for p in str(combo_str or "").split("+") if p.strip()]
    codes = []
    for p in parts:
        if p in VK_MAP:
            codes.append(VK_MAP[p])
        elif len(p) == 1:
            codes.append(ord(p.upper()))
    for c in codes:
        user32.keybd_event(c, 0, 0, 0)
    time.sleep(0.025)
    for c in reversed(codes):
        user32.keybd_event(c, 0, KEYEVENTF_KEYUP, 0)


def main():
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            cmd = req.get("cmd")
            w, h = get_screen_size()

            mr = req.get("monitorRect") if isinstance(req.get("monitorRect"), dict) else None
            def map_xy(nx_val, ny_val):
                if mr and mr.get("width") and mr.get("height"):
                    return (
                        int(round(float(mr.get("x", 0)) + float(nx_val) * float(mr.get("width")))),
                        int(round(float(mr.get("y", 0)) + float(ny_val) * float(mr.get("height")))),
                    )
                return (
                    int(round(float(nx_val) * w)),
                    int(round(float(ny_val) * h)),
                )

            if cmd == "screen":
                res = capture_screen(req.get("quality", 60), req.get("maxWidth", 1280), mr)
                sys.stdout.write(json.dumps(res) + "\n")
                sys.stdout.flush()
            elif cmd == "move":
                px, py = map_xy(req.get("nx", 0), req.get("ny", 0))
                user32.SetCursorPos(px, py)
                sys.stdout.write('{"ok":true}\n')
                sys.stdout.flush()
            elif cmd in ("mousedown", "mouseup"):
                px, py = map_xy(req.get("nx", 0), req.get("ny", 0))
                user32.SetCursorPos(px, py)
                btn = req.get("button", "left")
                flag = 0x0002 if cmd == "mousedown" else 0x0004
                if btn == "right":
                    flag = 0x0008 if cmd == "mousedown" else 0x0010
                elif btn == "middle":
                    flag = 0x0020 if cmd == "mousedown" else 0x0040
                user32.mouse_event(flag, 0, 0, 0, 0)
                sys.stdout.write('{"ok":true}\n')
                sys.stdout.flush()
            elif cmd in ("click", "dblclick"):
                px, py = map_xy(req.get("nx", 0), req.get("ny", 0))
                user32.SetCursorPos(px, py)
                btn = req.get("button", "left")
                down_flag, up_flag = (0x0002, 0x0004)
                if btn == "right":
                    down_flag, up_flag = (0x0008, 0x0010)
                elif btn == "middle":
                    down_flag, up_flag = (0x0020, 0x0040)
                user32.mouse_event(down_flag, 0, 0, 0, 0)
                user32.mouse_event(up_flag, 0, 0, 0, 0)
                if cmd == "dblclick":
                    time.sleep(0.05)
                    user32.mouse_event(down_flag, 0, 0, 0, 0)
                    user32.mouse_event(up_flag, 0, 0, 0, 0)
                sys.stdout.write('{"ok":true}\n')
                sys.stdout.flush()
            elif cmd == "wheel":
                delta = int(req.get("delta", -120))
                user32.mouse_event(0x0800, 0, 0, delta, 0)
                sys.stdout.write('{"ok":true}\n')
                sys.stdout.flush()
            elif cmd == "type":
                send_unicode_text(req.get("text", ""))
                sys.stdout.write('{"ok":true}\n')
                sys.stdout.flush()
            elif cmd == "key":
                press_combo(req.get("key", ""))
                sys.stdout.write('{"ok":true}\n')
                sys.stdout.flush()
            else:
                sys.stdout.write('{"ok":false,"error":"Unknown cmd"}\n')
                sys.stdout.flush()
        except Exception as exc:
            sys.stdout.write(json.dumps({"ok": False, "error": str(exc)}) + "\n")
            sys.stdout.flush()


if __name__ == "__main__":
    main()
