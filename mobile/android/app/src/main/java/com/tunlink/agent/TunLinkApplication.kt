package com.tunlink.agent

import android.app.Application

class TunLinkApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        try {
            AgentKeepAlive.installCrashHandler(this)
            AgentKeepAlive.ensureWatchdogScheduled(this)
        } catch (_: Throwable) {}
    }
}
