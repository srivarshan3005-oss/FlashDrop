package org.flashdrop.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager

/**
 * Keeps the app process alive while a transfer is running, so a transfer is not frozen the moment the user switches
 * apps. It does no transfer work itself: the web app does, and tells MainActivity when it starts and stops. It shows
 * a notification with the progress and holds a partial CPU wake lock (with a timeout) only while a transfer is active.
 */
class TransferService : Service() {
    private var wake: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) { shutDown(); return START_NOT_STICKY }
        val pct = NativeLogic.clampPercent(intent?.getIntExtra(EXTRA_PERCENT, 0) ?: 0)
        ensureChannel()
        val n = notification(pct)
        if (Build.VERSION.SDK_INT >= 34) startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        else startForeground(NOTIFICATION_ID, n)
        if (wake == null) {
            val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
            wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "FlashDrop:transfer").apply { acquire(WAKE_TIMEOUT_MS) }
        }
        return START_NOT_STICKY // if the system kills the app the transfer is gone anyway; do not restart empty
    }

    /** Android 15 limits data-sync services to about six hours. Stop cleanly instead of being killed. */
    override fun onTimeout(startId: Int, fgsType: Int) = shutDown()

    override fun onDestroy() {
        releaseWake()
        super.onDestroy()
    }

    private fun shutDown() {
        releaseWake()
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun releaseWake() {
        wake?.let { if (it.isHeld) it.release() }
        wake = null
    }

    private fun ensureChannel() {
        val nm = getSystemService(NotificationManager::class.java)
        if (nm.getNotificationChannel(CHANNEL_ID) == null) {
            nm.createNotificationChannel(NotificationChannel(CHANNEL_ID, getString(R.string.transfer_channel), NotificationManager.IMPORTANCE_LOW))
        }
    }

    private fun notification(pct: Int): Notification {
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        return Notification.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_launcher)
            .setContentTitle(getString(R.string.transfer_title))
            .setContentText("$pct%")
            .setProgress(100, pct, false)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(open)
            .build()
    }

    companion object {
        private const val CHANNEL_ID = "transfers"
        private const val NOTIFICATION_ID = 1
        private const val WAKE_TIMEOUT_MS = 6L * 60 * 60 * 1000
        const val ACTION_STOP = "org.flashdrop.app.STOP"
        const val EXTRA_PERCENT = "percent"

        /** Starts (or updates) the foreground notification. Returns false if Android refused (app not allowed to start it now). */
        fun update(context: Context, percent: Int): Boolean = try {
            context.startForegroundService(Intent(context, TransferService::class.java).putExtra(EXTRA_PERCENT, percent))
            true
        } catch (e: RuntimeException) { false }

        fun stop(context: Context) {
            context.stopService(Intent(context, TransferService::class.java))
        }
    }
}
