package com.sky.messenger.android

import android.app.Activity
import android.graphics.Color
import android.os.Bundle
import android.view.Gravity
import android.view.ViewGroup
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import java.util.concurrent.Executors

/**
 * Native Android entry point.
 *
 * This activity deliberately does not create a WebView, Capacitor bridge,
 * browser session, or load bundled website assets. Authentication and MLS
 * are being ported as native modules before a usable messenger APK is cut.
 */
class MainActivity : Activity() {
    private val worker = Executors.newSingleThreadExecutor()
    private lateinit var connectionState: TextView
    private lateinit var connectionDetails: TextView
    private lateinit var checkButton: Button

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.statusBarColor = Color.rgb(244, 249, 255)
        window.navigationBarColor = Color.rgb(244, 249, 255)
        window.decorView.systemUiVisibility =
            android.view.View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR or
            android.view.View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR

        setContentView(createContent())
        refreshServerStatus()
    }

    override fun onDestroy() {
        worker.shutdownNow()
        super.onDestroy()
    }

    private fun createContent(): LinearLayout {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.TOP
            setPadding(dp(24), dp(44), dp(24), dp(24))
            setBackgroundColor(Color.rgb(244, 249, 255))
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
        }

        root.addView(TextView(this).apply {
            text = "SKY"
            textSize = 34f
            setTextColor(Color.rgb(35, 126, 224))
            typeface = android.graphics.Typeface.create("sans-serif", android.graphics.Typeface.BOLD)
        })

        root.addView(TextView(this).apply {
            text = "Нативный Android-клиент"
            textSize = 20f
            setTextColor(Color.rgb(26, 42, 60))
            setPadding(0, dp(12), 0, dp(4))
        })

        root.addView(TextView(this).apply {
            text = "Приложение запускается непосредственно на Android. WebView и Capacitor больше не используются в точке входа."
            textSize = 15f
            setTextColor(Color.rgb(91, 108, 126))
            setLineSpacing(dp(3).toFloat(), 1f)
        })

        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(18), dp(18), dp(18), dp(18))
            setBackgroundColor(Color.WHITE)
            elevation = dp(2).toFloat()
        }
        val cardParams = LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
        ).apply { topMargin = dp(28) }

        card.addView(TextView(this).apply {
            text = "Связь с сервером SKY"
            textSize = 17f
            setTextColor(Color.rgb(26, 42, 60))
        })

        connectionState = TextView(this).apply {
            text = "Проверяем соединение…"
            textSize = 15f
            setTextColor(Color.rgb(35, 126, 224))
            setPadding(0, dp(14), 0, dp(4))
        }
        card.addView(connectionState)

        connectionDetails = TextView(this).apply {
            text = "Проверка выполняется нативным сетевым клиентом Android."
            textSize = 13f
            setTextColor(Color.rgb(112, 126, 142))
        }
        card.addView(connectionDetails)

        checkButton = Button(this).apply {
            text = "Проверить соединение"
            isAllCaps = false
            setOnClickListener { refreshServerStatus() }
        }
        card.addView(checkButton, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
        ).apply { topMargin = dp(14) })

        root.addView(card, cardParams)

        root.addView(TextView(this).apply {
            text = "Важно: это техническая основа нативного клиента, а не готовый мессенджер. Вход, локальное защищённое хранилище и MLS переписки ещё переносятся на Kotlin. Старые данные приложения не удаляются этой сборкой."
            textSize = 13f
            setTextColor(Color.rgb(112, 126, 142))
            setLineSpacing(dp(3).toFloat(), 1f)
            setPadding(0, dp(22), 0, 0)
        })

        return root
    }

    private fun refreshServerStatus() {
        connectionState.text = "Проверяем соединение…"
        connectionState.setTextColor(Color.rgb(35, 126, 224))
        connectionDetails.text = "GET /health · нативный HTTPS"
        checkButton.isEnabled = false

        worker.execute {
            val result = SkyServerHealthClient().check()
            runOnUiThread {
                checkButton.isEnabled = true
                if (isFinishing || isDestroyed) return@runOnUiThread
                if (result.success) {
                    connectionState.text = "Сервер доступен"
                    connectionState.setTextColor(Color.rgb(28, 135, 85))
                    connectionDetails.text = "HTTP ${result.httpStatus} · ${result.durationMs} мс"
                } else {
                    connectionState.text = "Не удалось подключиться"
                    connectionState.setTextColor(Color.rgb(190, 65, 65))
                    connectionDetails.text = result.errorCode ?: "Сетевая ошибка"
                }
            }
        }
    }

    private fun dp(value: Int): Int =
        (value * resources.displayMetrics.density).toInt()
}
