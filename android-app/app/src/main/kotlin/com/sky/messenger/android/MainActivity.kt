package com.sky.messenger.android

import android.app.Activity
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import java.util.concurrent.Executors

/** Native-only SKY shell. No WebView, Capacitor, or browser assets. */
class MainActivity : Activity() {
    private enum class Tab { CHATS, CONTACTS, CALLS, SETTINGS }
    private data class Colors(val bg: Int, val card: Int, val text: Int, val muted: Int, val accent: Int, val soft: Int, val status: Int)

    private val worker = Executors.newSingleThreadExecutor()
    private val prefs by lazy { getSharedPreferences("sky_native_preferences_v1", MODE_PRIVATE) }
    private var tab = Tab.CHATS
    private var settingsPage: String? = null
    private var theme = "sky"
    private var serverStatus = "Проверяем соединение…"
    private var conversations: List<SkyNativeConversation> = emptyList()
    private var contacts: List<SkyNativeContact> = emptyList()
    private var loading = false
    private var account: SkyNativeAccount? = null
    private var authChecking = true
    private var authMessage: String? = null
    private var recoveryMode = false
    private var loginField: android.widget.EditText? = null
    private var secretField: android.widget.EditText? = null
    private lateinit var c: Colors

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        theme = prefs.getString("theme", "sky") ?: "sky"
        render()
        checkServer()
        checkAccount()
    }

    override fun onDestroy() {
        worker.shutdownNow()
        super.onDestroy()
    }

    @Deprecated("Use system back navigation on newer Android versions")
    override fun onBackPressed() {
        if (settingsPage != null) { settingsPage = null; render() }
        else if (tab != Tab.CHATS) { tab = Tab.CHATS; render() }
        else super.onBackPressed()
    }

    private fun palette(): Colors = when (theme) {
        "dark" -> Colors(Color.rgb(15,23,35), Color.rgb(26,38,55), Color.rgb(240,246,253), Color.rgb(158,175,194), Color.rgb(94,169,255), Color.rgb(37,68,103), Color.rgb(15,23,35))
        "light" -> Colors(Color.rgb(249,251,254), Color.WHITE, Color.rgb(29,44,62), Color.rgb(111,128,148), Color.rgb(43,125,219), Color.rgb(228,240,255), Color.rgb(249,251,254))
        else -> Colors(Color.rgb(241,247,255), Color.WHITE, Color.rgb(25,43,65), Color.rgb(105,125,149), Color.rgb(43,133,230), Color.rgb(220,237,255), Color.rgb(241,247,255))
    }

    private fun render() {
        c = palette()
        window.statusBarColor = c.status
        window.navigationBarColor = c.card
        window.decorView.systemUiVisibility = if (theme == "dark") 0 else View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR or View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR
        val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setBackgroundColor(c.bg) }
        root.addView(header())
        val scroll = ScrollView(this).apply { isFillViewport = true; setPadding(dp(18), dp(8), dp(18), dp(18)); clipToPadding = false }
        val body = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        if (account == null) authScreen(body)
        else if (settingsPage != null) settingsDetail(body, settingsPage!!)
        else when (tab) {
            Tab.CHATS -> chats(body)
            Tab.CONTACTS -> contactList(body)
            Tab.CALLS -> calls(body)
            Tab.SETTINGS -> settings(body)
        }
        scroll.addView(body)
        root.addView(scroll, LinearLayout.LayoutParams(MATCH, 0, 1f))
        if (account != null) root.addView(bottomBar())
        setContentView(root)
    }

    private fun header(): View {
        val row = LinearLayout(this).apply { gravity = Gravity.CENTER_VERTICAL; setPadding(dp(22), dp(15), dp(18), dp(12)) }
        val title = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        title.addView(txt("SKY", 11f, c.accent, true))
        val pageTitle = settingsPage ?: when (tab) {
            Tab.CHATS -> "Сообщения"
            Tab.CONTACTS -> "Контакты"
            Tab.CALLS -> "Звонки"
            Tab.SETTINGS -> "Настройки"
        }
        title.addView(txt(pageTitle, 25f, c.text, true))
        row.addView(title, LinearLayout.LayoutParams(0, WRAP, 1f))
        if (settingsPage != null) row.addView(headerAction("‹") { settingsPage = null; render() })
        else if (tab != Tab.SETTINGS) {
            row.addView(headerAction("⌕") { Toast.makeText(this, "Поиск подключим к каталогу SKY", Toast.LENGTH_SHORT).show() })
            row.addView(headerAction("+") { Toast.makeText(this, "Создание чата подключим к существующему API", Toast.LENGTH_SHORT).show() })
        }
        return row
    }

    private fun bottomBar(): View {
        val bar = LinearLayout(this).apply { gravity = Gravity.CENTER; setPadding(dp(7), dp(7), dp(7), dp(7)); setBackgroundColor(c.card); elevation = dp(12).toFloat() }
        val items = listOf(Triple(Tab.CHATS,"▤","Чаты"), Triple(Tab.CONTACTS,"♙","Контакты"), Triple(Tab.CALLS,"◉","Звонки"), Triple(Tab.SETTINGS,"⚙","Настройки"))
        items.forEach { item ->
            val selected = tab == item.first && settingsPage == null
            val cell = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL; gravity = Gravity.CENTER
                setPadding(dp(3), dp(6), dp(3), dp(5))
                background = rounded(if (selected) c.soft else Color.TRANSPARENT, 15)
                setOnClickListener {
                    tab = item.first; settingsPage = null; render()
                    if (tab == Tab.CONTACTS) loadContacts()
                    if (tab == Tab.CHATS) loadConversations()
                }
            }
            cell.addView(txt(item.second, 21f, if (selected) c.accent else c.muted, true))
            cell.addView(txt(item.third, 10f, if (selected) c.accent else c.muted, selected))
            bar.addView(cell, LinearLayout.LayoutParams(0, WRAP, 1f))
        }
        return bar
    }

    private fun chats(parent: LinearLayout) {
        parent.addView(hero("Ваше пространство общения", "Личные сообщения, группы и важные контакты — в одном месте.", "✦"))
        parent.addView(heading("Недавние чаты"))
        if (conversations.isEmpty()) parent.addView(emptyState("Пока нет переписок",
            if (SkySessionStore(this).read() == null) "После входа в аккаунт SKY здесь появятся ваши личные и групповые чаты." else "Когда появятся переписки, они будут отображаться здесь."))
        else conversations.forEach { item ->
            val name = item.groupName ?: item.otherDisplayName ?: item.otherPublicId ?: "Чат SKY"
            val subtitle = if (item.kind == "group") "Группа · " + item.memberCount + " участников" else "Личная переписка"
            parent.addView(row(initials(name), name, subtitle) {
                Toast.makeText(this, "Нативный экран переписки — следующий блок интеграции", Toast.LENGTH_SHORT).show()
            })
        }
        parent.addView(heading("Подключение"))
        parent.addView(info("Сервер SKY", serverStatus, "Защищённое HTTPS-соединение"))
        parent.addView(primary("Проверить соединение") { checkServer() })
    }

    private fun contactList(parent: LinearLayout) {
        parent.addView(heading("Ваши контакты"))
        if (contacts.isEmpty()) parent.addView(emptyState("Контакты пока не загружены",
            if (SkySessionStore(this).read() == null) "После входа в аккаунт здесь появятся контакты." else "Нажмите кнопку ниже, чтобы запросить список контактов."))
        else contacts.filter { it.status != "blocked" }.forEach { item ->
            val subtitle = "@" + item.publicId + if (item.verified) " · ✓" else ""
            parent.addView(row(initials(item.displayName), item.displayName, subtitle) {
                Toast.makeText(this, "Карточка контакта будет подключена к профилю", Toast.LENGTH_SHORT).show()
            })
        }
        parent.addView(primary(if (loading) "Загрузка…" else "Обновить контакты") { loadContacts() })
    }

    private fun calls(parent: LinearLayout) {
        parent.addView(hero("Звонки SKY", "Личные аудио- и видеозвонки, групповые разговоры и конференции.", "◉"))
        parent.addView(emptyState("История звонков", "Реальные вызовы требуют серверного сигнального протокола. Мы не будем показывать имитацию работающих звонков."))
        parent.addView(info("Камера и микрофон", "Разрешения Android будут запрашиваться только при подключении реальной функции звонков.", "Приватность"))
    }

    private fun settings(parent: LinearLayout) {
        parent.addView(profileCard())
        parent.addView(heading("Аккаунт и безопасность"))
        settingRow(parent, "Аккаунт", "Профиль, имя и уникальный ID", "♙")
        settingRow(parent, "Конфиденциальность и безопасность", "Защита аккаунта и блокировка", "◇")
        settingRow(parent, "Устройства", "Активные устройства и сеансы", "▣")
        parent.addView(heading("Настройки приложения"))
        settingRow(parent, "Оформление", themeLabel(), "☼")
        settingRow(parent, "Уведомления и звуки", "Сообщения, группы и звонки", "♬")
        settingRow(parent, "Данные и память", "Медиа и использование памяти", "▤")
        settingRow(parent, "Чаты", "Отображение и поведение", "▱")
        settingRow(parent, "Звонки и видео", "Камера, микрофон и качество", "◉")
        settingRow(parent, "Язык", "Русский", "文")
        parent.addView(heading("Поддержка"))
        settingRow(parent, "Помощь и поддержка", "Информация о приложении", "?")
        parent.addView(info("Версия", "SKY Messenger · " + BuildConfig.VERSION_NAME, "Нативный Android"))
    }

    private fun settingsDetail(parent: LinearLayout, page: String) {
        parent.addView(heading(page))
        when (page) {
            "Оформление" -> {
                parent.addView(info("Выберите тему SKY", "Изменение применяется сразу и сохраняется после перезапуска.", "Персонализация"))
                themeRow(parent, "Светлая", "light")
                themeRow(parent, "Тёмная", "dark")
                themeRow(parent, "Небесная SKY", "sky")
            }
            "Уведомления и звуки" -> {
                prefSwitch(parent, "Звук интерфейса", "Звуки приложения", "sound", true)
                prefSwitch(parent, "Предпросмотр уведомлений", "Показывать текст уведомления", "preview", true)
                prefSwitch(parent, "Вибрация", "Вибрация для входящих событий", "vibration", true)
                note(parent, "Системные разрешения Android и доставка push-уведомлений подключаются отдельно.")
            }
            "Данные и память" -> {
                prefSwitch(parent, "Автозагрузка фотографий", "Загружать фото автоматически", "auto_photos", false)
                prefSwitch(parent, "Автозагрузка видео", "Загружать видео автоматически", "auto_videos", false)
                note(parent, "Менеджер локальных медиа будет подключён отдельно. Данные аккаунта и криптографические ключи не затрагиваются.")
            }
            "Чаты" -> {
                prefSwitch(parent, "Предпросмотр ссылок", "Предпочтение отображения карточек ссылок", "link_preview", true)
                prefSwitch(parent, "Анимация интерфейса", "Плавные переходы", "animations", true)
                note(parent, "Расширенные настройки появятся вместе с нативным экраном переписки.")
            }
            "Конфиденциальность и безопасность" -> {
                note(parent, "Сессия и ключи защищаются Android Keystore. Не очищайте данные приложения и не удаляйте его: это может затронуть локальную идентичность.")
                info("PIN-код", "Экран блокировки будет подключён отдельным безопасным этапом.", "Защита")
                info("Биометрия", "Требуется интеграция Android BiometricPrompt.", "Защита")
                info("Активные сеансы", "Управление требует подтверждённого API.", "Аккаунт")
            }
            "Устройства" -> {
                note(parent, "Здесь будет список зарегистрированных устройств. В проекте уже есть основа регистрации устройства через Android Keystore.")
                info("Это устройство", "Android · локальный ключ хранится в Android Keystore.", "Текущее устройство")
                info("Другие устройства", "Список появится после подключения API управления устройствами.", "Устройства")
            }
            "Аккаунт" -> {
                note(parent, "Данные профиля будут загружаться из авторизованного аккаунта. Номер телефона не показывается другим пользователям без разрешения.")
                info("Имя и фотография", "Редактирование требует профильного API.", "Профиль")
                info("Уникальный ID", "Публичный идентификатор для поиска пользователей.", "Профиль")
                info("Номер телефона", "Приватные данные аккаунта.", "Приватность")
            }
            "Звонки и видео" -> {
                note(parent, "Камера и микрофон будут задействованы только во время реального вызова. Сигнальный сервер должен быть подтверждён до включения кнопок вызова.")
                prefSwitch(parent, "Подавление лишних звуков", "Локальное предпочтение", "noise_preference", true)
            }
            "Язык" -> info("Язык приложения", "Русский", "Текущий выбор")
            else -> {
                info("Информация о SKY", "SKY Messenger · " + BuildConfig.VERSION_NAME, "Приложение")
                note(parent, "Этот раздел будет расширен реальными действиями по мере подключения соответствующих API.")
            }
        }
    }


    private fun authScreen(parent: LinearLayout) {
        parent.addView(hero("Добро пожаловать в SKY", "Войдите в свой аккаунт. Сессия будет сохранена в защищённом хранилище Android.", "☁"))
        if (authChecking) {
            parent.addView(info("Проверяем аккаунт", "Проверяем сохранённую защищённую сессию.", "Безопасный вход"))
            return
        }
        parent.addView(heading(if (recoveryMode) "Восстановление доступа" else "Вход в аккаунт"))
        val login = android.widget.EditText(this).apply {
            hint = "Телефон или логин аккаунта"
            setSingleLine(true)
            setTextColor(c.text)
            setHintTextColor(c.muted)
            setPadding(dp(15), dp(13), dp(15), dp(13))
            background = rounded(c.card, 14)
            setTextColor(c.text)
            textSize = 15f
        }
        parent.addView(login, LinearLayout.LayoutParams(MATCH, WRAP).apply { bottomMargin = dp(10) })
        loginField = login
        if (recoveryMode) {
            val phrase = android.widget.EditText(this).apply {
                hint = "12 английских слов через пробел"
                minLines = 3
                gravity = Gravity.TOP
                setTextColor(c.text)
                setHintTextColor(c.muted)
                setPadding(dp(15), dp(13), dp(15), dp(13))
                background = rounded(c.card, 14)
                textSize = 15f
            }
            parent.addView(phrase, LinearLayout.LayoutParams(MATCH, WRAP).apply { bottomMargin = dp(10) })
            secretField = phrase
            parent.addView(primary("Восстановить аккаунт") { performRecovery() })
            parent.addView(linkText("Вернуться ко входу") { recoveryMode = false; authMessage = null; render() })
        } else {
            val password = android.widget.EditText(this).apply {
                hint = "Пароль"
                inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD
                setSingleLine(true)
                setTextColor(c.text)
                setHintTextColor(c.muted)
                setPadding(dp(15), dp(13), dp(15), dp(13))
                background = rounded(c.card, 14)
                textSize = 15f
            }
            parent.addView(password, LinearLayout.LayoutParams(MATCH, WRAP).apply { bottomMargin = dp(10) })
            secretField = password
            parent.addView(primary("Войти") { performLogin() })
            parent.addView(linkText("Забыли пароль? Восстановить по 12 словам") {
                recoveryMode = true
                authMessage = null
                render()
            })
            parent.addView(info("Новый аккаунт", "Регистрация будет подключена через нативный OPAQUE-поток после проверки полного серверного контракта.", "SKY"))
        }
        authMessage?.let { parent.addView(info("Не удалось выполнить действие", it, "Проверка")) }
    }

    private fun linkText(value: String, click: () -> Unit): View =
        txt(value, 13f, c.accent, true).apply {
            gravity = Gravity.CENTER
            setPadding(dp(10), dp(15), dp(10), dp(15))
            setOnClickListener { click() }
        }

    private fun checkAccount() {
        if (SkySessionStore(this).read() == null) {
            authChecking = false
            render()
            return
        }
        worker.execute {
            try {
                val current = SkyNativeAuthRepository(this).currentAccount()
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    account = current
                    authChecking = false
                    render()
                    if (account != null) loadConversations()
                }
            } catch (error: Exception) {
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    authChecking = false
                    authMessage = "Не удалось проверить сохранённую сессию. Повторите вход."
                    render()
                }
            }
        }
    }

    private fun performLogin() {
        val login = loginField?.text?.toString()?.trim().orEmpty()
        val password = secretField?.text?.toString()?.toCharArray() ?: charArrayOf()
        if (login.isBlank() || password.isEmpty()) {
            password.fill('\u0000')
            authMessage = "Введите логин и пароль."
            render()
            return
        }
        authChecking = true
        authMessage = null
        render()
        worker.execute {
            try {
                val result = SkyNativeAuthRepository(this).login(login, password)
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    account = result.account
                    authChecking = false
                    recoveryMode = false
                    authMessage = if (result.recoveryConfigured) null else "В аккаунте ещё не настроено восстановление. Не выходите, пока не сохраните резервную фразу."
                    render()
                    loadConversations()
                }
            } catch (error: Exception) {
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    authChecking = false
                    authMessage = error.message ?: "Проверьте данные и повторите попытку."
                    render()
                }
            }
        }
    }

    private fun performRecovery() {
        val login = loginField?.text?.toString()?.trim().orEmpty()
        val phrase = secretField?.text?.toString().orEmpty()
        if (login.isBlank() || phrase.isBlank()) {
            authMessage = "Введите логин и все 12 слов резервной фразы."
            render()
            return
        }
        authChecking = true
        authMessage = null
        render()
        worker.execute {
            try {
                val result = SkyNativeAuthRepository(this).recover(login, phrase)
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    account = result.account
                    authChecking = false
                    recoveryMode = false
                    authMessage = null
                    render()
                    loadConversations()
                }
            } catch (error: Exception) {
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    authChecking = false
                    authMessage = error.message ?: "Не удалось восстановить аккаунт."
                    render()
                }
            }
        }
    }

    private fun profileCard(): View {
        val card = hCard()
        card.addView(txt("S", 22f, Color.WHITE, true).apply { gravity = Gravity.CENTER; background = rounded(c.accent, 30) }, LinearLayout.LayoutParams(dp(52), dp(52)))
        val details = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(12), 0, 0, 0) }
        details.addView(txt(account?.name ?: "Аккаунт SKY", 15f, c.text, true))
        details.addView(txt("ID: " + (account?.id ?: "—"), 12f, c.muted, false))
        card.addView(details, LinearLayout.LayoutParams(0, WRAP, 1f))
        card.addView(txt("›", 22f, c.muted, false))
        card.setOnClickListener { openSettings("Аккаунт") }
        return card
    }

    private fun settingRow(parent: LinearLayout, title: String, subtitle: String, glyph: String) {
        parent.addView(row(glyph, title, subtitle) { openSettings(title) })
    }

    private fun themeRow(parent: LinearLayout, title: String, value: String) {
        parent.addView(row(if (value == "dark") "◐" else if (value == "light") "☼" else "☁",
            title, if (theme == value) "Выбрана сейчас" else "Нажмите, чтобы применить",
            if (theme == value) "✓" else "›") {
            theme = value
            prefs.edit().putString("theme", value).apply()
            render()
        })
    }

    private fun prefSwitch(parent: LinearLayout, title: String, subtitle: String, key: String, default: Boolean) {
        val card = hCard()
        val column = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        column.addView(txt(title, 14f, c.text, true))
        column.addView(txt(subtitle, 11f, c.muted, false))
        card.addView(column, LinearLayout.LayoutParams(0, WRAP, 1f))
        card.addView(android.widget.Switch(this).apply {
            isChecked = prefs.getBoolean(key, default)
            setOnCheckedChangeListener { _, checked -> prefs.edit().putBoolean(key, checked).apply() }
        })
        parent.addView(card)
    }

    private fun note(parent: LinearLayout, message: String) { parent.addView(info("Информация", message, "SKY")) }
    private fun openSettings(page: String) { tab = Tab.SETTINGS; settingsPage = page; render() }

    private fun hero(title: String, subtitle: String, symbol: String): View {
        val card = hCard(c.soft)
        val column = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        column.addView(txt(title, 18f, c.text, true))
        column.addView(txt(subtitle, 12f, c.muted, false).apply { setPadding(0, dp(6), 0, 0) })
        card.addView(column, LinearLayout.LayoutParams(0, WRAP, 1f))
        card.addView(txt(symbol, 27f, c.accent, true))
        return card
    }

    private fun emptyState(title: String, message: String): View {
        val card = vCard().apply { gravity = Gravity.CENTER }
        card.addView(txt("☁", 30f, c.accent, true).apply { gravity = Gravity.CENTER })
        card.addView(txt(title, 16f, c.text, true).apply { gravity = Gravity.CENTER; setPadding(0, dp(8), 0, dp(5)) })
        card.addView(txt(message, 12f, c.muted, false).apply { gravity = Gravity.CENTER; textAlignment = View.TEXT_ALIGNMENT_CENTER; setLineSpacing(dp(3).toFloat(), 1f) })
        return card
    }

    private fun info(title: String, message: String, eyebrow: String): View {
        val card = vCard()
        card.addView(txt(eyebrow.uppercase(), 10f, c.accent, true))
        card.addView(txt(title, 14f, c.text, true).apply { setPadding(0, dp(5), 0, dp(4)) })
        card.addView(txt(message, 12f, c.muted, false))
        return card
    }

    private fun heading(title: String): View = txt(title, 16f, c.text, true).apply { setPadding(dp(2), dp(18), dp(2), dp(9)) }

    private fun row(icon: String, title: String, subtitle: String, click: () -> Unit): View = row(icon, title, subtitle, "›", click)

    private fun row(icon: String, title: String, subtitle: String, trailing: String, click: () -> Unit): View {
        val card = hCard()
        card.addView(txt(icon, 17f, c.accent, true).apply { gravity = Gravity.CENTER; background = rounded(c.soft, 13) }, LinearLayout.LayoutParams(dp(40), dp(40)))
        val column = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(11), 0, dp(6), 0) }
        column.addView(txt(title, 13f, c.text, true))
        column.addView(txt(subtitle, 11f, c.muted, false).apply { setPadding(0, dp(3), 0, 0) })
        card.addView(column, LinearLayout.LayoutParams(0, WRAP, 1f))
        card.addView(txt(trailing, 19f, c.muted, false))
        card.setOnClickListener { click() }
        return card
    }

    private fun primary(title: String, click: () -> Unit): View = txt(title, 14f, Color.WHITE, true).apply {
        gravity = Gravity.CENTER; setPadding(dp(15), dp(13), dp(15), dp(13)); background = rounded(c.accent, 15); setOnClickListener { click() }
    }

    private fun headerAction(glyph: String, click: () -> Unit): View = txt(glyph, 23f, c.accent, true).apply {
        gravity = Gravity.CENTER; setPadding(dp(8), dp(5), dp(8), dp(5)); setOnClickListener { click() }
    }

    private fun hCard(color: Int = c.card): LinearLayout = LinearLayout(this).apply {
        orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL
        setPadding(dp(13), dp(12), dp(13), dp(12)); background = rounded(color, 18); elevation = dp(1).toFloat()
        layoutParams = LinearLayout.LayoutParams(MATCH, WRAP).apply { bottomMargin = dp(9) }
    }

    private fun vCard(): LinearLayout = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL; setPadding(dp(16), dp(16), dp(16), dp(16))
        background = rounded(c.card, 19); elevation = dp(1).toFloat()
        layoutParams = LinearLayout.LayoutParams(MATCH, WRAP).apply { bottomMargin = dp(10) }
    }

    private fun txt(value: String, size: Float, color: Int, bold: Boolean): TextView = TextView(this).apply {
        text = value; textSize = size; setTextColor(color)
        typeface = Typeface.create("sans-serif", if (bold) Typeface.BOLD else Typeface.NORMAL)
    }

    private fun rounded(color: Int, radius: Int): GradientDrawable = GradientDrawable().apply {
        setColor(color); cornerRadius = dp(radius).toFloat()
    }

    private fun initials(value: String): String = value.trim().split(Regex("\\s+")).take(2)
        .mapNotNull { it.firstOrNull()?.toString() }.joinToString("").uppercase().ifBlank { "S" }

    private fun themeLabel(): String = when (theme) { "dark" -> "Тёмная"; "light" -> "Светлая"; else -> "Небесная SKY" }

    private fun checkServer() {
        serverStatus = "Проверяем соединение…"
        worker.execute {
            val result = SkyServerHealthClient().check()
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                serverStatus = if (result.success) "Доступен · HTTP " + result.httpStatus + " · " + result.durationMs + " мс"
                    else "Нет соединения · " + (result.errorCode ?: "ошибка сети")
                if (tab == Tab.CHATS && settingsPage == null) render()
            }
        }
    }

    private fun loadConversations() {
        if (loading || SkySessionStore(this).read() == null) return
        loading = true
        worker.execute {
            try {
                val result = SkyNativeMessagingRepository(this).conversations()
                runOnUiThread { conversations = result; loading = false; if (tab == Tab.CHATS && settingsPage == null) render() }
            } catch (_: Exception) { runOnUiThread { loading = false } }
        }
    }

    private fun loadContacts() {
        if (loading || SkySessionStore(this).read() == null) return
        loading = true
        worker.execute {
            try {
                val result = SkyNativeMessagingRepository(this).contacts()
                runOnUiThread { contacts = result; loading = false; if (tab == Tab.CONTACTS && settingsPage == null) render() }
            } catch (_: Exception) { runOnUiThread { loading = false } }
        }
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()
    private companion object { const val MATCH = ViewGroup.LayoutParams.MATCH_PARENT; const val WRAP = ViewGroup.LayoutParams.WRAP_CONTENT }
}
