package com.tunlink.agent

import android.app.Notification
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.ConcurrentLinkedDeque

class NotificationBridgeService : NotificationListenerService() {

    companion object {
        @Volatile
        var isConnected: Boolean = false
            private set

        private val recentNotifications = ConcurrentLinkedDeque<JSONObject>()

        fun getRecentJson(): JSONObject {
            val arr = JSONArray()
            for (item in recentNotifications) {
                arr.put(item)
            }
            return JSONObject().apply {
                put("ok", true)
                put("enabled", isConnected)
                put("count", arr.length())
                put("notifications", arr)
            }
        }
    }

    override fun onListenerConnected() {
        super.onListenerConnected()
        isConnected = true
    }

    override fun onListenerDisconnected() {
        isConnected = false
        super.onListenerDisconnected()
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        if (sbn == null) return
        if (sbn.packageName == packageName) return
        val extras = sbn.notification?.extras ?: return
        val title = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString() ?: ""
        val text = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()
            ?: extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString()
            ?: ""
        if (title.isBlank() && text.isBlank()) return

        val entry = JSONObject().apply {
            put("packageName", sbn.packageName)
            put("title", title.take(150))
            put("text", text.take(500))
            put("postTime", sbn.postTime)
        }
        recentNotifications.addFirst(entry)
        while (recentNotifications.size > 50) {
            recentNotifications.pollLast()
        }
    }
}
