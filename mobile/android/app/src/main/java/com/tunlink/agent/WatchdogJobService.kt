package com.tunlink.agent

import android.app.job.JobParameters
import android.app.job.JobService

class WatchdogJobService : JobService() {
    override fun onStartJob(params: JobParameters?): Boolean {
        try {
            if ((AgentKeepAlive.isAlwaysOn(this) || AgentKeepAlive.isWatchdogEnabled(this)) && !AgentForegroundService.isRunning) {
                AgentKeepAlive.recordRestart(this, "job_watchdog")
                AgentForegroundService.startSafe(this)
            } else if (AgentForegroundService.isRunning) {
                RustBridge.ensureStarted(this)
            }
        } catch (_: Throwable) {}
        jobFinished(params, false)
        return false
    }

    override fun onStopJob(params: JobParameters?): Boolean {
        return false
    }
}
