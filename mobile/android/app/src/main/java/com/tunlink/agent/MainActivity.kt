package com.tunlink.agent

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.widget.SwitchCompat
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import org.json.JSONObject
import java.net.URLEncoder
import java.util.concurrent.Executors

class MainActivity : AppCompatActivity() {

    companion object {
        const val EXTRA_AI_REPORT_ID = "tunlink_ai_report_id"
        const val EXTRA_AI_REPORT_TITLE = "tunlink_ai_report_title"
        const val EXTRA_AI_REPORT_BODY = "tunlink_ai_report_body"
    }

    private val bgExecutor = Executors.newSingleThreadExecutor()
    private val uiHandler = Handler(Looper.getMainLooper())

    // Navigation & Shell
    private var activeTabIndex = 0 // 0 = Local AI, 1 = Hub, 2 = Cài đặt
    private var addingSwarmMode = false
    private lateinit var aiContainer: FrameLayout
    private lateinit var agentScroll: ScrollView
    private lateinit var webView: WebView
    private lateinit var aiEmptyOverlay: LinearLayout
    private lateinit var tvEmptyTitle: TextView
    private lateinit var tvEmptySub: TextView
    private lateinit var btnEmptyCancel: Button
    private lateinit var aiOfflineOverlay: LinearLayout
    private lateinit var tvOfflineDetail: TextView
    private lateinit var tabAiBtn: TextView
    private lateinit var tabHubBtn: TextView
    private lateinit var tabAgentBtn: TextView

    // Swarm Management Views (inside Cài đặt)
    private lateinit var joinInitialContainer: LinearLayout
    private lateinit var swarmManageContainer: LinearLayout
    private lateinit var tvActiveSwarmBanner: TextView
    private lateinit var btnSwarmPrimary: Button
    private lateinit var btnSwarmLogout: Button

    // WebView State
    private var webViewLoaded = false
    private var webViewProxyPort = 0
    private var fileUploadCallback: ValueCallback<Array<Uri>>? = null
    private var pendingAudioPermRequest: PermissionRequest? = null

    // Agent Dashboard Views
    private lateinit var tvStatusHeader: TextView
    private lateinit var tvNodeMeta: TextView
    private lateinit var tvUpdateStatus: TextView
    private lateinit var btnCheckUpdate: Button
    private lateinit var btnInstallUpdate: Button
    private lateinit var hubsContainer: LinearLayout
    private lateinit var tvKeepAliveStatus: TextView
    private lateinit var swAutoStart: SwitchCompat
    private lateinit var swAlwaysOn: SwitchCompat
    private lateinit var swCrashRestart: SwitchCompat
    private lateinit var swWatchdog: SwitchCompat
    private lateinit var swAutoInstall: SwitchCompat
    private var updatingKeepAliveUi = false
    private lateinit var permsContainer: LinearLayout
    private lateinit var tvLogConsole: TextView

    private val qrLauncher = registerForActivityResult(ScanContract()) { result ->
        val contents = result.contents
        if (!contents.isNullOrBlank()) {
            joinWithUri(contents)
        }
    }

    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val cb = fileUploadCallback
        fileUploadCallback = null
        if (cb == null) return@registerForActivityResult
        if (result.resultCode != Activity.RESULT_OK || result.data == null) {
            cb.onReceiveValue(null)
            return@registerForActivityResult
        }
        val data = result.data!!
        val uris = ArrayList<Uri>()
        val clip = data.clipData
        if (clip != null) {
            for (i in 0 until clip.itemCount) {
                clip.getItemAt(i).uri?.let { uris.add(it) }
            }
        } else {
            data.data?.let { uris.add(it) }
        }
        cb.onReceiveValue(if (uris.isNotEmpty()) uris.toTypedArray() else null)
    }

    private val projectionLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == Activity.RESULT_OK && result.data != null) {
            val svcIntent = Intent(this, AgentForegroundService::class.java).apply {
                action = AgentForegroundService.ACTION_START_PROJECTION
                putExtra(AgentForegroundService.EXTRA_RESULT_CODE, result.resultCode)
                putExtra(AgentForegroundService.EXTRA_RESULT_DATA, result.data)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForegroundService(svcIntent)
            } else {
                startService(svcIntent)
            }
            toast("✅ Đã bật truyền hình & điều khiển màn hình!")
            uiHandler.postDelayed({ refreshDashboard() }, 500)
        } else {
            toast("⚠️ Chưa cấp quyền quay màn hình.")
        }
    }

    private val refreshTick = object : Runnable {
        override fun run() {
            refreshDashboard()
            uiHandler.postDelayed(this, 2500)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        AgentKeepAlive.installCrashHandler(this)
        RustBridge.ensureStarted(this)
        if (AgentKeepAlive.isAlwaysOn(this)) {
            AgentForegroundService.startSafe(this)
        }
        AgentKeepAlive.ensureWatchdogScheduled(this)
        buildUi()
        setupBackHandler()
        AppUpdater.onStatusChanged = { st ->
            uiHandler.post {
                renderUpdateCard(st)
                updateBottomNavUi()
            }
        }
        handleDeepLinkIntent(intent)
        handleAiReportIntent(intent)
        if (intent?.getBooleanExtra(AppUpdater.EXTRA_TRIGGER_INSTALL, false) == true) {
            selectTab(2)
            uiHandler.postDelayed({ triggerInstallApk() }, 400)
        } else {
            selectTab(0)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 101)
            }
        }
    }

    private fun setupBackHandler() {
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (addingSwarmMode) {
                    closeAddSwarmOverlay()
                    return
                }
                if (activeTabIndex == 0 || activeTabIndex == 1) {
                    webView.evaluateJavascript("(window.__tunlinkHandleBack && window.__tunlinkHandleBack()) || false") { res ->
                        if (res == "true") return@evaluateJavascript
                        if (activeTabIndex == 1) {
                            selectTab(0)
                        } else if (webView.canGoBack()) {
                            webView.goBack()
                        } else {
                            moveTaskToBack(true)
                        }
                    }
                } else {
                    selectTab(0)
                }
            }
        })
    }

    override fun onDestroy() {
        AppUpdater.onStatusChanged = null
        fileUploadCallback?.onReceiveValue(null)
        fileUploadCallback = null
        try {
            pendingAudioPermRequest?.deny()
            pendingAudioPermRequest = null
        } catch (_: Throwable) {}
        try {
            (webView.parent as? ViewGroup)?.removeView(webView)
            webView.destroy()
        } catch (_: Throwable) {}
        super.onDestroy()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleDeepLinkIntent(intent)
        handleAiReportIntent(intent)
        if (intent.getBooleanExtra(AppUpdater.EXTRA_TRIGGER_INSTALL, false)) {
            selectTab(2)
            triggerInstallApk()
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == 102 && grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
            startQrScan()
        } else if (requestCode == 104) {
            val req = pendingAudioPermRequest
            pendingAudioPermRequest = null
            if (req != null) {
                if (grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
                    req.grant(req.resources)
                } else {
                    req.deny()
                    toast("⚠️ Cần quyền Micro để nhập lệnh bằng giọng nói.")
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        uiHandler.removeCallbacks(refreshTick)
        refreshTick.run()
        if (activeTabIndex == 0 || activeTabIndex == 1) {
            syncAiOverlayState()
            if (webViewLoaded) {
                webView.evaluateJavascript("window.__tunlinkReloadState && window.__tunlinkReloadState()", null)
            }
        }
    }

    override fun onPause() {
        super.onPause()
        uiHandler.removeCallbacks(refreshTick)
    }

    private fun handleDeepLinkIntent(intent: Intent?) {
        val data = intent?.data ?: return
        val isJoinLink = data.scheme.equals("tunlink", ignoreCase = true) &&
            (data.host.equals("join", ignoreCase = true) || data.path?.startsWith("/join") == true)
        if (isJoinLink) {
            val rawUri = data.toString()
            intent.data = null
            joinWithUri(rawUri)
        }
    }

    private fun dp(v: Int): Int = (v * resources.displayMetrics.density).toInt()

    private fun cardBg(colorHex: String = "#111C33", strokeHex: String = "#1E293B"): GradientDrawable {
        return GradientDrawable().apply {
            setColor(Color.parseColor(colorHex))
            cornerRadius = dp(14).toFloat()
            setStroke(dp(1), Color.parseColor(strokeHex))
        }
    }

    private fun btnStyle(bgHex: String, textColor: Int = Color.WHITE): Button {
        return Button(this).apply {
            isAllCaps = false
            setTextColor(textColor)
            textSize = 14f
            typeface = Typeface.DEFAULT_BOLD
            background = GradientDrawable().apply {
                setColor(Color.parseColor(bgHex))
                cornerRadius = dp(10).toFloat()
            }
            setPadding(dp(14), dp(10), dp(14), dp(10))
        }
    }

    private fun buildUi() {
        val outer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#090D16"))
        }

        val contentFrame = FrameLayout(this)

        // Layer 1: Local AI & Hub Cockpit Container (WebView + Onboarding + Offline Overlay)
        aiContainer = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#090D16"))
        }
        webView = buildAiWebView()
        aiContainer.addView(
            webView,
            FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        )
        aiEmptyOverlay = buildAiEmptyOverlay()
        aiContainer.addView(
            aiEmptyOverlay,
            FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        )
        aiOfflineOverlay = buildAiOfflineOverlay()
        aiContainer.addView(
            aiOfflineOverlay,
            FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        )
        contentFrame.addView(
            aiContainer,
            FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        )

        // Layer 2: Existing Native Agent Dashboard
        agentScroll = buildAgentDashboardScroll()
        contentFrame.addView(
            agentScroll,
            FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        )

        outer.addView(
            contentFrame,
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f)
        )

        // Native 3-Tab Bottom Navigation Bar
        outer.addView(
            buildBottomNavBar(),
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(58))
        )

        setContentView(outer)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun buildAiWebView(): WebView {
        val wv = WebView(this)
        wv.setBackgroundColor(Color.parseColor("#090D16"))
        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(wv, false)

        wv.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            allowFileAccess = false
            allowContentAccess = true
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            mediaPlaybackRequiresUserGesture = false
            cacheMode = WebSettings.LOAD_DEFAULT
            userAgentString = "$userAgentString TunLinkAndroidAI/1.0"
        }

        wv.addJavascriptInterface(NativeJsBridge(), "TunLinkNative")

        wv.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val uri = request?.url ?: return false
                val host = uri.host ?: ""
                if (host == "127.0.0.1" || host == "localhost") {
                    return false
                }
                if (uri.scheme == "http" || uri.scheme == "https") {
                    try {
                        startActivity(Intent(Intent.ACTION_VIEW, uri))
                    } catch (_: Throwable) {
                        toast("⚠️ Không mở được liên kết ngoài.")
                    }
                    return true
                }
                return false
            }

            override fun onReceivedError(
                view: WebView?,
                request: WebResourceRequest?,
                error: WebResourceError?
            ) {
                if (request?.isForMainFrame == true) {
                    uiHandler.post {
                        showOfflineOverlay("Không kết nối được tới proxy hoặc Hub PC (${error?.description ?: "Lỗi mạng"}).")
                    }
                }
            }

            override fun onReceivedHttpError(
                view: WebView?,
                request: WebResourceRequest?,
                errorResponse: WebResourceResponse?
            ) {
                if (request?.isForMainFrame == true && (errorResponse?.statusCode ?: 0) >= 500) {
                    val code = errorResponse?.statusCode ?: 502
                    uiHandler.post {
                        showOfflineOverlay(
                            if (code == 503) "Chưa có Hub TunLink nào được ghép đôi."
                            else "Hub PC hiện đang tắt hoặc không phản hồi (HTTP $code)."
                        )
                    }
                }
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                if (url != null && url.contains("/mobile")) {
                    webViewLoaded = true
                    aiOfflineOverlay.visibility = View.GONE
                    val tabName = if (activeTabIndex == 1) "hub" else "chat"
                    view?.evaluateJavascript("window.__tunlinkSetMobileTab && window.__tunlinkSetMobileTab('$tabName')", null)
                }
            }
        }

        wv.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                view: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?
            ): Boolean {
                fileUploadCallback?.onReceiveValue(null)
                fileUploadCallback = filePathCallback
                return try {
                    val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = "*/*"
                        putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("image/*", "video/*"))
                        putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                    }
                    fileChooserLauncher.launch(Intent.createChooser(intent, "Chọn ảnh hoặc video"))
                    true
                } catch (_: Throwable) {
                    fileUploadCallback?.onReceiveValue(null)
                    fileUploadCallback = null
                    false
                }
            }

            override fun onPermissionRequest(request: PermissionRequest?) {
                if (request == null) return
                val wantsAudio = request.resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)
                if (wantsAudio) {
                    if (ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                        request.grant(request.resources)
                    } else {
                        pendingAudioPermRequest = request
                        ActivityCompat.requestPermissions(
                            this@MainActivity,
                            arrayOf(Manifest.permission.RECORD_AUDIO),
                            104
                        )
                    }
                } else {
                    request.deny()
                }
            }
        }

        return wv
    }

    private fun buildAiEmptyOverlay(): LinearLayout {
        return LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setBackgroundColor(Color.parseColor("#090D16"))
            setPadding(dp(24), dp(24), dp(24), dp(24))
            visibility = View.GONE

            val card = LinearLayout(this@MainActivity).apply {
                orientation = LinearLayout.VERTICAL
                gravity = Gravity.CENTER_HORIZONTAL
                background = cardBg("#0F172A", "#38BDF8")
                setPadding(dp(22), dp(26), dp(22), dp(26))
            }
            card.addView(TextView(this@MainActivity).apply {
                text = "✨"
                textSize = 42f
                gravity = Gravity.CENTER
            })
            tvEmptyTitle = TextView(this@MainActivity).apply {
                text = "TunLink Local AI"
                textSize = 23f
                typeface = Typeface.DEFAULT_BOLD
                setTextColor(Color.parseColor("#F8FAFC"))
                gravity = Gravity.CENTER
                setPadding(0, dp(8), 0, dp(6))
            }
            card.addView(tvEmptyTitle)
            tvEmptySub = TextView(this@MainActivity).apply {
                text = "Điều khiển Local AI & Swarm trong Hub của bạn trực tiếp trên điện thoại.\nQuét mã QR hoặc nhập địa chỉ Hub + mã PIN để kết nối!"
                textSize = 13.5f
                setTextColor(Color.parseColor("#94A3B8"))
                gravity = Gravity.CENTER
                setPadding(0, 0, 0, dp(18))
            }
            card.addView(tvEmptySub)
            card.addView(
                btnStyle("#0284C7").apply {
                    text = "📷 Quét mã QR trên PC"
                    setOnClickListener { startQrScan() }
                },
                lpMarginBottom(10)
            )
            card.addView(
                btnStyle("#059669").apply {
                    text = "🔑 Nhập địa chỉ Hub + Mã PIN (Không cần QR)"
                    textSize = 13f
                    setOnClickListener { showHubPinJoinDialog() }
                },
                lpMarginBottom(10)
            )
            card.addView(
                btnStyle("#334155").apply {
                    text = "🔗 Dán Link kết nối"
                    setOnClickListener { showPasteLinkDialog() }
                },
                lpMarginBottom(10)
            )
            btnEmptyCancel = btnStyle("#475569").apply {
                text = "← Quay lại"
                visibility = View.GONE
                setOnClickListener { closeAddSwarmOverlay() }
            }
            card.addView(btnEmptyCancel, lpMarginBottom(10))
            card.addView(
                btnStyle("#1E293B", Color.parseColor("#CBD5E1")).apply {
                    text = "⚙️ Mở cài đặt"
                    setOnClickListener {
                        addingSwarmMode = false
                        selectTab(2)
                    }
                },
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            )
            addView(
                card,
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            )
        }
    }

    private fun buildAiOfflineOverlay(): LinearLayout {
        return LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setBackgroundColor(Color.parseColor("#090D16"))
            setPadding(dp(24), dp(24), dp(24), dp(24))
            visibility = View.GONE

            val card = LinearLayout(this@MainActivity).apply {
                orientation = LinearLayout.VERTICAL
                gravity = Gravity.CENTER_HORIZONTAL
                background = cardBg("#111C33", "#F59E0B")
                setPadding(dp(22), dp(24), dp(22), dp(24))
            }
            card.addView(TextView(this@MainActivity).apply {
                text = "🟡 Không kết nối được tới Hub PC"
                textSize = 18f
                typeface = Typeface.DEFAULT_BOLD
                setTextColor(Color.parseColor("#FDE68A"))
                gravity = Gravity.CENTER
            })
            tvOfflineDetail = TextView(this@MainActivity).apply {
                text = "Máy tính Hub có thể đang ngủ hoặc đổi mạng Wi-Fi / 4G."
                textSize = 13f
                setTextColor(Color.parseColor("#CBD5E1"))
                gravity = Gravity.CENTER
                setPadding(0, dp(8), 0, dp(16))
            }
            card.addView(tvOfflineDetail)
            card.addView(
                btnStyle("#0284C7").apply {
                    text = "🔄 Thử kết nối lại"
                    setOnClickListener {
                        RustBridge.nativeNotifyNetworkChanged()
                        loadAiWebView(forceReload = true)
                    }
                },
                lpMarginBottom(10)
            )
            card.addView(
                btnStyle("#D97706").apply {
                    text = "⚡ Bật PC từ xa (Wake-on-LAN)"
                    setOnClickListener { wakeActiveOrFirstHub() }
                },
                lpMarginBottom(10)
            )
            card.addView(
                btnStyle("#334155").apply {
                    text = "⚙️ Mở cài đặt"
                    setOnClickListener { selectTab(2) }
                },
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            )
            addView(
                card,
                LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
            )
        }
    }

    private fun buildBottomNavBar(): LinearLayout {
        val bar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(Color.parseColor("#0D1424"))
            setPadding(dp(8), dp(6), dp(8), dp(6))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#0D1424"))
                setStroke(dp(1), Color.parseColor("#1E293B"))
            }
        }
        fun makeTab(label: String, idx: Int): TextView {
            return TextView(this).apply {
                text = label
                textSize = 12.5f
                typeface = Typeface.DEFAULT_BOLD
                gravity = Gravity.CENTER
                setPadding(dp(6), dp(8), dp(6), dp(8))
                setOnClickListener { selectTab(idx) }
            }
        }
        tabAiBtn = makeTab("✨ Local AI", 0)
        tabHubBtn = makeTab("🖥️ Hub", 1)
        tabAgentBtn = makeTab("⚙️ Cài đặt", 2)
        val lp = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f).apply {
            marginStart = dp(3)
            marginEnd = dp(3)
        }
        bar.addView(tabAiBtn, lp)
        bar.addView(tabHubBtn, LinearLayout.LayoutParams(lp))
        bar.addView(tabAgentBtn, LinearLayout.LayoutParams(lp))
        return bar
    }

    private fun updateBottomNavUi() {
        val hasReadyUpdate = AppUpdater.currentStatus.state == "ready" && AppUpdater.currentStatus.downloadedApkPath.isNotBlank()
        tabAgentBtn.text = if (hasReadyUpdate) "⚙️ Cập nhật ●" else "⚙️ Cài đặt"

        val tabs = listOf(tabAiBtn, tabHubBtn, tabAgentBtn)
        tabs.forEachIndexed { idx, tv ->
            val active = idx == activeTabIndex
            val isUpdAlert = idx == 2 && hasReadyUpdate && !active
            tv.setTextColor(
                Color.parseColor(
                    when {
                        active -> "#38BDF8"
                        isUpdAlert -> "#86EFAC"
                        else -> "#94A3B8"
                    }
                )
            )
            tv.background = GradientDrawable().apply {
                cornerRadius = dp(10).toFloat()
                setColor(
                    when {
                        active -> Color.parseColor("#132A4A")
                        isUpdAlert -> Color.parseColor("#0D2B1D")
                        else -> Color.TRANSPARENT
                    }
                )
            }
        }
    }

    private fun selectTab(index: Int) {
        addingSwarmMode = false
        btnEmptyCancel.visibility = View.GONE
        tvEmptyTitle.text = "TunLink Local AI"
        tvEmptySub.text = "Điều khiển Local AI & Swarm trong Hub của bạn trực tiếp trên điện thoại.\nQuét mã QR hoặc nhập địa chỉ Hub + mã PIN để kết nối!"
        activeTabIndex = index
        updateBottomNavUi()
        if (index == 0 || index == 1) {
            aiContainer.visibility = View.VISIBLE
            agentScroll.visibility = View.GONE
            syncAiOverlayState()
            if (webViewLoaded) {
                val tabName = if (index == 1) "hub" else "chat"
                webView.evaluateJavascript("window.__tunlinkSetMobileTab && window.__tunlinkSetMobileTab('$tabName')", null)
            }
        } else {
            aiContainer.visibility = View.GONE
            agentScroll.visibility = View.VISIBLE
            refreshDashboard()
        }
    }

    private fun openAddSwarmOverlay() {
        addingSwarmMode = true
        tvEmptyTitle.text = "➕ Thêm Swarm mới"
        tvEmptySub.text = "Quét mã QR hoặc nhập địa chỉ Hub + mã PIN để thêm Swarm mới (không ảnh hưởng Swarm hiện tại)."
        btnEmptyCancel.visibility = View.VISIBLE
        aiContainer.visibility = View.VISIBLE
        agentScroll.visibility = View.GONE
        aiEmptyOverlay.visibility = View.VISIBLE
        aiOfflineOverlay.visibility = View.GONE
    }

    private fun closeAddSwarmOverlay() {
        addingSwarmMode = false
        btnEmptyCancel.visibility = View.GONE
        tvEmptyTitle.text = "TunLink Local AI"
        tvEmptySub.text = "Điều khiển Local AI & Swarm trong Hub của bạn trực tiếp trên điện thoại.\nQuét mã QR hoặc nhập địa chỉ Hub + mã PIN để kết nối!"
        selectTab(activeTabIndex)
    }

    private fun getProxyInfo(): JSONObject {
        val raw = try { RustBridge.nativeGetHubProxyInfo() } catch (_: Throwable) { "{}" }
        return try { JSONObject(raw) } catch (_: Throwable) { JSONObject() }
    }

    private fun syncAiOverlayState() {
        if (addingSwarmMode) {
            aiEmptyOverlay.visibility = View.VISIBLE
            aiOfflineOverlay.visibility = View.GONE
            return
        }
        val info = getProxyInfo()
        val hasHubs = info.optBoolean("hasHubs", false)
        if (!hasHubs) {
            btnEmptyCancel.visibility = View.GONE
            tvEmptyTitle.text = "TunLink Local AI"
            tvEmptySub.text = "Điều khiển Local AI & Swarm trong Hub của bạn trực tiếp trên điện thoại.\nQuét mã QR hoặc nhập địa chỉ Hub + mã PIN để kết nối!"
            aiEmptyOverlay.visibility = View.VISIBLE
            aiOfflineOverlay.visibility = View.GONE
            return
        }
        aiEmptyOverlay.visibility = View.GONE
        val port = info.optInt("port", 0)
        if (!webViewLoaded || port != webViewProxyPort) {
            loadAiWebView(forceReload = false)
        }
    }

    private fun loadAiWebView(forceReload: Boolean) {
        val info = getProxyInfo()
        val hasHubs = info.optBoolean("hasHubs", false)
        if (!hasHubs) {
            aiEmptyOverlay.visibility = View.VISIBLE
            aiOfflineOverlay.visibility = View.GONE
            return
        }
        val port = info.optInt("port", 0)
        val token = info.optString("token", "")
        if (port <= 0 || token.isBlank()) {
            showOfflineOverlay("Lõi Rust proxy chưa sẵn sàng — vui lòng thử lại sau giây lát.")
            return
        }
        aiEmptyOverlay.visibility = View.GONE
        aiOfflineOverlay.visibility = View.GONE
        if (!forceReload && webViewLoaded && port == webViewProxyPort) {
            return
        }
        webViewProxyPort = port
        webViewLoaded = false
        val encTok = URLEncoder.encode(token, "UTF-8")
        val nextPath = URLEncoder.encode("/mobile?native=1", "UTF-8")
        val authUrl = "http://127.0.0.1:$port/__tunlink_auth?token=$encTok&next=$nextPath"
        webView.loadUrl(authUrl)
    }

    private fun showOfflineOverlay(detail: String) {
        tvOfflineDetail.text = detail
        aiOfflineOverlay.visibility = View.VISIBLE
    }

    private fun wakeActiveOrFirstHub() {
        val info = getProxyInfo()
        val hid = info.optString("activeHubId", "")
        if (hid.isNotBlank()) {
            wakeTargetById(hid, "Hub PC")
        } else {
            showWakeMacDialog()
        }
    }

    private inner class NativeJsBridge {
        @JavascriptInterface
        fun openQrScanner() {
            uiHandler.post { startQrScan() }
        }

        @JavascriptInterface
        fun openAgentSettings() {
            uiHandler.post { selectTab(2) }
        }

        @JavascriptInterface
        fun switchTab(index: Int) {
            uiHandler.post { selectTab(index.coerceIn(0, 2)) }
        }

        @JavascriptInterface
        fun wakeTarget(nodeId: String) {
            uiHandler.post { wakeTargetById(nodeId, nodeId) }
        }

        @JavascriptInterface
        fun setActiveHub(hubId: String) {
            bgExecutor.execute {
                RustBridge.nativeSetActiveHub(hubId)
                uiHandler.post { loadAiWebView(forceReload = true) }
            }
        }

        @JavascriptInterface
        fun checkForUpdate() {
            uiHandler.post {
                toast("⏳ Đang kiểm tra bản cập nhật mới từ GitHub & Hub...")
                val autoInst = AgentKeepAlive.isAutoInstallUpdates(this@MainActivity)
                AppUpdater.checkAndDownloadAsync(
                    this@MainActivity,
                    autoDownload = true,
                    notifyIfReady = false,
                    autoInstall = autoInst
                ) { st ->
                    uiHandler.post {
                        renderUpdateCard(st)
                        updateBottomNavUi()
                        toast(st.message)
                        if (st.state == "ready") selectTab(2)
                    }
                }
            }
        }

        @JavascriptInterface
        fun copyText(text: String) {
            uiHandler.post {
                try {
                    val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                    cm.setPrimaryClip(ClipData.newPlainText("TunLink", text))
                } catch (_: Throwable) {}
            }
        }

        @JavascriptInterface
        fun getAppInfoJson(): String {
            val (code, name) = AppUpdater.getInstalledVersion(this@MainActivity)
            val info = getProxyInfo()
            return JSONObject().apply {
                put("versionCode", code)
                put("versionName", name)
                put("activeHubId", info.optString("activeHubId", ""))
                put("hasHubs", info.optBoolean("hasHubs", false))
                put("updateState", AppUpdater.currentStatus.state)
            }.toString()
        }
    }

    private fun buildAgentDashboardScroll(): ScrollView {
        val scroll = ScrollView(this).apply {
            setBackgroundColor(Color.parseColor("#0B1120"))
            isFillViewport = true
        }
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(20), dp(16), dp(24))
        }

        // Header Card
        val headerCard = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = cardBg("#111C33", "#38BDF8")
            setPadding(dp(16), dp(14), dp(16), dp(14))
        }
        val tvTitle = TextView(this).apply {
            text = "🦀 TunLink Mobile Agent (Rust)"
            textSize = 20f
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(Color.parseColor("#F8FAFC"))
        }
        tvStatusHeader = TextView(this).apply {
            text = "Đang khởi động lõi Rust..."
            textSize = 13f
            setTextColor(Color.parseColor("#38BDF8"))
            setPadding(0, dp(4), 0, 0)
        }
        tvNodeMeta = TextView(this).apply {
            text = ""
            textSize = 12f
            setTextColor(Color.parseColor("#94A3B8"))
            setPadding(0, dp(4), 0, 0)
        }
        headerCard.addView(tvTitle)
        headerCard.addView(tvStatusHeader)
        headerCard.addView(tvNodeMeta)
        root.addView(headerCard, lpMarginBottom(14))

        // Swarm Management & Connection Card
        val joinCard = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = cardBg()
            setPadding(dp(16), dp(14), dp(16), dp(14))
        }
        joinCard.addView(sectionTitle("🌐 Quản lý Swarm & Kết nối"))

        // Shown ONLY when NO Swarm/Hub is paired yet
        joinInitialContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(0, dp(10), 0, 0)
        }
        val btnRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
        }
        val btnScanQr = btnStyle("#0284C7").apply {
            text = "📷 Quét mã QR"
            setOnClickListener { startQrScan() }
        }
        val btnPasteLink = btnStyle("#334155").apply {
            text = "🔗 Dán Link kết nối"
            setOnClickListener { showPasteLinkDialog() }
        }
        btnRow.addView(btnScanQr, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginEnd = dp(8) })
        btnRow.addView(btnPasteLink, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        joinInitialContainer.addView(btnRow)

        val btnJoinPin = btnStyle("#059669").apply {
            text = "🔑 Nhập địa chỉ Hub + Mã PIN (Không cần QR)"
            textSize = 13f
            setOnClickListener { showHubPinJoinDialog() }
        }
        joinInitialContainer.addView(btnJoinPin, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            topMargin = dp(8)
        })
        joinCard.addView(joinInitialContainer)

        // Shown when 1+ Swarm/Hub is already paired
        swarmManageContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(0, dp(10), 0, 0)
            visibility = View.GONE
        }
        tvActiveSwarmBanner = TextView(this).apply {
            text = ""
            textSize = 13f
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(Color.parseColor("#86EFAC"))
            background = cardBg("#0B1324", "#166534")
            setPadding(dp(12), dp(10), dp(12), dp(10))
        }
        swarmManageContainer.addView(tvActiveSwarmBanner, lpMarginBottom(8))
        btnSwarmPrimary = btnStyle("#0284C7").apply {
            text = "➕ Thêm Swarm mới"
            textSize = 13.5f
        }
        swarmManageContainer.addView(btnSwarmPrimary, lpMarginBottom(8))
        btnSwarmLogout = btnStyle("#991B1B").apply {
            text = "🚪 Đăng xuất khỏi Swarm đang chọn"
            textSize = 13f
            setOnClickListener { confirmLogoutActiveSwarm() }
        }
        swarmManageContainer.addView(btnSwarmLogout)
        joinCard.addView(swarmManageContainer)

        val btnWakeMac = btnStyle("#B45309").apply {
            text = "⚡ Bật PC từ xa theo địa chỉ MAC (LAN & 4G Relay)"
            textSize = 13f
            setOnClickListener { showWakeMacDialog() }
        }
        joinCard.addView(btnWakeMac, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            topMargin = dp(8)
        })

        hubsContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(0, dp(10), 0, 0)
        }
        joinCard.addView(hubsContainer)
        root.addView(joinCard, lpMarginBottom(14))

        // Auto-Update Card (GitHub Releases + TunLink Hub)
        val updateCard = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = cardBg("#0F1B2E", "#0EA5E9")
            setPadding(dp(16), dp(14), dp(16), dp(14))
        }
        val (curCode, curName) = AppUpdater.getInstalledVersion(this)
        updateCard.addView(sectionTitle("🔄 Cập nhật tự động (GitHub & Hub) • v$curName"))
        tvUpdateStatus = TextView(this).apply {
            text = "Phiên bản hiện tại: v$curName (build #$curCode) • Tự kiểm tra mỗi 30 phút"
            textSize = 12f
            setTextColor(Color.parseColor("#CBD5E1"))
            setPadding(0, dp(4), 0, dp(10))
        }
        updateCard.addView(tvUpdateStatus)
        val updBtnRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        btnCheckUpdate = btnStyle("#0369A1").apply {
            text = "🔄 Kiểm tra bản mới"
            setOnClickListener {
                toast("⏳ Đang kiểm tra bản cập nhật mới từ GitHub & Hub...")
                val autoInst = AgentKeepAlive.isAutoInstallUpdates(this@MainActivity)
                AppUpdater.checkAndDownloadAsync(
                    this@MainActivity,
                    autoDownload = true,
                    notifyIfReady = false,
                    autoInstall = autoInst
                ) { st ->
                    uiHandler.post {
                        renderUpdateCard(st)
                        updateBottomNavUi()
                        toast(st.message)
                    }
                }
            }
        }
        btnInstallUpdate = btnStyle("#16A34A").apply {
            text = "⬇️ Cài bản mới ngay"
            visibility = View.GONE
            setOnClickListener { triggerInstallApk() }
        }
        updBtnRow.addView(btnCheckUpdate, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginEnd = dp(8) })
        updBtnRow.addView(btnInstallUpdate, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        updateCard.addView(updBtnRow)
        root.addView(updateCard, lpMarginBottom(14))

        // Auto-Start, Always-On 24/7 & Crash Watchdog Settings Card
        val keepAliveCard = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = cardBg("#0F1A2B", "#22C55E")
            setPadding(dp(16), dp(14), dp(16), dp(14))
        }
        keepAliveCard.addView(sectionTitle("⚙️ Chạy nền 24/7, Tự khởi động & Watchdog"))
        tvKeepAliveStatus = TextView(this).apply {
            text = "Đang kiểm tra trạng thái dịch vụ..."
            textSize = 12f
            setTextColor(Color.parseColor("#CBD5E1"))
            setPadding(0, dp(4), 0, dp(8))
        }
        keepAliveCard.addView(tvKeepAliveStatus)

        fun buildToggleRow(label: String, onToggle: (Boolean) -> Unit): SwitchCompat {
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                background = cardBg("#0B1324", "#1E293B")
                setPadding(dp(12), dp(8), dp(12), dp(8))
            }
            val tv = TextView(this).apply {
                text = label
                textSize = 12.5f
                setTextColor(Color.parseColor("#E2E8F0"))
            }
            val sw = SwitchCompat(this).apply {
                setOnCheckedChangeListener { _, isChecked ->
                    if (!updatingKeepAliveUi) onToggle(isChecked)
                }
            }
            row.addView(tv, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginEnd = dp(8) })
            row.addView(sw)
            keepAliveCard.addView(row, lpMarginBottom(6))
            return sw
        }

        swAutoStart = buildToggleRow("🚀 Tự chạy khi khởi động máy") { checked ->
            AgentKeepAlive.setAutoStartOnBoot(this, checked)
            refreshKeepAliveCard()
            toast(if (checked) "✅ Đã bật Tự chạy khi khởi động máy" else "Đã tắt Tự chạy khi khởi động")
        }
        swAlwaysOn = buildToggleRow("♾️ Luôn chạy nền 24/7 (tự bật lại nếu bị vuốt tắt)") { checked ->
            AgentKeepAlive.setAlwaysOn(this, checked)
            if (checked) AgentForegroundService.startSafe(this) else AgentForegroundService.stopExplicitly(this)
            AgentKeepAlive.ensureWatchdogScheduled(this)
            refreshKeepAliveCard()
            toast(if (checked) "✅ Đã bật Luôn chạy nền 24/7" else "Đã tắt Luôn chạy nền")
        }
        swCrashRestart = buildToggleRow("🛡️ Tự khởi động lại nếu Crash") { checked ->
            AgentKeepAlive.setAutoRestartOnCrash(this, checked)
            refreshKeepAliveCard()
            toast(if (checked) "✅ Đã bật Tự khởi động lại khi Crash" else "Đã tắt Tự khởi động lại khi Crash")
        }
        swWatchdog = buildToggleRow("🐕 Watchdog tự hồi sinh (kiểm tra mỗi 10 phút)") { checked ->
            AgentKeepAlive.setWatchdogEnabled(this, checked)
            AgentKeepAlive.ensureWatchdogScheduled(this)
            refreshKeepAliveCard()
            toast(if (checked) "✅ Đã bật Watchdog định kỳ" else "Đã tắt Watchdog định kỳ")
        }
        swAutoInstall = buildToggleRow("⬆️ Tự động tải & cài bản cập nhật mới") { checked ->
            AgentKeepAlive.setAutoInstallUpdates(this, checked)
            refreshKeepAliveCard()
            toast(if (checked) "✅ Đã bật Tự động cài bản cập nhật mới" else "Đã tắt Tự động cài bản cập nhật")
        }

        val kaBtnRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, dp(4), 0, 0)
        }
        val btnOemBattery = btnStyle("#0369A1").apply {
            text = "🔋 Pin / Không ngủ sâu"
            textSize = 12f
            setOnClickListener {
                AgentKeepAlive.openOemAutoStartSettings(this@MainActivity)
                toast("Chọn Pin → Không hạn chế (Unrestricted) để Samsung không tắt app!")
            }
        }
        val btnRestartSvc = btnStyle("#475569").apply {
            text = "🔄 Khởi động lại dịch vụ"
            textSize = 12f
            setOnClickListener {
                AgentKeepAlive.recordRestart(this@MainActivity, "manual_ui")
                AgentKeepAlive.scheduleImmediateRestart(this@MainActivity, 900L, "manual_ui")
                AgentForegroundService.stopExplicitly(this@MainActivity)
                toast("⏳ Đang khởi động lại TunLink Agent...")
                uiHandler.postDelayed({
                    AgentForegroundService.startSafe(this@MainActivity)
                    refreshDashboard()
                }, 1300L)
            }
        }
        kaBtnRow.addView(btnOemBattery, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginEnd = dp(8) })
        kaBtnRow.addView(btnRestartSvc, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        keepAliveCard.addView(kaBtnRow)
        root.addView(keepAliveCard, lpMarginBottom(14))

        // Full-Control Permissions Checklist Card
        val permCard = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = cardBg()
            setPadding(dp(16), dp(14), dp(16), dp(14))
        }
        permCard.addView(sectionTitle("🛡️ Cấp Full Quyền Điều Khiển & Xem Màn Hình"))
        val permHint = TextView(this).apply {
            text = "Bật các mục bên dưới để AI & PC TunLink có toàn quyền xem màn hình, chạm/vuốt, đọc thông báo và chạy ngầm 24/7:"
            textSize = 12f
            setTextColor(Color.parseColor("#94A3B8"))
            setPadding(0, dp(4), 0, dp(8))
        }
        permCard.addView(permHint)
        permsContainer = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        permCard.addView(permsContainer)
        root.addView(permCard, lpMarginBottom(14))

        // Live Rust Activity Logs Card
        val logCard = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = cardBg("#0A0F1D", "#1E293B")
            setPadding(dp(14), dp(12), dp(14), dp(12))
        }
        logCard.addView(sectionTitle("📜 Nhật ký Rust Agent trực tiếp"))
        tvLogConsole = TextView(this).apply {
            text = "Chờ kết nối..."
            textSize = 11f
            typeface = Typeface.MONOSPACE
            setTextColor(Color.parseColor("#CBD5E1"))
            setPadding(0, dp(8), 0, 0)
        }
        logCard.addView(tvLogConsole)
        root.addView(logCard)

        scroll.addView(root)
        return scroll
    }

    private fun sectionTitle(text: String): TextView = TextView(this).apply {
        this.text = text
        textSize = 15f
        typeface = Typeface.DEFAULT_BOLD
        setTextColor(Color.parseColor("#F1F5F9"))
    }

    private fun lpMarginBottom(dpBottom: Int): LinearLayout.LayoutParams {
        return LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        ).apply { bottomMargin = dp(dpBottom) }
    }

    private fun startQrScan() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.CAMERA), 102)
            toast("Hãy cấp quyền Camera rồi bấm Quét mã QR lại nhé!")
            return
        }
        val opts = ScanOptions().apply {
            setDesiredBarcodeFormats(ScanOptions.QR_CODE)
            setPrompt("Đưa camera vào mã QR trên Dashboard TunLink")
            setBeepEnabled(true)
            setOrientationLocked(false)
        }
        qrLauncher.launch(opts)
    }

    private fun styledDialogInput(hintText: String, inputTypeFlags: Int, minLineCount: Int = 1): EditText {
        return EditText(this).apply {
            hint = hintText
            inputType = inputTypeFlags
            if (minLineCount > 1) {
                minLines = minLineCount
            }
            setTextColor(Color.parseColor("#F8FAFC"))
            setHintTextColor(Color.parseColor("#94A3B8"))
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#0F172A"))
                cornerRadius = dp(10).toFloat()
                setStroke(dp(1), Color.parseColor("#38BDF8"))
            }
            setPadding(dp(14), dp(12), dp(14), dp(12))
            textSize = 14.5f
        }
    }

    private fun showHubPinJoinDialog() {
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(18), dp(12), dp(18), dp(6))
        }
        val hubUrlInput = styledDialogInput(
            "https://hub.example.com hoặc 192.168.x.x:48788",
            InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
        )
        val pinInput = styledDialogInput(
            "Mã PIN hoặc mật khẩu Hub",
            InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
        )
        layout.addView(hubUrlInput, lpMarginBottom(10))
        layout.addView(pinInput)
        AlertDialog.Builder(this)
            .setTitle("🔑 Ghép đôi trực tiếp (URL + PIN)")
            .setMessage("Không cần quét QR từ màn hình PC — nhập địa chỉ Hub và mã PIN/mật khẩu Hub:")
            .setView(layout)
            .setPositiveButton("Kết nối ngay") { _, _ ->
                val url = hubUrlInput.text.toString().trim()
                val pin = pinInput.text.toString().trim()
                if (url.isNotEmpty() && pin.isNotEmpty()) {
                    joinWithHubPin(url, pin)
                } else {
                    toast("⚠️ Vui lòng nhập đầy đủ địa chỉ Hub và mã PIN/mật khẩu.")
                }
            }
            .setNegativeButton("Hủy", null)
            .show()
    }

    private fun joinWithHubPin(hubUrl: String, pin: String) {
        toast("⏳ Đang ghép đôi với $hubUrl...")
        bgExecutor.execute {
            RustBridge.ensureStarted(this)
            val raw = RustBridge.nativeJoinByPin(hubUrl, pin)
            val res = try { JSONObject(raw) } catch (_: Throwable) { JSONObject().put("ok", false).put("error", raw) }
            uiHandler.post {
                if (res.optBoolean("ok", false)) {
                    addingSwarmMode = false
                    toast(res.optString("message", "✅ Kết nối thành công!"))
                    val hid = res.optString("hubNodeId", "")
                    if (hid.isNotBlank()) RustBridge.nativeSetActiveHub(hid)
                    loadAiWebView(forceReload = true)
                    selectTab(0)
                } else {
                    toast("❌ " + res.optString("error", "Kết nối thất bại"))
                }
                refreshDashboard()
            }
        }
    }

    private fun showSwarmPickerDialog() {
        val statusRaw = try { RustBridge.nativeGetStatusJson() } catch (_: Throwable) { "{}" }
        val st = try { JSONObject(statusRaw) } catch (_: Throwable) { JSONObject() }
        val hubs = st.optJSONArray("hubs") ?: return
        if (hubs.length() == 0) {
            openAddSwarmOverlay()
            return
        }
        val activeId = getProxyInfo().optString("activeHubId", "")
        val ids = ArrayList<String>()
        val labels = ArrayList<String>()
        var checkedIdx = 0
        for (i in 0 until hubs.length()) {
            val h = hubs.optJSONObject(i) ?: continue
            val hid = h.optString("hubNodeId")
            val hname = h.optString("hubNodeName", hid)
            val conn = h.optBoolean("connected", false)
            val badge = if (conn) "🟢" else "🟡"
            ids.add(hid)
            labels.add("$badge $hname")
            if (hid == activeId) checkedIdx = i
        }
        labels.add("➕ Thêm Swarm mới...")
        var selectedIdx = checkedIdx
        AlertDialog.Builder(this)
            .setTitle("🔀 Chọn Swarm")
            .setSingleChoiceItems(labels.toTypedArray(), checkedIdx) { _, which ->
                selectedIdx = which
            }
            .setPositiveButton("Xác nhận") { _, _ ->
                if (selectedIdx >= ids.size) {
                    openAddSwarmOverlay()
                } else {
                    val chosenId = ids[selectedIdx]
                    val chosenLabel = labels[selectedIdx].replaceFirst(Regex("^[🟢🟡]\\s*"), "")
                    RustBridge.nativeSetActiveHub(chosenId)
                    loadAiWebView(forceReload = true)
                    selectTab(0)
                    refreshDashboard()
                    toast("✅ Đã chuyển sang Swarm $chosenLabel")
                }
            }
            .setNegativeButton("Hủy", null)
            .show()
    }

    private fun confirmLogoutActiveSwarm() {
        val statusRaw = try { RustBridge.nativeGetStatusJson() } catch (_: Throwable) { "{}" }
        val st = try { JSONObject(statusRaw) } catch (_: Throwable) { JSONObject() }
        val hubs = st.optJSONArray("hubs")
        if (hubs == null || hubs.length() == 0) {
            toast("Chưa có Swarm nào đang kết nối.")
            return
        }
        val activeId = getProxyInfo().optString("activeHubId", "")
        var targetId = ""
        var targetName = ""
        for (i in 0 until hubs.length()) {
            val h = hubs.optJSONObject(i) ?: continue
            val hid = h.optString("hubNodeId")
            if (targetId.isEmpty() || hid == activeId) {
                targetId = hid
                targetName = h.optString("hubNodeName", hid)
                if (hid == activeId) break
            }
        }
        if (targetId.isEmpty()) return
        AlertDialog.Builder(this)
            .setTitle("🚪 Đăng xuất khỏi Swarm")
            .setMessage("Bạn có chắc muốn đăng xuất khỏi Swarm \"$targetName\"?")
            .setPositiveButton("Đăng xuất") { _, _ ->
                RustBridge.nativeUnpairHub(targetId)
                webViewLoaded = false
                addingSwarmMode = false
                refreshDashboard()
                syncAiOverlayState()
                toast("🚪 Đã đăng xuất khỏi Swarm $targetName")
            }
            .setNegativeButton("Hủy", null)
            .show()
    }

    private fun showPasteLinkDialog() {
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(18), dp(12), dp(18), dp(6))
        }
        val input = styledDialogInput(
            "tunlink://join?v=1&hub=...",
            InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE,
            minLineCount = 3
        )
        layout.addView(input)
        AlertDialog.Builder(this)
            .setTitle("Dán Link kết nối TunLink")
            .setView(layout)
            .setPositiveButton("Kết nối ngay") { _, _ ->
                val uri = input.text.toString().trim()
                if (uri.isNotEmpty()) joinWithUri(uri)
            }
            .setNegativeButton("Hủy", null)
            .show()
    }

    private fun joinWithUri(rawInput: String) {
        val trimmed = rawInput.trim()
        val uriMatch = Regex("tunlink://join\\?[^\\s\"'<>]+", RegexOption.IGNORE_CASE).find(trimmed)
        val uri = uriMatch?.value ?: trimmed
        android.util.Log.i("TunLinkUI", "joinWithUri called: ${uri.take(80)}...")
        toast("⏳ Đang ghép đôi với TunLink Hub...")
        bgExecutor.execute {
            RustBridge.ensureStarted(this)
            val raw = RustBridge.nativeJoinInvite(uri)
            android.util.Log.i("TunLinkUI", "joinWithUri result: $raw")
            val res = try { JSONObject(raw) } catch (_: Throwable) { JSONObject().put("ok", false).put("error", raw) }
            uiHandler.post {
                if (res.optBoolean("ok", false)) {
                    addingSwarmMode = false
                    toast(res.optString("message", "✅ Kết nối thành công!"))
                    val hid = res.optString("hubNodeId", "")
                    if (hid.isNotBlank()) RustBridge.nativeSetActiveHub(hid)
                    loadAiWebView(forceReload = true)
                    selectTab(0)
                } else {
                    val err = res.optString("error", "Kết nối thất bại")
                    toast("❌ $err")
                }
                refreshDashboard()
            }
        }
    }

    private fun refreshDashboard() {
        val statusRaw = try { RustBridge.nativeGetStatusJson() } catch (_: Throwable) { "{}" }
        val st = try { JSONObject(statusRaw) } catch (_: Throwable) { JSONObject() }
        val nodeId = st.optString("nodeId", "...")
        val nodeName = st.optString("nodeName", Build.MODEL)
        val lanIp = RustBridge.getPrimaryLanIp()
        val hubs = st.optJSONArray("hubs")
        var connectedCount = 0
        if (hubs != null) {
            for (i in 0 until hubs.length()) {
                if (hubs.optJSONObject(i)?.optBoolean("connected", false) == true) connectedCount++
            }
        }

        tvStatusHeader.text = if (connectedCount > 0) {
            "🟢 ĐANG ONLINE — Đã nối $connectedCount Hub TunLink"
        } else if ((hubs?.length() ?: 0) > 0) {
            "🟡 Đang thử kết nối lại Hub..."
        } else {
            "⚪ Chưa ghép Hub — Quét mã QR hoặc dán Link bên dưới"
        }
        tvStatusHeader.setTextColor(
            Color.parseColor(if (connectedCount > 0) "#22C55E" else if ((hubs?.length() ?: 0) > 0) "#FACC15" else "#94A3B8")
        )
        tvNodeMeta.text = "Tên: $nodeName • ID: $nodeId\nLAN IP: http://$lanIp:48788 • Android ${Build.VERSION.RELEASE} (${Build.SUPPORTED_ABIS.firstOrNull() ?: ""})"

        // Switch Join vs Swarm Management section dynamically based on paired hub count
        val hubCount = hubs?.length() ?: 0
        if (hubCount == 0) {
            joinInitialContainer.visibility = View.VISIBLE
            swarmManageContainer.visibility = View.GONE
        } else {
            joinInitialContainer.visibility = View.GONE
            swarmManageContainer.visibility = View.VISIBLE
            val activeId = getProxyInfo().optString("activeHubId", "")
            var activeName = ""
            var activeConn = false
            for (i in 0 until hubCount) {
                val h = hubs?.optJSONObject(i) ?: continue
                val hid = h.optString("hubNodeId")
                if (activeName.isEmpty() || hid == activeId) {
                    activeName = h.optString("hubNodeName", hid)
                    activeConn = h.optBoolean("connected", false)
                    if (hid == activeId) break
                }
            }
            tvActiveSwarmBanner.text = if (activeConn) {
                "🟢 Swarm đang chọn: $activeName"
            } else {
                "🟡 Swarm đang chọn: $activeName (đang kết nối lại...)"
            }
            tvActiveSwarmBanner.setTextColor(Color.parseColor(if (activeConn) "#86EFAC" else "#FDE68A"))
            if (hubCount == 1) {
                btnSwarmPrimary.text = "➕ Thêm Swarm mới"
                btnSwarmPrimary.setOnClickListener { openAddSwarmOverlay() }
            } else {
                btnSwarmPrimary.text = "🔀 Chọn Swarm / Thêm mới ($hubCount Swarm)"
                btnSwarmPrimary.setOnClickListener { showSwarmPickerDialog() }
            }
        }

        // Render paired Hubs (with ✨ Mở AI + 1-tap Wake-on-LAN)
        hubsContainer.removeAllViews()
        if (hubs != null && hubs.length() > 0) {
            for (i in 0 until hubs.length()) {
                val h = hubs.optJSONObject(i) ?: continue
                val hid = h.optString("hubNodeId")
                val hname = h.optString("hubNodeName", hid)
                val conn = h.optBoolean("connected", false)
                val activeUrl = h.optString("activeUrl", "")
                val err = h.optString("lastError", "")
                val mac = h.optString("macAddress", "")
                val pubUrl = h.optString("pubUrl", "")
                val lanUrl = h.optString("lanUrl", "")
                val controlAllowed = h.optBoolean("controlAllowed", false)

                val card = LinearLayout(this).apply {
                    orientation = LinearLayout.VERTICAL
                    background = cardBg(
                        "#0F172A",
                        if (conn && controlAllowed) "#22C55E" else if (conn) "#F59E0B" else "#334155"
                    )
                    setPadding(dp(12), dp(10), dp(12), dp(10))
                }
                val tv = TextView(this).apply {
                    val badge = if (conn) "🟢" else "🟡"
                    val detail = if (conn) activeUrl else err.ifBlank { lanUrl }
                    val macLine = if (mac.isNotBlank()) "\nMAC đã lưu: $mac" else ""
                    val aclLine = if (controlAllowed) {
                        "\n✅ PC đã cấp quyền điều khiển"
                    } else {
                        "\n🔒 Chưa được PC cấp quyền điều khiển (bấm \"✅ Cấp quyền\" trên PC hoặc nhập Mã PIN)"
                    }
                    text = "$badge $hname\n$detail$macLine$aclLine"
                    textSize = 12f
                    setTextColor(Color.parseColor("#E2E8F0"))
                }
                val btnGroup = LinearLayout(this).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER_VERTICAL
                    setPadding(0, dp(8), 0, 0)
                }
                fun addActionBtn(btn: Button) {
                    btnGroup.addView(
                        btn,
                        LinearLayout.LayoutParams(
                            ViewGroup.LayoutParams.WRAP_CONTENT,
                            ViewGroup.LayoutParams.WRAP_CONTENT
                        ).apply { marginEnd = dp(6) }
                    )
                }
                addActionBtn(btnStyle("#0284C7").apply {
                    text = "✨ Mở AI"
                    textSize = 11.5f
                    setPadding(dp(9), dp(6), dp(9), dp(6))
                    setOnClickListener {
                        RustBridge.nativeSetActiveHub(hid)
                        loadAiWebView(forceReload = true)
                        selectTab(0)
                    }
                })
                if (controlAllowed) {
                    addActionBtn(btnStyle("#1D4ED8").apply {
                        text = "🔒 Khóa"
                        textSize = 11.5f
                        setPadding(dp(9), dp(6), dp(9), dp(6))
                        setOnClickListener { controlHubPc(hid, hname, "lock") }
                    })
                    if (mac.isNotBlank()) {
                        addActionBtn(btnStyle("#D97706").apply {
                            text = "⚡ Bật"
                            textSize = 11.5f
                            setPadding(dp(9), dp(6), dp(9), dp(6))
                            setOnClickListener { wakeTargetById(hid, hname) }
                        })
                    }
                    val webUrl = pubUrl.ifBlank { lanUrl }
                    if (webUrl.startsWith("http://") || webUrl.startsWith("https://")) {
                        addActionBtn(btnStyle("#0F766E").apply {
                            text = "🌐"
                            textSize = 11.5f
                            setPadding(dp(9), dp(6), dp(9), dp(6))
                            setOnClickListener {
                                try {
                                    startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(webUrl)))
                                } catch (_: Throwable) {
                                    toast("⚠️ Không mở được trình duyệt.")
                                }
                            }
                        })
                    }
                } else {
                    addActionBtn(btnStyle("#2563EB").apply {
                        text = "🔑 PIN"
                        textSize = 11.5f
                        setPadding(dp(9), dp(6), dp(9), dp(6))
                        setOnClickListener { showPinUnlockDialog(hid, hname) }
                    })
                }
                btnGroup.addView(btnStyle("#991B1B").apply {
                    text = "Gỡ"
                    textSize = 11.5f
                    setPadding(dp(9), dp(6), dp(9), dp(6))
                    setOnClickListener {
                        RustBridge.nativeUnpairHub(hid)
                        refreshDashboard()
                        syncAiOverlayState()
                    }
                })
                card.addView(tv)
                card.addView(btnGroup)
                hubsContainer.addView(card, lpMarginBottom(8))
            }
        }

        // Also show other LAN PCs whose MACs were auto-synced from Hub for 1-tap Wake-on-LAN
        val knownPeers = st.optJSONArray("knownPeers")
        if (knownPeers != null && knownPeers.length() > 0) {
            for (i in 0 until knownPeers.length()) {
                val p = knownPeers.optJSONObject(i) ?: continue
                val pid = p.optString("nodeId")
                val pname = p.optString("nodeName", pid)
                val pmac = p.optString("macAddress", "")
                val peerAllowed = p.optBoolean("controlAllowed", false)
                if (pmac.isBlank()) continue

                val row = LinearLayout(this).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = Gravity.CENTER_VERTICAL
                    background = cardBg("#0F172A", "#475569")
                    setPadding(dp(12), dp(9), dp(12), dp(9))
                }
                val tv = TextView(this).apply {
                    val lockTxt = if (peerAllowed) "" else "\n🔒 Cần PC này cấp quyền"
                    text = "🖥️ $pname\nMAC đã lưu: $pmac$lockTxt"
                    textSize = 12f
                    setTextColor(Color.parseColor("#CBD5E1"))
                }
                row.addView(tv, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginEnd = dp(8) })
                if (peerAllowed) {
                    val btnWake = btnStyle("#D97706").apply {
                        text = "⚡ Bật máy"
                        textSize = 12f
                        setPadding(dp(10), dp(6), dp(10), dp(6))
                        setOnClickListener { wakeTargetById(pid, pname) }
                    }
                    row.addView(btnWake)
                } else {
                    val tvLocked = TextView(this).apply {
                        text = "🔒 Đang khóa"
                        textSize = 11.5f
                        setTextColor(Color.parseColor("#FBBF24"))
                    }
                    row.addView(tvLocked)
                }
                hubsContainer.addView(row, lpMarginBottom(8))
            }
        }

        // Render Keep-Alive Settings, Permissions Checklist & Update Card
        refreshKeepAliveCard()
        renderPermissions()
        renderUpdateCard(AppUpdater.currentStatus)

        // Render Logs
        val logsArr = st.optJSONArray("logs")
        if (logsArr != null && logsArr.length() > 0) {
            val sb = StringBuilder()
            val start = (logsArr.length() - 12).coerceAtLeast(0)
            for (i in start until logsArr.length()) {
                sb.append(logsArr.optString(i)).append('\n')
            }
            tvLogConsole.text = sb.toString().trim()
        }
    }

    private fun renderPermissions() {
        permsContainer.removeAllViews()

        val accOn = TunLinkAccessibilityService.isRunning()
        val scrOn = ScreenCaptureManager.isMediaProjectionActive
        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        val battOn = pm.isIgnoringBatteryOptimizations(packageName)
        val overlayOn = Settings.canDrawOverlays(this)
        val notifOn = NotificationBridgeService.isConnected
        val filesOn = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            Environment.isExternalStorageManager()
        } else {
            ContextCompat.checkSelfPermission(this, Manifest.permission.WRITE_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED
        }
        val micOn = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

        addPermRow("🎤 Micro (Ra lệnh AI bằng giọng nói)", micOn) {
            ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.RECORD_AUDIO), 104)
        }
        addPermRow("♿ Quyền Trợ năng (Điều khiển & Đọc UI)", accOn) {
            startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
            toast("Bật 'TunLink AI Remote Control' trong Dịch vụ đã cài đặt!")
        }
        addPermRow("📺 Quyền Xem & Quay màn hình Realtime", scrOn) {
            val mgr = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
            projectionLauncher.launch(mgr.createScreenCaptureIntent())
        }
        addPermRow("🔋 Chạy nền 24/7 (Bỏ tối ưu pin)", battOn) {
            try {
                val i = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName"))
                startActivity(i)
            } catch (_: Throwable) {
                startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
            }
        }
        addPermRow("🪟 Vẽ đè ứng dụng (Mở app từ nền)", overlayOn) {
            startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName")))
        }
        addPermRow("🔔 Đọc thông báo & OTP (Notification)", notifOn) {
            startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
        }
        addPermRow("📁 Toàn quyền quản lý tệp (Storage)", filesOn) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                try {
                    startActivity(Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, Uri.parse("package:$packageName")))
                } catch (_: Throwable) {
                    startActivity(Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION))
                }
            } else {
                ActivityCompat.requestPermissions(
                    this,
                    arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE, Manifest.permission.WRITE_EXTERNAL_STORAGE),
                    103
                )
            }
        }
        val installOn = AppUpdater.canInstallPackages(this)
        addPermRow("📦 Tự cài đặt bản cập nhật App (GitHub)", installOn) {
            AppUpdater.openInstallPermissionSettings(this)
            toast("Bật 'Cho phép từ nguồn này' để TunLink tự cập nhật bản mới!")
        }
    }

    private fun renderUpdateCard(st: UpdateStatus) {
        val (curCode, curName) = AppUpdater.getInstalledVersion(this)
        tvUpdateStatus.text = when (st.state) {
            "checking" -> "⏳ ${st.message}"
            "downloading" -> "⬇️ ${st.message}"
            "ready" -> st.message
            "error" -> "⚠️ ${st.message}"
            "up-to-date" -> "✅ ${st.message}"
            else -> "Phiên bản hiện tại: v$curName (build #$curCode) • Tự kiểm tra GitHub & Hub mỗi 30 phút"
        }
        tvUpdateStatus.setTextColor(
            Color.parseColor(
                when (st.state) {
                    "ready" -> "#86EFAC"
                    "error" -> "#FCA5A5"
                    "checking", "downloading" -> "#7DD3FC"
                    else -> "#CBD5E1"
                }
            )
        )
        btnInstallUpdate.visibility = if (st.state == "ready" && st.downloadedApkPath.isNotBlank()) {
            View.VISIBLE
        } else {
            View.GONE
        }
    }

    private fun triggerInstallApk() {
        val res = AppUpdater.installDownloadedApk(this)
        res.onSuccess { msg -> toast("✅ $msg") }
            .onFailure { err -> toast("⚠️ ${err.message}") }
    }

    private fun addPermRow(label: String, granted: Boolean, onGrantClick: () -> Unit) {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            background = cardBg("#0F172A", if (granted) "#166534" else "#334155")
            setPadding(dp(12), dp(9), dp(12), dp(9))
        }
        val tv = TextView(this).apply {
            text = (if (granted) "✅ " else "⚠️ ") + label
            textSize = 13f
            setTextColor(Color.parseColor(if (granted) "#86EFAC" else "#FDE68A"))
        }
        val btn = btnStyle(if (granted) "#166534" else "#2563EB").apply {
            text = if (granted) "Đã bật" else "Cấp quyền"
            textSize = 12f
            setPadding(dp(10), dp(6), dp(10), dp(6))
            setOnClickListener { onGrantClick() }
        }
        row.addView(tv, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { marginEnd = dp(8) })
        row.addView(btn)
        permsContainer.addView(row, lpMarginBottom(8))
    }

    private fun showPinUnlockDialog(hubId: String, hubName: String) {
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(18), dp(12), dp(18), dp(6))
        }
        val input = styledDialogInput(
            "Nhập Mã PIN điều khiển của $hubName",
            InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_NORMAL
        )
        layout.addView(input)
        AlertDialog.Builder(this)
            .setTitle("🔑 Nhập Mã PIN điều khiển")
            .setMessage("Nhập Mã PIN đang hiển thị trên máy \"$hubName\" để mở khóa quyền điều khiển từ điện thoại này:")
            .setView(layout)
            .setPositiveButton("Mở khóa") { _, _ ->
                val pin = input.text.toString().trim()
                if (pin.isEmpty()) return@setPositiveButton
                toast("⏳ Đang xác thực Mã PIN với $hubName...")
                bgExecutor.execute {
                    val raw = RustBridge.nativeUnlockHubControl(hubId, pin)
                    val res = try { JSONObject(raw) } catch (_: Throwable) { JSONObject().put("ok", false).put("error", raw) }
                    uiHandler.post {
                        if (res.optBoolean("ok", false)) {
                            toast(res.optString("message", "✅ Đã mở khóa quyền điều khiển $hubName!"))
                        } else {
                            toast("❌ " + res.optString("error", "Mã PIN không đúng"))
                        }
                        refreshDashboard()
                    }
                }
            }
            .setNegativeButton("Hủy", null)
            .show()
    }

    private fun controlHubPc(hubId: String, hubName: String, action: String) {
        toast("⏳ Đang gửi lệnh $action tới $hubName...")
        bgExecutor.execute {
            val raw = RustBridge.nativeControlHubPc(hubId, action)
            val res = try { JSONObject(raw) } catch (_: Throwable) { JSONObject().put("ok", false).put("error", raw) }
            uiHandler.post {
                if (res.optBoolean("ok", false)) {
                    toast("✅ Đã thực thi '$action' trên $hubName!")
                } else {
                    toast("🔒 " + res.optString("error", "Không thực thi được lệnh"))
                }
                refreshDashboard()
            }
        }
    }

    private fun refreshKeepAliveCard() {
        val info = AgentKeepAlive.toJson(this)
        updatingKeepAliveUi = true
        try {
            swAutoStart.isChecked = info.optBoolean("autoStartOnBoot", true)
            swAlwaysOn.isChecked = info.optBoolean("alwaysOnBackground", true)
            swCrashRestart.isChecked = info.optBoolean("autoRestartOnCrash", true)
            swWatchdog.isChecked = info.optBoolean("watchdogEnabled", true)
            swAutoInstall.isChecked = info.optBoolean("autoInstallUpdates", true)
        } finally {
            updatingKeepAliveUi = false
        }
        val svcOn = info.optBoolean("serviceRunning", false)
        val battFree = info.optBoolean("batteryUnrestricted", false)
        val restarts = info.optInt("restartCount", 0)
        val lastCrash = info.optString("lastCrashSummary", "")
        val battTxt = if (battFree) "Pin: Không giới hạn ✅" else "Pin: Nên bỏ tối ưu ⚠️"
        val crashTxt = if (lastCrash.isNotBlank()) "\nCrash gần nhất: $lastCrash" else ""
        tvKeepAliveStatus.text = "${if (svcOn) "🟢 Dịch vụ nền đang chạy" else "🟡 Dịch vụ nền đang dừng"} • $battTxt • Tự hồi sinh: $restarts lần$crashTxt"
    }

    private fun showWakeMacDialog() {
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(18), dp(12), dp(18), dp(6))
        }
        val macInput = styledDialogInput(
            "Địa chỉ MAC PC (vd: XX:XX:XX:XX:XX:XX)",
            InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS
        )
        val bcastInput = styledDialogInput(
            "Broadcast IP (tuỳ chọn, mặc định 255.255.255.255)",
            InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
        )
        layout.addView(macInput, lpMarginBottom(10))
        layout.addView(bcastInput)
        AlertDialog.Builder(this)
            .setTitle("⚡ Bật PC từ xa (Wake-on-LAN)")
            .setMessage("Sẽ gửi Magic Packet đồng thời qua Wi‑Fi LAN và qua PC Hub đang online (kể cả khi bạn đang dùng 4G):")
            .setView(layout)
            .setPositiveButton("Bật máy ngay") { _, _ ->
                val mac = macInput.text.toString().trim()
                val bcast = bcastInput.text.toString().trim()
                if (mac.isNotEmpty()) wakeByMacAddress(mac, bcast)
            }
            .setNegativeButton("Hủy", null)
            .show()
    }

    private fun wakeByMacAddress(mac: String, broadcastIp: String) {
        toast("⚡ Đang gửi lệnh bật máy MAC $mac...")
        bgExecutor.execute {
            val raw = RustBridge.nativeWakeMac(mac, broadcastIp)
            val res = try { JSONObject(raw) } catch (_: Throwable) { JSONObject().put("ok", false).put("error", raw) }
            uiHandler.post {
                if (res.optBoolean("ok", false)) {
                    val norm = res.optString("mac", mac)
                    val relayedArr = res.optJSONArray("relayedBy")
                    val viaList = ArrayList<String>()
                    if (relayedArr != null) {
                        for (i in 0 until relayedArr.length()) {
                            val name = relayedArr.optString(i)
                            if (name.isNotBlank()) viaList.add(name)
                        }
                    }
                    val viaSuffix = if (viaList.isNotEmpty()) " (qua ${viaList.joinToString(", ")})" else ""
                    toast("⚡ Đã gửi Wake-on-LAN tới $norm$viaSuffix!")
                } else {
                    toast("❌ " + res.optString("error", "Không gửi được WoL"))
                }
                refreshDashboard()
            }
        }
    }

    private fun wakeTargetById(targetNodeId: String, targetName: String) {
        toast("⚡ Đang gửi Wake-on-LAN tới $targetName...")
        bgExecutor.execute {
            val raw = RustBridge.nativeWakeTarget(targetNodeId)
            val res = try { JSONObject(raw) } catch (_: Throwable) { JSONObject().put("ok", false).put("error", raw) }
            uiHandler.post {
                if (res.optBoolean("ok", false)) {
                    val mac = res.optString("mac", "")
                    val relayedArr = res.optJSONArray("relayedBy")
                    val viaList = ArrayList<String>()
                    if (relayedArr != null) {
                        for (i in 0 until relayedArr.length()) {
                            val name = relayedArr.optString(i)
                            if (name.isNotBlank()) viaList.add(name)
                        }
                    }
                    val viaSuffix = if (viaList.isNotEmpty()) " qua ${viaList.joinToString(", ")}" else ""
                    toast("⚡ Đã gửi Magic Packet bật $targetName [$mac]$viaSuffix!")
                } else {
                    toast("❌ " + res.optString("error", "Không gửi được WoL"))
                }
                refreshDashboard()
            }
        }
    }

    private fun handleAiReportIntent(intent: Intent?) {
        if (intent == null) return
        val reportId = intent.getStringExtra(EXTRA_AI_REPORT_ID) ?: return
        val title = intent.getStringExtra(EXTRA_AI_REPORT_TITLE).orEmpty().ifBlank { "Báo cáo AI TunLink" }
        val body = intent.getStringExtra(EXTRA_AI_REPORT_BODY).orEmpty().ifBlank { "(Không có nội dung)" }
        intent.removeExtra(EXTRA_AI_REPORT_ID)
        uiHandler.post {
            val tv = TextView(this).apply {
                text = body
                textSize = 14f
                setPadding(48, 32, 48, 32)
                setTextIsSelectable(true)
            }
            val scroll = ScrollView(this).apply { addView(tv) }
            AlertDialog.Builder(this)
                .setTitle(title)
                .setView(scroll)
                .setNegativeButton("Đóng", null)
                .setPositiveButton("Mở Daily Tasks") { _, _ ->
                    selectTab(0)
                    uiHandler.postDelayed({
                        try {
                            webView.evaluateJavascript(
                                "window.switchWorkspaceTab && window.switchWorkspaceTab('tab-daily-tasks');",
                                null
                            )
                            if (reportId.isNotBlank()) {
                                webView.evaluateJavascript(
                                    "window.loadMobileReportPush && window.loadMobileReportPush();",
                                    null
                                )
                            }
                        } catch (_: Throwable) {}
                    }, 350)
                }
                .show()
        }
    }

    private fun toast(msg: String) {
        Toast.makeText(this, msg, Toast.LENGTH_SHORT).show()
    }
}
