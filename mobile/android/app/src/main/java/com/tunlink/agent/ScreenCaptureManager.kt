package com.tunlink.agent

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Handler
import android.os.HandlerThread
import android.util.DisplayMetrics
import android.view.WindowManager
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.util.concurrent.atomic.AtomicReference

object ScreenCaptureManager {

    private var mediaProjection: MediaProjection? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var imageReader: ImageReader? = null
    private var captureThread: HandlerThread? = null
    private var captureHandler: Handler? = null

    private val latestBitmap = AtomicReference<Bitmap?>(null)
    @Volatile
    private var fullWidth: Int = 1080
    @Volatile
    private var fullHeight: Int = 2340
    @Volatile
    var isMediaProjectionActive: Boolean = false
        private set

    fun startProjection(context: Context, resultCode: Int, data: Intent): Boolean {
        stopProjection()
        return try {
            val mgr = context.getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
            val proj = mgr.getMediaProjection(resultCode, data) ?: return false

            val wm = context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
            val dm = DisplayMetrics()
            @Suppress("DEPRECATION")
            wm.defaultDisplay.getRealMetrics(dm)
            fullWidth = dm.widthPixels.coerceAtLeast(360)
            fullHeight = dm.heightPixels.coerceAtLeast(640)

            // Capture at half-res (max 720px wide) to stay blazing fast & low RAM on old phones!
            val scale = if (fullWidth > 720) 720.0 / fullWidth else 1.0
            val capW = ((fullWidth * scale).toInt() / 2) * 2
            val capH = ((fullHeight * scale).toInt() / 2) * 2

            captureThread = HandlerThread("TunLinkScreenCap").apply { start() }
            captureHandler = Handler(captureThread!!.looper)

            imageReader = ImageReader.newInstance(capW, capH, PixelFormat.RGBA_8888, 2)
            imageReader!!.setOnImageAvailableListener({ reader ->
                val img = try { reader.acquireLatestImage() } catch (_: Throwable) { null } ?: return@setOnImageAvailableListener
                try {
                    val plane = img.planes[0]
                    val buffer = plane.buffer
                    val pixelStride = plane.pixelStride
                    val rowStride = plane.rowStride
                    val rowPadding = rowStride - pixelStride * capW
                    val rawBmp = Bitmap.createBitmap(
                        capW + rowPadding / pixelStride,
                        capH,
                        Bitmap.Config.ARGB_8888
                    )
                    rawBmp.copyPixelsFromBuffer(buffer)
                    val cropped = if (rawBmp.width != capW) {
                        val c = Bitmap.createBitmap(rawBmp, 0, 0, capW, capH)
                        rawBmp.recycle()
                        c
                    } else {
                        rawBmp
                    }
                    val prev = latestBitmap.getAndSet(cropped)
                    if (prev != null && !prev.isRecycled) {
                        prev.recycle()
                    }
                } catch (_: Throwable) {
                } finally {
                    img.close()
                }
            }, captureHandler)

            proj.registerCallback(object : MediaProjection.Callback() {
                override fun onStop() {
                    stopProjection()
                }
            }, captureHandler)

            virtualDisplay = proj.createVirtualDisplay(
                "TunLinkRemoteScreen",
                capW,
                capH,
                dm.densityDpi,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                imageReader!!.surface,
                null,
                captureHandler
            )

            mediaProjection = proj
            isMediaProjectionActive = true
            true
        } catch (_: Throwable) {
            stopProjection()
            false
        }
    }

    fun stopProjection() {
        isMediaProjectionActive = false
        try { virtualDisplay?.release() } catch (_: Throwable) {}
        virtualDisplay = null
        try { imageReader?.close() } catch (_: Throwable) {}
        imageReader = null
        try { mediaProjection?.stop() } catch (_: Throwable) {}
        mediaProjection = null
        try { captureThread?.quitSafely() } catch (_: Throwable) {}
        captureThread = null
        captureHandler = null
        val prev = latestBitmap.getAndSet(null)
        if (prev != null && !prev.isRecycled) prev.recycle()
    }

    /// Returns `[4B BE realWidth][4B BE realHeight][JPEG bytes]`
    fun capturePackedJpeg(quality: Int, maxWidth: Int): ByteArray? {
        // Priority 1: Live MediaProjection VirtualDisplay frame (ultra-fast 10+ FPS!)
        if (isMediaProjectionActive) {
            var bmp = latestBitmap.get()
            if (bmp == null) {
                Thread.sleep(120)
                bmp = latestBitmap.get()
            }
            if (bmp != null && !bmp.isRecycled) {
                return try {
                    val copy = bmp.copy(Bitmap.Config.ARGB_8888, false)
                    val out = encodePackedJpeg(copy, quality, maxWidth, fullWidth, fullHeight)
                    copy.recycle()
                    out
                } catch (_: Throwable) {
                    null
                }
            }
        }

        // Priority 2: Android 11+ AccessibilityService.takeScreenshot() (ZERO consent popup after reboot!)
        val acc = TunLinkAccessibilityService.instance
        if (acc != null) {
            return acc.takeScreenshotPacked(quality, maxWidth)
        }

        return null
    }

    fun encodePackedJpeg(
        bitmap: Bitmap,
        quality: Int,
        maxWidth: Int,
        reportW: Int = bitmap.width,
        reportH: Int = bitmap.height
    ): ByteArray {
        val q = quality.coerceIn(20, 95)
        val mw = maxWidth.coerceIn(320, 1440)
        val target = if (bitmap.width > mw) {
            val nh = (bitmap.height.toDouble() * mw / bitmap.width).toInt().coerceAtLeast(1)
            Bitmap.createScaledBitmap(bitmap, mw, nh, true)
        } else {
            bitmap
        }

        val baos = ByteArrayOutputStream(64 * 1024)
        val header = ByteBuffer.allocate(8).putInt(reportW).putInt(reportH).array()
        baos.write(header)
        target.compress(Bitmap.CompressFormat.JPEG, q, baos)
        if (target !== bitmap) target.recycle()
        return baos.toByteArray()
    }
}
