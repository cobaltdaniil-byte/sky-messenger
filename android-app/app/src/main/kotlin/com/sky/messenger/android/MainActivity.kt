package com.sky.messenger.android

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.net.Uri
import android.graphics.Color
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.MediaMetadataRetriever
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.HorizontalScrollView
import android.widget.ImageView
import android.widget.VideoView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.text.InputType
import android.text.Editable
import android.text.TextWatcher
import android.widget.Toast
import java.util.UUID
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
    private var selectedConversation: SkyNativeConversation? = null
    private var cloudMessages: List<SkyNativeCloudMessage> = emptyList()
    private var messageDraft = ""
    private var conversationLoadError: String? = null
    private var contacts: List<SkyNativeContact> = emptyList()
    private var stories: List<SkyNativeStory> = emptyList()
    private var storiesLoading = false
    private var storiesError: String? = null
    private var pendingPushConversationId: String? = null
    private var pendingStoryMediaKind: String? = null
    private var registeredDevices: List<SkyNativeRegisteredDevice> = emptyList()
    private var devicesLoading = false
    private var deviceRegistrationLoading = false
    private var devicesError: String? = null
    private var mlsStoreLoading = false
    private var mlsStoreStatus: String? = null
    private var mlsStoreError: String? = null
    private var loading = false
    private var account: SkyNativeAccount? = null
    private var authChecking = true
    private var authMessage: String? = null
    private var recoveryMode = false
    private var registrationMode = false
    private var pendingRegistration: SkyPendingRegistration? = null
    private var pendingRecoveryWords = ""
    private var loginValue = ""
    private var nameValue = ""
    private var phoneValue = ""
    private var loginField: android.widget.EditText? = null
    private var secretField: android.widget.EditText? = null
    private var nameField: android.widget.EditText? = null
    private var phoneField: android.widget.EditText? = null
    private var confirmationFields: List<android.widget.EditText> = emptyList()
    private lateinit var c: Colors

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        theme = prefs.getString("theme", "sky") ?: "sky"
        pendingPushConversationId = intent?.getStringExtra(EXTRA_PUSH_CONVERSATION_ID)
        render()
        checkServer()
        checkAccount()
    }

    override fun onDestroy() {
        if (!authChecking) pendingRegistration?.close()
        pendingRecoveryWords = ""
        worker.shutdownNow()
        super.onDestroy()
    }

    @Deprecated("Use Activity Result APIs on newer Android versions")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != STORY_MEDIA_REQUEST || resultCode != RESULT_OK) return
        val uri = data?.data ?: return
        val kind = pendingStoryMediaKind ?: return
        pendingStoryMediaKind = null
        publishStoryMedia(uri, kind)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val conversationId = intent.getStringExtra(EXTRA_PUSH_CONVERSATION_ID)
        if (!conversationId.isNullOrBlank()) {
            pendingPushConversationId = conversationId
            openPendingPushConversation()
        }
    }


    @Deprecated("Use system back navigation on newer Android versions")
    override fun onBackPressed() {
        if (settingsPage != null) { settingsPage = null; render() }
        else if (selectedConversation != null) { selectedConversation = null; cloudMessages = emptyList(); conversationLoadError = null; render() }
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
        else if (selectedConversation != null) conversationScreen(body, selectedConversation!!)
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
        val pageTitle = settingsPage ?: selectedConversation?.let { it.groupName ?: it.otherDisplayName ?: "Переписка" } ?: when (tab) {
            Tab.CHATS -> "Сообщения"
            Tab.CONTACTS -> "Контакты"
            Tab.CALLS -> "Звонки"
            Tab.SETTINGS -> "Настройки"
        }
        title.addView(txt(pageTitle, 25f, c.text, true))
        row.addView(title, LinearLayout.LayoutParams(0, WRAP, 1f))
        if (settingsPage != null) row.addView(headerAction("‹") { settingsPage = null; render() })
        else if (selectedConversation != null) row.addView(headerAction("‹") { selectedConversation = null; cloudMessages = emptyList(); conversationLoadError = null; render() })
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
                    tab = item.first; settingsPage = null; selectedConversation = null; cloudMessages = emptyList(); conversationLoadError = null; render()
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
        storyStrip(parent)
        parent.addView(hero("Ваше пространство общения", "Личные сообщения, группы и важные контакты — в одном месте.", "✦"))
        parent.addView(heading("Недавние чаты"))
        if (conversations.isEmpty()) parent.addView(emptyState("Пока нет переписок",
            if (SkySessionStore(this).read() == null) "После входа в аккаунт SKY здесь появятся ваши личные и групповые чаты." else "Когда появятся переписки, они будут отображаться здесь."))
        else conversations.forEach { item ->
            val name = item.groupName ?: item.otherDisplayName ?: item.otherPublicId ?: "Чат SKY"
            val subtitle = if (item.kind == "group") "Группа · " + item.memberCount + " участников" else "Личная переписка"
            parent.addView(row(initials(name), name, subtitle) { openConversation(item) })
        }
        parent.addView(heading("Подключение"))
        parent.addView(info("Сервер SKY", serverStatus, "Защищённое HTTPS-соединение"))
        parent.addView(primary("Проверить соединение") { checkServer() })
    }

    private fun openConversation(conversation: SkyNativeConversation) {
        if (loading) return
        val accountPublicId = account?.id ?: run {
            conversationLoadError = "Сессия истекла. Войди в аккаунт снова."
            render()
            return
        }
        selectedConversation = conversation
        cloudMessages = emptyList()
        messageDraft = ""
        conversationLoadError = null
        loading = true
        render()
        worker.execute {
            try {
                val repository = SkyNativeMessagingRepository(this)
                val remoteMessages = repository.cloudMessages(conversation.id, limit = 50)
                // Keep the user's old SQLCipher MLS history readable on this device.
                // This is a read-only local lookup: a fresh cloud-only install does not
                // initialize an MLS store or request a Welcome/KeyPackage.
                val localLegacyMessages = try {
                    SkyNativeMlsConversationRepository(this)
                        .loadExistingLocalHistory(accountPublicId, conversation.id)
                } catch (_: Exception) {
                    emptyList()
                }
                val localByClientId = localLegacyMessages.associateBy { it.clientMessageId }
                val mergedMessages = (
                    remoteMessages.filterNot { message ->
                        message.legacyEncrypted && localByClientId.containsKey(message.clientMessageId)
                    } + localLegacyMessages.map { message ->
                        SkyNativeCloudMessage(
                            id = message.clientMessageId,
                            clientMessageId = message.clientMessageId,
                            senderPublicId = message.senderPublicId,
                            senderIsSelf = message.senderPublicId == accountPublicId,
                            text = message.text,
                            legacyEncrypted = true,
                            createdAt = message.createdAt,
                            deliveredCount = 0,
                            readCount = 0,
                        )
                    }
                ).distinctBy { it.clientMessageId }
                    .sortedWith(compareBy<SkyNativeCloudMessage> { it.createdAt }.thenBy { it.clientMessageId })
                // Mark-read is a separate receipt update; a temporary receipt error
                // must not hide a successfully loaded message history.
                try {
                    repository.markConversationRead(conversation.id)
                } catch (_: Exception) {
                    // The conversation remains readable even if this receipt retries later.
                }
                runOnUiThread {
                    loading = false
                    if (isFinishing || isDestroyed || selectedConversation?.id != conversation.id) return@runOnUiThread
                    cloudMessages = mergedMessages
                    conversationLoadError = null
                    render()
                }
            } catch (error: Exception) {
                runOnUiThread {
                    loading = false
                    if (isFinishing || isDestroyed || selectedConversation?.id != conversation.id) return@runOnUiThread
                    conversationLoadError = when ((error as? SkyNativeMessagingException)?.code) {
                        "session_missing" -> "Сессия истекла. Войди в аккаунт снова."
                        "message_encryption_unavailable" -> "Облачное шифрование временно недоступно на сервере."
                        "message_decryption_failed" -> "Не удалось открыть сохранённое сообщение. Оно осталось на сервере."
                        "conversation_not_found" -> "У этого аккаунта нет доступа к переписке."
                        else -> "Не удалось загрузить переписку. Проверь соединение и повтори попытку."
                    }
                    render()
                }
            }
        }
    }

    private fun sendCloudMessage(conversation: SkyNativeConversation, rawText: String) {
        if (loading) return
        val text = rawText
        if (text.isBlank()) return
        if (text.length > SkyCloudMessageCrypto.MAX_MESSAGE_LENGTH) {
            conversationLoadError = "Сообщение слишком длинное. Максимум — 12 000 символов."
            render()
            return
        }
        val accountPublicId = account?.id ?: run {
            conversationLoadError = "Сессия истекла. Войди в аккаунт снова."
            render()
            return
        }
        loading = true
        conversationLoadError = null
        render()
        worker.execute {
            try {
                val repository = SkyNativeMessagingRepository(this)
                val config = repository.messageEncryptionConfig()
                val clientMessageId = UUID.randomUUID().toString().replace("-", "")
                val envelope = SkyCloudMessageCrypto.encrypt(
                    publicKeyBase64Url = config.publicKey,
                    expectedKeyId = config.keyId,
                    conversationId = conversation.id,
                    clientMessageId = clientMessageId,
                    senderPublicId = accountPublicId,
                    messageText = text,
                )
                val sent = repository.sendCloudMessage(conversation.id, clientMessageId, envelope)
                val refreshed = try {
                    repository.cloudMessages(conversation.id, limit = 50)
                } catch (_: Exception) {
                    null
                }
                if (refreshed != null) {
                    try {
                        repository.markConversationRead(conversation.id)
                    } catch (_: Exception) {
                        // Read receipts are best effort; the accepted message is already durable.
                    }
                }
                val visibleMessages = refreshed ?: (
                    cloudMessages.filterNot { it.clientMessageId == clientMessageId } +
                        SkyNativeCloudMessage(
                            id = sent.messageId,
                            clientMessageId = clientMessageId,
                            senderPublicId = accountPublicId,
                            senderIsSelf = true,
                            text = text,
                            legacyEncrypted = false,
                            createdAt = sent.createdAt,
                            deliveredCount = 0,
                            readCount = 0,
                        )
                    )
                runOnUiThread {
                    loading = false
                    if (isFinishing || isDestroyed || selectedConversation?.id != conversation.id) return@runOnUiThread
                    messageDraft = ""
                    cloudMessages = visibleMessages
                    conversationLoadError = if (refreshed == null) {
                        "Сообщение отправлено. История обновится при следующем открытии чата."
                    } else {
                        null
                    }
                    render()
                }
            } catch (error: Exception) {
                runOnUiThread {
                    loading = false
                    if (isFinishing || isDestroyed || selectedConversation?.id != conversation.id) return@runOnUiThread
                    // Keep the draft: no successful VDS acceptance was confirmed.
                    conversationLoadError = when ((error as? SkyNativeMessagingException)?.code) {
                        "session_missing" -> "Сессия истекла. Войди в аккаунт снова."
                        "message_encryption_unavailable" -> "Облачное шифрование временно недоступно."
                        "contact_blocked" -> "Отправка сообщений этому контакту заблокирована."
                        "invalid_encrypted_message" -> "Сервер не принял формат зашифрованного сообщения."
                        else -> "Сообщение не отправлено. Повтори попытку."
                    }
                    render()
                }
            }
        }
    }

    private fun conversationScreen(parent: LinearLayout, conversation: SkyNativeConversation) {
        val name = conversation.groupName ?: conversation.otherDisplayName ?: conversation.otherPublicId ?: "Переписка SKY"
        val subtitle = if (conversation.kind == "group") "Группа · ${conversation.memberCount} участников" else "Личная переписка · SKY"
        parent.addView(info(name, subtitle, "ОБЛАЧНЫЙ ЧАТ"))
        parent.addView(info(
            "Облачное шифрование SKY",
            "Сообщение шифруется перед отправкой и хранится на сервере в зашифрованном виде. Для синхронизации сервер расшифровывает его и передаёт по HTTPS. Это не сквозное E2EE.",
            "AES-256-GCM · RSA-OAEP",
        ))
        if (loading) parent.addView(emptyState("Обновляем переписку", "Загружаем историю или отправляем зашифрованное сообщение…"))
        conversationLoadError?.let { parent.addView(info("Статус переписки", it, "SKY")) }
        if (!loading && conversationLoadError == null && cloudMessages.isEmpty()) {
            parent.addView(emptyState("Пока нет сообщений", "Напиши первое сообщение. Подключать ключи других устройств больше не требуется."))
        }
        cloudMessages.forEach { message ->
            val own = message.senderIsSelf || message.senderPublicId == account?.id
            val card = vCard().apply {
                setPadding(dp(14), dp(12), dp(14), dp(12))
                background = rounded(if (own) c.soft else c.card, 17)
            }
            card.addView(txt(if (own) "Вы" else "@" + message.senderPublicId, 12f, c.accent, true))
            val body = message.text ?: "Старое сообщение сохранено в прежнем зашифрованном формате. Оно не удалено, но новый облачный режим не может открыть его без прежней локальной истории."
            card.addView(txt(body, 15f, if (message.text == null) c.muted else c.text, false).apply {
                setPadding(0, dp(5), 0, dp(5))
            })
            if (!message.legacyEncrypted && (message.deliveredCount > 0 || message.readCount > 0)) {
                card.addView(txt(
                    "Доставлено: ${message.deliveredCount} · Прочитано: ${message.readCount}",
                    10f, c.muted, false,
                ))
            }
            parent.addView(card)
        }
        val composer = EditText(this).apply {
            hint = "Сообщение"
            isEnabled = !loading
            setText(messageDraft)
            setTextColor(c.text)
            setHintTextColor(c.muted)
            textSize = 15f
            minLines = 1
            maxLines = 4
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
            setPadding(dp(14), dp(12), dp(14), dp(12))
            background = rounded(c.card, 14)
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {
                    messageDraft = s?.toString().orEmpty()
                }
                override fun afterTextChanged(s: Editable?) = Unit
            })
        }
        parent.addView(composer, LinearLayout.LayoutParams(MATCH, WRAP).apply { topMargin = dp(12) })
        parent.addView(primary(if (loading) "Отправка…" else "Отправить") {
            if (!loading) sendCloudMessage(conversation, composer.text.toString())
        })
        parent.addView(primary("Обновить сообщения") { openConversation(conversation) })
    }

    private fun prepareNotifications(currentAccount: SkyNativeAccount) {
        if (android.os.Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) !=
            android.content.pm.PackageManager.PERMISSION_GRANTED) {
            requestPermissions(
                arrayOf(android.Manifest.permission.POST_NOTIFICATIONS),
                NOTIFICATION_PERMISSION_REQUEST,
            )
        }
        SkyNativeFirebaseMessaging.register(this, currentAccount.id)
        if (pendingPushConversationId != null) openPendingPushConversation()
    }

    private fun openPendingPushConversation() {
        val conversationId = pendingPushConversationId ?: return
        if (!UUID_PATTERN.matches(conversationId)) {
            pendingPushConversationId = null
            return
        }
        val currentAccount = account ?: return
        if (loading) return
        loading = true
        worker.execute {
            try {
                val result = SkyNativeMessagingRepository(this).conversations()
                runOnUiThread {
                    loading = false
                    if (isFinishing || isDestroyed || account?.id != currentAccount.id) return@runOnUiThread
                    conversations = result
                    val conversation = result.firstOrNull { it.id == conversationId }
                    pendingPushConversationId = null
                    if (conversation == null) {
                        Toast.makeText(this, "Переписка больше недоступна.", Toast.LENGTH_SHORT).show()
                        tab = Tab.CHATS
                        selectedConversation = null
                        render()
                        return@runOnUiThread
                    }
                    tab = Tab.CHATS
                    settingsPage = null
                    selectedConversation = conversation
                    cloudMessages = emptyList()
                    conversationLoadError = null
                    render()
                    openConversation(conversation)
                }
            } catch (_: Exception) {
                runOnUiThread {
                    loading = false
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    Toast.makeText(this, "Не удалось открыть переписку из уведомления.", Toast.LENGTH_SHORT).show()
                }
            }
        }
    }

    private fun storyStrip(parent: LinearLayout) {
        parent.addView(heading("Истории"))
        storiesError?.let { parent.addView(info("Истории", it, "Проверка")) }
        val strip = HorizontalScrollView(this).apply {
            isHorizontalScrollBarEnabled = false
            clipToPadding = false
            setPadding(0, dp(2), 0, dp(5))
        }
        val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        val own = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(7), dp(2), dp(7), dp(2))
            setOnClickListener { showStoryCreateOptions() }
        }
        own.addView(txt("＋", 27f, Color.WHITE, true).apply {
            gravity = Gravity.CENTER
            background = rounded(c.accent, 36)
            layoutParams = LinearLayout.LayoutParams(dp(58), dp(58))
        })
        own.addView(txt("Моя история", 10f, c.text, true).apply { setPadding(0, dp(4), 0, 0) })
        row.addView(own)
        val latestByAuthor = stories.distinctBy { it.authorPublicId }
        latestByAuthor.forEach { story ->
            val isOwn = story.authorPublicId == account?.id
            val bubble = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                gravity = Gravity.CENTER
                setPadding(dp(7), dp(2), dp(7), dp(2))
                setOnClickListener { openStory(story) }
            }
            val avatar = txt(initials(story.authorName), 16f, Color.WHITE, true).apply {
                gravity = Gravity.CENTER
                background = rounded(if (story.viewed) c.muted else c.accent, 36)
                layoutParams = LinearLayout.LayoutParams(dp(58), dp(58))
            }
            bubble.addView(avatar)
            bubble.addView(txt(
                if (isOwn) "Вы" else story.authorName.take(12),
                10f, c.text, !story.viewed,
            ).apply { setPadding(0, dp(4), 0, 0) })
            row.addView(bubble)
        }
        strip.addView(row)
        parent.addView(strip, LinearLayout.LayoutParams(MATCH, WRAP))
        parent.addView(primary(if (storiesLoading) "Обновляем истории…" else "Обновить истории") { loadStories() })
    }

    private fun showStoryCreateOptions() {
        AlertDialog.Builder(this)
            .setTitle("Новая история")
            .setItems(arrayOf("Текст", "Фото", "Видео")) { _, choice ->
                when (choice) {
                    0 -> showTextStoryComposer()
                    1 -> launchStoryPicker("photo")
                    2 -> launchStoryPicker("video")
                }
            }
            .setNegativeButton("Отмена", null)
            .show()
    }

    private fun showTextStoryComposer() {
        val editor = EditText(this).apply {
            hint = "Что нового?"
            minLines = 5
            maxLines = 9
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
            setPadding(dp(14), dp(12), dp(14), dp(12))
        }
        AlertDialog.Builder(this)
            .setTitle("Текстовая история")
            .setView(editor)
            .setNegativeButton("Отмена", null)
            .setPositiveButton("Опубликовать", null)
            .create().also { dialog ->
                dialog.setOnShowListener {
                    dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                        val value = editor.text.toString().trim()
                        if (value.isBlank() || value.codePointCount(0, value.length) > 2_000) {
                            editor.error = "Введите текст до 2 000 символов."
                            return@setOnClickListener
                        }
                        dialog.dismiss()
                        publishTextStory(value)
                    }
                }
                dialog.show()
            }
    }

    private fun launchStoryPicker(kind: String) {
        pendingStoryMediaKind = kind
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = if (kind == "photo") "image/*" else "video/mp4"
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        try {
            startActivityForResult(intent, STORY_MEDIA_REQUEST)
        } catch (_: Exception) {
            pendingStoryMediaKind = null
            Toast.makeText(this, "Не удалось открыть выбор файла.", Toast.LENGTH_SHORT).show()
        }
    }

    private fun publishTextStory(value: String) {
        val currentAccount = account ?: return
        if (storiesLoading) return
        storiesLoading = true
        storiesError = null
        render()
        worker.execute {
            try {
                val bytes = value.toByteArray(Charsets.UTF_8)
                try {
                    SkyNativeStoriesRepository(this).createStory(
                        currentAccount.id, "text", "text/plain", bytes,
                    )
                } finally {
                    bytes.fill(0)
                }
                val result = SkyNativeStoriesRepository(this).listStories()
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    stories = result
                    storiesLoading = false
                    storiesError = null
                    render()
                    Toast.makeText(this, "История опубликована на 24 часа.", Toast.LENGTH_SHORT).show()
                }
            } catch (error: Exception) {
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    storiesLoading = false
                    storiesError = storyErrorText(error)
                    render()
                }
            }
        }
    }

    private fun publishStoryMedia(uri: Uri, kind: String) {
        val currentAccount = account ?: return
        if (storiesLoading) return
        storiesLoading = true
        storiesError = null
        render()
        worker.execute {
            var content: ByteArray? = null
            var thumbnail: ByteArray? = null
            try {
                val prepared = if (kind == "photo") prepareStoryPhoto(uri) else prepareStoryVideo(uri)
                content = prepared.first
                thumbnail = prepared.second
                SkyNativeStoriesRepository(this).createStory(
                    currentAccount.id,
                    kind,
                    if (kind == "photo") "image/jpeg" else prepared.third,
                    content,
                    thumbnail,
                )
                val result = SkyNativeStoriesRepository(this).listStories()
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    stories = result
                    storiesLoading = false
                    storiesError = null
                    render()
                    Toast.makeText(this, "История опубликована на 24 часа.", Toast.LENGTH_SHORT).show()
                }
            } catch (error: Exception) {
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    storiesLoading = false
                    storiesError = storyErrorText(error)
                    render()
                }
            } finally {
                content?.fill(0)
                thumbnail?.fill(0)
            }
        }
    }

    private fun prepareStoryPhoto(uri: Uri): TripleBytes {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
            ?: throw IllegalArgumentException("Не удалось прочитать изображение.")
        require(bounds.outWidth > 0 && bounds.outHeight > 0) { "Файл не является изображением." }
        var sample = 1
        while (maxOf(bounds.outWidth, bounds.outHeight) / sample > 2400) sample *= 2
        val options = BitmapFactory.Options().apply { inSampleSize = sample; inPreferredConfig = Bitmap.Config.ARGB_8888 }
        val bitmap = contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, options) }
            ?: throw IllegalArgumentException("Не удалось обработать изображение.")
        return try {
            TripleBytes(
                encodeStoryJpeg(bitmap, 6 * 1024 * 1024, 1920),
                encodeStoryJpeg(bitmap, 240 * 1024, 640),
                "image/jpeg",
            )
        } finally {
            bitmap.recycle()
        }
    }

    private fun prepareStoryVideo(uri: Uri): TripleBytes {
        val contentType = contentResolver.getType(uri)?.lowercase()
            ?: throw IllegalArgumentException("Не удалось определить формат видео.")
        require(contentType == "video/mp4" || contentType == "video/webm") {
            "Поддерживается видео MP4 или WebM."
        }
        val content = readStoryUri(uri, 6 * 1024 * 1024)
        val retriever = MediaMetadataRetriever()
        var frame: Bitmap? = null
        try {
            retriever.setDataSource(this, uri)
            frame = retriever.getFrameAtTime(0, MediaMetadataRetriever.OPTION_CLOSEST_SYNC)
                ?: throw IllegalArgumentException("Не удалось создать обложку видео.")
            val thumb = encodeStoryJpeg(frame!!, 240 * 1024, 640)
            return TripleBytes(content, thumb, contentType)
        } catch (error: Exception) {
            content.fill(0)
            throw error
        } finally {
            frame?.recycle()
            try { retriever.release() } catch (_: Exception) { }
        }
    }

    private data class TripleBytes(val first: ByteArray, val second: ByteArray, val third: String)

    private fun encodeStoryJpeg(source: Bitmap, maxBytes: Int, maxDimension: Int): ByteArray {
        var scale = minOf(1.0, maxDimension.toDouble() / maxOf(source.width, source.height))
        var quality = 88
        repeat(12) {
            val width = maxOf(1, (source.width * scale).toInt())
            val height = maxOf(1, (source.height * scale).toInt())
            val scaled = if (width == source.width && height == source.height) source
                else Bitmap.createScaledBitmap(source, width, height, true)
            val output = java.io.ByteArrayOutputStream()
            scaled.compress(Bitmap.CompressFormat.JPEG, quality, output)
            if (scaled !== source) scaled.recycle()
            val bytes = output.toByteArray()
            if (bytes.size <= maxBytes) return bytes
            bytes.fill(0)
            if (quality > 58) quality -= 8 else scale *= 0.8
        }
        throw IllegalArgumentException("Файл слишком большой для истории.")
    }

    private fun readStoryUri(uri: Uri, maximum: Int): ByteArray {
        val output = java.io.ByteArrayOutputStream()
        val buffer = ByteArray(8192)
        contentResolver.openInputStream(uri)?.use { input ->
            var total = 0
            while (true) {
                val count = input.read(buffer)
                if (count < 0) break
                total += count
                require(total <= maximum) { "Размер файла превышает 6 МБ." }
                output.write(buffer, 0, count)
            }
        } ?: throw IllegalArgumentException("Не удалось прочитать выбранный файл.")
        buffer.fill(0)
        return output.toByteArray()
    }

    private fun openStory(story: SkyNativeStory) {
        if (storiesLoading) return
        storiesLoading = true
        worker.execute {
            var bytes: ByteArray? = null
            var decodedBitmap: Bitmap? = null
            var textValue: String? = null
            var videoFile: java.io.File? = null
            try {
                bytes = SkyNativeStoriesRepository(this).content(story.id)
                when (story.kind) {
                    "text" -> textValue = String(bytes, Charsets.UTF_8)
                    "photo" -> decodedBitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
                        ?: throw IllegalArgumentException("Не удалось открыть фотографию.")
                    "video" -> {
                        val extension = if (story.contentType == "video/webm") "webm" else "mp4"
                        videoFile = java.io.File(cacheDir, "sky-story-" + story.id + "." + extension)
                        videoFile!!.writeBytes(bytes)
                    }
                }
                runOnUiThread {
                    if (isFinishing || isDestroyed) {
                        decodedBitmap?.recycle()
                        videoFile?.delete()
                        return@runOnUiThread
                    }
                    storiesLoading = false
                    showStoryViewer(story, textValue, decodedBitmap, videoFile)
                }
            } catch (error: Exception) {
                decodedBitmap?.recycle()
                videoFile?.delete()
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    storiesLoading = false
                    Toast.makeText(this, storyErrorText(error), Toast.LENGTH_LONG).show()
                }
            } finally {
                bytes?.fill(0)
            }
        }
    }

    private fun showStoryViewer(story: SkyNativeStory, textValue: String?, bitmap: Bitmap?, videoFile: java.io.File?) {
        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(8), dp(8), dp(8), dp(4))
        }
        when (story.kind) {
            "text" -> content.addView(txt(textValue.orEmpty(), 22f, c.text, true).apply {
                gravity = Gravity.CENTER
                setPadding(dp(22), dp(36), dp(22), dp(36))
                minHeight = dp(240)
            })
            "photo" -> content.addView(ImageView(this).apply {
                setImageBitmap(bitmap)
                scaleType = ImageView.ScaleType.FIT_CENTER
                adjustViewBounds = true
                maxHeight = dp(520)
            }, LinearLayout.LayoutParams(MATCH, WRAP))
            "video" -> content.addView(VideoView(this).apply {
                setVideoPath(videoFile?.absolutePath)
                setMediaController(android.widget.MediaController(this@MainActivity))
                start()
            }, LinearLayout.LayoutParams(MATCH, dp(420)))
        }
        val actions = LinearLayout(this).apply { gravity = Gravity.CENTER; orientation = LinearLayout.HORIZONTAL }
        if (story.authorPublicId != account?.id) {
            listOf("❤️", "👍", "😂", "🔥").forEach { emoji ->
                actions.addView(txt(emoji, 23f, c.text, false).apply {
                    setPadding(dp(8), dp(12), dp(8), dp(12))
                    setOnClickListener { reactToStory(story, emoji) }
                })
            }
        } else {
            actions.addView(txt("Просмотры: " + (story.viewerCount ?: 0), 13f, c.accent, true).apply {
                setPadding(dp(10), dp(12), dp(10), dp(12))
                setOnClickListener { loadStoryViewers(story) }
            })
            actions.addView(txt("Удалить", 13f, Color.RED, true).apply {
                setPadding(dp(10), dp(12), dp(10), dp(12))
                setOnClickListener { deleteStory(story) }
            })
        }
        content.addView(actions)
        val dialog = AlertDialog.Builder(this)
            .setTitle(story.authorName + if (story.authorVerified) " ✓" else "")
            .setView(content)
            .setPositiveButton("Готово", null)
            .create()
        dialog.setOnDismissListener {
            bitmap?.recycle()
            videoFile?.delete()
        }
        dialog.show()
    }

    private fun reactToStory(story: SkyNativeStory, reaction: String) {
        worker.execute {
            try {
                SkyNativeStoriesRepository(this).react(story.id, reaction)
                val result = SkyNativeStoriesRepository(this).listStories()
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    stories = result
                    render()
                    Toast.makeText(this, "Реакция отправлена.", Toast.LENGTH_SHORT).show()
                }
            } catch (error: Exception) {
                runOnUiThread { Toast.makeText(this, storyErrorText(error), Toast.LENGTH_LONG).show() }
            }
        }
    }

    private fun loadStoryViewers(story: SkyNativeStory) {
        worker.execute {
            try {
                val viewers = SkyNativeStoriesRepository(this).viewers(story.id)
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    val text = if (viewers.isEmpty()) "Пока никто не посмотрел."
                        else viewers.joinToString("\n") { it.displayName + " · @" + it.publicId + if (it.verified) " ✓" else "" }
                    AlertDialog.Builder(this).setTitle("Просмотры истории").setMessage(text)
                        .setPositiveButton("Готово", null).show()
                }
            } catch (error: Exception) {
                runOnUiThread { Toast.makeText(this, storyErrorText(error), Toast.LENGTH_LONG).show() }
            }
        }
    }

    private fun deleteStory(story: SkyNativeStory) {
        AlertDialog.Builder(this).setTitle("Удалить историю?")
            .setMessage("Она исчезнет из ленты всех получателей.")
            .setNegativeButton("Отмена", null)
            .setPositiveButton("Удалить") { _, _ ->
                worker.execute {
                    try {
                        SkyNativeStoriesRepository(this).delete(story.id)
                        val result = SkyNativeStoriesRepository(this).listStories()
                        runOnUiThread {
                            if (isFinishing || isDestroyed) return@runOnUiThread
                            stories = result
                            render()
                        }
                    } catch (error: Exception) {
                        runOnUiThread { Toast.makeText(this, storyErrorText(error), Toast.LENGTH_LONG).show() }
                    }
                }
            }.show()
    }

    private fun loadStories() {
        if (storiesLoading || SkySessionStore(this).read() == null) return
        storiesLoading = true
        storiesError = null
        worker.execute {
            try {
                val result = SkyNativeStoriesRepository(this).listStories()
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    stories = result
                    storiesLoading = false
                    storiesError = null
                    if (tab == Tab.CHATS && selectedConversation == null && settingsPage == null) render()
                }
            } catch (error: Exception) {
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    storiesLoading = false
                    storiesError = storyErrorText(error)
                    if (tab == Tab.CHATS && selectedConversation == null && settingsPage == null) render()
                }
            }
        }
    }

    private fun storyErrorText(error: Exception): String = when ((error as? SkyNativeMessagingException)?.code) {
        "story_rate_limited" -> "Можно опубликовать не более пяти историй в час."
        "invalid_story_audience" -> "Истории доступны только контактам и собеседникам личных чатов."
        "story_encryption_unavailable", "message_encryption_unavailable" -> "Защищённая загрузка историй временно недоступна."
        "session_missing", "not_authenticated" -> "Сессия истекла. Войди в аккаунт снова."
        "network_unavailable" -> "Нет соединения с сервером."
        else -> error.message ?: "Не удалось выполнить действие с историей."
    }

    private fun contactList(parent: LinearLayout) {
        parent.addView(heading("Контакты и поиск"))
        parent.addView(info("Поиск по SKY ID", "Найди пользователя по его уникальному публичному ID. Номер телефона и данные для входа не раскрываются.", "Приватность"))
        parent.addView(primary("Найти по SKY ID") { promptContactSearch() })
        parent.addView(heading("Ваши контакты"))
        val visible = contacts.filter { it.status != "blocked" }
        if (visible.isEmpty()) parent.addView(emptyState("Контактов пока нет",
            if (SkySessionStore(this).read() == null) "После входа в аккаунт здесь появятся контакты." else "Найди человека по SKY ID или обнови список контактов."))
        else visible.forEach { item ->
            val state = when {
                item.status == "accepted" -> "В контактах"
                item.direction == "incoming" -> "Входящий запрос"
                else -> "Запрос отправлен"
            }
            val subtitle = "@" + item.publicId + " · " + state + if (item.verified) " · ✓" else ""
            parent.addView(row(initials(item.displayName), item.displayName, subtitle) {
                showContactProfile(item.publicId)
            })
        }
        parent.addView(primary(if (loading) "Загрузка…" else "Обновить контакты") { loadContacts() })
    }

    private fun promptContactSearch() {
        val field = EditText(this).apply {
            hint = "9 цифр SKY ID"
            inputType = InputType.TYPE_CLASS_NUMBER
            maxLines = 1
            setPadding(dp(14), dp(10), dp(14), dp(10))
        }
        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(22), dp(4), dp(22), 0)
            addView(field, LinearLayout.LayoutParams(MATCH, WRAP))
        }
        val dialog = AlertDialog.Builder(this)
            .setTitle("Найти пользователя")
            .setMessage("Введи публичный SKY ID. Это не номер телефона и не логин.")
            .setView(container)
            .setNegativeButton("Отмена", null)
            .setPositiveButton("Найти", null)
            .create()
        dialog.setOnShowListener {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val publicId = field.text.toString().trim()
                if (!Regex("^(1|[0-9]{9})$").matches(publicId)) {
                    field.error = "Введи корректный SKY ID"
                    return@setOnClickListener
                }
                dialog.dismiss()
                showContactProfile(publicId)
            }
        }
        dialog.show()
    }

    private fun showContactProfile(publicId: String) {
        if (loading) return
        loading = true
        worker.execute {
            try {
                val profile = SkyNativeMessagingRepository(this).profile(publicId)
                runOnUiThread {
                    loading = false
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    displayContactProfile(profile)
                }
            } catch (error: Exception) {
                runOnUiThread {
                    loading = false
                    if (!isFinishing && !isDestroyed) Toast.makeText(this, contactError(error), Toast.LENGTH_LONG).show()
                }
            }
        }
    }

    private fun displayContactProfile(profile: SkyNativeContactProfile) {
        val relation = when {
            profile.blockedByMe -> "Ты заблокировал этого пользователя."
            profile.blockedByThem -> "Этот пользователь ограничил взаимодействие с тобой."
            profile.isContact -> "Уже находится в твоих контактах."
            contacts.any { it.publicId == profile.publicId && it.status == "pending" && it.direction == "incoming" } -> "Пользователь отправил тебе запрос."
            contacts.any { it.publicId == profile.publicId && it.status == "pending" } -> "Запрос на добавление уже отправлен."
            else -> "Пока не добавлен в контакты."
        }
        val options = when {
            profile.blockedByMe -> listOf("Разблокировать")
            profile.blockedByThem -> emptyList()
            profile.isContact -> listOf("Открыть переписку", "Удалить из контактов", "Заблокировать")
            contacts.any { it.publicId == profile.publicId && it.status == "pending" && it.direction == "incoming" } ->
                listOf("Принять запрос", "Отклонить запрос", "Заблокировать")
            contacts.any { it.publicId == profile.publicId && it.status == "pending" } ->
                listOf("Отменить запрос", "Открыть переписку", "Заблокировать")
            else -> listOf("Добавить в контакты", "Открыть переписку", "Заблокировать")
        }
        val title = profile.displayName + if (profile.verified) "  ✓" else ""
        val message = "SKY ID: " + profile.publicId + "\n" + relation
        val builder = AlertDialog.Builder(this).setTitle(title).setMessage(message).setNegativeButton("Закрыть", null)
        if (options.isNotEmpty()) {
            builder.setItems(options.toTypedArray()) { _, which ->
                val action = when (options[which]) {
                    "Разблокировать" -> "unblock"
                    "Открыть переписку" -> "open"
                    "Удалить из контактов" -> "delete"
                    "Заблокировать" -> "block"
                    "Принять запрос" -> "accept"
                    "Отклонить запрос" -> "decline"
                    "Отменить запрос" -> "cancel"
                    else -> "request"
                }
                if (action == "block" || action == "delete") {
                    AlertDialog.Builder(this)
                        .setTitle(if (action == "block") "Заблокировать пользователя?" else "Удалить из контактов?")
                        .setMessage(if (action == "block") "Пользователь не сможет начать с тобой переписку." else "Зашифрованная история переписки не удаляется.")
                        .setNegativeButton("Отмена", null)
                        .setPositiveButton("Продолжить") { _, _ -> performContactAction(action, profile.publicId) }
                        .show()
                } else performContactAction(action, profile.publicId)
            }
        }
        builder.show()
    }

    private fun performContactAction(action: String, publicId: String) {
        if (loading) return
        loading = true
        worker.execute {
            try {
                val repository = SkyNativeMessagingRepository(this)
                when (action) {
                    "request" -> repository.requestContact(publicId)
                    "accept" -> repository.acceptContact(publicId)
                    "cancel" -> repository.cancelContactRequest(publicId)
                    "decline" -> repository.declineContactRequest(publicId)
                    "block" -> repository.blockContact(publicId)
                    "unblock" -> repository.unblockContact(publicId)
                    "delete" -> repository.deleteContact(publicId)
                    "open" -> repository.openDirectConversation(publicId)
                    else -> throw IllegalArgumentException("unknown_contact_action")
                }
                val refreshed = repository.contacts()
                val chats = if (action == "open" || action == "accept") repository.conversations() else null
                runOnUiThread {
                    loading = false
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    contacts = refreshed
                    if (chats != null) {
                        conversations = chats
                        tab = Tab.CHATS
                    }
                    val message = when (action) {
                        "request" -> "Запрос на добавление отправлен"
                        "accept" -> "Запрос принят"
                        "cancel" -> "Запрос отменён"
                        "decline" -> "Запрос отклонён"
                        "block" -> "Пользователь заблокирован"
                        "unblock" -> "Пользователь разблокирован"
                        "delete" -> "Контакт удалён. История переписки сохранена"
                        "open" -> "Переписка открыта"
                        else -> "Готово"
                    }
                    Toast.makeText(this, message, Toast.LENGTH_SHORT).show()
                    render()
                }
            } catch (error: Exception) {
                runOnUiThread {
                    loading = false
                    if (!isFinishing && !isDestroyed) Toast.makeText(this, contactError(error), Toast.LENGTH_LONG).show()
                }
            }
        }
    }

    private fun contactError(error: Exception): String = when ((error as? SkyNativeMessagingException)?.code) {
        "account_not_found" -> "Пользователь с таким SKY ID не найден"
        "self_contact" -> "Это твой собственный SKY ID"
        "contact_blocked" -> "Нельзя выполнить действие: один из пользователей заблокировал другого"
        "rate_limited" -> "Слишком много запросов. Попробуй позже"
        "session_missing", "not_authenticated" -> "Сессия истекла. Войди в аккаунт снова"
        "network_unavailable" -> "Нет соединения с сервером"
        else -> "Не удалось выполнить действие. Проверь соединение и повтори попытку"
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
                note(parent, "Сессия и ключи аккаунта защищаются Android Keystore. Не очищайте данные приложения и не удаляйте его: это может затронуть локальную идентичность и сохранённую историю.")
                info(
                    "Облачные сообщения",
                    "Сообщения шифруются до отправки и хранятся на сервере в зашифрованном виде. Для синхронизации между устройствами сервер расшифровывает их и передаёт по HTTPS. Это не сквозное E2EE.",
                    "Шифрование SKY",
                )
                info("PIN-код", "Экран блокировки будет подключён отдельным безопасным этапом.", "Защита")
                info("Биометрия", "Требуется интеграция Android BiometricPrompt.", "Защита")
                info("Активные сеансы", "Управление требует подтверждённого API.", "Аккаунт")
            }
            "Устройства" -> {
                note(parent, "Устройства привязаны к вашему аккаунту. Ключ подписи хранится в Android Keystore и не покидает телефон.")
                if (devicesLoading) {
                    info("Обновляем список", "Получаем зарегистрированные устройства аккаунта.", "Защищённое соединение")
                }
                devicesError?.let { info("Не удалось загрузить устройства", it, "Проверка") }
                registeredDevices.forEach { device ->
                    val current = device.isCurrentDevice
                    val revoked = device.revokedAt != null
                    val title = when {
                        current -> "Это устройство"
                        revoked -> "Отозванное устройство"
                        else -> "Другое устройство"
                    }
                    val subtitle = "Ключ: " + device.fingerprint.take(12) + "… · " +
                        if (revoked) "доступ отозван" else if (current) "текущая сессия" else "последняя активность: " + device.lastSeenAt
                    parent.addView(row("▣", title, subtitle,
                        if (current) "Текущее" else if (revoked) "Отозвано" else "Отозвать") {
                        if (!current && !revoked) {
                            android.app.AlertDialog.Builder(this)
                                .setTitle("Отозвать устройство?")
                                .setMessage("Это устройство потеряет доступ к аккаунту SKY. Отменить действие после отзыва нельзя.")
                                .setNegativeButton("Отмена", null)
                                .setPositiveButton("Отозвать") { _, _ -> revokeRegisteredDevice(device.id) }
                                .show()
                        }
                    })
                }
                val currentRegistered = registeredDevices.any { it.isCurrentDevice && it.revokedAt == null }
                if (!currentRegistered) {
                    parent.addView(primary(
                        if (deviceRegistrationLoading) "Регистрируем устройство…" else "Зарегистрировать это устройство",
                    ) { registerCurrentDevice() })
                } else {
                    val current = registeredDevices.first { it.isCurrentDevice && it.revokedAt == null }
                    info("Текущее устройство", "Зарегистрировано · ключ " + current.fingerprint.take(16) + "…", "Android Keystore")
                }
                parent.addView(primary(if (devicesLoading) "Обновляем…" else "Обновить список устройств") { loadDevices() })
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
        val pending = pendingRegistration
        if (pending != null) {
            if (authChecking) {
                parent.addView(info("Завершаем регистрацию", "Проверка слов выполнена. Создаём аккаунт и сохраняем защищённую сессию.", "Подождите"))
                return
            }
            parent.addView(hero("Сохраните резервную фразу", "Запишите все 12 слов отдельно. Мы попросим подтвердить три слова, прежде чем завершить создание аккаунта.", "🔐"))
            val wordsCard = vCard()
            pendingRecoveryWords.split(" ").forEachIndexed { index, word ->
                wordsCard.addView(txt((index + 1).toString() + ".  " + word, 15f, c.text, true).apply {
                    setPadding(dp(4), dp(4), dp(4), dp(4))
                })
            }
            parent.addView(wordsCard)
            parent.addView(heading("Проверка резервной фразы"))
            confirmationFields = listOf(2, 4, 10).map { wordNumber ->
                val field = authInput("Введите слово номер " + (wordNumber + 1), false)
                parent.addView(field, LinearLayout.LayoutParams(MATCH, WRAP).apply { bottomMargin = dp(8) })
                field
            }
            parent.addView(primary("Подтвердить и создать аккаунт") { confirmRegistrationWords() })
            parent.addView(linkText("Отменить регистрацию") {
                pendingRegistration?.let { SkyNativeRegistrationRepository(this).cancel(it) }
                pendingRegistration = null
                pendingRecoveryWords = ""
                registrationMode = false
                authMessage = null
                render()
            })
            authMessage?.let { parent.addView(info("Проверка", it, "SKY")) }
            return
        }

        parent.addView(hero("Добро пожаловать в SKY", "Ваши сообщения и аккаунт защищены. Войдите или создайте аккаунт.", "☁"))
        if (authChecking) {
            parent.addView(info("Проверяем аккаунт", "Проверяем сохранённую защищённую сессию.", "Безопасный вход"))
            return
        }

        val title = when {
            recoveryMode -> "Восстановление доступа"
            registrationMode -> "Создание аккаунта"
            else -> "Вход в аккаунт"
        }
        parent.addView(heading(title))
        val loginInput = authInput(if (registrationMode) "Логин (3–32 символа)" else "Логин аккаунта", false).also {
            it.setText(loginValue)
        }
        loginField = loginInput
        parent.addView(loginInput, LinearLayout.LayoutParams(MATCH, WRAP).apply { bottomMargin = dp(9) })

        if (registrationMode) {
            val nameInput = authInput("Ваше имя", false).also { it.setText(nameValue) }
            nameField = nameInput
            parent.addView(nameInput, LinearLayout.LayoutParams(MATCH, WRAP).apply { bottomMargin = dp(9) })
            val phoneInput = authInput("Номер телефона (необязательно)", false).also {
                it.inputType = android.text.InputType.TYPE_CLASS_PHONE
                it.setText(phoneValue)
            }
            phoneField = phoneInput
            parent.addView(phoneInput, LinearLayout.LayoutParams(MATCH, WRAP).apply { bottomMargin = dp(9) })
            val passwordInput = authInput("Придумайте пароль", true)
            secretField = passwordInput
            parent.addView(passwordInput, LinearLayout.LayoutParams(MATCH, WRAP).apply { bottomMargin = dp(9) })
            parent.addView(info("Приватность номера", "Если укажете номер, он будет зашифрован в приватном профиле и не отправится в открытом виде.", "Защита данных"))
            parent.addView(primary("Продолжить регистрацию") { performRegistration() })
            parent.addView(linkText("Уже есть аккаунт? Войти") {
                registrationMode = false
                authMessage = null
                render()
            })
        } else if (recoveryMode) {
            val recoveryInput = authInput("12 английских слов через пробел", false).apply {
                minLines = 3
                gravity = Gravity.TOP
            }
            secretField = recoveryInput
            parent.addView(recoveryInput, LinearLayout.LayoutParams(MATCH, WRAP).apply { bottomMargin = dp(9) })
            parent.addView(primary("Восстановить аккаунт") { performRecovery() })
            parent.addView(linkText("Вернуться ко входу") {
                recoveryMode = false
                authMessage = null
                render()
            })
        } else {
            val passwordInput = authInput("Пароль", true)
            secretField = passwordInput
            parent.addView(passwordInput, LinearLayout.LayoutParams(MATCH, WRAP).apply { bottomMargin = dp(9) })
            parent.addView(primary("Войти") { performLogin() })
            parent.addView(linkText("Забыли пароль? Восстановить по 12 словам") {
                recoveryMode = true
                authMessage = null
                render()
            })
            parent.addView(linkText("Создать новый аккаунт") {
                registrationMode = true
                nameValue = ""
                phoneValue = ""
                authMessage = null
                render()
            })
        }
        authMessage?.let { parent.addView(info("Не удалось выполнить действие", it, "Проверка")) }
    }

    private fun authInput(hintText: String, password: Boolean): android.widget.EditText =
        android.widget.EditText(this).apply {
            hint = hintText
            if (password) inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD
            setSingleLine(!hintText.startsWith("12 "))
            setTextColor(c.text)
            setHintTextColor(c.muted)
            setPadding(dp(15), dp(13), dp(15), dp(13))
            background = rounded(c.card, 14)
            textSize = 15f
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
                    if (current != null) prepareNotifications(current)
                    if (account != null) {
                        loadConversations()
                        loadStories()
                    }
                    openPendingPushConversation()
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


    private fun performRegistration() {
        loginValue = loginField?.text?.toString()?.trim().orEmpty()
        nameValue = nameField?.text?.toString()?.trim().orEmpty()
        phoneValue = phoneField?.text?.toString()?.trim().orEmpty()
        val password = secretField?.text?.toString()?.toCharArray() ?: charArrayOf()
        secretField?.text?.clear()
        if (loginValue.isBlank() || nameValue.isBlank() || password.isEmpty()) {
            password.fill('\u0000')
            authMessage = "Заполните логин, имя и пароль."
            render()
            return
        }
        authChecking = true
        authMessage = null
        render()
        worker.execute {
            try {
                val pending = SkyNativeRegistrationRepository(this).begin(
                    login = loginValue,
                    displayName = nameValue,
                    password = password,
                    privatePhone = phoneValue.takeIf { it.isNotBlank() },
                    phoneSource = "manual",
                )
                runOnUiThread {
                    if (isFinishing || isDestroyed) {
                        SkyNativeRegistrationRepository(this).cancel(pending)
                        return@runOnUiThread
                    }
                    pendingRegistration = pending
                    pendingRecoveryWords = pending.recoveryPhrase
                    authChecking = false
                    registrationMode = false
                    authMessage = null
                    render()
                }
            } catch (error: Exception) {
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    authChecking = false
                    authMessage = error.message ?: "Не удалось начать регистрацию."
                    render()
                }
            }
        }
    }

    private fun confirmRegistrationWords() {
        val pending = pendingRegistration ?: return
        val words = pendingRecoveryWords.split(" ")
        val positions = listOf(2, 4, 10)
        val entered = confirmationFields.map { it.text.toString().trim().lowercase() }
        val matches = positions.indices.all { index ->
            entered[index] == words[positions[index]]
        }
        if (!matches) {
            authMessage = "Одно или несколько слов не совпадают. Проверьте номера слов и повторите."
            render()
            return
        }
        authChecking = true
        authMessage = null
        render()
        worker.execute {
            try {
                val createdAccount = SkyNativeRegistrationRepository(this).complete(pending)
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    account = createdAccount
                    prepareNotifications(createdAccount)
                    pendingRegistration = null
                    pendingRecoveryWords = ""
                    loginValue = ""
                    authChecking = false
                    authMessage = null
                    render()
                    loadConversations()
                    loadStories()
                }
            } catch (error: Exception) {
                runOnUiThread {
                    if (isFinishing || isDestroyed) { pending.close(); return@runOnUiThread }
                    authChecking = false
                    authMessage = error.message ?: "Не удалось завершить регистрацию."
                    render()
                }
            }
        }
    }

    private fun performLogin() {
        val login = loginField?.text?.toString()?.trim().orEmpty()
        loginValue = login
        val password = secretField?.text?.toString()?.toCharArray() ?: charArrayOf()
        secretField?.text?.clear()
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
                    prepareNotifications(result.account)
                    authChecking = false
                    recoveryMode = false
                    registrationMode = false
                    authMessage = if (result.recoveryConfigured) null else "В аккаунте ещё не настроено восстановление. Не выходите, пока не сохраните резервную фразу."
                    render()
                    loadConversations()
                    loadStories()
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
        loginValue = login
        val phrase = secretField?.text?.toString().orEmpty()
        secretField?.text?.clear()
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
                    prepareNotifications(result.account)
                    authChecking = false
                    recoveryMode = false
                    registrationMode = false
                    authMessage = null
                    render()
                    loadConversations()
                    loadStories()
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
    private fun openSettings(page: String) {
        tab = Tab.SETTINGS
        settingsPage = page
        render()
        if (page == "Устройства") loadDevices()
    }

    private fun loadDevices() {
        val currentAccount = account ?: return
        if (devicesLoading) return
        devicesLoading = true
        devicesError = null
        render()
        worker.execute {
            try {
                val result = SkyNativeDeviceRegistrationRepository(this).listDevices(currentAccount.id)
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    registeredDevices = result
                    devicesLoading = false
                    render()
                }
            } catch (error: Exception) {
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    devicesLoading = false
                    devicesError = error.message ?: "Не удалось получить список устройств."
                    render()
                }
            }
        }
    }

    private fun registerCurrentDevice() {
        val currentAccount = account ?: return
        if (deviceRegistrationLoading) return
        deviceRegistrationLoading = true
        devicesError = null
        render()
        worker.execute {
            try {
                val repository = SkyNativeDeviceRegistrationRepository(this)
                repository.ensureRegistered(currentAccount.id)
                val result = repository.listDevices(currentAccount.id)
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    registeredDevices = result
                    deviceRegistrationLoading = false
                    devicesLoading = false
                    render()
                }
            } catch (error: Exception) {
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    deviceRegistrationLoading = false
                    devicesError = error.message ?: "Не удалось зарегистрировать это устройство."
                    render()
                }
            }
        }
    }

    private fun revokeRegisteredDevice(deviceId: String) {
        val currentAccount = account ?: return
        if (devicesLoading) return
        devicesLoading = true
        devicesError = null
        render()
        worker.execute {
            try {
                SkyNativeDeviceRegistrationRepository(this).revokeDevice(currentAccount.id, deviceId)
                val result = SkyNativeDeviceRegistrationRepository(this).listDevices(currentAccount.id)
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    registeredDevices = result
                    devicesLoading = false
                    render()
                }
            } catch (error: Exception) {
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    devicesLoading = false
                    devicesError = error.message ?: "Не удалось отозвать устройство."
                    render()
                }
            }
        }
    }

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

    private fun initializeMlsStore() {
        val currentAccount = account ?: return
        if (mlsStoreLoading) return
        mlsStoreLoading = true
        mlsStoreError = null
        render()
        worker.execute {
            try {
                val status = SkyNativeMlsStoreManager(this).ensureReady(currentAccount.id)
                runOnUiThread {
                    mlsStoreLoading = false
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    mlsStoreStatus = if (status.created) {
                        "Создано новое зашифрованное хранилище MLS SQLCipher. Набор шифров: 0x0001. Ключ подписи устройства будет подключён отдельно."
                    } else {
                        "Существующее зашифрованное хранилище MLS проверено без смены идентичности. Набор шифров: 0x0001."
                    }
                    mlsStoreError = null
                    render()
                }
            } catch (error: Exception) {
                runOnUiThread {
                    mlsStoreLoading = false
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    mlsStoreError = when (error.message) {
                        "native_mls_device_identity_missing" -> "Сначала зарегистрируй это устройство в разделе «Устройства»."
                        "native_mls_account_master_key_unavailable" -> "Не удалось восстановить ключ аккаунта. Локальные данные не изменялись."
                        "storage_marker_missing_or_unreadable", "storage_format_version_unsupported" ->
                            "Файл хранилища существует, но не прошёл проверку. Он сохранён без изменений."
                        "sqlcipher_unavailable" -> "Сборка SQLCipher недоступна на этом устройстве."
                        "mls_signing_identity_metadata_missing",
                        "mls_signing_identity_not_initialized",
                        "mls_signing_identity_private_key_missing",
                        "mls_signing_identity_public_key_invalid",
                        "mls_signing_identity_mismatch" ->
                            "Ключ подписи MLS отсутствует или повреждён. Новый ключ автоматически не создавался; данные сохранены."
                        else -> "Проверка не прошла. Существующий файл и ключи не удалялись."
                    }
                    render()
                }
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
    companion object {
        const val EXTRA_PUSH_CONVERSATION_ID = "sky.push.conversation_id"
        const val EXTRA_PUSH_MESSAGE_ID = "sky.push.message_id"
        private const val NOTIFICATION_PERMISSION_REQUEST = 708
        private val UUID_PATTERN = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$")
        private const val MATCH = ViewGroup.LayoutParams.MATCH_PARENT
        private const val WRAP = ViewGroup.LayoutParams.WRAP_CONTENT
    }
}
