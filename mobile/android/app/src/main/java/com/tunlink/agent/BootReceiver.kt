package com.tunlink.agent

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val act = intent?.action ?: return
        if (act == Intent.ACTION_BOOT_COMPLETED ||
            act == "android.intent.action.QUICKBOOT_POWERON" ||
            act == "com.htc.intent.action.QUICKBOOT_POWERON" ||
            act == Intent.ACTION_MY_PACKAGE_REPLACED ||
            act == Intent.ACTION_USER_UNLOCKED
        ) {
            if (!AgentKeepAlive.isAutoStartOnBoot(context)) return
            if (act == Intent.ACTION_MY_PACKAGE_REPLACED) {
                AgentKeepAlive.recordRestart(context, "boot_package_replaced")
            }
            AgentForegroundService.startSafe(context)
            AgentKeepAlive.ensureWatchdogScheduled(context)
        }
    }
}
