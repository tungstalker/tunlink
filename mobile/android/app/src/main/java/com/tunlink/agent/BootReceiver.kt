package com.tunlink.agent

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val act = intent?.action ?: return
        if (act == Intent.ACTION_BOOT_COMPLETED || act == "android.intent.action.QUICKBOOT_POWERON") {
            AgentForegroundService.start(context)
        }
    }
}
