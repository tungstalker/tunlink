package com.tunlink.agent

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.app.KeyguardManager
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Path
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.util.DisplayMetrics
import android.view.Display
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

class TunLinkAccessibilityService : AccessibilityService() {

    companion object {
        @Volatile
        var instance: TunLinkAccessibilityService? = null
            private set

        @Volatile
        var currentPackage: String = ""
            private set

        private val lastNodeBounds = ConcurrentHashMap<Int, Rect>()

        fun isRunning(): Boolean = instance != null
    }

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        val pkg = event?.packageName?.toString()
        if (!pkg.isNullOrBlank()) {
            currentPackage = pkg
        }
    }

    override fun onInterrupt() {}

    override fun onDestroy() {
        if (instance === this) instance = null
        super.onDestroy()
    }

    fun getScreenDimensions(): Pair<Int, Int> {
        val wm = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        val dm = DisplayMetrics()
        @Suppress("DEPRECATION")
        wm.defaultDisplay.getRealMetrics(dm)
        return Pair(dm.widthPixels.coerceAtLeast(320), dm.heightPixels.coerceAtLeast(480))
    }

    fun tapNormalized(nx: Double, ny: Double, durationMs: Long = 60L): Boolean {
        val (w, h) = getScreenDimensions()
        val x = (nx.coerceIn(0.0, 1.0) * w).toFloat().coerceIn(1f, (w - 1).toFloat())
        val y = (ny.coerceIn(0.0, 1.0) * h).toFloat().coerceIn(1f, (h - 1).toFloat())
        return tapPixel(x, y, durationMs)
    }

    fun tapPixel(x: Float, y: Float, durationMs: Long = 60L): Boolean {
        val path = Path().apply { moveTo(x, y) }
        val stroke = GestureDescription.StrokeDescription(path, 0L, durationMs.coerceIn(30L, 2000L))
        val gesture = GestureDescription.Builder().addStroke(stroke).build()
        return dispatchGestureSync(gesture)
    }

    fun swipeNormalized(nx1: Double, ny1: Double, nx2: Double, ny2: Double, durationMs: Long = 320L): Boolean {
        val (w, h) = getScreenDimensions()
        val x1 = (nx1.coerceIn(0.0, 1.0) * w).toFloat().coerceIn(1f, (w - 1).toFloat())
        val y1 = (ny1.coerceIn(0.0, 1.0) * h).toFloat().coerceIn(1f, (h - 1).toFloat())
        val x2 = (nx2.coerceIn(0.0, 1.0) * w).toFloat().coerceIn(1f, (w - 1).toFloat())
        val y2 = (ny2.coerceIn(0.0, 1.0) * h).toFloat().coerceIn(1f, (h - 1).toFloat())
        val path = Path().apply {
            moveTo(x1, y1)
            lineTo(x2, y2)
        }
        val stroke = GestureDescription.StrokeDescription(path, 0L, durationMs.coerceIn(80L, 1500L))
        val gesture = GestureDescription.Builder().addStroke(stroke).build()
        return dispatchGestureSync(gesture)
    }

    private fun dispatchGestureSync(gesture: GestureDescription): Boolean {
        val latch = CountDownLatch(1)
        var ok = false
        val dispatched = dispatchGesture(gesture, object : GestureResultCallback() {
            override fun onCompleted(gestureDescription: GestureDescription?) {
                ok = true
                latch.countDown()
            }

            override fun onCancelled(gestureDescription: GestureDescription?) {
                ok = false
                latch.countDown()
            }
        }, null)
        if (!dispatched) return false
        latch.await(2500, TimeUnit.MILLISECONDS)
        return ok
    }

    fun tapNodeId(nodeId: Int): Boolean {
        val rect = lastNodeBounds[nodeId] ?: return false
        return tapPixel(rect.exactCenterX(), rect.exactCenterY(), 60L)
    }

    fun inputText(text: String, targetNodeId: Int? = null): Boolean {
        if (targetNodeId != null) {
            tapNodeId(targetNodeId)
            Thread.sleep(220)
        }
        val root = rootInActiveWindow ?: return false
        val focused = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
            ?: findFirstEditable(root)
        if (focused != null) {
            val args = Bundle().apply {
                putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
            }
            val setOk = focused.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
            if (setOk) return true
            // Fallback: clipboard paste (handles custom WebViews & Vietnamese smoothly!)
            val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            cm.setPrimaryClip(ClipData.newPlainText("tunlink", text))
            return focused.performAction(AccessibilityNodeInfo.ACTION_PASTE)
        }
        return false
    }

    private fun findFirstEditable(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
        if (node == null) return null
        if (node.isEditable && node.isVisibleToUser) return node
        for (i in 0 until node.childCount) {
            val found = findFirstEditable(node.getChild(i))
            if (found != null) return found
        }
        return null
    }

    fun performKey(rawKey: String): Boolean {
        return when (rawKey.trim().lowercase()) {
            "back", "escape", "esc" -> performGlobalAction(GLOBAL_ACTION_BACK)
            "home", "win", "super" -> performGlobalAction(GLOBAL_ACTION_HOME)
            "recents", "apps", "alt+tab" -> performGlobalAction(GLOBAL_ACTION_RECENTS)
            "notifications", "notif" -> performGlobalAction(GLOBAL_ACTION_NOTIFICATIONS)
            "quick_settings" -> performGlobalAction(GLOBAL_ACTION_QUICK_SETTINGS)
            "power" -> performGlobalAction(GLOBAL_ACTION_POWER_DIALOG)
            "lock" -> {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    performGlobalAction(GLOBAL_ACTION_LOCK_SCREEN)
                } else {
                    false
                }
            }
            "enter", "return" -> {
                val root = rootInActiveWindow ?: return false
                val focused = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT) ?: return false
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    focused.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)
                } else {
                    // Android 10 (API 29) and below: find visible clickable submit/search/send/go button first
                    val submitBtn = findSubmitButton(root)
                    if (submitBtn != null) {
                        submitBtn.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                    } else {
                        focused.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                    }
                }
            }
            "backspace", "del", "delete" -> {
                val root = rootInActiveWindow ?: return false
                val focused = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT) ?: return false
                val existing = focused.text?.toString() ?: ""
                if (existing.isNotEmpty()) {
                    val args = Bundle().apply {
                        putCharSequence(
                            AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,
                            existing.dropLast(1)
                        )
                    }
                    focused.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
                } else {
                    true
                }
            }
            else -> false
        }
    }

    fun clearText(targetNodeId: Int? = null): Boolean {
        if (targetNodeId != null) {
            tapNodeId(targetNodeId)
            Thread.sleep(200)
        }
        val root = rootInActiveWindow ?: return false
        val focused = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
            ?: findFirstEditable(root)
            ?: return false
        val args = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, "")
        }
        return focused.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
    }

    private fun findSubmitButton(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
        if (node == null) return null
        if (node.isVisibleToUser && node.isClickable && !node.isEditable) {
            val text = node.text?.toString()?.lowercase() ?: ""
            val desc = node.contentDescription?.toString()?.lowercase() ?: ""
            val resId = node.viewIdResourceName?.substringAfterLast('/')?.lowercase() ?: ""
            val combined = "$text $desc $resId"
            val keywords = listOf("search", "send", "submit", "done", "go", "tìm", "gửi", "xong")
            if (keywords.any { combined.contains(it) }) {
                return node
            }
        }
        for (i in 0 until node.childCount) {
            val found = findSubmitButton(node.getChild(i))
            if (found != null) return found
        }
        return null
    }

    fun findNodeMatch(text: String?, desc: String?, res: String?, pkg: String?): JSONObject? {
        val tree = dumpCompactUiTree()
        val activePkg = tree.optString("packageName", "")
        if (!pkg.isNullOrBlank() && !activePkg.equals(pkg, ignoreCase = true) &&
            !activePkg.lowercase().contains(pkg.lowercase())
        ) {
            return null
        }
        val qText = text?.trim()?.takeIf { it.isNotEmpty() }?.lowercase()
        val qDesc = desc?.trim()?.takeIf { it.isNotEmpty() }?.lowercase()
        val qRes = res?.trim()?.takeIf { it.isNotEmpty() }?.lowercase()
        val nodes = tree.optJSONArray("nodes") ?: return null
        if (qText == null && qDesc == null && qRes == null) {
            return if (!pkg.isNullOrBlank()) {
                JSONObject().put("matched", true).put("packageName", activePkg).put("node", JSONObject())
            } else {
                null
            }
        }
        for (i in 0 until nodes.length()) {
            val n = nodes.optJSONObject(i) ?: continue
            val nt = n.optString("text", "").lowercase()
            val nd = n.optString("desc", "").lowercase()
            val nh = n.optString("hint", "").lowercase()
            val nr = n.optString("res", "").lowercase()
            val hitText = qText == null || nt.contains(qText) || nd.contains(qText) || nh.contains(qText)
            val hitDesc = qDesc == null || nd.contains(qDesc)
            val hitRes = qRes == null || nr.contains(qRes)
            if (hitText && hitDesc && hitRes) {
                return JSONObject()
                    .put("matched", true)
                    .put("packageName", activePkg)
                    .put("node", n)
            }
        }
        return null
    }

    fun dumpCompactUiTree(): JSONObject {
        val (w, h) = getScreenDimensions()
        val nodesArr = JSONArray()
        lastNodeBounds.clear()

        val root = rootInActiveWindow
        val pkg = root?.packageName?.toString() ?: currentPackage
        var nextId = 1

        fun walk(node: AccessibilityNodeInfo?, depth: Int) {
            if (node == null || depth > 24 || nextId > 140) return
            val rect = Rect()
            node.getBoundsInScreen(rect)
            val text = node.text?.toString()?.trim() ?: ""
            val desc = node.contentDescription?.toString()?.trim() ?: ""
            val hint = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                node.hintText?.toString()?.trim() ?: ""
            } else {
                ""
            }
            val resId = node.viewIdResourceName?.substringAfterLast('/') ?: ""
            val cls = node.className?.toString()?.substringAfterLast('.') ?: ""
            val interactive = node.isClickable || node.isEditable || node.isCheckable || node.isScrollable
            val visible = node.isVisibleToUser && rect.width() > 4 && rect.height() > 4 &&
                rect.right > 0 && rect.bottom > 0 && rect.left < w && rect.top < h

            if (visible && (interactive || text.isNotEmpty() || desc.isNotEmpty() || hint.isNotEmpty())) {
                val id = nextId++
                lastNodeBounds[id] = Rect(rect)
                val obj = JSONObject()
                obj.put("id", id)
                if (cls.isNotEmpty()) obj.put("cls", cls)
                if (text.isNotEmpty()) obj.put("text", text.take(120))
                if (desc.isNotEmpty()) obj.put("desc", desc.take(120))
                if (text.isEmpty() && hint.isNotEmpty()) obj.put("hint", hint.take(120))
                if (resId.isNotEmpty()) obj.put("res", resId.take(60))
                if (node.isClickable) obj.put("click", true)
                if (node.isEditable) obj.put("edit", true)
                if (node.isScrollable) obj.put("scroll", true)
                if (node.isChecked) obj.put("checked", true)
                if (node.isFocused) obj.put("focused", true)
                if (!node.isEnabled) obj.put("enabled", false)
                obj.put("cx", Math.round((rect.exactCenterX() / w) * 1000.0) / 1000.0)
                obj.put("cy", Math.round((rect.exactCenterY() / h) * 1000.0) / 1000.0)
                nodesArr.put(obj)
            }

            for (i in 0 until node.childCount) {
                walk(node.getChild(i), depth + 1)
            }
        }

        walk(root, 0)
        return JSONObject().apply {
            put("ok", true)
            put("packageName", pkg)
            put("screenWidth", w)
            put("screenHeight", h)
            put("nodeCount", nodesArr.length())
            put("nodes", nodesArr)
        }
    }

    /// Zero-popup screenshot fallback on Android 11+ (API 30+) — works even after reboot!
    fun takeScreenshotPacked(quality: Int, maxWidth: Int): ByteArray? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return null
        val latch = CountDownLatch(1)
        val resultRef = AtomicReference<ByteArray?>(null)

        try {
            takeScreenshot(Display.DEFAULT_DISPLAY, mainExecutor, object : TakeScreenshotCallback {
                override fun onSuccess(screenshot: ScreenshotResult) {
                    try {
                        val hwBuf = screenshot.hardwareBuffer
                        val cs = screenshot.colorSpace
                        val hwBmp = Bitmap.wrapHardwareBuffer(hwBuf, cs)
                        hwBuf.close()
                        if (hwBmp != null) {
                            val swBmp = hwBmp.copy(Bitmap.Config.ARGB_8888, false)
                            hwBmp.recycle()
                            resultRef.set(ScreenCaptureManager.encodePackedJpeg(swBmp, quality, maxWidth))
                            swBmp.recycle()
                        }
                    } catch (_: Throwable) {
                    } finally {
                        latch.countDown()
                    }
                }

                override fun onFailure(errorCode: Int) {
                    latch.countDown()
                }
            })
            latch.await(3000, TimeUnit.MILLISECONDS)
        } catch (_: Throwable) {
            return null
        }
        return resultRef.get()
    }

    fun isKeyguardLocked(): Boolean {
        return try {
            val km = getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager
            km.isKeyguardLocked
        } catch (_: Throwable) {
            false
        }
    }

    private fun collectVisibleNodes(node: AccessibilityNodeInfo?, out: MutableList<AccessibilityNodeInfo>, depth: Int = 0) {
        if (node == null || depth > 24 || out.size > 240) return
        if (node.isVisibleToUser) {
            out.add(node)
        }
        for (i in 0 until node.childCount) {
            collectVisibleNodes(node.getChild(i), out, depth + 1)
        }
    }

    fun findAndTapByLabels(labels: List<String>): Boolean {
        val root = rootInActiveWindow ?: return false
        val nodes = ArrayList<AccessibilityNodeInfo>()
        collectVisibleNodes(root, nodes)
        val lowered = labels.map { it.trim().lowercase() }.filter { it.isNotEmpty() }

        for (target in lowered) {
            for (n in nodes) {
                val txt = n.text?.toString()?.trim()?.lowercase() ?: ""
                val desc = n.contentDescription?.toString()?.trim()?.lowercase() ?: ""
                val res = n.viewIdResourceName?.substringAfterLast('/')?.trim()?.lowercase() ?: ""
                if (txt == target || desc == target || res == target ||
                    txt.contains(target) || desc.contains(target)
                ) {
                    val rect = Rect()
                    n.getBoundsInScreen(rect)
                    if (rect.width() > 4 && rect.height() > 4) {
                        if (tapPixel(rect.exactCenterX(), rect.exactCenterY(), 70L)) {
                            return true
                        }
                    }
                    if (n.isClickable && n.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
                        return true
                    }
                }
            }
        }
        return false
    }

    private fun findKeypadDigitNode(nodes: List<AccessibilityNodeInfo>, ch: Char): AccessibilityNodeInfo? {
        val digitStr = ch.toString()
        val idCandidates = listOf("key$digitStr", "digit_$digitStr", "pin_pad_key_$digitStr", "num$digitStr")
        for (n in nodes) {
            val res = n.viewIdResourceName?.substringAfterLast('/')?.trim()?.lowercase() ?: ""
            if (idCandidates.any { res == it || res.endsWith("_$it") }) {
                return n
            }
        }
        for (n in nodes) {
            val txt = n.text?.toString()?.trim() ?: ""
            val desc = n.contentDescription?.toString()?.trim() ?: ""
            if (txt == digitStr || desc == digitStr) {
                val rect = Rect()
                n.getBoundsInScreen(rect)
                if (rect.width() > 12 && rect.height() > 12) {
                    return n
                }
            }
        }
        return null
    }

    fun enterPinOrPassword(pinOrPass: String): Boolean {
        val secret = pinOrPass.trim()
        if (secret.isEmpty()) return false
        val root = rootInActiveWindow ?: return false

        val editable = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT) ?: findFirstEditable(root)
        val allDigits = secret.all { it.isDigit() }
        if (editable != null && (!allDigits || secret.length > 6)) {
            val args = Bundle().apply {
                putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, secret)
            }
            if (editable.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)) {
                Thread.sleep(220)
                if (!performKey("enter")) {
                    findAndTapByLabels(listOf("ok", "done", "next", "enter", "mở khóa", "tiếp tục", "xác nhận", "key_enter"))
                }
                return true
            }
        }

        if (allDigits) {
            val nodes = ArrayList<AccessibilityNodeInfo>()
            collectVisibleNodes(root, nodes)
            var tapped = 0
            for (ch in secret) {
                val btn = findKeypadDigitNode(nodes, ch)
                if (btn != null) {
                    val rect = Rect()
                    btn.getBoundsInScreen(rect)
                    if (tapPixel(rect.exactCenterX(), rect.exactCenterY(), 60L)) {
                        tapped++
                    } else if (btn.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
                        tapped++
                    }
                    Thread.sleep(140)
                }
            }
            if (tapped == secret.length) {
                Thread.sleep(250)
                if (isKeyguardLocked()) {
                    findAndTapByLabels(listOf("key_enter", "ok", "done", "enter", "confirm", "xác nhận", "mở khóa"))
                }
                return true
            }
        }

        if (editable != null) {
            val args = Bundle().apply {
                putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, secret)
            }
            if (editable.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)) {
                Thread.sleep(220)
                if (!performKey("enter")) {
                    findAndTapByLabels(listOf("ok", "done", "next", "enter", "mở khóa", "tiếp tục"))
                }
                return true
            }
        }
        return false
    }

    fun drawLockPattern(patternSeq: String): Boolean {
        val dots = patternSeq.filter { it in '1'..'9' }.map { it - '1' }
        if (dots.size < 2) return false
        val root = rootInActiveWindow
        var patBounds: Rect? = null
        if (root != null) {
            val nodes = ArrayList<AccessibilityNodeInfo>()
            collectVisibleNodes(root, nodes)
            for (n in nodes) {
                val cls = n.className?.toString()?.lowercase() ?: ""
                val res = n.viewIdResourceName?.substringAfterLast('/')?.lowercase() ?: ""
                if (cls.contains("lockpatternview") ||
                    res.contains("lockpatternview") ||
                    res.contains("lock_pattern") ||
                    res.contains("pattern_view")
                ) {
                    val r = Rect()
                    n.getBoundsInScreen(r)
                    if (r.width() > 180 && r.height() > 180) {
                        patBounds = r
                        break
                    }
                }
            }
        }
        val (w, h) = getScreenDimensions()
        val rect = patBounds ?: run {
            val side = Math.min(w * 0.72f, h * 0.36f).toInt()
            val left = (w - side) / 2
            val top = (h * 0.45f).toInt()
            Rect(left, top, left + side, top + side)
        }
        val cellW = rect.width() / 3.0f
        val cellH = rect.height() / 3.0f
        val path = Path()
        dots.forEachIndexed { idx, dotIdx ->
            val col = dotIdx % 3
            val row = dotIdx / 3
            val x = rect.left + cellW * (col + 0.5f)
            val y = rect.top + cellH * (row + 0.5f)
            if (idx == 0) path.moveTo(x, y) else path.lineTo(x, y)
        }
        val dur = (170L * dots.size).coerceIn(480L, 2400L)
        val stroke = GestureDescription.StrokeDescription(path, 0L, dur)
        val gesture = GestureDescription.Builder().addStroke(stroke).build()
        return dispatchGestureSync(gesture)
    }
}
