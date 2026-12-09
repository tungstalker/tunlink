package com.tunlink.agent

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class WatchdogReceiver : BroadcastReceiver() {

    companion object {
        const val ACTION_WATCHDOG_RESTART = "com.tunlink.agent.WATCHDOG_RESTART"
        const val ACTION_WATCHDOG_TICK = "com.tunlink.agent.WATCHDOG_TICK"
    }

    override fun onReceive(context: Context, intent: Intent?) {
        val act = intent?.action ?: return
        if (act == Intent.ACTION_MY_PACKAGE_REPLACED) {
            if (AgentKeepAlive.isAutoStartOnBoot(context) || AgentKeepAlive.isAlwaysOn(context)) {
                AgentKeepAlive.recordRestart(context, "package_replaced")
                AgentForegroundService.startSafe(context)
                AgentKeepAlive.ensureWatchdogScheduled(context)
            }
            return
        }

        if (act == ACTION_WATCHDOG_RESTART || act == ACTION_WATCHDOG_TICK) {
            if (AgentKeepAlive.isAlwaysOn(context) || AgentKeepAlive.isWatchdogEnabled(context)) {
                if (!AgentForegroundService.isRunning) {
                    val reason = intent.getStringExtra("reason") ?: act
                    AgentKeepAlive.recordRestart(context, reason)
                    AgentForegroundService.startSafe(context)
                } else {
                    RustBridge.ensureStarted(context)
                }
            }
            if (AgentKeepAlive.isWatchdogEnabled(context)) {
                AgentKeepAlive.ensureWatchdogScheduled(context)
            }
        }
    }
}
