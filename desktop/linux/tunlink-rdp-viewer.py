#!/usr/bin/env python3
"""TunLink Embedded RDP Viewer + Floating Control Bar (GTK3 + GdkX11 + FreeRDP).

Runs under GDK_BACKEND=x11 so xfreerdp3 embeds cleanly via /parent-window:<xid>,
enabling instant 0ms scaled viewport switching between remote Monitor 1 / Monitor 2 / Span
with a draggable, collapsible floating pill bar and zero fullscreen lock-in.
"""

import argparse
import ctypes
import ctypes.util
import json
import os
import re
import signal
import subprocess
import sys
import threading
import time

# Force X11 backend before importing Gtk/Gdk so GdkX11 XID embedding works on Wayland (XWayland) too.
os.environ["GDK_BACKEND"] = "x11"


def normalize_monitors(raw_monitors):
    out = []
    if not isinstance(raw_monitors, list):
        return out
    for idx, m in enumerate(raw_monitors):
        if not isinstance(m, dict):
            continue
        try:
            w = int(m.get("width") or 0)
            h = int(m.get("height") or 0)
            x = int(m.get("x") or 0)
            y = int(m.get("y") or 0)
        except Exception:
            continue
        if w <= 0 or h <= 0:
            continue
        out.append({
            "id": str(m.get("id") if m.get("id") is not None else idx),
            "index": idx,
            "name": str(m.get("name") or f"Màn {idx + 1}"),
            "x": x,
            "y": y,
            "width": w,
            "height": h,
            "primary": bool(m.get("primary")),
        })
    if out and not any(m["primary"] for m in out):
        out[0]["primary"] = True
    return out


def compute_viewport_transform(view_w, view_h, monitors, mode="fit"):
    """Compute (offset_x, offset_y, child_w, child_h) inside the clipping viewport.

    - 'fit' / 'span' / 'all' (or <2 monitors): fill viewport 1:1 with smart-sizing.
    - 'monitor:<idx>': scale the combined desktop bounding box so the chosen monitor
      fills the viewport completely without cropping the right/bottom edge.
    """
    vw = max(320, int(view_w or 1280))
    vh = max(240, int(view_h or 720))
    mons = normalize_monitors(monitors)
    mode_s = str(mode or "fit").strip().lower()

    if len(mons) < 2 or mode_s in ("fit", "span", "all", "single", ""):
        return (0, 0, vw, vh)

    if mode_s.startswith("monitor:"):
        try:
            target_idx = int(mode_s.split(":", 1)[1])
        except Exception:
            return (0, 0, vw, vh)
        if target_idx < 0 or target_idx >= len(mons):
            return (0, 0, vw, vh)
        mon = mons[target_idx]
        min_x = min(m["x"] for m in mons)
        min_y = min(m["y"] for m in mons)
        max_x = max(m["x"] + m["width"] for m in mons)
        max_y = max(m["y"] + m["height"] for m in mons)
        total_w = max(1, max_x - min_x)
        total_h = max(1, max_y - min_y)

        scale = min(vw / mon["width"], vh / mon["height"])
        child_w = max(320, int(round(total_w * scale)))
        child_h = max(240, int(round(total_h * scale)))

        mon_scaled_w = mon["width"] * scale
        mon_scaled_h = mon["height"] * scale
        pad_x = int(round((vw - mon_scaled_w) / 2.0))
        pad_y = int(round((vh - mon_scaled_h) / 2.0))

        offset_x = int(round(pad_x - (mon["x"] - min_x) * scale))
        offset_y = int(round(pad_y - (mon["y"] - min_y) * scale))
        return (offset_x, offset_y, child_w, child_h)

    return (0, 0, vw, vh)


class X11Helper:
    """Minimal libX11 ctypes wrapper to query, move/resize, and focus the embedded FreeRDP XID."""

    def __init__(self):
        lib_path = ctypes.util.find_library("X11") or "libX11.so.6"
        self.lib = ctypes.CDLL(lib_path)
        self.lib.XOpenDisplay.argtypes = [ctypes.c_char_p]
        self.lib.XOpenDisplay.restype = ctypes.c_void_p
        self.lib.XCloseDisplay.argtypes = [ctypes.c_void_p]
        self.lib.XQueryTree.argtypes = [
            ctypes.c_void_p,
            ctypes.c_ulong,
            ctypes.POINTER(ctypes.c_ulong),
            ctypes.POINTER(ctypes.c_ulong),
            ctypes.POINTER(ctypes.POINTER(ctypes.c_ulong)),
            ctypes.POINTER(ctypes.c_uint),
        ]
        self.lib.XQueryTree.restype = ctypes.c_int
        self.lib.XFree.argtypes = [ctypes.c_void_p]
        self.lib.XMoveResizeWindow.argtypes = [
            ctypes.c_void_p,
            ctypes.c_ulong,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_uint,
            ctypes.c_uint,
        ]
        self.lib.XSetInputFocus.argtypes = [
            ctypes.c_void_p,
            ctypes.c_ulong,
            ctypes.c_int,
            ctypes.c_ulong,
        ]
        self.lib.XFlush.argtypes = [ctypes.c_void_p]
        disp = os.environ.get("DISPLAY") or ":0"
        self.dpy = self.lib.XOpenDisplay(disp.encode("utf-8"))

    def find_child_xid(self, parent_xid):
        if not self.dpy or not parent_xid:
            return 0
        root = ctypes.c_ulong()
        parent = ctypes.c_ulong()
        children = ctypes.POINTER(ctypes.c_ulong)()
        n_children = ctypes.c_uint()
        ok = self.lib.XQueryTree(
            self.dpy,
            ctypes.c_ulong(parent_xid),
            ctypes.byref(root),
            ctypes.byref(parent),
            ctypes.byref(children),
            ctypes.byref(n_children),
        )
        if not ok or n_children.value == 0:
            if children:
                self.lib.XFree(children)
            return 0
        child = int(children[0])
        self.lib.XFree(children)
        return child

    def move_resize(self, xid, x, y, w, h):
        if not self.dpy or not xid:
            return
        self.lib.XMoveResizeWindow(
            self.dpy,
            ctypes.c_ulong(xid),
            int(x),
            int(y),
            max(1, int(w)),
            max(1, int(h)),
        )
        self.lib.XFlush(self.dpy)

    def focus(self, xid):
        if not self.dpy or not xid:
            return
        # RevertToParent = 2, CurrentTime = 0
        self.lib.XSetInputFocus(self.dpy, ctypes.c_ulong(xid), 2, 0)
        self.lib.XFlush(self.dpy)

    def close(self):
        if self.dpy:
            try:
                self.lib.XCloseDisplay(self.dpy)
            except Exception:
                pass
            self.dpy = None


def run_self_test():
    # 1. Pure geometry transform assertions for dual-monitor (2560x1440 + 1920x1080) on 1920x1080 viewport
    mons = [
        {"id": "0", "name": "DP-1", "x": 0, "y": 0, "width": 2560, "height": 1440, "primary": True},
        {"id": "1", "name": "HDMI-1", "x": 2560, "y": 0, "width": 1920, "height": 1080, "primary": False},
    ]
    assert compute_viewport_transform(1920, 1080, mons, "fit") == (0, 0, 1920, 1080)
    assert compute_viewport_transform(1920, 1080, mons, "span") == (0, 0, 1920, 1080)

    ox1, oy1, cw1, ch1 = compute_viewport_transform(1920, 1080, mons, "monitor:0")
    assert ox1 == 0 and oy1 == 0 and cw1 == 3360 and ch1 == 1080, (ox1, oy1, cw1, ch1)

    ox2, oy2, cw2, ch2 = compute_viewport_transform(1920, 1080, mons, "monitor:1")
    assert ox2 == -2560 and oy2 == 0 and cw2 == 4480 and ch2 == 1440, (ox2, oy2, cw2, ch2)

    # Single-monitor fallback
    assert compute_viewport_transform(1600, 900, mons[:1], "monitor:0") == (0, 0, 1600, 900)

    # 2. Verify GTK3 + GdkX11 + libX11 availability
    import gi

    gi.require_version("Gtk", "3.0")
    gi.require_version("Gdk", "3.0")
    gi.require_version("GdkX11", "3.0")
    from gi.repository import GdkX11, Gtk  # noqa: F401

    helper = X11Helper()
    assert helper.lib is not None
    has_dpy = bool(helper.dpy)
    helper.close()
    print(f"OK (GTK3 + GdkX11 + libX11, display={has_dpy}, transforms=verified)")
    return 0


def copy_clipboard_text(text):
    if not text:
        return
    for cmd in (["xclip", "-selection", "clipboard"], ["xsel", "--clipboard", "--input"]):
        try:
            p = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            p.communicate(input=text.encode("utf-8"), timeout=1.5)
            return
        except Exception:
            continue


def read_clipboard_text():
    for cmd in (["xclip", "-selection", "clipboard", "-o"], ["xsel", "--clipboard", "--output"]):
        try:
            out = subprocess.check_output(cmd, stderr=subprocess.DEVNULL, timeout=1.5)
            return out.decode("utf-8", errors="replace")
        except Exception:
            continue
    return ""


BAR_CSS = b"""
window.tl-rdp-bar {
  background-color: rgba(11, 17, 32, 0.94);
  border: 1px solid rgba(56, 189, 248, 0.45);
  border-radius: 999px;
}
.tl-rdp-bar-box {
  padding: 4px 8px;
}
button.tl-rdp-btn {
  background: rgba(30, 41, 59, 0.92);
  color: #e2e8f0;
  border: 1px solid rgba(100, 116, 139, 0.45);
  border-radius: 999px;
  padding: 2px 9px;
  font-size: 11.5px;
  font-weight: 700;
  min-height: 22px;
}
button.tl-rdp-btn:hover {
  background: rgba(51, 65, 85, 0.98);
}
button.tl-rdp-btn.tl-active {
  background: #0284c7;
  color: #ffffff;
  border-color: #38bdf8;
}
button.tl-rdp-btn.tl-danger {
  background: #991b1b;
  color: #fecaca;
  border-color: #ef4444;
}
button.tl-rdp-btn.tl-danger:hover {
  background: #b91c1c;
}
button.tl-rdp-pill {
  background: rgba(2, 132, 199, 0.94);
  color: #ffffff;
  border: 1px solid #38bdf8;
  border-radius: 999px;
  padding: 2px 10px;
  font-size: 11.5px;
  font-weight: 800;
  min-height: 22px;
}
.tl-rdp-handle {
  color: #94a3b8;
  font-size: 12px;
  padding: 0 4px 0 2px;
}
window.tl-rdp-osd {
  background-color: rgba(15, 23, 42, 0.92);
  border: 1px solid rgba(56, 189, 248, 0.55);
  border-radius: 10px;
}
.tl-rdp-osd-label {
  color: #f8fafc;
  font-size: 13px;
  font-weight: 700;
  padding: 8px 16px;
}
"""


def parse_args():
    p = argparse.ArgumentParser(description="TunLink Embedded RDP Viewer + Floating Control Bar")
    p.add_argument("--self-test", action="store_true")
    p.add_argument("--rdp-bin", default="xfreerdp3")
    p.add_argument("--host", default="")
    p.add_argument("--port", type=int, default=3389)
    p.add_argument("--user", default="")
    p.add_argument("--title", default="Remote Desktop")
    p.add_argument("--mode", default="fit")
    p.add_argument("--fit-width", type=int, default=0)
    p.add_argument("--fit-height", type=int, default=0)
    p.add_argument("--monitors-json", default="[]")
    p.add_argument("--password-stdin", action="store_true")
    return p.parse_args()


def main():
    args = parse_args()
    if args.self_test:
        return run_self_test()

    clean_host = str(args.host or "").strip()
    if not clean_host or not re.fullmatch(r"[A-Za-z0-9.:\[\]-]+", clean_host):
        sys.stderr.write("Invalid RDP host\n")
        return 2

    password = ""
    if args.password_stdin:
        try:
            password = sys.stdin.readline().rstrip("\r\n")
        except Exception:
            password = ""

    try:
        raw_mons = json.loads(args.monitors_json or "[]")
    except Exception:
        raw_mons = []
    monitors = normalize_monitors(raw_mons)

    import gi

    gi.require_version("Gtk", "3.0")
    gi.require_version("Gdk", "3.0")
    gi.require_version("GdkX11", "3.0")
    from gi.repository import Gdk, GLib, Gtk

    x11 = X11Helper()

    css = Gtk.CssProvider()
    css.load_from_data(BAR_CSS)
    Gtk.StyleContext.add_provider_for_screen(
        Gdk.Screen.get_default(),
        css,
        Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION,
    )

    init_mode = str(args.mode or "fit").strip().lower()
    if init_mode == "multimon" and len(monitors) >= 2:
        active_mode = "monitor:0"
    elif init_mode == "span":
        active_mode = "span"
    else:
        active_mode = "fit"

    state = {
        "mode": active_mode,
        "fullscreen": False,
        "collapsed": False,
        "user_dragged": False,
        "rdp_proc": None,
        "rdp_child_xid": 0,
        "closing": False,
        "exit_code": 0,
        "stderr_buf": [],
        "last_layout": (0, 0, 0, 0),
        "osd_win": None,
        "osd_timer": 0,
    }

    main_win = Gtk.Window(type=Gtk.WindowType.TOPLEVEL)
    main_win.set_title(f"TunLink RDP — {args.title}")
    main_win.set_decorated(True)
    main_win.set_resizable(True)
    default_w = args.fit_width if 640 <= args.fit_width <= 3840 else 1600
    default_h = args.fit_height if 480 <= args.fit_height <= 2160 else 950
    main_win.set_default_size(default_w, default_h)
    main_win.set_size_request(640, 400)
    main_win.set_position(Gtk.WindowPosition.CENTER)

    rgba = Gdk.RGBA()
    rgba.parse("#0b0f19")
    main_win.override_background_color(Gtk.StateFlags.NORMAL, rgba)

    layout = Gtk.Layout()
    layout.override_background_color(Gtk.StateFlags.NORMAL, rgba)
    embed_da = Gtk.DrawingArea()
    embed_da.set_can_focus(True)
    embed_da.set_size_request(default_w, default_h)
    layout.put(embed_da, 0, 0)
    main_win.add(layout)

    # Floating RDP Control Bar
    bar_win = Gtk.Window(type=Gtk.WindowType.TOPLEVEL)
    bar_win.set_decorated(False)
    bar_win.set_resizable(False)
    bar_win.set_keep_above(True)
    bar_win.set_transient_for(main_win)
    bar_win.set_accept_focus(False)
    bar_win.set_skip_taskbar_hint(True)
    bar_win.set_skip_pager_hint(True)
    bar_win.set_app_paintable(True)
    bar_win.get_style_context().add_class("tl-rdp-bar")

    screen = bar_win.get_screen()
    visual = screen.get_rgba_visual()
    if visual is not None and screen.is_composited():
        bar_win.set_visual(visual)

    bar_box = Gtk.Box(orientation=Gtk.Orientation.HORIZONTAL, spacing=5)
    bar_box.get_style_context().add_class("tl-rdp-bar-box")
    bar_win.add(bar_box)

    mode_buttons = {}

    def refresh_bar_active():
        cur = state["mode"]
        for key, btn in mode_buttons.items():
            ctx = btn.get_style_context()
            if key == cur:
                ctx.add_class("tl-active")
            else:
                ctx.remove_class("tl-active")
        btn_full.set_label("🪟 Thoát Full" if state["fullscreen"] else "⛶ Full")

    def reposition_bar():
        if state["user_dragged"] or not main_win.get_visible():
            return
        try:
            wx, wy = main_win.get_position()
            ww, _wh = main_win.get_size()
            bw, _bh = bar_win.get_size()
            tx = max(0, wx + (ww - bw) // 2)
            ty = max(0, wy + (8 if state["fullscreen"] else 34))
            bar_win.move(tx, ty)
        except Exception:
            pass

    def hide_osd():
        if state["osd_timer"]:
            GLib.source_remove(state["osd_timer"])
            state["osd_timer"] = 0
        if state["osd_win"] is not None:
            try:
                state["osd_win"].destroy()
            except Exception:
                pass
            state["osd_win"] = None
        return False

    def show_osd(text, duration_ms=2200):
        hide_osd()
        osd = Gtk.Window(type=Gtk.WindowType.POPUP)
        osd.set_keep_above(True)
        osd.set_transient_for(main_win)
        osd.set_accept_focus(False)
        osd.get_style_context().add_class("tl-rdp-osd")
        lbl = Gtk.Label(label=text)
        lbl.get_style_context().add_class("tl-rdp-osd-label")
        osd.add(lbl)
        osd.show_all()
        try:
            wx, wy = main_win.get_position()
            ww, _wh = main_win.get_size()
            ow, _oh = osd.get_size()
            osd.move(max(0, wx + (ww - ow) // 2), max(0, wy + 52))
        except Exception:
            pass
        state["osd_win"] = osd
        state["osd_timer"] = GLib.timeout_add(duration_ms, hide_osd)

    def apply_viewport():
        vw = max(320, layout.get_allocated_width() or default_w)
        vh = max(240, layout.get_allocated_height() or default_h)
        ox, oy, cw, ch = compute_viewport_transform(vw, vh, monitors, state["mode"])
        if state["last_layout"] == (ox, oy, cw, ch) and not state["rdp_child_xid"]:
            return
        state["last_layout"] = (ox, oy, cw, ch)
        embed_da.set_size_request(cw, ch)
        layout.move(embed_da, ox, oy)
        if state["rdp_child_xid"]:
            x11.move_resize(state["rdp_child_xid"], 0, 0, cw, ch)
        reposition_bar()

    def set_mode(new_mode):
        state["mode"] = new_mode
        state["last_layout"] = (0, 0, 0, 0)
        refresh_bar_active()
        apply_viewport()
        if state["rdp_child_xid"]:
            x11.focus(state["rdp_child_xid"])

    def toggle_fullscreen(*_a):
        if state["fullscreen"]:
            main_win.unfullscreen()
            state["fullscreen"] = False
        else:
            main_win.fullscreen()
            state["fullscreen"] = True
            show_osd("Nhấn Ctrl+Alt+Enter hoặc bấm nút Thoát Full ở mép trên", 2400)
        refresh_bar_active()
        GLib.timeout_add(120, lambda: (reposition_bar(), bar_win.present(), False)[2])

    def on_clip_click(*_a):
        txt = read_clipboard_text()
        if txt:
            copy_clipboard_text(txt)
            show_osd("📋 Đã đồng bộ Clipboard cho phiên RDP", 1400)
        else:
            show_osd("📋 Clipboard đang trống", 1400)

    def shutdown_all(exit_code=None):
        if state["closing"]:
            return
        state["closing"] = True
        hide_osd()
        proc = state["rdp_proc"]
        if proc and proc.poll() is None:
            try:
                proc.terminate()
                proc.wait(timeout=1.2)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass
        if exit_code is not None:
            state["exit_code"] = int(exit_code)
        elif proc and proc.returncode is not None:
            state["exit_code"] = int(proc.returncode)
        x11.close()
        try:
            bar_win.destroy()
        except Exception:
            pass
        try:
            main_win.destroy()
        except Exception:
            pass
        Gtk.main_quit()

    # Drag handle + collapse button
    drag_ev = Gtk.EventBox()
    drag_ev.set_visible_window(False)
    drag_lbl = Gtk.Label(label="⋮⋮")
    drag_lbl.get_style_context().add_class("tl-rdp-handle")
    drag_ev.add(drag_lbl)

    def on_drag_press(_w, ev):
        if ev.button == 1:
            state["user_dragged"] = True
            bar_win.begin_move_drag(ev.button, int(ev.x_root), int(ev.y_root), ev.time)
            return True
        return False

    drag_ev.connect("button-press-event", on_drag_press)

    btn_pill = Gtk.Button(label="⚡ RDP")
    btn_pill.get_style_context().add_class("tl-rdp-pill")
    btn_pill.set_tooltip_text("Mở rộng thanh điều khiển RDP")

    btn_collapse = Gtk.Button(label="—")
    btn_collapse.get_style_context().add_class("tl-rdp-btn")
    btn_collapse.set_tooltip_text("Thu gọn thành viên thuốc ⚡ RDP")

    btn_full = Gtk.Button(label="⛶ Full")
    btn_full.get_style_context().add_class("tl-rdp-btn")
    btn_full.connect("clicked", toggle_fullscreen)

    btn_clip = Gtk.Button(label="📋 Clip")
    btn_clip.get_style_context().add_class("tl-rdp-btn")
    btn_clip.set_tooltip_text("Đồng bộ Clipboard")
    btn_clip.connect("clicked", on_clip_click)

    btn_close = Gtk.Button(label="❌ Tắt RDP")
    btn_close.get_style_context().add_class("tl-rdp-btn")
    btn_close.get_style_context().add_class("tl-danger")
    btn_close.connect("clicked", lambda *_: shutdown_all(0))

    expanded_widgets = [drag_ev]
    bar_box.pack_start(btn_pill, False, False, 0)
    bar_box.pack_start(drag_ev, False, False, 0)

    if len(monitors) >= 2:
        for i, mon in enumerate(monitors):
            key = f"monitor:{i}"
            b = Gtk.Button(label=f"Màn {i + 1}")
            b.get_style_context().add_class("tl-rdp-btn")
            b.set_tooltip_text(f"{mon['name']} ({mon['width']}×{mon['height']})")
            b.connect("clicked", lambda _w, k=key: set_mode(k))
            mode_buttons[key] = b
            expanded_widgets.append(b)
            bar_box.pack_start(b, False, False, 0)
        b_span = Gtk.Button(label="Gộp")
        b_span.get_style_context().add_class("tl-rdp-btn")
        b_span.set_tooltip_text("Gộp tất cả màn hình vào 1 cửa sổ")
        b_span.connect("clicked", lambda *_: set_mode("span"))
        mode_buttons["span"] = b_span
        expanded_widgets.append(b_span)
        bar_box.pack_start(b_span, False, False, 0)

    b_fit = Gtk.Button(label="Tự scale")
    b_fit.get_style_context().add_class("tl-rdp-btn")
    b_fit.set_tooltip_text("Tự scale vừa khít cửa sổ")
    b_fit.connect("clicked", lambda *_: set_mode("fit"))
    mode_buttons["fit"] = b_fit
    expanded_widgets.append(b_fit)
    bar_box.pack_start(b_fit, False, False, 0)

    for w in (btn_full, btn_clip, btn_collapse, btn_close):
        expanded_widgets.append(w)
        bar_box.pack_start(w, False, False, 0)

    def sync_collapse():
        if state["collapsed"]:
            for w in expanded_widgets:
                w.hide()
            btn_pill.show()
        else:
            btn_pill.hide()
            for w in expanded_widgets:
                w.show()
        bar_win.resize(1, 1)
        GLib.idle_add(lambda: (reposition_bar(), False)[1])

    btn_pill.connect("clicked", lambda *_: (state.__setitem__("collapsed", False), sync_collapse()))
    btn_collapse.connect("clicked", lambda *_: (state.__setitem__("collapsed", True), sync_collapse()))

    def on_key_press(_w, ev):
        ctrl = bool(ev.state & Gdk.ModifierType.CONTROL_MASK)
        alt = bool(ev.state & Gdk.ModifierType.MOD1_MASK)
        name = (Gdk.keyval_name(ev.keyval) or "").lower()
        if ctrl and alt and name in ("return", "kp_enter"):
            toggle_fullscreen()
            return True
        if state["fullscreen"] and name == "escape" and ctrl:
            toggle_fullscreen()
            return True
        return False

    main_win.connect("key-press-event", on_key_press)
    main_win.connect("delete-event", lambda *_: (shutdown_all(0), True)[1])
    main_win.connect("configure-event", lambda *_: (GLib.idle_add(lambda: (apply_viewport(), False)[1]), False)[1])
    main_win.connect("window-state-event", lambda _w, ev: (
        state.__setitem__("fullscreen", bool(ev.new_window_state & Gdk.WindowState.FULLSCREEN)),
        refresh_bar_active(),
        GLib.idle_add(lambda: (reposition_bar(), False)[1]),
        False,
    )[-1])

    main_win.show_all()
    main_win.maximize()
    bar_win.show_all()
    sync_collapse()
    refresh_bar_active()

    # Wait briefly for X11 realization so embed_da has a valid XID
    while Gtk.events_pending():
        Gtk.main_iteration()
    embed_da.realize()
    embed_xid = embed_da.get_window().get_xid()

    vw0 = max(640, layout.get_allocated_width() or default_w)
    vh0 = max(480, layout.get_allocated_height() or default_h)
    _ox, _oy, init_cw, init_ch = compute_viewport_transform(vw0, vh0, monitors, state["mode"])

    cmd = [args.rdp_bin, f"/v:{clean_host}:{args.port}"]
    if args.user:
        cmd.append(f"/u:{args.user}")
    cmd.append("/d:")
    if password:
        cmd.append("/from-stdin")
    cmd.extend([
        "/cert:ignore",
        "-decorations",
        f"/parent-window:{embed_xid}",
        f"/smart-sizing:{init_cw}x{init_ch}",
        "+clipboard",
        "/gfx",
        f"/t:TunLink — {args.title}",
    ])

    try:
        proc = subprocess.Popen(
            cmd,
            stdin=subprocess.PIPE if password else subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            env=os.environ.copy(),
        )
    except Exception as exc:
        sys.stderr.write(f"Failed to spawn {args.rdp_bin}: {exc}\n")
        return 1

    state["rdp_proc"] = proc
    if password and proc.stdin is not None:
        try:
            proc.stdin.write((password + "\n").encode("utf-8"))
            proc.stdin.flush()
        except Exception:
            pass
        finally:
            try:
                proc.stdin.close()
            except Exception:
                pass

    def _drain_stderr():
        try:
            for line in iter(proc.stderr.readline, b""):
                txt = line.decode("utf-8", errors="replace")
                if password:
                    txt = txt.replace(password, "<redacted>")
                state["stderr_buf"].append(txt)
                if len(state["stderr_buf"]) > 30:
                    state["stderr_buf"].pop(0)
        except Exception:
            pass

    threading.Thread(target=_drain_stderr, daemon=True).start()

    def discover_child_tick():
        if state["closing"]:
            return False
        if not state["rdp_child_xid"]:
            cx = x11.find_child_xid(embed_xid)
            if cx:
                state["rdp_child_xid"] = cx
                apply_viewport()
                x11.focus(cx)
                reposition_bar()
                return False
        return True

    def watch_proc_tick():
        if state["closing"]:
            return False
        rc = proc.poll()
        if rc is not None:
            if rc != 0 and state["stderr_buf"]:
                sys.stderr.write("".join(state["stderr_buf"][-10:]))
            shutdown_all(rc)
            return False
        return True

    GLib.timeout_add(150, discover_child_tick)
    GLib.timeout_add(250, watch_proc_tick)

    if init_mode == "fullscreen":
        GLib.timeout_add(250, lambda: (toggle_fullscreen(), False)[1])

    signal.signal(signal.SIGINT, lambda *_: GLib.idle_add(lambda: (shutdown_all(0), False)[1]))
    signal.signal(signal.SIGTERM, lambda *_: GLib.idle_add(lambda: (shutdown_all(0), False)[1]))

    Gtk.main()
    return state["exit_code"]


if __name__ == "__main__":
    sys.exit(main() or 0)
