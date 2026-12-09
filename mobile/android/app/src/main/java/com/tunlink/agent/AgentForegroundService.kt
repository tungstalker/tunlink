package com.tunlink.agent

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat

class AgentForegroundService : Service() {

    companion object {
        const val CHANNEL_ID = "tunlink_agent_channel"
        const val NOTIF_ID = 48788
        const val ACTION_START_PROJECTION = "com.tunlink.agent.START_PROJECTION"
        const val ACTION_STOP_SERVICE = "com.tunlink.agent.STOP_SERVICE"
        const val EXTRA_RESULT_CODE = "result_code"
        const val EXTRA_RESULT_DATA = "result_data"

        @Volatile
        var isRunning: Boolean = false
            private set

        @Volatile
        var explicitStop: Boolean = false
            private set

        fun start(context: Context) {
            explicitStop = false
            val intent = Intent(context, AgentForegroundService::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(intent)
            } else {
                context.startService(intent)
            }
        }

        fun startSafe(context: Context) {
            try {
                start(context)
            } catch (_: Throwable) {
                AgentKeepAlive.scheduleImmediateRestart(context, delayMs = 4000L, reason = "fgs_retry")
            }
        }

        fun stopExplicitly(context: Context) {
            explicitStop = true
            try {
                val intent = Intent(context, AgentForegroundService::class.java).apply {
                    action = ACTION_STOP_SERVICE
                }
                context.startService(intent)
            } catch (_: Throwable) {
                try {
                    context.stopService(Intent(context, AgentForegroundService::class.java))
                } catch (_: Throwable) {}
            }
        }
    }

    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private var netCallback: ConnectivityManager.NetworkCallback? = null
    private var userPresentReceiver: BroadcastReceiver? = null
    private val updateHandler = android.os.Handler(android.os.Looper.getMainLooper())
    private val updateCheckTick = object : Runnable {
        override fun run() {
            val autoInst = AgentKeepAlive.isAutoInstallUpdates(applicationContext)
            AppUpdater.checkAndDownloadAsync(
                applicationContext,
                autoDownload = true,
                notifyIfReady = true,
                autoInstall = autoInst
            )
            updateHandler.postDelayed(this, 30L * 60L * 1000L) // Every 30 minutes
        }
    }

    override fun onCreate() {
        super.onCreate()
        explicitStop = false
        createChannel()
        startAsForeground(withProjection = false)
        acquireLocks()
        registerNetworkMonitor()
        registerUserPresentMonitor()
        RustBridge.ensureStarted(this)
        AgentKeepAlive.ensureWatchdogScheduled(this)
        updateHandler.postDelayed(updateCheckTick, 15_000L)
        isRunning = true
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP_SERVICE) {
            explicitStop = true
            isRunning = false
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }
        explicitStop = false
        if (intent?.action == ACTION_START_PROJECTION) {
            val code = intent.getIntExtra(EXTRA_RESULT_CODE, 0)
            @Suppress("DEPRECATION")
            val data = intent.getParcelableExtra<Intent>(EXTRA_RESULT_DATA)
            if (data != null) {
                startAsForeground(withProjection = true)
                ScreenCaptureManager.startProjection(this, code, data)
            }
        } else {
            RustBridge.ensureStarted(this)
        }
        return if (AgentKeepAlive.isAlwaysOn(this)) START_STICKY else START_NOT_STICKY
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        if (!explicitStop && AgentKeepAlive.isAlwaysOn(this)) {
            AgentKeepAlive.scheduleImmediateRestart(applicationContext, delayMs = 1500L, reason = "task_removed")
        }
        super.onTaskRemoved(rootIntent)
    }

    private fun startAsForeground(withProjection: Boolean) {
        val notif = buildNotification(withProjection)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val svcType = if (withProjection) {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC or ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
            } else {
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
            }
            startForeground(NOTIF_ID, notif, svcType)
        } else {
            startForeground(NOTIF_ID, notif)
        }
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val ch = NotificationChannel(
                CHANNEL_ID,
                "TunLink AI Agent Service",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Giữ kết nối TunLink Rust Agent chạy ngầm 24/7"
            }
            val nm = getSystemService(NotificationManager::class.java)
            nm.createNotificationChannel(ch)
        }
    }

    private fun buildNotification(screenActive: Boolean): Notification {
        val openIntent = Intent(this, MainActivity::class.java)
        val pi = PendingIntent.getActivity(
            this,
            0,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val sub = if (screenActive) {
            "Đang kết nối TunLink • Sẵn sàng xem & điều khiển màn hình"
        } else {
            "Rust Agent đang chạy nền 24/7 • Cổng LAN 48788"
        }
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("TunLink Mobile Agent (Rust)")
            .setContentText(sub)
            .setSmallIcon(R.drawable.ic_launcher)
            .setContentIntent(pi)
            .setOngoing(true)
            .build()
    }

    private fun acquireLocks() {
        try {
            val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "TunLink:AgentCpu").apply {
                acquire()
            }
            val wm = applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
            @Suppress("DEPRECATION")
            wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "TunLink:AgentWifi").apply {
                acquire()
            }
        } catch (_: Throwable) {}
    }

    private fun registerNetworkMonitor() {
        try {
            val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
            val cb = object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    RustBridge.nativeNotifyNetworkChanged()
                }
            }
            cm.registerDefaultNetworkCallback(cb)
            netCallback = cb
        } catch (_: Throwable) {}
    }

    private fun registerUserPresentMonitor() {
        try {
            val r = object : BroadcastReceiver() {
                override fun onReceive(context: Context, intent: Intent?) {
                    if (intent?.action == Intent.ACTION_USER_PRESENT &&
                        AgentKeepAlive.isAutoInstallUpdates(context) &&
                        AppUpdater.hasPendingAutoInstall(context)
                    ) {
                        updateHandler.postDelayed({
                            AppUpdater.triggerAutoInstallAsync(applicationContext)
                        }, 1500L)
                    }
                }
            }
            val filter = IntentFilter(Intent.ACTION_USER_PRESENT)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                registerReceiver(r, filter, Context.RECEIVER_EXPORTED)
            } else {
                registerReceiver(r, filter)
            }
            userPresentReceiver = r
        } catch (_: Throwable) {}
    }

    override fun onDestroy() {
        isRunning = false
        updateHandler.removeCallbacks(updateCheckTick)
        ScreenCaptureManager.stopProjection()
        try {
            userPresentReceiver?.let { unregisterReceiver(it) }
            userPresentReceiver = null
        } catch (_: Throwable) {}
        try {
            val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
            netCallback?.let { cm.unregisterNetworkCallback(it) }
        } catch (_: Throwable) {}
        try { if (wakeLock?.isHeld == true) wakeLock?.release() } catch (_: Throwable) {}
        try { if (wifiLock?.isHeld == true) wifiLock?.release() } catch (_: Throwable) {}
        super.onDestroy()
        if (!explicitStop && AgentKeepAlive.isAlwaysOn(this)) {
            AgentKeepAlive.scheduleImmediateRestart(applicationContext, delayMs = 2000L, reason = "service_destroyed")
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
