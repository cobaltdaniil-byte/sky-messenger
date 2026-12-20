package com.sky.messenger.android

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.IntentFilter
import android.content.ClipData
import android.content.ClipboardManager
import android.net.Uri
import android.provider.ContactsContract
import android.provider.MediaStore
import android.graphics.Color
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.MediaMetadataRetriever
import android.media.MediaPlayer
import android.media.MediaRecorder
import android.media.AudioAttributes
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.Build
import android.os.Handler
import android.os.SystemClock
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import android.widget.EditText
import android.widget.HorizontalScrollView
import android.widget.ImageView
import android.widget.FrameLayout
import android.widget.VideoView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.text.InputType
import android.text.Editable
import android.text.TextWatcher
import android.text.SpannableString
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.util.Base64
import android.view.inputmethod.InputMethodManager
import android.widget.Toast
import android.widget.Spinner
import android.widget.ArrayAdapter
import android.widget.PopupMenu
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions
import com.google.mlkit.vision.codescanner.GmsBarcodeScanning
import com.google.mlkit.vision.barcode.common.Barcode
import org.json.JSONObject
import org.json.JSONArray
import org.webrtc.SurfaceViewRenderer
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID
import java.util.concurrent.Executors

/** Native-only SKY shell. No WebView, Capacitor, or browser assets. */
class MainActivity : Activity() {
    private enum class Tab { CHATS, GROUPS, CALLS, BOTS, CONTACTS, SETTINGS }
    private enum class ChatsFilter { COMMON, BOTS, GROUPS }
    private data class Colors(val bg: Int, val card: Int, val text: Int, val muted: Int, val accent: Int, val soft: Int, val status: Int)
    private data class IncomingNotice(
        val conversationId: String,
        val messageId: String,
        val senderName: String?,
    )
    private data class VisibleConversationHistory(
        val messages: List<SkyNativeCloudMessage>,
        val oldestRemoteMessageAt: Long?,
        val hasMoreRemoteMessages: Boolean,
    )
    private data class VoiceMessagePayload(
        val durationMs: Long,
        val encodedAudio: String?,
        val conversationId: String? = null,
        val clientMessageId: String? = null,
        val contentType: String = "audio/webm",
        val sizeBytes: Int? = null,
        val localFile: java.io.File? = null,
        val waveformSamples: List<Int> = emptyList(),
    )

    private data class VoicePlaybackControls(
        val root: LinearLayout,
        val button: SkyVoicePlayPauseButton,
        val waveform: SkyVoiceWaveformView,
        val timer: TextView,
        val payload: VoiceMessagePayload,
    )

    private val worker = Executors.newSingleThreadExecutor()
    private val prefs by lazy { getSharedPreferences("sky_native_preferences_v1", MODE_PRIVATE) }
    private var tab = Tab.CHATS
    private var chatsFilter = ChatsFilter.COMMON
    private var settingsPage: String? = null
    private var theme = "sky"
    private var serverStatus = "Проверяем соединение…"
    private var conversations: List<SkyNativeConversation> = emptyList()
    private var selectedConversation: SkyNativeConversation? = null
    private var selectedContactProfile: SkyNativeContactProfile? = null
    private var cloudMessages: List<SkyNativeCloudMessage> = emptyList()
    private var groupMembersByPublicId: Map<String, SkyNativeGroupMember> = emptyMap()
    private var historyCursor: Long? = null
    private var historyHasMore = false
    private var historyLoadingOlder = false
    private var historyHasLoadedOlder = false
    private var messageDraft = ""
    private var conversationLoadError: String? = null
    private var activeComposerInput: EditText? = null
    private var composerImeVisible = false
    private var composerFocusRestorePending = false
    private var voiceRecording = false
    private var voiceRecorder: MediaRecorder? = null
    private var voiceRecordingFile: java.io.File? = null
    private var voiceRecordingStartedAt = 0L
    private var voiceRecordingConversationId: String? = null
    private var pendingVoiceConversationId: String? = null
    private var voiceMicButtonView: FrameLayout? = null
    private var voiceMicRingView: View? = null
    private var voiceMicIconView: ImageView? = null
    private var voiceMicTimerView: TextView? = null
    private var activeComposerSendButton: View? = null
    private var voiceRecordingUiTask: Runnable? = null
    private val voiceRecordingWaveformSamples = mutableListOf<Int>()
    private var pendingVoicePreviewFile: java.io.File? = null
    private var pendingVoicePreviewConversationId: String? = null
    private var pendingVoicePreviewDurationMs = 0L
    private var pendingVoicePreviewSamples: List<Int> = emptyList()
    private var voicePreviewLoading = false
    private var suppressVoiceMicClick = false
    private var activeVoicePlayer: MediaPlayer? = null
    private var activeVoiceFile: java.io.File? = null
    private var activeVoiceControls: VoicePlaybackControls? = null
    private var activeVoicePlayerPrepared = false
    private var activeVoicePlaybackDurationMs = 0L
    private var pendingVoiceSeekPositionMs = 0L
    private var voicePlaybackUiTask: Runnable? = null
    private var voicePlaybackRequestId = 0
    private var contacts: List<SkyNativeContact> = emptyList()
    private var ownProfile: SkyNativeOwnProfile? = null
    private var ownProfileAvatar: Bitmap? = null
    private var conversationAvatarBitmap: Bitmap? = null
    private var conversationAvatarPublicId: String? = null
    private var conversationAvatarLoadingFor: String? = null
    private val chatListAvatarBitmaps = mutableMapOf<String, Bitmap>()
    private val chatListAvatarRequests = mutableSetOf<String>()
    private val observedMessageIdsByConversation = mutableMapOf<String, MutableSet<String>>()
    private val announcedMessageIds = linkedSetOf<String>()
    private val latestMessageAtByConversation = mutableMapOf<String, Long>()
    private val unreadMessageCounts = mutableMapOf<String, Int>()
    private var unreadStateAccountId: String? = null
    private var mainContentScrollY = 0
    private var incomingPollInFlight = false
    private var foregroundReceiverRegistered = false
    private var activityResumed = false
    private var ownProfileLoading = false
    private var ownProfileLoaded = false
    private var ownProfileError: String? = null
    private var ownedBots: List<SkyNativeBot> = emptyList()
    private var publicBots: List<SkyNativePublicBot> = emptyList()
    private var botChats: List<SkyNativeBotChat> = emptyList()
    private var botsLoading = false
    private var botsError: String? = null
    private var selectedBotChat: SkyNativeBotChat? = null
    private var botFatherOpen = false
    private var botMessages: List<SkyNativeBotMessage> = emptyList()
    private var botMessageDraft = ""
    private var botChatLoading = false
    private var stories: List<SkyNativeStory> = emptyList()
    private val storyPreviewBitmaps = mutableMapOf<String, Bitmap>()
    private val storyPreviewTexts = mutableMapOf<String, String>()
    private val storyPreviewRequests = mutableSetOf<String>()
    private var storiesLoading = false
    private var storiesError: String? = null
    private var pendingPushConversationId: String? = null
    private var pendingStoryMediaKind: String? = null
    private var registeredDevices: List<SkyNativeRegisteredDevice> = emptyList()
    private var callManager: SkyNativeCallManager? = null
    private var callSignalingPreparing = false
    private var pendingOutgoingCall: Triple<String, String, String>? = null
    private var pendingIncomingCallAccept = false
    private var callDialog: AlertDialog? = null
    private var callDialogIncoming = false
    private var callStatusView: TextView? = null
    private var callMuteButton: TextView? = null
    private var callSpeakerButton: TextView? = null
    private var callCameraButton: TextView? = null
    private var localCallRenderer: SurfaceViewRenderer? = null
    private var remoteCallRenderer: SurfaceViewRenderer? = null
    private var currentCallUiState: SkyNativeCallUiState? = null
    private var devicesLoading = false
    private var deviceRegistrationLoading = false
    private var devicesError: String? = null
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
    private val mainHandler = Handler(Looper.getMainLooper())
    private val systemBackCallback = OnBackInvokedCallback { handleBackNavigation() }
    private val foregroundMessageReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            val conversationId = intent?.getStringExtra(EXTRA_PUSH_CONVERSATION_ID) ?: return
            val messageId = intent.getStringExtra(EXTRA_PUSH_MESSAGE_ID) ?: return
            if (!UUID_PATTERN.matches(conversationId) || !UUID_PATTERN.matches(messageId)) return
            val conversation = conversations.firstOrNull { it.id == conversationId }
                ?: selectedConversation?.takeIf { it.id == conversationId }
            announceIncomingMessage(
                conversationId,
                messageId,
                conversation?.otherDisplayName ?: conversation?.groupName,
            )
            pollIncomingMessages()
        }
    }
    private val incomingMessageRefreshTask = object : Runnable {
        override fun run() {
            if (activityResumed && !isFinishing && !isDestroyed) {
                if (account != null) pollIncomingMessages()
                mainHandler.postDelayed(this, 5_000L)
            }
        }
    }
    private val storyRefreshTask = object : Runnable {
        override fun run() {
            if (account != null && !isFinishing && !isDestroyed) loadStories()
            if (!isFinishing && !isDestroyed) mainHandler.postDelayed(this, 90_000L)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        theme = prefs.getString("theme", "sky") ?: "sky"
        pendingPushConversationId = intent?.getStringExtra(EXTRA_PUSH_CONVERSATION_ID)
        onBackInvokedDispatcher.registerOnBackInvokedCallback(
            OnBackInvokedDispatcher.PRIORITY_DEFAULT,
            systemBackCallback,
        )
        render()
        checkAccount()
    }

    override fun onResume() {
        super.onResume()
        activityResumed = true
        registerReceiver(
            foregroundMessageReceiver,
            IntentFilter(ACTION_FOREGROUND_MESSAGE),
            Context.RECEIVER_NOT_EXPORTED,
        )
        foregroundReceiverRegistered = true
        isInForeground = true
        mainHandler.removeCallbacks(storyRefreshTask)
        mainHandler.removeCallbacks(incomingMessageRefreshTask)
        if (account != null) {
            loadStories()
            pollIncomingMessages()
        }
        mainHandler.postDelayed(storyRefreshTask, 90_000L)
        mainHandler.postDelayed(incomingMessageRefreshTask, 1_500L)
    }

    override fun onPause() {
        activityResumed = false
        isInForeground = false
        releaseVoicePlayback()
        mainHandler.removeCallbacks(storyRefreshTask)
        mainHandler.removeCallbacks(incomingMessageRefreshTask)
        if (foregroundReceiverRegistered) {
            try { unregisterReceiver(foregroundMessageReceiver) } catch (_: Exception) { }
            foregroundReceiverRegistered = false
        }
        super.onPause()
    }

    override fun onDestroy() {
        activityResumed = false
        isInForeground = false
        mainHandler.removeCallbacks(storyRefreshTask)
        mainHandler.removeCallbacks(incomingMessageRefreshTask)
        if (foregroundReceiverRegistered) {
            try { unregisterReceiver(foregroundMessageReceiver) } catch (_: Exception) { }
            foregroundReceiverRegistered = false
        }
        onBackInvokedDispatcher.unregisterOnBackInvokedCallback(systemBackCallback)
        cancelVoiceRecording()
        releaseVoicePlayback()
        if (!authChecking) pendingRegistration?.close()
        pendingRecoveryWords = ""
        ownProfileAvatar?.recycle()
        ownProfileAvatar = null
        conversationAvatarBitmap?.recycle()
        conversationAvatarBitmap = null
        chatListAvatarBitmaps.values.forEach { it.recycle() }
        chatListAvatarBitmaps.clear()
        chatListAvatarRequests.clear()
        callManager?.detachVideoRenderers()
        callManager?.dispose()
        callManager = null
        worker.shutdownNow()
        super.onDestroy()
    }

    @Deprecated("Use Activity Result APIs on newer Android versions")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (resultCode != RESULT_OK) return
        if (requestCode == PHONEBOOK_CONTACT_PICK_REQUEST) {
            data?.data?.let { handlePhoneBookContactPick(it) }
            return
        }
        val uri = data?.data ?: return
        if (requestCode == PROFILE_AVATAR_REQUEST) {
            publishProfileAvatar(uri)
            return
        }
        if (requestCode != STORY_MEDIA_REQUEST) return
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

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray,
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == NOTIFICATION_PERMISSION_REQUEST) {
            val granted = grantResults.isNotEmpty() &&
                grantResults.all { it == android.content.pm.PackageManager.PERMISSION_GRANTED }
            if (granted) {
                account?.let { SkyNativeFirebaseMessaging.register(this, it.id) }
            } else {
                Toast.makeText(
                    this,
                    "Системные уведомления отключены. Разрешите их в настройках Android для SKY.",
                    Toast.LENGTH_LONG,
                ).show()
            }
            return
        }
        if (requestCode == VOICE_RECORD_PERMISSION_REQUEST) {
            val conversationId = pendingVoiceConversationId
            pendingVoiceConversationId = null
            val granted = grantResults.isNotEmpty() &&
                grantResults.all { it == android.content.pm.PackageManager.PERMISSION_GRANTED }
            if (granted && conversationId != null) {
                Toast.makeText(this, "Доступ к микрофону включён. Удерживай кнопку микрофона, чтобы начать запись.", Toast.LENGTH_LONG).show()
            } else {
                Toast.makeText(this, "Для голосового сообщения нужен доступ к микрофону.", Toast.LENGTH_LONG).show()
            }
            return
        }
        if (requestCode != CALL_PERMISSION_REQUEST) return
        val granted = grantResults.isNotEmpty() &&
            grantResults.all { it == android.content.pm.PackageManager.PERMISSION_GRANTED }
        if (!granted) {
            pendingOutgoingCall = null
            pendingIncomingCallAccept = false
            Toast.makeText(this, "Для звонка нужны доступы к микрофону и камере.", Toast.LENGTH_LONG).show()
            return
        }
        if (pendingIncomingCallAccept) {
            pendingIncomingCallAccept = false
            ensureCallManager().acceptIncoming()
            return
        }
        val pending = pendingOutgoingCall ?: return
        pendingOutgoingCall = null
        startCallWhenConnected(pending.first, pending.second, pending.third, 10)
    }


    @Deprecated("The Android 13+ back dispatcher is registered in onCreate.")
    override fun onBackPressed() {
        handleBackNavigation()
    }

    private fun handleBackNavigation() {
        when {
            settingsPage != null -> {
                settingsPage = null
                render()
            }
            selectedContactProfile != null -> {
                selectedContactProfile = null
                render()
            }
            botFatherOpen -> {
                botFatherOpen = false
                render()
            }
            selectedBotChat != null -> {
                selectedBotChat = null
                botMessages = emptyList()
                tab = Tab.CHATS
                chatsFilter = ChatsFilter.BOTS
                render()
            }
            selectedConversation != null -> closeConversationToChats()
            tab != Tab.CHATS || chatsFilter != ChatsFilter.COMMON -> {
                tab = Tab.CHATS
                chatsFilter = ChatsFilter.COMMON
                render()
                loadConversations()
            }
            else -> finish()
        }
    }

    private fun closeConversationToChats() {
        cancelVoiceRecording()
        releaseVoicePlayback()
        selectedConversation = null
        cloudMessages = emptyList()
        groupMembersByPublicId = emptyMap()
        messageDraft = ""
        conversationLoadError = null
        historyCursor = null
        historyHasMore = false
        historyLoadingOlder = false
        historyHasLoadedOlder = false
        selectedContactProfile = null
        selectedBotChat = null
        tab = Tab.CHATS
        chatsFilter = ChatsFilter.COMMON
        render()
        loadConversations()
    }

    private fun palette(): Colors = when (theme) {
        "dark" -> Colors(Color.rgb(15,23,35), Color.rgb(26,38,55), Color.rgb(240,246,253), Color.rgb(158,175,194), Color.rgb(94,169,255), Color.rgb(37,68,103), Color.rgb(15,23,35))
        "light" -> Colors(Color.rgb(249,251,254), Color.WHITE, Color.rgb(29,44,62), Color.rgb(111,128,148), Color.rgb(43,125,219), Color.rgb(228,240,255), Color.rgb(249,251,254))
        else -> Colors(Color.rgb(241,247,255), Color.WHITE, Color.rgb(25,43,65), Color.rgb(105,125,149), Color.rgb(43,133,230), Color.rgb(220,237,255), Color.rgb(241,247,255))
    }

    private fun render() {
        if (selectedConversation != null &&
            activeComposerInput?.hasFocus() == true &&
            composerImeVisible) {
            composerFocusRestorePending = true
        }
        c = palette()
        window.statusBarColor = c.status
        window.navigationBarColor = c.card
        window.decorView.systemUiVisibility = if (theme == "dark") 0 else View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR or View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(c.bg)
            // Android 15+ enforces edge-to-edge for this target SDK.
            // Keep SKY content clear of system bars with a compact 15dp top offset.
            setOnApplyWindowInsetsListener { view, insets ->
                val systemBars = insets.getInsets(
                    WindowInsets.Type.statusBars() or WindowInsets.Type.navigationBars()
                )
                val imeInsets = insets.getInsets(WindowInsets.Type.ime())
                composerImeVisible = insets.isVisible(WindowInsets.Type.ime())
                view.setPadding(
                    0,
                    systemBars.top,
                    0,
                    maxOf(systemBars.bottom, if (composerImeVisible) imeInsets.bottom else 0),
                )
                insets
            }
        }
        if (account != null) root.addView(header())

        val activeConversation = selectedConversation?.takeIf {
            selectedContactProfile == null && settingsPage == null && selectedBotChat == null
        }
        if (activeConversation == null) {
            activeComposerInput = null
            activeComposerSendButton = null
            voiceMicButtonView = null
            voiceMicRingView = null
            voiceMicIconView = null
            voiceMicTimerView = null
        }
        if (account != null && activeConversation != null) {
            // Telegram-style conversation layout: history scrolls independently,
            // while the composer stays fixed at the bottom.
            val messagesScroll = ScrollView(this).apply {
                isFillViewport = true
                isVerticalScrollBarEnabled = false
                overScrollMode = View.OVER_SCROLL_NEVER
                setPadding(dp(12), dp(6), dp(12), dp(8))
                clipToPadding = false
            }
            val messageBody = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
            conversationScreen(messageBody, activeConversation)
            messagesScroll.addView(messageBody)
            root.addView(messagesScroll, LinearLayout.LayoutParams(MATCH, 0, 1f))
            messagesScroll.post { messagesScroll.fullScroll(View.FOCUS_DOWN) }
            root.addView(conversationComposer(activeConversation))
        } else {
            val restoreY = mainContentScrollY
            val scroll = ScrollView(this).apply {
                isFillViewport = true
                isVerticalScrollBarEnabled = false
                overScrollMode = View.OVER_SCROLL_NEVER
                setPadding(dp(18), dp(8), dp(18), dp(18))
                clipToPadding = false
                setOnScrollChangeListener { _, _, y, _, _ -> mainContentScrollY = y }
            }
            val body = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
            if (account == null) authScreen(body)
            else if (settingsPage != null) settingsDetail(body, settingsPage!!)
            else if (selectedContactProfile != null) contactProfileScreen(body, selectedContactProfile!!)
            else if (botFatherOpen) botFatherScreen(body)
            else if (selectedBotChat != null) botChatScreen(body, selectedBotChat!!)
            else when (tab) {
                Tab.CHATS -> chats(body)
                Tab.GROUPS -> groups(body)
                Tab.CALLS -> calls(body)
                Tab.BOTS -> bots(body)
                Tab.CONTACTS -> contactList(body)
                Tab.SETTINGS -> settings(body)
            }
            scroll.addView(body)
            root.addView(scroll, LinearLayout.LayoutParams(MATCH, 0, 1f))
            scroll.post {
                val maxY = ((scroll.getChildAt(0)?.height ?: 0) - scroll.height).coerceAtLeast(0)
                scroll.scrollTo(0, restoreY.coerceAtMost(maxY))
            }
            if (account != null && selectedConversation == null) root.addView(bottomBar())
        }
        setContentView(root)
        if (composerFocusRestorePending && selectedConversation != null && !loading) {
            activeComposerInput?.post {
                val input = activeComposerInput
                if (input != null && input.isEnabled && selectedConversation != null && !isFinishing && !isDestroyed) {
                    input.requestFocus()
                    input.setSelection(input.text?.length ?: 0)
                    (getSystemService(INPUT_METHOD_SERVICE) as? InputMethodManager)
                        ?.showSoftInput(input, InputMethodManager.SHOW_IMPLICIT)
                }
                composerFocusRestorePending = false
            }
        }
    }

    private fun header(): View {
        val row = LinearLayout(this).apply {
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(18), dp(12), dp(16), dp(10))
        }
        if (settingsPage != null) {
            row.addView(headerAction("‹") { settingsPage = null; render() })
            row.addView(txt(settingsPage!!, 20f, c.text, true), LinearLayout.LayoutParams(0, WRAP, 1f))
            return row
        }
        if (selectedContactProfile != null) {
            row.addView(headerAction("‹") { selectedContactProfile = null; render() })
            row.addView(txt("Профиль", 20f, c.text, true), LinearLayout.LayoutParams(0, WRAP, 1f))
            val more = headerAction("⋯") { }
            more.setOnClickListener { showContactProfileMenu(more, selectedContactProfile!!) }
            row.addView(more)
            return row
        }
        if (botFatherOpen) {
            row.addView(headerAction("‹") { botFatherOpen = false; render() })
            row.addView(txt("BotFather", 20f, c.text, true), LinearLayout.LayoutParams(0, WRAP, 1f))
            row.addView(headerAction("＋") { showCreateBotDialog() })
            return row
        }
        if (selectedBotChat != null) {
            row.addView(headerAction("‹") {
                selectedBotChat = null
                botMessages = emptyList()
                chatsFilter = ChatsFilter.BOTS
                render()
            })
            row.addView(txt(selectedBotChat!!.botName, 20f, c.text, true), LinearLayout.LayoutParams(0, WRAP, 1f))
            return row
        }
        val conversation = selectedConversation
        if (conversation != null) {
            row.setPadding(dp(10), dp(7), dp(10), dp(7))
            row.setBackgroundColor(c.card)
            row.elevation = dp(2).toFloat()
            row.addView(iconAction(R.drawable.ic_action_back, "Назад к общим чатам") {
                closeConversationToChats()
            })
            val name = conversation.groupName ?: conversation.otherDisplayName ?: conversation.otherPublicId ?: "Переписка"
            val identity = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(3), dp(2), dp(2), dp(2))
                setOnClickListener {
                    if (conversation.kind == "direct" && !conversation.otherPublicId.isNullOrBlank()) {
                        showContactProfile(conversation.otherPublicId!!)
                    } else if (conversation.kind == "group") showGroupManager(conversation)
                }
            }
            val avatar = if (conversation.kind == "direct") {
                val peerId = conversation.otherPublicId
                (if (peerId == conversationAvatarPublicId) conversationAvatarBitmap else null)
                    ?: peerId?.let { chatListAvatarBitmaps[it] }
            } else null
            identity.addView(
                if (conversation.kind == "direct") storyRingAvatar(name, avatar, 42, hasUnseenStory(conversation.otherPublicId))
                else conversationAvatarView(name, avatar, 42),
            )
            val titleColumn = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(dp(10), dp(1), dp(3), dp(1))
            }
            val nameView = txt(name, 16f, c.text, true)
            if (conversation.kind == "direct") nameView.text = verifiedName(name, conversation.otherVerified == true)
            titleColumn.addView(nameView)
            val subtitle = if (conversation.kind == "direct") {
                "SKY ID · " + (conversation.otherPublicId ?: "—")
            } else {
                conversation.memberCount.toString() + " участников"
            }
            titleColumn.addView(txt(subtitle, 11f, c.muted, false))
            identity.addView(titleColumn, LinearLayout.LayoutParams(0, WRAP, 1f))
            row.addView(identity, LinearLayout.LayoutParams(0, WRAP, 1f))
            if (conversation.kind == "direct") {
                row.addView(iconAction(R.drawable.ic_action_phone, "Аудиозвонок") {
                    startCallWithPermissions(conversation.id, name, "audio")
                })
                row.addView(iconAction(R.drawable.ic_action_video, "Видеозвонок") {
                    startCallWithPermissions(conversation.id, name, "video")
                })
            } else {
                row.addView(headerAction("⋯") { showGroupManager(conversation) })
            }
            return row
        }
        val title = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        title.addView(txt("SKY", 10f, c.accent, true))
        val pageTitle = when (tab) {
            Tab.CHATS -> "Чаты"
            Tab.GROUPS -> "Группы"
            Tab.CALLS -> "Звонки"
            Tab.BOTS -> "Боты"
            Tab.CONTACTS -> "Контакты"
            Tab.SETTINGS -> "Настройки"
        }
        title.addView(txt(pageTitle, 23f, c.text, true))
        row.addView(title, LinearLayout.LayoutParams(0, WRAP, 1f))
        if (tab == Tab.CHATS) {
            when (chatsFilter) {
                ChatsFilter.COMMON -> {
                    row.addView(headerAction("⌕") { promptContactSearch() })
                    row.addView(headerAction("＋") { showNewMessageDialog() })
                }
                ChatsFilter.BOTS -> row.addView(headerAction("＋") { showCreateBotDialog() })
                ChatsFilter.GROUPS -> row.addView(headerAction("＋") { showCreateGroupDialog() })
            }
        }
        return row
    }

    private fun bottomBar(): View {
        // Floating Telegram-style navigation capsule with a soft glass-like gradient.
        val frame = FrameLayout(this).apply {
            setPadding(dp(9), dp(2), dp(9), dp(7))
            clipChildren = false
            clipToPadding = false
        }
        val pill = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            setPadding(dp(3), dp(3), dp(3), dp(3))
            background = GradientDrawable(
                GradientDrawable.Orientation.TOP_BOTTOM,
                if (theme == "dark") {
                    intArrayOf(Color.parseColor("#273247"), Color.parseColor("#151D2C"))
                } else {
                    intArrayOf(Color.WHITE, Color.parseColor("#F2F7FF"))
                },
            ).apply {
                cornerRadius = dp(30).toFloat()
                setStroke(dp(1), if (theme == "dark") Color.parseColor("#40506B") else Color.parseColor("#E2EAF7"))
            }
            elevation = dp(16).toFloat()
            clipToOutline = true
        }
        frame.addView(
            pill,
            FrameLayout.LayoutParams(MATCH, WRAP, Gravity.CENTER),
        )
        val items = listOf(
            Triple(Tab.CHATS, R.drawable.ic_nav_chats, "Чаты"),
            Triple(Tab.CALLS, R.drawable.ic_nav_calls, "Звонки"),
            Triple(Tab.CONTACTS, R.drawable.ic_nav_contacts, "Контакты"),
            Triple(Tab.SETTINGS, R.drawable.ic_nav_settings, "Настройки"),
        )
        items.forEach { item ->
            val selected = tab == item.first && settingsPage == null && selectedContactProfile == null && selectedConversation == null && selectedBotChat == null
            val cell = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                gravity = Gravity.CENTER
                setPadding(0, dp(3), 0, dp(3))
                minimumHeight = dp(46)
                background = rounded(if (selected) c.soft else Color.TRANSPARENT, 20)
                setOnClickListener {
                    tab = item.first
                    mainContentScrollY = 0
                    botFatherOpen = false
                    settingsPage = null
                    selectedConversation = null
                    selectedContactProfile = null
                    selectedBotChat = null
                    cloudMessages = emptyList()
                    botMessages = emptyList()
                    conversationLoadError = null
                    render()
                    when (tab) {
                        Tab.CHATS -> loadConversations()
                        Tab.CONTACTS -> loadContacts()
                        else -> Unit
                    }
                }
            }
            val iconHolder = FrameLayout(this).apply {
                clipChildren = false
                clipToPadding = false
            }
            iconHolder.addView(ImageView(this).apply {
                setImageResource(item.second)
                setColorFilter(if (selected) c.accent else c.muted)
                contentDescription = item.third
            }, FrameLayout.LayoutParams(dp(20), dp(20), Gravity.CENTER))
            if (item.first == Tab.CHATS && unreadChatCount() > 0) {
                val badge = unreadBadge(unreadChatCount())
                iconHolder.addView(badge, FrameLayout.LayoutParams(WRAP, dp(17), Gravity.TOP or Gravity.END).apply {
                    topMargin = -dp(3)
                    marginEnd = -dp(5)
                })
            }
            cell.addView(iconHolder, LinearLayout.LayoutParams(dp(24), dp(22)))
            cell.addView(txt(item.third, 9f, if (selected) c.accent else c.muted, selected).apply {
                gravity = Gravity.CENTER
                textAlignment = View.TEXT_ALIGNMENT_CENTER
                includeFontPadding = false
                maxLines = 1
            }, LinearLayout.LayoutParams(MATCH, WRAP))
            pill.addView(cell, LinearLayout.LayoutParams(0, WRAP, 1f))
        }
        return frame
    }

    private fun chats(parent: LinearLayout) {
        storyStrip(parent)
        if (chatsFilter == ChatsFilter.COMMON) requestChatListAvatars()
        parent.addView(chatFilterBar())
        when (chatsFilter) {
            ChatsFilter.COMMON -> {
                parent.addView(heading("Недавние чаты"))
                val directs = conversations.filter { it.kind == "direct" }
                if (directs.isEmpty()) {
                    parent.addView(emptyState("Пока нет переписок", "Найди человека по SKY ID, чтобы начать общение."))
                } else {
                    directs.forEach { item ->
                        val name = item.otherDisplayName ?: item.otherPublicId ?: "Чат SKY"
                        val id = item.otherPublicId ?: "SKY"
                        parent.addView(chatListConversationRow(item))
                    }
                }
            }
            ChatsFilter.BOTS -> bots(parent)
            ChatsFilter.GROUPS -> groups(parent)
        }
    }

    private fun chatListConversationRow(conversation: SkyNativeConversation): View {
        val name = conversation.otherDisplayName ?: conversation.otherPublicId ?: "Чат SKY"
        val publicId = conversation.otherPublicId
        val card = hCard()
        val avatar = publicId?.let { chatListAvatarBitmaps[it] }
            ?: if (publicId == conversationAvatarPublicId) conversationAvatarBitmap else null
        card.addView(chatListAvatarWithBadge(conversation, 48), LinearLayout.LayoutParams(dp(48), dp(48)))
        val details = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(12), 0, dp(6), 0)
        }
        details.addView(txt(name, 14f, c.text, true).apply {
            text = verifiedName(name, conversation.otherVerified == true)
        })
        details.addView(txt("SKY ID · " + (publicId ?: "—"), 11f, c.muted, false).apply {
            setPadding(0, dp(3), 0, 0)
        })
        card.addView(details, LinearLayout.LayoutParams(0, WRAP, 1f))
        card.addView(txt("›", 20f, c.muted, false))
        card.setOnClickListener { openConversation(conversation) }
        return card
    }

    private fun chatListAvatarWithBadge(conversation: SkyNativeConversation, sizeDp: Int): View {
        val publicId = conversation.otherPublicId
        val avatar = publicId?.let { chatListAvatarBitmaps[it] }
            ?: if (publicId == conversationAvatarPublicId) conversationAvatarBitmap else null
        val frame = FrameLayout(this).apply {
            clipChildren = false
            clipToPadding = false
        }
        frame.addView(
            storyRingAvatar(
                conversation.otherDisplayName ?: "SKY",
                avatar,
                sizeDp,
                hasUnseenStory(publicId),
            ),
            FrameLayout.LayoutParams(dp(sizeDp), dp(sizeDp), Gravity.TOP or Gravity.START),
        )
        val unread = unreadMessageCounts[conversation.id] ?: 0
        if (unread > 0) {
            frame.addView(
                unreadBadge(unread),
                FrameLayout.LayoutParams(WRAP, dp(18), Gravity.BOTTOM or Gravity.END).apply {
                    bottomMargin = -dp(3)
                    marginEnd = -dp(3)
                },
            )
        }
        return frame
    }

    private fun unreadBadge(count: Int): TextView = txt(
        if (count > 99) "99+" else count.toString(),
        9f,
        Color.WHITE,
        true,
    ).apply {
        gravity = Gravity.CENTER
        includeFontPadding = false
        minWidth = dp(18)
        minHeight = dp(17)
        setPadding(dp(4), 0, dp(4), 0)
        background = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            setColor(Color.rgb(235, 55, 66))
            cornerRadius = dp(20).toFloat()
        }
        elevation = dp(3).toFloat()
    }

    private fun chatFilterBar(): View {
        val container = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            setPadding(dp(4), dp(4), dp(4), dp(4))
            background = rounded(c.card, 18)
            layoutParams = LinearLayout.LayoutParams(MATCH, WRAP).apply { bottomMargin = dp(8) }
        }
        val items = listOf(
            ChatsFilter.COMMON to "Общие",
            ChatsFilter.BOTS to "Боты",
            ChatsFilter.GROUPS to "Группы",
        )
        items.forEach { item ->
            val selected = chatsFilter == item.first
            val chip = txt(item.second, 13f, if (selected) c.accent else c.muted, selected).apply {
                gravity = Gravity.CENTER
                setPadding(dp(8), dp(11), dp(8), dp(11))
                background = rounded(if (selected) c.soft else Color.TRANSPARENT, 14)
                setOnClickListener {
                    chatsFilter = item.first
                    mainContentScrollY = 0
                    tab = Tab.CHATS
                    selectedConversation = null
                    selectedContactProfile = null
                    selectedBotChat = null
                    cloudMessages = emptyList()
                    botMessages = emptyList()
                    conversationLoadError = null
                    render()
                    when (chatsFilter) {
                        ChatsFilter.COMMON, ChatsFilter.GROUPS -> loadConversations()
                        ChatsFilter.BOTS -> loadBots()
                    }
                }
            }
            container.addView(chip, LinearLayout.LayoutParams(0, WRAP, 1f))
        }
        return container
    }

    private fun openConversation(conversation: SkyNativeConversation) {
        if (loading) return
        releaseVoicePlayback()
        val accountPublicId = account?.id ?: run {
            conversationLoadError = "Сессия истекла. Войди в аккаунт снова."
            render()
            return
        }
        selectedConversation = conversation
        cloudMessages = emptyList()
        groupMembersByPublicId = emptyMap()
        historyCursor = null
        historyHasMore = false
        historyLoadingOlder = false
        historyHasLoadedOlder = false
        messageDraft = ""
        conversationLoadError = null
        loading = true
        render()
        worker.execute {
            try {
                val repository = SkyNativeMessagingRepository(this)
                val groupProfiles = readGroupMemberProfiles(conversation)
                val history = loadVisibleConversationHistory(repository, accountPublicId, conversation.id)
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
                    cloudMessages = history.messages
                    observedMessageIdsByConversation.getOrPut(conversation.id) { mutableSetOf() }
                        .addAll(history.messages.map { it.id })
                    history.messages.maxOfOrNull { it.createdAt }?.let {
                        latestMessageAtByConversation[conversation.id] = maxOf(
                            latestMessageAtByConversation[conversation.id] ?: 0L,
                            it,
                        )
                    }
                    groupMembersByPublicId = groupProfiles
                    historyCursor = history.oldestRemoteMessageAt
                    historyHasMore = history.hasMoreRemoteMessages
                    historyLoadingOlder = false
                    historyHasLoadedOlder = false
                    conversationLoadError = null
                    render()
                    markConversationLocallyRead(
                        conversation.id,
                        history.messages.maxOfOrNull { it.createdAt } ?: conversation.latestMessageAt ?: 0L,
                    )
                    if (conversation.kind == "direct") loadConversationAvatar(conversation)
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

    private fun loadVisibleConversationHistory(
        repository: SkyNativeMessagingRepository,
        accountPublicId: String,
        conversationId: String,
    ): VisibleConversationHistory {
        val remoteMessages = repository.cloudMessages(conversationId, limit = HISTORY_PAGE_SIZE)
        // Preserve the user's old SQLCipher MLS history without initializing or writing its store.
        val localLegacyMessages = try {
            SkyLegacyMlsHistoryRepository(this).loadExistingLocalHistory(accountPublicId, conversationId)
        } catch (_: Exception) {
            emptyList()
        }
        val localByClientId = localLegacyMessages.associateBy { it.clientMessageId }
        val merged = mergeCloudMessages(
            remoteMessages.filterNot { message ->
                message.legacyEncrypted && localByClientId.containsKey(message.clientMessageId)
            },
            localLegacyMessages.map { message ->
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
            },
        )
        return VisibleConversationHistory(
            messages = merged,
            oldestRemoteMessageAt = remoteMessages.minOfOrNull { it.createdAt },
            hasMoreRemoteMessages = remoteMessages.size == HISTORY_PAGE_SIZE,
        )
    }

    private fun mergeCloudMessages(
        first: List<SkyNativeCloudMessage>,
        second: List<SkyNativeCloudMessage>,
    ): List<SkyNativeCloudMessage> =
        (first + second).distinctBy { it.clientMessageId }
            .sortedWith(compareBy<SkyNativeCloudMessage> { it.createdAt }.thenBy { it.clientMessageId })

    private fun loadOlderConversationMessages(conversation: SkyNativeConversation) {
        if (historyLoadingOlder || !historyHasMore || loading) return
        val before = historyCursor ?: run {
            historyHasMore = false
            render()
            return
        }
        val existingMessages = cloudMessages
        historyLoadingOlder = true
        render()
        worker.execute {
            try {
                val older = SkyNativeMessagingRepository(this).cloudMessages(
                    conversation.id,
                    before = before,
                    limit = HISTORY_PAGE_SIZE,
                )
                val merged = mergeCloudMessages(existingMessages, older)
                val nextCursor = older.minOfOrNull { it.createdAt }
                runOnUiThread {
                    historyLoadingOlder = false
                    if (isFinishing || isDestroyed || selectedConversation?.id != conversation.id) return@runOnUiThread
                    cloudMessages = merged
                    if (older.isEmpty()) {
                        historyHasMore = false
                    } else {
                        historyHasLoadedOlder = true
                        historyCursor = nextCursor ?: before
                        historyHasMore = older.size == HISTORY_PAGE_SIZE
                    }
                    render()
                }
            } catch (_: Exception) {
                runOnUiThread {
                    historyLoadingOlder = false
                    if (isFinishing || isDestroyed || selectedConversation?.id != conversation.id) return@runOnUiThread
                    Toast.makeText(this, "Не удалось загрузить более ранние сообщения.", Toast.LENGTH_SHORT).show()
                    render()
                }
            }
        }
    }

    private fun readGroupMemberProfiles(conversation: SkyNativeConversation): Map<String, SkyNativeGroupMember> {
        if (conversation.kind != "group") return emptyMap()
        return try {
            SkyNativeGroupsRepository(this).info(conversation.id).members.associateBy { it.publicId }
        } catch (_: Exception) {
            emptyMap()
        }
    }

    private fun refreshGroupMemberProfiles(conversation: SkyNativeConversation) {
        if (conversation.kind != "group") return
        worker.execute {
            val profiles = readGroupMemberProfiles(conversation)
            runOnUiThread {
                if (isFinishing || isDestroyed || selectedConversation?.id != conversation.id) return@runOnUiThread
                groupMembersByPublicId = profiles
                render()
            }
        }
    }

    private fun reconcileAfterLiveReconnect() {
        if (isFinishing || isDestroyed || account == null) return
        loadConversations()
        loadStories()
        if (tab == Tab.CONTACTS) loadContacts()
        if (tab == Tab.BOTS || (tab == Tab.CHATS && chatsFilter == ChatsFilter.BOTS)) loadBots()
        selectedConversation?.let {
            if (it.kind == "group") refreshGroupMemberProfiles(it)
            refreshOpenConversationFromLive(it)
        }
    }
    private fun handleNativeLiveEvent(type: String, conversationId: String?) {
        if (isFinishing || isDestroyed || account == null) return
        when (type) {
            "stories.changed" -> loadStories()
            "message.created", "receipt.updated" -> {
                val open = selectedConversation
                if (open != null && conversationId == open.id) refreshOpenConversationFromLive(open)
                else if (tab == Tab.CHATS || tab == Tab.GROUPS) loadConversations()
            }
            "conversation.changed" -> {
                loadConversations()
                selectedConversation?.takeIf { it.kind == "group" }?.let { refreshGroupMemberProfiles(it) }
            }
        }
    }

    private var refreshingOpenConversation = false

    private fun refreshOpenConversationFromLive(conversation: SkyNativeConversation) {
        if (refreshingOpenConversation || selectedConversation?.id != conversation.id) return
        val accountPublicId = account?.id ?: return
        refreshingOpenConversation = true
        worker.execute {
            try {
                val repository = SkyNativeMessagingRepository(this)
                val fresh = loadVisibleConversationHistory(repository, accountPublicId, conversation.id)
                val alreadyLoaded = cloudMessages
                val hadOlderPage = historyHasLoadedOlder
                try { repository.markConversationRead(conversation.id) } catch (_: Exception) { }
                runOnUiThread {
                    refreshingOpenConversation = false
                    if (isFinishing || isDestroyed || selectedConversation?.id != conversation.id) return@runOnUiThread
                    cloudMessages = if (hadOlderPage) mergeCloudMessages(fresh.messages, alreadyLoaded) else fresh.messages
                    if (!hadOlderPage) {
                        historyCursor = fresh.oldestRemoteMessageAt
                        historyHasMore = fresh.hasMoreRemoteMessages
                    }
                    conversationLoadError = null
                    render()
                }
            } catch (_: Exception) {
                runOnUiThread { refreshingOpenConversation = false }
            }
        }
    }

    private fun sendCloudMessage(
        conversation: SkyNativeConversation,
        rawText: String,
        voiceAudio: ByteArray? = null,
        voiceDurationMs: Long? = null,
        voicePreviewFile: java.io.File? = null,
    ) {
        if (loading) {
            voiceAudio?.fill(0)
            return
        }
        val text = rawText
        val isLegacyInlineVoiceMessage = text.startsWith(VOICE_MESSAGE_PREFIX) ||
            text.startsWith(LEGACY_VOICE_MESSAGE_PREFIX)
        if (voiceAudio == null && text.isBlank()) return
        if (voiceAudio == null &&
            ((!isLegacyInlineVoiceMessage && text.length > 12_000) ||
                (isLegacyInlineVoiceMessage && text.length > SkyCloudMessageCrypto.MAX_MESSAGE_LENGTH))) {
            conversationLoadError = "Сообщение слишком длинное. Максимум — 12 000 символов."
            render()
            return
        }
        if (voiceAudio != null &&
            (voiceAudio.isEmpty() || voiceAudio.size > MAX_VOICE_RECORD_BYTES ||
                voiceDurationMs == null || voiceDurationMs < 1_000L ||
                voiceDurationMs > MAX_VOICE_RECORD_DURATION_MS.toLong())) {
            voiceAudio.fill(0)
            conversationLoadError = "Голосовое сообщение не прошло проверку размера или длительности."
            render()
            return
        }
        val accountPublicId = account?.id ?: run {
            voiceAudio?.fill(0)
            conversationLoadError = "Сессия истекла. Войди в аккаунт снова."
            render()
            return
        }
        loading = true
        conversationLoadError = null
        render()
        worker.execute {
            var outgoingText = text
            var voiceMediaId: String? = null
            var voiceContentType: String? = null
            var voiceMediaDurationMs: Long? = null
            var voiceMediaSizeBytes: Int? = null
            try {
                val repository = SkyNativeMessagingRepository(this)
                val config = repository.messageEncryptionConfig()
                val clientMessageId = UUID.randomUUID().toString().replace("-", "")
                val voiceMediaPayload = voiceAudio?.let { audio ->
                    val mediaId = UUID.randomUUID().toString().lowercase()
                    val contentType = "audio/webm"
                    val duration = requireNotNull(voiceDurationMs)
                    val mediaEnvelope = SkyCloudMediaCrypto.encrypt(
                        publicKeyBase64Url = config.publicKey,
                        expectedKeyId = config.keyId,
                        storyId = mediaId,
                        authorPublicId = accountPublicId,
                        assetKind = "content",
                        payload = audio,
                    )
                    voiceMediaId = mediaId
                    voiceContentType = contentType
                    voiceMediaDurationMs = duration
                    voiceMediaSizeBytes = audio.size
                    outgoingText = SkyVoiceMessageFormat.create(
                        mediaId = mediaId,
                        contentType = contentType,
                        durationMs = duration,
                        sizeBytes = audio.size,
                    )
                    JSONObject()
                        .put("mediaId", mediaId)
                        .put("contentType", contentType)
                        .put("durationMs", duration)
                        .put("sizeBytes", audio.size)
                        .put("envelope", mediaEnvelope)
                }
                val envelope = SkyCloudMessageCrypto.encrypt(
                    publicKeyBase64Url = config.publicKey,
                    expectedKeyId = config.keyId,
                    conversationId = conversation.id,
                    clientMessageId = clientMessageId,
                    senderPublicId = accountPublicId,
                    messageText = outgoingText,
                )
                val sent = repository.sendCloudMessage(
                    conversation.id,
                    clientMessageId,
                    envelope,
                    voiceMediaPayload,
                )
                val refreshed = try {
                    repository.cloudMessages(conversation.id, limit = HISTORY_PAGE_SIZE)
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
                val sentMessage = SkyNativeCloudMessage(
                    id = sent.messageId,
                    clientMessageId = clientMessageId,
                    senderPublicId = accountPublicId,
                    senderIsSelf = true,
                    text = outgoingText,
                    legacyEncrypted = false,
                    createdAt = sent.createdAt,
                    deliveredCount = 0,
                    readCount = 0,
                    mediaId = voiceMediaId,
                    mediaContentType = voiceContentType,
                    mediaDurationMs = voiceMediaDurationMs,
                    mediaSizeBytes = voiceMediaSizeBytes?.toLong(),
                )
                val visibleMessages = refreshed?.let { newPage ->
                    val latest = newPage.map { message ->
                        if (message.clientMessageId == clientMessageId) message else message
                    }
                    if (historyHasLoadedOlder) mergeCloudMessages(latest, cloudMessages) else latest
                } ?: mergeCloudMessages(
                    cloudMessages.filterNot { it.clientMessageId == clientMessageId },
                    listOf(sentMessage),
                )
                runOnUiThread {
                    loading = false
                    if (isFinishing || isDestroyed || selectedConversation?.id != conversation.id) return@runOnUiThread
                    if (voicePreviewFile != null && pendingVoicePreviewFile == voicePreviewFile) {
                        releaseVoicePlayback()
                        pendingVoicePreviewFile = null
                        pendingVoicePreviewConversationId = null
                        pendingVoicePreviewDurationMs = 0L
                        pendingVoicePreviewSamples = emptyList()
                        voicePreviewLoading = false
                        voicePreviewFile.delete()
                    }
                    if (voiceAudio == null) messageDraft = ""
                    cloudMessages = visibleMessages
                    observedMessageIdsByConversation.getOrPut(conversation.id) { mutableSetOf() }.add(sent.messageId)
                    latestMessageAtByConversation[conversation.id] = maxOf(
                        latestMessageAtByConversation[conversation.id] ?: 0L,
                        sent.createdAt,
                    )
                    if (refreshed != null && !historyHasLoadedOlder) {
                        historyCursor = refreshed.minOfOrNull { it.createdAt }
                        historyHasMore = refreshed.size == HISTORY_PAGE_SIZE
                    }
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
                        "invalid_voice_message_media", "invalid_voice_message_audio",
                        "voice_message_metadata_mismatch", "voice_message_media_missing" ->
                            "Сервер отклонил формат голосового сообщения. Повтори запись."
                        else -> "Сообщение не отправлено. Повтори попытку."
                    }
                    render()
                }
            } finally {
                voiceAudio?.fill(0)
            }
        }
    }

    private fun conversationScreen(parent: LinearLayout, conversation: SkyNativeConversation) {
        if (conversation.kind == "group") parent.addView(primary("Управление группой") { showGroupManager(conversation) })
        if (loading) parent.addView(emptyState("Обновляем переписку", "Загружаем сообщения…"))
        conversationLoadError?.let { parent.addView(info("Переписка", it, "Не удалось обновить")) }
        if (!loading && conversationLoadError == null && cloudMessages.isEmpty()) {
            parent.addView(emptyState("Пока нет сообщений", "Напиши первое сообщение."))
        }
        if (historyHasMore) {
            parent.addView(primary(
                if (historyLoadingOlder) "Загружаем предыдущие сообщения…" else "Загрузить более ранние сообщения",
            ) { loadOlderConversationMessages(conversation) })
        }
        cloudMessages.forEach { message ->
            val own = message.senderIsSelf || message.senderPublicId == account?.id
            val bubbleFrame = FrameLayout(this).apply {
                clipChildren = false
                clipToPadding = false
                layoutParams = LinearLayout.LayoutParams(MATCH, WRAP).apply { bottomMargin = dp(5) }
            }
            val bubble = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(dp(13), dp(9), dp(13), dp(7))
                background = rounded(if (own) c.soft else c.card, 18)
                elevation = dp(1).toFloat()
            }
            if (conversation.kind == "group") {
                val senderProfile = groupMembersByPublicId[message.senderPublicId]
                val senderName = when {
                    own -> "Вы"
                    senderProfile != null -> senderProfile.displayName
                    else -> "@" + message.senderPublicId
                }
                val senderView = txt(senderName, 11f, c.accent, true)
                senderView.text = verifiedName(senderName, senderProfile?.verified == true)
                bubble.addView(senderView)
            }
            val voicePayload = parseVoiceMessage(message.text)
                ?: parseVoiceMessage(message, conversation.id)
            if (voicePayload != null) {
                bubble.minimumWidth = dp(248)
                bubble.addView(
                    voiceMessageView(voicePayload),
                    LinearLayout.LayoutParams(MATCH, WRAP),
                )
            } else if (SkyVoiceMessageFormat.isMarker(message.text)) {
                bubble.addView(voiceMessageUnavailableView())
            } else {
                val body = message.text ?: "Старое сообщение пока недоступно для отображения."
                bubble.addView(txt(body, 15f, if (message.text == null) c.muted else c.text, false).apply {
                    maxWidth = (resources.displayMetrics.widthPixels - dp(112)).coerceAtLeast(dp(180))
                    setPadding(0, dp(2), 0, dp(3))
                })
            }
            val time = SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date(message.createdAt))
            val receipt = if (own && message.readCount > 0) "  ✓✓" else if (own && message.deliveredCount > 0) "  ✓" else ""
            val metaText = time + receipt
            val metaView = txt(metaText, 10f, c.muted, false).apply { gravity = Gravity.END }
            if (own && message.readCount > 0) {
                val checkStart = metaText.indexOf("✓")
                if (checkStart >= 0) {
                    val highlighted = SpannableString(metaText)
                    highlighted.setSpan(
                        ForegroundColorSpan(c.accent),
                        checkStart,
                        highlighted.length,
                        Spanned.SPAN_EXCLUSIVE_EXCLUSIVE,
                    )
                    metaView.text = highlighted
                }
            }
            bubble.addView(metaView)
            val gravity = if (own) Gravity.END else Gravity.START
            bubbleFrame.addView(bubble, FrameLayout.LayoutParams(WRAP, WRAP, gravity).apply {
                marginStart = dp(8)
                marginEnd = dp(8)
            })
            parent.addView(bubbleFrame)
        }
    }

    private fun skySendButtonBackground(): GradientDrawable =
        GradientDrawable(
            GradientDrawable.Orientation.TL_BR,
            intArrayOf(Color.rgb(116, 214, 255), Color.rgb(39, 174, 244), Color.rgb(8, 111, 196)),
        ).apply {
            shape = GradientDrawable.OVAL
            setStroke(dp(1), Color.argb(220, 255, 255, 255))
        }

    private fun conversationComposer(conversation: SkyNativeConversation): View {
        activeComposerInput = null
        activeComposerSendButton = null
        voiceMicButtonView = null
        voiceMicRingView = null
        voiceMicIconView = null
        voiceMicTimerView = null
        val composerRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(12), dp(7), dp(12), dp(8))
            clipChildren = false
            clipToPadding = false
            background = rounded(c.bg, 0)
        }
        val inputBackground = GradientDrawable().apply {
            setColor(c.card)
            cornerRadius = dp(26).toFloat()
            setStroke(dp(1), if (theme == "dark") Color.rgb(61, 82, 108) else Color.rgb(224, 233, 245))
        }
        val previewFile = pendingVoicePreviewFile?.takeIf {
            it.exists() && pendingVoicePreviewConversationId == conversation.id
        }
        if (previewFile != null) {
            composerRow.addView(
                voicePreviewComposerView(previewFile, inputBackground),
                LinearLayout.LayoutParams(0, WRAP, 1f),
            )
        } else {
            val voiceControls = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                clipChildren = false
                clipToPadding = false
                layoutParams = LinearLayout.LayoutParams(WRAP, WRAP).apply { marginEnd = dp(7) }
            }
            val mic = FrameLayout(this).apply {
                clipChildren = false
                clipToPadding = false
                background = rounded(if (voiceRecording) c.accent else c.soft, 23)
                contentDescription = if (voiceRecording) "Отпусти, чтобы закончить запись" else "Удерживай, чтобы записать голосовое сообщение"
                isEnabled = !loading
                layoutParams = LinearLayout.LayoutParams(dp(46), dp(46))
            }
            val meterRing = View(this).apply {
                background = GradientDrawable().apply {
                    shape = GradientDrawable.OVAL
                    setColor(Color.TRANSPARENT)
                    setStroke(dp(2), c.accent)
                }
                alpha = if (voiceRecording) 0.65f else 0f
            }
            mic.addView(meterRing, FrameLayout.LayoutParams(dp(54), dp(54), Gravity.CENTER))
            val micIcon = ImageView(this).apply {
                setImageResource(R.drawable.ic_action_microphone)
                setColorFilter(if (voiceRecording) Color.WHITE else c.accent)
                scaleType = ImageView.ScaleType.FIT_CENTER
                contentDescription = "Микрофон"
            }
            mic.addView(micIcon, FrameLayout.LayoutParams(dp(22), dp(22), Gravity.CENTER))
            val recordingTimer = txt("00:00", 11f, c.accent, true).apply {
                typeface = Typeface.MONOSPACE
                gravity = Gravity.CENTER_VERTICAL
                visibility = if (voiceRecording) View.VISIBLE else View.GONE
                setPadding(dp(6), 0, dp(7), 0)
            }
            voiceMicButtonView = mic
            voiceMicRingView = meterRing
            voiceMicIconView = micIcon
            voiceMicTimerView = recordingTimer
            mic.setOnTouchListener { view, event ->
                when (event.actionMasked) {
                    android.view.MotionEvent.ACTION_DOWN -> {
                        if (!loading) beginVoiceRecordingHold(conversation)
                        true
                    }
                    android.view.MotionEvent.ACTION_UP -> {
                        suppressVoiceMicClick = true
                        if (voiceRecording && voiceRecordingConversationId == conversation.id) {
                            finishVoiceRecording(conversation)
                        }
                        view.performClick()
                        mainHandler.post { suppressVoiceMicClick = false }
                        true
                    }
                    android.view.MotionEvent.ACTION_CANCEL -> {
                        if (voiceRecording && voiceRecordingConversationId == conversation.id) {
                            cancelVoiceRecording()
                            render()
                        }
                        true
                    }
                    else -> true
                }
            }
            mic.setOnClickListener {
                if (suppressVoiceMicClick || loading) return@setOnClickListener
                if (voiceRecording && voiceRecordingConversationId == conversation.id) {
                    finishVoiceRecording(conversation)
                } else {
                    beginVoiceRecordingHold(conversation)
                }
            }
            voiceControls.addView(mic)
            voiceControls.addView(recordingTimer)
            composerRow.addView(voiceControls)
            val composer = EditText(this).apply {
                hint = "Сообщение"
                isEnabled = !loading && !voiceRecording
                isFocusable = true
                isFocusableInTouchMode = true
                setText(messageDraft)
                setTextColor(c.text)
                setHintTextColor(c.muted)
                textSize = 15f
                minLines = 1
                maxLines = 4
                inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
                setPadding(dp(15), dp(9), dp(15), dp(9))
                background = inputBackground
                addTextChangedListener(object : TextWatcher {
                    override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
                    override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {
                        messageDraft = s?.toString().orEmpty()
                    }
                    override fun afterTextChanged(s: Editable?) = Unit
                })
            }
            activeComposerInput = composer
            composerRow.addView(composer, LinearLayout.LayoutParams(0, WRAP, 1f))
        }
        val sendButton = FrameLayout(this).apply {
            background = skySendButtonBackground()
            contentDescription = if (previewFile != null) "Отправить голосовое сообщение" else "Отправить сообщение"
            isEnabled = !loading && !voiceRecording && !voicePreviewLoading
            layoutParams = LinearLayout.LayoutParams(dp(46), dp(46)).apply { marginStart = dp(9) }
            addView(ImageView(this@MainActivity).apply {
                setImageResource(R.drawable.ic_sky_send_dove)
                scaleType = ImageView.ScaleType.FIT_CENTER
                contentDescription = "Голубь SKY · Отправить"
            }, FrameLayout.LayoutParams(dp(31), dp(31), Gravity.CENTER))
            setOnClickListener {
                if (loading || voiceRecording || voicePreviewLoading) return@setOnClickListener
                if (pendingVoicePreviewFile != null &&
                    pendingVoicePreviewConversationId == conversation.id) {
                    sendPendingVoicePreview(conversation)
                } else {
                    activeComposerInput?.let { sendCloudMessage(conversation, it.text.toString()) }
                }
            }
        }
        activeComposerSendButton = sendButton
        composerRow.addView(sendButton)
        return composerRow
    }

    private fun voicePreviewComposerView(
        previewFile: java.io.File,
        inputBackground: GradientDrawable,
    ): View {
        val container = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(8), dp(6), dp(7), dp(6))
            background = inputBackground
            minimumHeight = dp(54)
            clipChildren = false
            clipToPadding = false
        }
        val discard = TextView(this).apply {
            text = "×"
            textSize = 25f
            gravity = Gravity.CENTER
            setTextColor(c.muted)
            contentDescription = "Удалить записанное голосовое сообщение"
            isEnabled = !loading && !voicePreviewLoading
            setOnClickListener {
                if (loading || voicePreviewLoading) return@setOnClickListener
                if (pendingVoicePreviewFile == previewFile) {
                    if (activeVoiceControls?.payload?.localFile == previewFile) releaseVoicePlayback()
                    pendingVoicePreviewFile = null
                    pendingVoicePreviewConversationId = null
                    pendingVoicePreviewDurationMs = 0L
                    pendingVoicePreviewSamples = emptyList()
                    previewFile.delete()
                    render()
                }
            }
            layoutParams = LinearLayout.LayoutParams(dp(30), dp(46)).apply { marginEnd = dp(2) }
        }
        container.addView(discard)

        val previewPayload = VoiceMessagePayload(
            durationMs = pendingVoicePreviewDurationMs,
            encodedAudio = null,
            contentType = "audio/webm",
            sizeBytes = previewFile.length().takeIf { it in 1L..Int.MAX_VALUE.toLong() }?.toInt(),
            localFile = previewFile,
            waveformSamples = pendingVoicePreviewSamples,
        )
        val controls = createVoicePlaybackControls(previewPayload)
        controls.button.setOnClickListener { playVoiceMessage(previewPayload, controls) }
        controls.waveform.onSeekRequested = { fraction ->
            seekVoiceMessage(previewPayload, controls, fraction)
        }
        container.addView(controls.root, LinearLayout.LayoutParams(0, WRAP, 1f))
        return container
    }

    private fun sendPendingVoicePreview(conversation: SkyNativeConversation) {
        if (loading || voicePreviewLoading) return
        val file = pendingVoicePreviewFile ?: return
        if (pendingVoicePreviewConversationId != conversation.id || !file.exists()) {
            conversationLoadError = "Запись голосового сообщения больше недоступна."
            render()
            return
        }
        val duration = pendingVoicePreviewDurationMs
        voicePreviewLoading = true
        activeComposerSendButton?.isEnabled = false
        worker.execute {
            var bytes: ByteArray? = null
            try {
                bytes = file.readBytes()
                if (bytes.isEmpty() || bytes.size > MAX_VOICE_RECORD_BYTES) {
                    throw IllegalArgumentException("voice_message_invalid_size")
                }
                val audioForSend = bytes.copyOf()
                runOnUiThread {
                    voicePreviewLoading = false
                    if (isFinishing || isDestroyed || selectedConversation?.id != conversation.id ||
                        pendingVoicePreviewFile != file) {
                        audioForSend.fill(0)
                        return@runOnUiThread
                    }
                    sendCloudMessage(conversation, "", audioForSend, duration, file)
                }
            } catch (_: Exception) {
                runOnUiThread {
                    voicePreviewLoading = false
                    if (!isFinishing && !isDestroyed && selectedConversation?.id == conversation.id) {
                        conversationLoadError = "Не удалось прочитать запись. Попробуй отправить ещё раз или переснять голосовое."
                        render()
                    }
                }
            } finally {
                bytes?.fill(0)
            }
        }
    }

    private fun beginVoiceRecordingHold(conversation: SkyNativeConversation) {
        if (voiceRecording || loading || pendingVoicePreviewFile != null ||
            selectedConversation?.id != conversation.id) return
        if (checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            pendingVoiceConversationId = conversation.id
            requestPermissions(arrayOf(android.Manifest.permission.RECORD_AUDIO), VOICE_RECORD_PERMISSION_REQUEST)
            return
        }
        startVoiceRecording(conversation)
    }

    private fun startVoiceRecording(conversation: SkyNativeConversation) {
        if (voiceRecording || loading || selectedConversation?.id != conversation.id) return
        val file = java.io.File(cacheDir, "sky-voice-" + UUID.randomUUID().toString() + ".webm")
        var recorder: MediaRecorder? = null
        try {
            recorder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) MediaRecorder(this) else MediaRecorder()
            recorder.setAudioSource(MediaRecorder.AudioSource.MIC)
            recorder.setOutputFormat(MediaRecorder.OutputFormat.WEBM)
            recorder.setAudioEncoder(MediaRecorder.AudioEncoder.OPUS)
            recorder.setAudioSamplingRate(16_000)
            recorder.setAudioEncodingBitRate(12_000)
            recorder.setMaxDuration(MAX_VOICE_RECORD_DURATION_MS)
            recorder.setMaxFileSize(MAX_VOICE_RECORD_BYTES.toLong())
            recorder.setOutputFile(file.absolutePath)
            recorder.setOnInfoListener { _, what, _ ->
                if (what == MediaRecorder.MEDIA_RECORDER_INFO_MAX_DURATION_REACHED ||
                    what == MediaRecorder.MEDIA_RECORDER_INFO_MAX_FILESIZE_REACHED) {
                    runOnUiThread {
                        if (voiceRecording && voiceRecordingConversationId == conversation.id) finishVoiceRecording(conversation)
                    }
                }
            }
            recorder.prepare()
            recorder.start()
            voiceRecorder = recorder
            voiceRecordingFile = file
            voiceRecordingStartedAt = SystemClock.elapsedRealtime()
            voiceRecordingConversationId = conversation.id
            voiceRecording = true
            voiceRecordingWaveformSamples.clear()
            activeComposerInput?.isEnabled = false
            activeComposerSendButton?.isEnabled = false
            voiceMicButtonView?.contentDescription = "Отпусти, чтобы остановить запись"
            voiceMicButtonView?.background = rounded(c.accent, 23)
            voiceMicIconView?.setColorFilter(Color.WHITE)
            voiceMicTimerView?.visibility = View.VISIBLE
            startVoiceRecordingUiUpdates(recorder)
        } catch (_: Exception) {
            try { recorder?.release() } catch (_: Exception) { }
            file.delete()
            voiceRecorder = null
            voiceRecordingFile = null
            voiceRecordingConversationId = null
            voiceRecording = false
            Toast.makeText(this, "Не удалось начать запись голосового сообщения.", Toast.LENGTH_LONG).show()
            render()
        }
    }

    private fun finishVoiceRecording(conversation: SkyNativeConversation) {
        if (!voiceRecording || voiceRecordingConversationId != conversation.id) return
        val recorder = voiceRecorder
        val file = voiceRecordingFile
        val elapsed = (SystemClock.elapsedRealtime() - voiceRecordingStartedAt)
            .coerceIn(0L, MAX_VOICE_RECORD_DURATION_MS.toLong())
        stopVoiceRecordingUiUpdates()
        voiceRecording = false
        voiceRecorder = null
        voiceRecordingFile = null
        voiceRecordingConversationId = null
        // At the automatic size/duration limit Android may already have stopped the recorder.
        try { recorder?.stop() } catch (_: Exception) { }
        try { recorder?.release() } catch (_: Exception) { }
        if (elapsed < 1_000L || file == null || !file.exists() ||
            file.length() !in 256L..MAX_VOICE_RECORD_BYTES.toLong()) {
            file?.delete()
            voiceRecordingWaveformSamples.clear()
            resetVoiceRecordingVisuals()
            Toast.makeText(this, "Голосовое сообщение получилось слишком коротким или длинным.", Toast.LENGTH_LONG).show()
            render()
            return
        }
        pendingVoicePreviewFile?.delete()
        pendingVoicePreviewFile = file
        pendingVoicePreviewConversationId = conversation.id
        pendingVoicePreviewDurationMs = elapsed.coerceAtLeast(1_000L)
        pendingVoicePreviewSamples = voiceRecordingWaveformSamples.toList()
        voiceRecordingWaveformSamples.clear()
        resetVoiceRecordingVisuals()
        render()
    }

    private fun cancelVoiceRecording() {
        stopVoiceRecordingUiUpdates()
        if (activeVoiceControls?.payload?.localFile == pendingVoicePreviewFile &&
            pendingVoicePreviewFile != null) {
            releaseVoicePlayback()
        }
        val recorder = voiceRecorder
        val file = voiceRecordingFile
        voiceRecorder = null
        voiceRecordingFile = null
        voiceRecordingConversationId = null
        voiceRecording = false
        try { recorder?.stop() } catch (_: Exception) { }
        try { recorder?.release() } catch (_: Exception) { }
        file?.delete()
        pendingVoicePreviewFile?.delete()
        pendingVoicePreviewFile = null
        pendingVoicePreviewConversationId = null
        pendingVoicePreviewDurationMs = 0L
        pendingVoicePreviewSamples = emptyList()
        voiceRecordingWaveformSamples.clear()
        voicePreviewLoading = false
        resetVoiceRecordingVisuals()
    }

    private fun startVoiceRecordingUiUpdates(recorder: MediaRecorder) {
        stopVoiceRecordingUiUpdates()
        val task = object : Runnable {
            override fun run() {
                if (!voiceRecording || voiceRecorder !== recorder) return
                val elapsed = (SystemClock.elapsedRealtime() - voiceRecordingStartedAt).coerceAtLeast(0L)
                val totalSeconds = elapsed / 1_000L
                voiceMicTimerView?.text = String.format(
                    Locale.ROOT, "%02d:%02d", totalSeconds / 60L, totalSeconds % 60L,
                )
                val amplitude = try { recorder.maxAmplitude.coerceAtLeast(0) } catch (_: Exception) { 0 }
                val level = (amplitude / 32_767f).coerceIn(0f, 1f)
                if (voiceRecordingWaveformSamples.size >= 1_200) {
                    voiceRecordingWaveformSamples.removeAt(0)
                }
                voiceRecordingWaveformSamples.add((level * 100f).toInt())
                val scale = 1f + level * 0.68f
                voiceMicRingView?.apply {
                    scaleX = scale
                    scaleY = scale
                    alpha = 0.22f + level * 0.78f
                }
                mainHandler.postDelayed(this, 100L)
            }
        }
        voiceRecordingUiTask = task
        mainHandler.post(task)
    }

    private fun stopVoiceRecordingUiUpdates() {
        voiceRecordingUiTask?.let(mainHandler::removeCallbacks)
        voiceRecordingUiTask = null
    }

    private fun resetVoiceRecordingVisuals() {
        voiceMicButtonView?.background = rounded(c.soft, 23)
        voiceMicButtonView?.contentDescription = "Удерживай, чтобы записать голосовое сообщение"
        voiceMicIconView?.setColorFilter(c.accent)
        voiceMicRingView?.apply {
            scaleX = 1f
            scaleY = 1f
            alpha = 0f
        }
        voiceMicTimerView?.apply {
            text = "00:00"
            visibility = View.GONE
        }
        activeComposerInput?.isEnabled = !loading
        activeComposerSendButton?.isEnabled = !loading
    }

    private fun parseVoiceMessage(value: String?): VoiceMessagePayload? {
        if (value == null) return null
        val prefix = when {
            value.startsWith(VOICE_MESSAGE_PREFIX) -> VOICE_MESSAGE_PREFIX
            value.startsWith(LEGACY_VOICE_MESSAGE_PREFIX) -> LEGACY_VOICE_MESSAGE_PREFIX
            else -> return null
        }
        val rest = value.removePrefix(prefix)
        val separator = rest.indexOf('|')
        if (separator <= 0) return null
        val duration = rest.substring(0, separator).toLongOrNull() ?: return null
        val encoded = rest.substring(separator + 1)
        if (duration !in 500L..MAX_LEGACY_VOICE_DURATION_MS.toLong() ||
            encoded.isBlank() || encoded.length > MAX_VOICE_ENCODED_CHARS ||
            !encoded.matches(Regex("^[A-Za-z0-9+/]+={0,2}$"))) return null
        return VoiceMessagePayload(duration, encoded)
    }

    /** Parse the browser SKY_VOICE_V1 marker and verify it against the server media columns. */
    private fun parseVoiceMessage(
        message: SkyNativeCloudMessage,
        conversationId: String,
    ): VoiceMessagePayload? {
        val metadata = SkyVoiceMessageFormat.parse(message.text) ?: return null
        if (message.mediaId?.lowercase() != metadata.mediaId ||
            message.mediaContentType != metadata.contentType ||
            message.mediaDurationMs != metadata.durationMs ||
            message.mediaSizeBytes != metadata.sizeBytes.toLong()) {
            return null
        }
        return VoiceMessagePayload(
            durationMs = metadata.durationMs,
            encodedAudio = null,
            conversationId = conversationId,
            clientMessageId = message.clientMessageId,
            contentType = metadata.contentType,
            sizeBytes = metadata.sizeBytes,
        )
    }

    private fun voiceMessageUnavailableView(): View =
        txt("Голосовое сообщение недоступно", 13f, c.muted, false).apply {
            setPadding(dp(2), dp(8), dp(2), dp(8))
        }

    private fun voiceMessageView(payload: VoiceMessagePayload): View {
        val controls = createVoicePlaybackControls(payload)
        controls.button.setOnClickListener { playVoiceMessage(payload, controls) }
        controls.waveform.onSeekRequested = { fraction ->
            seekVoiceMessage(payload, controls, fraction)
        }
        controls.root.setPadding(0, dp(4), 0, dp(4))
        return controls.root
    }

    private fun createVoicePlaybackControls(payload: VoiceMessagePayload): VoicePlaybackControls {
        val button = SkyVoicePlayPauseButton(this).apply {
            setAccentColor(c.accent)
            layoutParams = LinearLayout.LayoutParams(dp(38), dp(38)).apply {
                marginEnd = dp(8)
            }
        }
        val waveform = SkyVoiceWaveformView(this).apply {
            val remaining = Color.argb(
                112,
                Color.red(c.muted),
                Color.green(c.muted),
                Color.blue(c.muted),
            )
            setColors(c.accent, remaining)
            setSamples(
                payload.waveformSamples.ifEmpty {
                    SkyVoicePlaybackMath.placeholderWaveform(
                        payload.clientMessageId ?: payload.localFile?.name ?: "voice:${payload.durationMs}",
                    )
                },
            )
            minimumHeight = dp(38)
            isEnabled = !loading
        }
        val timer = txt(
            "0:00 / " + SkyVoicePlaybackMath.formatClock(payload.durationMs),
            10f,
            c.muted,
            true,
        ).apply {
            typeface = Typeface.MONOSPACE
            gravity = Gravity.END or Gravity.CENTER_VERTICAL
            setPadding(dp(2), 0, dp(3), 0)
            contentDescription = "Текущее время и длительность голосового сообщения"
        }
        val timeline = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_VERTICAL
            addView(waveform, LinearLayout.LayoutParams(MATCH, dp(36)))
            addView(timer, LinearLayout.LayoutParams(MATCH, WRAP))
        }
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            clipChildren = false
            clipToPadding = false
            addView(button)
            addView(timeline, LinearLayout.LayoutParams(0, WRAP, 1f))
        }
        return VoicePlaybackControls(root, button, waveform, timer, payload)
    }

    private fun formatVoiceDuration(durationMs: Long): String =
        SkyVoicePlaybackMath.formatClock(durationMs)

    private fun playVoiceMessage(payload: VoiceMessagePayload, controls: VoicePlaybackControls) {
        if (activeVoiceControls === controls) {
            val player = activeVoicePlayer
            if (player == null || !activeVoicePlayerPrepared) return
            try {
                if (player.isPlaying) {
                    player.pause()
                    controls.button.setPlaying(false)
                    stopVoicePlaybackUiUpdates()
                    updateVoicePlaybackUi(player.currentPosition.toLong())
                } else {
                    player.start()
                    controls.button.setPlaying(true)
                    startVoicePlaybackUiUpdates()
                }
            } catch (_: Exception) {
                releaseVoicePlayback()
                Toast.makeText(this, "Не удалось продолжить голосовое сообщение.", Toast.LENGTH_SHORT).show()
            }
            return
        }
        loadVoiceMessage(payload, controls, 0L)
    }

    private fun seekVoiceMessage(
        payload: VoiceMessagePayload,
        controls: VoicePlaybackControls,
        fraction: Float,
    ) {
        val targetPositionMs = SkyVoicePlaybackMath.seekPositionMs(fraction, payload.durationMs)
        if (activeVoiceControls === controls) {
            pendingVoiceSeekPositionMs = targetPositionMs
            controls.waveform.setProgress(
                if (payload.durationMs > 0L) targetPositionMs.toFloat() / payload.durationMs else 0f,
            )
            controls.timer.text = SkyVoicePlaybackMath.formatClock(targetPositionMs) +
                " / " + SkyVoicePlaybackMath.formatClock(activeVoicePlaybackDurationMs.takeIf { it > 0L } ?: payload.durationMs)
            val player = activeVoicePlayer
            if (player != null && activeVoicePlayerPrepared) {
                try {
                    player.seekTo(targetPositionMs.coerceAtMost(Int.MAX_VALUE.toLong()).toInt())
                } catch (_: Exception) {
                    Toast.makeText(this, "Не удалось перемотать голосовое сообщение.", Toast.LENGTH_SHORT).show()
                }
            }
            return
        }
        // Tapping a waveform before it has been loaded starts playback at that point.
        loadVoiceMessage(payload, controls, targetPositionMs)
    }

    private fun loadVoiceMessage(
        payload: VoiceMessagePayload,
        controls: VoicePlaybackControls,
        startPositionMs: Long,
    ) {
        releaseVoicePlayback()
        val requestId = voicePlaybackRequestId
        activeVoiceControls = controls
        activeVoicePlayerPrepared = false
        activeVoicePlaybackDurationMs = payload.durationMs
        pendingVoiceSeekPositionMs = startPositionMs.coerceIn(0L, payload.durationMs.coerceAtLeast(0L))
        controls.button.setLoading(true)
        controls.button.setPlaying(false)
        controls.waveform.setProgress(
            if (payload.durationMs > 0L) pendingVoiceSeekPositionMs.toFloat() / payload.durationMs else 0f,
        )
        controls.timer.text = SkyVoicePlaybackMath.formatClock(pendingVoiceSeekPositionMs) +
            " / " + SkyVoicePlaybackMath.formatClock(payload.durationMs)

        worker.execute {
            var audioBytes: ByteArray? = null
            var temporaryAudioFile: java.io.File? = null
            try {
                val localSource = payload.localFile?.takeIf { it.isFile && it.length() > 0L }
                val playbackFile = if (localSource != null) {
                    localSource
                } else {
                    val decodedBytes = if (payload.encodedAudio != null) {
                        Base64.decode(payload.encodedAudio, Base64.DEFAULT)
                    } else {
                        val conversationId = payload.conversationId
                            ?: throw IllegalArgumentException("voice_conversation_missing")
                        val clientMessageId = payload.clientMessageId
                            ?: throw IllegalArgumentException("voice_message_id_missing")
                        val expectedSize = payload.sizeBytes
                            ?: throw IllegalArgumentException("voice_media_size_missing")
                        SkyNativeMessagingRepository(this).voiceMessageMedia(
                            conversationId,
                            clientMessageId,
                            payload.contentType,
                            expectedSize,
                        )
                    }
                    audioBytes = decodedBytes
                    val maximumBytes = if (payload.encodedAudio != null) {
                        MAX_VOICE_RECORD_BYTES
                    } else {
                        SkyVoiceMessageFormat.MAX_MEDIA_BYTES
                    }
                    if (decodedBytes.isEmpty() || decodedBytes.size > maximumBytes ||
                        (payload.sizeBytes != null && decodedBytes.size != payload.sizeBytes)) {
                        throw IllegalArgumentException("voice_payload_invalid")
                    }
                    val extension = when (payload.contentType) {
                        "audio/ogg" -> "ogg"
                        "audio/mp4" -> "m4a"
                        "audio/mpeg" -> "mp3"
                        else -> "webm"
                    }
                    val generatedSamples = payload.waveformSamples.ifEmpty {
                        SkyVoicePlaybackMath.waveformSamples(decodedBytes)
                    }
                    val audioFile = java.io.File(
                        cacheDir,
                        "sky-play-" + UUID.randomUUID().toString() + "." + extension,
                    )
                    audioFile.writeBytes(decodedBytes)
                    temporaryAudioFile = audioFile
                    runOnUiThread {
                        if (requestId == voicePlaybackRequestId && !isFinishing && !isDestroyed) {
                            controls.waveform.setSamples(generatedSamples)
                        }
                    }
                    audioFile
                }

                runOnUiThread {
                    if (requestId != voicePlaybackRequestId || isFinishing || isDestroyed) {
                        temporaryAudioFile?.delete()
                        return@runOnUiThread
                    }
                    prepareVoicePlayer(
                        playbackFile,
                        controls,
                        requestId,
                        pendingVoiceSeekPositionMs,
                        deleteFileOnRelease = temporaryAudioFile != null,
                    )
                }
            } catch (_: Exception) {
                temporaryAudioFile?.delete()
                runOnUiThread {
                    if (requestId == voicePlaybackRequestId && !isFinishing && !isDestroyed) {
                        releaseVoicePlayback()
                        Toast.makeText(
                            this,
                            "Не удалось загрузить или воспроизвести голосовое сообщение.",
                            Toast.LENGTH_LONG,
                        ).show()
                    }
                }
            } finally {
                audioBytes?.fill(0)
            }
        }
    }

    private fun prepareVoicePlayer(
        audioFile: java.io.File,
        controls: VoicePlaybackControls,
        requestId: Int,
        startPositionMs: Long,
        deleteFileOnRelease: Boolean,
    ) {
        if (requestId != voicePlaybackRequestId || isFinishing || isDestroyed) {
            if (deleteFileOnRelease) audioFile.delete()
            return
        }
        try {
            val player = MediaPlayer()
            activeVoicePlayer = player
            activeVoiceFile = if (deleteFileOnRelease) audioFile else null
            player.setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build(),
            )
            player.setDataSource(audioFile.absolutePath)
            player.setOnPreparedListener {
                if (requestId == voicePlaybackRequestId &&
                    activeVoicePlayer === it && !isFinishing && !isDestroyed) {
                    activeVoicePlayerPrepared = true
                    activeVoicePlaybackDurationMs = it.duration.toLong()
                        .takeIf { duration -> duration > 0L }
                        ?: controls.payload.durationMs
                    val safeStart = pendingVoiceSeekPositionMs
                        .coerceAtMost(activeVoicePlaybackDurationMs.coerceAtLeast(1L) - 1L)
                    if (safeStart > 0L) it.seekTo(safeStart.coerceAtMost(Int.MAX_VALUE.toLong()).toInt())
                    controls.button.setLoading(false)
                    controls.button.setPlaying(true)
                    updateVoicePlaybackUi(safeStart)
                    it.start()
                    startVoicePlaybackUiUpdates()
                }
            }
            player.setOnCompletionListener {
                if (activeVoicePlayer === it && activeVoiceControls === controls) {
                    stopVoicePlaybackUiUpdates()
                    try { it.seekTo(0) } catch (_: Exception) { }
                    controls.button.setPlaying(false)
                    controls.waveform.setProgress(0f)
                    controls.timer.text = "0:00 / " + SkyVoicePlaybackMath.formatClock(activeVoicePlaybackDurationMs)
                }
            }
            player.setOnErrorListener { current, _, _ ->
                if (activeVoicePlayer === current) {
                    releaseVoicePlayback()
                    Toast.makeText(this, "Не удалось воспроизвести голосовое сообщение.", Toast.LENGTH_LONG).show()
                }
                true
            }
            player.prepareAsync()
        } catch (_: Exception) {
            if (deleteFileOnRelease) audioFile.delete()
            if (requestId == voicePlaybackRequestId) {
                releaseVoicePlayback()
                Toast.makeText(this, "Не удалось подготовить голосовое сообщение.", Toast.LENGTH_LONG).show()
            }
        }
    }

    private fun updateVoicePlaybackUi(positionMs: Long) {
        val controls = activeVoiceControls ?: return
        val duration = activeVoicePlaybackDurationMs.takeIf { it > 0L } ?: controls.payload.durationMs
        val position = positionMs.coerceIn(0L, duration.coerceAtLeast(0L))
        controls.waveform.setProgress(
            if (duration > 0L) position.toFloat() / duration.toFloat() else 0f,
        )
        controls.timer.text = SkyVoicePlaybackMath.formatClock(position) +
            " / " + SkyVoicePlaybackMath.formatClock(duration)
    }

    private fun startVoicePlaybackUiUpdates() {
        stopVoicePlaybackUiUpdates()
        val task = object : Runnable {
            override fun run() {
                val player = activeVoicePlayer ?: return
                if (!activeVoicePlayerPrepared) return
                val position = try { player.currentPosition.toLong() } catch (_: Exception) { return }
                updateVoicePlaybackUi(position)
                val isPlaying = try { player.isPlaying } catch (_: Exception) { false }
                if (isPlaying) mainHandler.postDelayed(this, 40L)
            }
        }
        voicePlaybackUiTask = task
        mainHandler.post(task)
    }

    private fun stopVoicePlaybackUiUpdates() {
        voicePlaybackUiTask?.let(mainHandler::removeCallbacks)
        voicePlaybackUiTask = null
    }

    private fun releaseVoicePlayback() {
        voicePlaybackRequestId += 1
        stopVoicePlaybackUiUpdates()
        val controls = activeVoiceControls
        activeVoiceControls = null
        activeVoicePlayerPrepared = false
        activeVoicePlaybackDurationMs = 0L
        pendingVoiceSeekPositionMs = 0L
        controls?.button?.setLoading(false)
        controls?.button?.setPlaying(false)
        controls?.waveform?.setProgress(0f)
        controls?.timer?.text = "0:00 / " +
            SkyVoicePlaybackMath.formatClock(controls?.payload?.durationMs ?: 0L)

        val player = activeVoicePlayer
        activeVoicePlayer = null
        try { player?.setOnCompletionListener(null) } catch (_: Exception) { }
        try { player?.setOnErrorListener(null) } catch (_: Exception) { }
        try { player?.stop() } catch (_: Exception) { }
        try { player?.release() } catch (_: Exception) { }
        activeVoiceFile?.delete()
        activeVoiceFile = null
    }

    private fun prepareNotifications(currentAccount: SkyNativeAccount) {
        if (!SkyNativeFirebaseMessaging.isConfigured()) return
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
        val latestByAuthor = stories.distinctBy { it.authorPublicId }.take(18)
        requestStoryPreviews(latestByAuthor)
        latestByAuthor.forEach { story ->
            val isOwn = story.authorPublicId == account?.id
            val bubble = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                gravity = Gravity.CENTER
                setPadding(dp(7), dp(2), dp(7), dp(2))
                setOnClickListener { openStory(story) }
            }
            bubble.addView(
                storyPreviewView(story, 58),
                LinearLayout.LayoutParams(dp(58), dp(58)),
            )
            bubble.addView(txt(
                if (isOwn) "Вы" else story.authorName.take(12),
                10f, c.text, !story.viewed,
            ).apply { setPadding(0, dp(4), 0, 0) })
            row.addView(bubble)
        }
        strip.addView(row)
        parent.addView(strip, LinearLayout.LayoutParams(MATCH, WRAP))
    }

    private fun storyPreviewView(story: SkyNativeStory, sizeDp: Int): View {
        val unseen = !story.viewed
        val outer = FrameLayout(this).apply {
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(if (unseen) Color.rgb(32, 190, 118) else c.soft)
            }
        }
        val inset = if (unseen) dp(3) else 0
        val content = FrameLayout(this).apply {
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(c.soft)
            }
            clipToOutline = true
        }
        outer.addView(
            content,
            FrameLayout.LayoutParams(dp(sizeDp) - inset * 2, dp(sizeDp) - inset * 2, Gravity.CENTER),
        )
        val bitmap = storyPreviewBitmaps[story.id]
        val textPreview = storyPreviewTexts[story.id]
        if (bitmap != null) {
            content.addView(ImageView(this).apply {
                setImageBitmap(bitmap)
                scaleType = ImageView.ScaleType.CENTER_CROP
                contentDescription = if (story.kind == "video") "Кадр из видео" else "Фото из истории"
            }, FrameLayout.LayoutParams(MATCH, MATCH))
        } else if (story.kind == "text" && !textPreview.isNullOrBlank()) {
            content.addView(txt(textPreview.take(48), 9f, c.text, true).apply {
                gravity = Gravity.CENTER
                textAlignment = View.TEXT_ALIGNMENT_CENTER
                maxLines = 4
                setPadding(dp(5), dp(4), dp(5), dp(4))
            }, FrameLayout.LayoutParams(MATCH, MATCH))
        } else {
            content.addView(txt(
                if (story.kind == "video") "▶" else if (story.kind == "text") "Aa" else initials(story.authorName),
                17f, Color.WHITE, true,
            ).apply {
                gravity = Gravity.CENTER
                background = rounded(if (story.viewed) c.muted else c.accent, 36)
            }, FrameLayout.LayoutParams(MATCH, MATCH))
        }
        if (story.kind == "video" && bitmap != null) {
            content.addView(txt("▶", 11f, Color.WHITE, true).apply {
                gravity = Gravity.CENTER
                background = rounded(Color.argb(150, 12, 24, 38), 20)
                setPadding(dp(5), dp(3), dp(5), dp(3))
            }, FrameLayout.LayoutParams(WRAP, WRAP, Gravity.CENTER))
        }
        outer.layoutParams = LinearLayout.LayoutParams(dp(sizeDp), dp(sizeDp))
        return outer
    }

    private fun hasUnseenStory(publicId: String?): Boolean =
        !publicId.isNullOrBlank() && stories.any { it.authorPublicId == publicId && !it.viewed }

    private fun storyRingAvatar(name: String, bitmap: Bitmap?, sizeDp: Int, unseen: Boolean): View {
        val outer = FrameLayout(this)
        val inset = if (unseen) dp(3) else 0
        if (unseen) {
            outer.background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(Color.rgb(32, 190, 118))
            }
        }
        outer.addView(
            conversationAvatarView(name, bitmap, sizeDp - if (unseen) 6 else 0),
            FrameLayout.LayoutParams(dp(sizeDp) - inset * 2, dp(sizeDp) - inset * 2, Gravity.CENTER),
        )
        outer.layoutParams = LinearLayout.LayoutParams(dp(sizeDp), dp(sizeDp))
        return outer
    }

    private fun requestStoryPreviews(items: List<SkyNativeStory>) {
        items.forEach { story ->
            if (storyPreviewBitmaps.containsKey(story.id) ||
                storyPreviewTexts.containsKey(story.id) ||
                !storyPreviewRequests.add(story.id)) return@forEach
            worker.execute {
                var bytes: ByteArray? = null
                var preview: Bitmap? = null
                var textPreview: String? = null
                var temporaryVideo: java.io.File? = null
                var retriever: MediaMetadataRetriever? = null
                var succeeded = false
                try {
                    bytes = SkyNativeStoriesRepository(this).content(story.id)
                    when (story.kind) {
                        "photo" -> preview = decodeStoryPreview(bytes!!)
                        "video" -> {
                            val extension = if (story.contentType == "video/webm") "webm" else "mp4"
                            temporaryVideo = java.io.File(cacheDir, "sky-story-preview-" + story.id + "." + extension)
                            temporaryVideo!!.writeBytes(bytes!!)
                            retriever = MediaMetadataRetriever()
                            retriever!!.setDataSource(temporaryVideo!!.absolutePath)
                            val frame = retriever!!.getFrameAtTime(
                                0L,
                                MediaMetadataRetriever.OPTION_CLOSEST_SYNC,
                            )
                            if (frame != null) preview = compactStoryPreview(frame)
                        }
                        "text" -> textPreview = String(bytes!!, Charsets.UTF_8).trim().take(120)
                    }
                    succeeded = preview != null || !textPreview.isNullOrBlank()
                } catch (_: Exception) {
                    // Story remains openable; failed preview is retried after a later refresh.
                } finally {
                    bytes?.fill(0)
                    try { retriever?.release() } catch (_: Exception) { }
                    try { temporaryVideo?.delete() } catch (_: Exception) { }
                }
                runOnUiThread {
                    if (isFinishing || isDestroyed) {
                        preview?.recycle()
                        return@runOnUiThread
                    }
                    val stillVisible = stories.any { it.id == story.id }
                    if (succeeded && stillVisible) {
                        if (preview != null) storyPreviewBitmaps[story.id] = preview!!
                        if (!textPreview.isNullOrBlank()) storyPreviewTexts[story.id] = textPreview!!
                    } else {
                        preview?.recycle()
                        storyPreviewRequests.remove(story.id)
                    }
                    if (succeeded && stillVisible && tab == Tab.CHATS &&
                        selectedConversation == null && selectedContactProfile == null && settingsPage == null) {
                        render()
                    }
                }
            }
        }
    }

    private fun decodeStoryPreview(bytes: ByteArray): Bitmap? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        var sample = 1
        while (maxOf(bounds.outWidth, bounds.outHeight) / sample > 420) sample *= 2
        val options = BitmapFactory.Options().apply {
            inSampleSize = sample
            inPreferredConfig = Bitmap.Config.ARGB_8888
        }
        val decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options) ?: return null
        return compactStoryPreview(decoded)
    }

    private fun compactStoryPreview(source: Bitmap): Bitmap {
        val limit = 320
        val scale = minOf(1.0, limit.toDouble() / maxOf(source.width, source.height))
        if (scale >= 1.0) return source
        val scaled = Bitmap.createScaledBitmap(
            source,
            maxOf(1, (source.width * scale).toInt()),
            maxOf(1, (source.height * scale).toInt()),
            true,
        )
        if (scaled !== source) source.recycle()
        return scaled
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
        val mimeType = if (kind == "photo") "image/*" else "video/*"
        try {
            startActivityForResult(mediaPickerIntent(mimeType), STORY_MEDIA_REQUEST)
        } catch (_: Exception) {
            try {
                startActivityForResult(documentPickerIntent(mimeType), STORY_MEDIA_REQUEST)
            } catch (_: Exception) {
                pendingStoryMediaKind = null
                Toast.makeText(this, "Не удалось открыть выбор файла.", Toast.LENGTH_SHORT).show()
            }
        }
    }

    private fun mediaPickerIntent(mimeType: String): Intent =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            Intent(MediaStore.ACTION_PICK_IMAGES).setType(mimeType)
        } else {
            documentPickerIntent(mimeType)
        }

    private fun documentPickerIntent(mimeType: String): Intent =
        Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = mimeType
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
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
            if (story.authorPublicId != account?.id) refreshStoriesAfterViewing()
        }
        dialog.show()
        if (story.authorPublicId != account?.id) {
            // Viewing one item must not clear the author's ring while another
            // story from the same author remains unseen.
            stories = stories.map { item ->
                if (item.id == story.id) item.copy(viewed = true) else item
            }
            if (tab == Tab.CHATS && selectedConversation == null && settingsPage == null) render()
        }
    }

    private fun refreshStoriesAfterViewing() {
        if (storiesLoading || SkySessionStore(this).read() == null) return
        worker.execute {
            try {
                val fresh = SkyNativeStoriesRepository(this).listStories()
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    stories = fresh
                    if (tab == Tab.CHATS && selectedConversation == null &&
                        selectedContactProfile == null && settingsPage == null) render()
                }
            } catch (_: Exception) {
                // The optimistic local viewed flag remains until the next regular refresh.
            }
        }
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
                    if (tab == Tab.CHATS && selectedConversation == null && selectedContactProfile == null && settingsPage == null) render()
                }
            } catch (error: Exception) {
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    storiesLoading = false
                    storiesError = storyErrorText(error)
                    if (tab == Tab.CHATS && selectedConversation == null && selectedContactProfile == null && settingsPage == null) render()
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


    private fun groups(parent: LinearLayout) {
        parent.addView(heading("Группы"))
        parent.addView(primary("Вступить по ссылке") { showRedeemGroupInviteDialog() })
        val groups = conversations.filter { it.kind == "group" }
        if (groups.isEmpty()) parent.addView(emptyState("Пока нет групп", "Создай группу или вступи по приглашению."))
        else groups.forEach { item ->
            val name = item.groupName ?: "Группа SKY"
            parent.addView(row("◌", name, item.memberCount.toString() + " участников") { openConversation(item) })
        }
    }

    private fun showCreateGroupDialog() {
        val name = EditText(this).apply { hint = "Название группы"; isSingleLine = true }
        val member = EditText(this).apply { hint = "SKY ID первого участника"; inputType = InputType.TYPE_CLASS_NUMBER; isSingleLine = true }
        val form = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(8), dp(20), dp(4))
            addView(name)
            addView(member)
            addView(txt("Добавь участника из принятых контактов. Остальных можно пригласить ссылкой после создания.", 12f, c.muted, false))
        }
        val dialog = AlertDialog.Builder(this).setTitle("Новая группа").setView(form)
            .setNegativeButton("Отмена", null).setPositiveButton("Создать", null).create()
        dialog.setOnShowListener {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val groupName = name.text.toString().trim()
                val publicId = member.text.toString().trim()
                if (groupName.isBlank() || publicId.isBlank()) {
                    Toast.makeText(this, "Заполни название и SKY ID.", Toast.LENGTH_SHORT).show()
                    return@setOnClickListener
                }
                dialog.dismiss()
                worker.execute {
                    try {
                        val id = SkyNativeGroupsRepository(this).createGroup(publicId, groupName)
                        val fresh = SkyNativeMessagingRepository(this).conversations()
                        runOnUiThread {
                            if (isFinishing || isDestroyed) return@runOnUiThread
                            conversations = fresh
                            val conversation = fresh.firstOrNull { it.id == id }
                            if (conversation != null) openConversation(conversation) else { tab = Tab.CHATS; chatsFilter = ChatsFilter.GROUPS; render() }
                        }
                    } catch (error: Exception) {
                        runOnUiThread { Toast.makeText(this, groupErrorText(error), Toast.LENGTH_LONG).show() }
                    }
                }
            }
        }
        dialog.show()
    }

    private fun showRedeemGroupInviteDialog() {
        val field = EditText(this).apply { hint = "Ссылка-приглашение или токен"; minLines = 2 }
        val dialog = AlertDialog.Builder(this).setTitle("Вступить в группу").setView(field)
            .setNegativeButton("Отмена", null).setPositiveButton("Отправить запрос", null).create()
        dialog.setOnShowListener {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val raw = field.text.toString().trim()
                val token = raw.substringAfter("#join=", raw).substringBefore("&").trim()
                if (!Regex("^[A-Za-z0-9_-]{43}$").matches(token)) {
                    field.error = "Ссылка не распознана."
                    return@setOnClickListener
                }
                dialog.dismiss()
                worker.execute {
                    try {
                        val result = SkyNativeGroupsRepository(this).redeemInviteLink(token)
                        val fresh = SkyNativeMessagingRepository(this).conversations()
                        runOnUiThread {
                            conversations = fresh
                            render()
                            Toast.makeText(this, "Запрос отправлен: " + result.second, Toast.LENGTH_LONG).show()
                        }
                    } catch (error: Exception) {
                        runOnUiThread { Toast.makeText(this, groupErrorText(error), Toast.LENGTH_LONG).show() }
                    }
                }
            }
        }
        dialog.show()
    }

    private fun showGroupManager(conversation: SkyNativeConversation) {
        worker.execute {
            try {
                val info = SkyNativeGroupsRepository(this).info(conversation.id)
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    val actions = mutableListOf("Участники (" + info.members.size + ")")
                    if (info.canInvite) actions.add("Создать ссылку-приглашение")
                    if (info.canEditDetails) {
                        actions.add("Изменить название")
                        actions.add("Изменить описание")
                    }
                    if (info.isCreator) actions.add("Запросы на вступление")
                    AlertDialog.Builder(this).setTitle(info.groupName)
                        .setMessage(info.description.ifBlank { "Групповая переписка SKY" })
                        .setItems(actions.toTypedArray()) { _, index ->
                            when (actions[index]) {
                                "Участники (" + info.members.size + ")" -> showGroupMembers(info)
                                "Создать ссылку-приглашение" -> showGroupInviteExpiry(conversation.id)
                                "Изменить название" -> showGroupRename(conversation, info.groupName)
                                "Изменить описание" -> showGroupDescription(conversation, info.description)
                                "Запросы на вступление" -> showGroupJoinRequests(conversation.id)
                            }
                        }.setNegativeButton("Готово", null).show()
                }
            } catch (error: Exception) {
                runOnUiThread { Toast.makeText(this, groupErrorText(error), Toast.LENGTH_LONG).show() }
            }
        }
    }

    private fun showGroupMembers(info: SkyNativeGroupInfo) {
        if (info.members.isEmpty()) return
        val rows = info.members.map { member ->
            member.displayName + " · @" + member.publicId +
                (if (member.verified) " ✓" else "") +
                " · " + if (member.role == "owner") "создатель" else if (member.role == "admin") "администратор" else "участник"
        }.toTypedArray()
        AlertDialog.Builder(this).setTitle("Участники группы")
            .setItems(rows) { _, index ->
                val member = info.members[index]
                if (member.role == "owner") return@setItems
                val options = mutableListOf<String>()
                if (info.canManageAdmins) options.add(if (member.role == "admin") "Снять администратора" else "Назначить администратором")
                if (info.isCreator) options.add("Удалить из группы")
                if (options.isEmpty()) return@setItems
                AlertDialog.Builder(this).setTitle(member.displayName)
                    .setItems(options.toTypedArray()) { _, choice ->
                        when (options[choice]) {
                            "Назначить администратором", "Снять администратора" ->
                                updateGroupAdmin(info.conversationId, member.publicId, member.role != "admin")
                            "Удалить из группы" -> confirmRemoveGroupMember(info.conversationId, member)
                        }
                    }.setNegativeButton("Отмена", null).show()
            }.setPositiveButton("Готово", null).show()
    }

    private fun updateGroupAdmin(conversationId: String, publicId: String, admin: Boolean) {
        worker.execute {
            try {
                SkyNativeGroupsRepository(this).setAdmin(conversationId, publicId, admin)
                val info = SkyNativeGroupsRepository(this).info(conversationId)
                runOnUiThread { if (!isFinishing && !isDestroyed) showGroupMembers(info) }
            } catch (error: Exception) {
                runOnUiThread { Toast.makeText(this, groupErrorText(error), Toast.LENGTH_LONG).show() }
            }
        }
    }

    private fun confirmRemoveGroupMember(conversationId: String, member: SkyNativeGroupMember) {
        AlertDialog.Builder(this).setTitle("Удалить участника?")
            .setMessage(member.displayName + " больше не сможет читать и отправлять сообщения в этой группе.")
            .setNegativeButton("Отмена", null)
            .setPositiveButton("Удалить") { _, _ ->
                worker.execute {
                    try {
                        SkyNativeGroupsRepository(this).removeMember(conversationId, member.publicId)
                        val info = SkyNativeGroupsRepository(this).info(conversationId)
                        runOnUiThread { if (!isFinishing && !isDestroyed) showGroupMembers(info) }
                    } catch (error: Exception) {
                        runOnUiThread { Toast.makeText(this, groupErrorText(error), Toast.LENGTH_LONG).show() }
                    }
                }
            }.show()
    }

    private fun showGroupInviteExpiry(conversationId: String) {
        val hours = listOf(24, 168, 720)
        AlertDialog.Builder(this).setTitle("Срок действия ссылки")
            .setItems(arrayOf("24 часа", "7 дней", "30 дней")) { _, index ->
                worker.execute {
                    try {
                        val link = SkyNativeGroupsRepository(this).createInviteLink(conversationId, hours[index])
                        runOnUiThread {
                            val share = Intent(Intent.ACTION_SEND).apply {
                                type = "text/plain"
                                putExtra(Intent.EXTRA_SUBJECT, "Приглашение в группу SKY")
                                putExtra(Intent.EXTRA_TEXT, link.url)
                            }
                            AlertDialog.Builder(this).setTitle("Ссылка создана").setMessage(link.url)
                                .setPositiveButton("Поделиться") { _, _ -> startActivity(Intent.createChooser(share, "Пригласить в группу")) }
                                .setNeutralButton("Копировать") { _, _ ->
                                    val clipboard = getSystemService(CLIPBOARD_SERVICE) as ClipboardManager
                                    clipboard.setPrimaryClip(ClipData.newPlainText("SKY invite", link.url))
                                    Toast.makeText(this, "Ссылка скопирована.", Toast.LENGTH_SHORT).show()
                                }.setNegativeButton("Готово", null).show()
                        }
                    } catch (error: Exception) {
                        runOnUiThread { Toast.makeText(this, groupErrorText(error), Toast.LENGTH_LONG).show() }
                    }
                }
            }.setNegativeButton("Отмена", null).show()
    }

    private fun showGroupJoinRequests(conversationId: String) {
        worker.execute {
            try {
                val requests = SkyNativeGroupsRepository(this).pendingRequests(conversationId)
                runOnUiThread {
                    if (requests.isEmpty()) {
                        Toast.makeText(this, "Ожидающих запросов нет.", Toast.LENGTH_SHORT).show()
                        return@runOnUiThread
                    }
                    AlertDialog.Builder(this).setTitle("Запросы на вступление")
                        .setItems(requests.map { it.displayName + " · @" + it.publicId }.toTypedArray()) { _, index ->
                            val request = requests[index]
                            AlertDialog.Builder(this).setTitle(request.displayName)
                                .setMessage("Одобрить запрос на вступление?")
                                .setNegativeButton("Отклонить") { _, _ -> decideJoinRequest(conversationId, request, false) }
                                .setPositiveButton("Добавить") { _, _ -> decideJoinRequest(conversationId, request, true) }.show()
                        }.setPositiveButton("Готово", null).show()
                }
            } catch (error: Exception) {
                runOnUiThread { Toast.makeText(this, groupErrorText(error), Toast.LENGTH_LONG).show() }
            }
        }
    }

    private fun decideJoinRequest(conversationId: String, request: SkyNativeGroupJoinRequest, approve: Boolean) {
        worker.execute {
            try {
                SkyNativeGroupsRepository(this).decideRequest(conversationId, request.id, approve)
                showGroupJoinRequests(conversationId)
            } catch (error: Exception) {
                runOnUiThread { Toast.makeText(this, groupErrorText(error), Toast.LENGTH_LONG).show() }
            }
        }
    }

    private fun showGroupRename(conversation: SkyNativeConversation, current: String) {
        val field = EditText(this).apply { setText(current); isSingleLine = true }
        AlertDialog.Builder(this).setTitle("Название группы").setView(field)
            .setNegativeButton("Отмена", null)
            .setPositiveButton("Сохранить") { _, _ ->
                worker.execute {
                    try {
                        SkyNativeGroupsRepository(this).rename(conversation.id, field.text.toString())
                        refreshConversationsAfterGroupChange()
                    } catch (error: Exception) {
                        runOnUiThread { Toast.makeText(this, groupErrorText(error), Toast.LENGTH_LONG).show() }
                    }
                }
            }.show()
    }

    private fun showGroupDescription(conversation: SkyNativeConversation, current: String) {
        val field = EditText(this).apply { setText(current); minLines = 3; maxLines = 5 }
        AlertDialog.Builder(this).setTitle("Описание группы").setView(field)
            .setNegativeButton("Отмена", null)
            .setPositiveButton("Сохранить") { _, _ ->
                worker.execute {
                    try {
                        SkyNativeGroupsRepository(this).updateDescription(conversation.id, field.text.toString())
                        runOnUiThread { Toast.makeText(this, "Описание сохранено.", Toast.LENGTH_SHORT).show() }
                    } catch (error: Exception) {
                        runOnUiThread { Toast.makeText(this, groupErrorText(error), Toast.LENGTH_LONG).show() }
                    }
                }
            }.show()
    }

    private fun refreshConversationsAfterGroupChange() {
        try {
            val fresh = SkyNativeMessagingRepository(this).conversations()
            val activeGroup = selectedConversation?.takeIf { it.kind == "group" }
            val profiles = activeGroup?.let { readGroupMemberProfiles(it) }
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                conversations = fresh
                if (activeGroup != null && selectedConversation?.id == activeGroup.id && profiles != null) {
                    groupMembersByPublicId = profiles
                }
                render()
            }
        } catch (_: Exception) { }
    }

    private fun groupErrorText(error: Exception): String = when ((error as? SkyNativeMessagingException)?.code) {
        "registered_device_required" -> "Сначала зарегистрируй устройство в настройках."
        "group_creator_required" -> "Это действие доступно только создателю группы."
        "group_admins_unavailable" -> "Управление администраторами ещё не включено на сервере."
        "group_invite_unavailable" -> "Ссылки-приглашения сейчас недоступны."
        "group_invite_expired_or_revoked" -> "Ссылка приглашения истекла или отозвана."
        "group_already_member" -> "Ты уже состоишь в этой группе."
        "group_join_request_failed" -> "Не удалось отправить запрос на вступление."
        "group_not_found", "conversation_not_found" -> "Группа не найдена или доступ к ней закрыт."
        "session_missing", "not_authenticated" -> "Сессия истекла. Войди снова."
        "network_unavailable" -> "Нет соединения с сервером."
        else -> error.message ?: "Не удалось выполнить действие с группой."
    }

    private fun bots(parent: LinearLayout) {
        parent.addView(heading("Боты"))
        parent.addView(row("BF", "BotFather", "Создание и управление своими ботами", "Открыть") { showBotFather() })
        botsError?.let { parent.addView(info("Боты", it, "Проверка")) }
        parent.addView(heading("Мои боты"))
        if (ownedBots.isEmpty()) parent.addView(emptyState("Ты ещё не создал ботов", "Нажми «Создать бота». Username должен заканчиваться на bot."))
        else ownedBots.forEach { bot ->
            val visibility = if (bot.visibility == "private") "Личный" else "Общедоступный"
            val state = if (bot.status == "active") "Включён" else "Выключен"
            parent.addView(row("✣", bot.name, "@" + (bot.username ?: bot.botId) + " · " + visibility + " · " + state) { showOwnedBotActions(bot) })
        }
        parent.addView(heading("Диалоги с ботами"))
        if (botChats.isEmpty()) parent.addView(emptyState("Диалогов пока нет", "Открой бота из каталога или своих ботов, чтобы начать общение."))
        else botChats.forEach { chat ->
            parent.addView(row("✣", chat.botName, chat.botDescription.ifBlank { "Диалог с ботом" }) { openBotChat(chat) })
        }
        parent.addView(heading("Каталог ботов"))
        if (publicBots.isEmpty()) parent.addView(emptyState("Каталог пока пуст", "Здесь появятся общедоступные боты, опубликованные в каталоге SKY."))
        else publicBots.forEach { bot ->
            parent.addView(row("✣", bot.name, "@" + (bot.username ?: bot.botId) + " · " + bot.description) { startBotFromCatalog(bot.botId) })
        }
        parent.addView(primary("Обновить ботов") { loadBots() })
    }

    private fun showBotFather() {
        botFatherOpen = true
        tab = Tab.BOTS
        mainContentScrollY = 0
        render()
        loadBots()
    }

    private fun botFatherScreen(parent: LinearLayout) {
        parent.addView(hero("BotFather", "Создавай и управляй ботами SKY в одном месте.", "BF"))
        parent.addView(info(
            "Как создать бота",
            "Укажи название и username. Username должен заканчиваться на bot. Выбери личный или общедоступный доступ. Токен показывается один раз — сохрани его в надёжном месте.",
            "Создание",
        ))
        parent.addView(primary("Создать бота") { showCreateBotDialog() })
        parent.addView(heading("Мои боты"))
        if (ownedBots.isEmpty()) {
            parent.addView(emptyState("Пока нет своих ботов", "Нажми «Создать бота», чтобы выпустить первого бота."))
        } else {
            ownedBots.forEach { bot ->
                val visibility = if (bot.visibility == "private") "Личный" else "Общедоступный"
                val state = if (bot.status == "active") "Включён" else "Выключен"
                parent.addView(row("✣", bot.name, "@" + (bot.username ?: bot.botId) + " · " + visibility + " · " + state) {
                    showOwnedBotActions(bot)
                })
            }
        }
        if (botsLoading) info("Обновляем список", "Получаем актуальный список твоих ботов.", "BotFather")
        botsError?.let { info("Боты", it, "Проверка") }
        parent.addView(secondaryAction("Обновить список ботов") { loadBots() })
    }

    private fun showCreateBotDialog() {
        val name = EditText(this).apply { hint = "Имя бота"; isSingleLine = true }
        val username = EditText(this).apply { hint = "username_bot"; isSingleLine = true }
        val description = EditText(this).apply { hint = "Описание"; minLines = 2; maxLines = 3 }
        val commands = EditText(this).apply { hint = "Команды через запятую (start, help)" }
        val visibility = Spinner(this).apply {
            adapter = ArrayAdapter(this@MainActivity, android.R.layout.simple_spinner_dropdown_item, listOf("Личный", "Общедоступный"))
        }
        val form = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(8), dp(20), dp(4))
            addView(name); addView(username); addView(description); addView(visibility); addView(commands)
        }
        val dialog = AlertDialog.Builder(this).setTitle("Создать бота").setView(form)
            .setNegativeButton("Отмена", null).setPositiveButton("Создать", null).create()
        dialog.setOnShowListener {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val botName = name.text.toString().trim()
                val botUsername = username.text.toString().trim()
                val botDescription = description.text.toString().trim()
                val botCommands = commands.text.toString().split(",").map { it.trim() }.filter { it.isNotBlank() }
                val access = if (visibility.selectedItemPosition == 1) "public" else "private"
                if (botName.isBlank() || botUsername.isBlank()) {
                    Toast.makeText(this, "Укажи имя и username.", Toast.LENGTH_SHORT).show()
                    return@setOnClickListener
                }
                dialog.dismiss()
                worker.execute {
                    try {
                        val created = SkyNativeBotsRepository(this).createBot(botName, botUsername, botDescription, access, botCommands)
                        runOnUiThread {
                            if (isFinishing || isDestroyed) return@runOnUiThread
                            showNewBotToken(created)
                            loadBots()
                        }
                    } catch (error: Exception) {
                        runOnUiThread { Toast.makeText(this, botErrorText(error), Toast.LENGTH_LONG).show() }
                    }
                }
            }
        }
        dialog.show()
    }

    private fun showNewBotToken(created: SkyNativeCreatedBot) {
        AlertDialog.Builder(this).setTitle("Бот создан")
            .setMessage(created.bot.name + "\n@" + (created.bot.username ?: created.bot.botId) +
                "\n\nТокен показывается один раз. Сохрани его:\n\n" + created.token)
            .setPositiveButton("Копировать токен") { _, _ ->
                val clipboard = getSystemService(CLIPBOARD_SERVICE) as ClipboardManager
                clipboard.setPrimaryClip(ClipData.newPlainText("SKY bot token", created.token))
                Toast.makeText(this, "Токен скопирован.", Toast.LENGTH_SHORT).show()
            }.setNegativeButton("Закрыть", null).show()
    }

    private fun showOwnedBotActions(bot: SkyNativeBot) {
        val options = listOf(
            "Открыть диалог",
            if (bot.visibility == "private") "Сделать общедоступным" else "Сделать личным",
            if (bot.status == "active") "Выключить бота" else "Включить бота",
            "Заменить токен",
        )
        AlertDialog.Builder(this).setTitle(bot.name).setItems(options.toTypedArray()) { _, index ->
            when (index) {
                0 -> startBotFromCatalog(bot.botId)
                1 -> updateOwnedBot(bot, JSONObject().put("visibility", if (bot.visibility == "private") "public" else "private"))
                2 -> updateOwnedBot(bot, JSONObject().put("status", if (bot.status == "active") "disabled" else "active"))
                3 -> rotateBotToken(bot)
            }
        }.setNegativeButton("Готово", null).show()
    }

    private fun updateOwnedBot(bot: SkyNativeBot, updates: JSONObject) {
        worker.execute {
            try {
                SkyNativeBotsRepository(this).updateBot(bot.id, updates)
                loadBots()
            } catch (error: Exception) {
                runOnUiThread { Toast.makeText(this, botErrorText(error), Toast.LENGTH_LONG).show() }
            }
        }
    }

    private fun rotateBotToken(bot: SkyNativeBot) {
        worker.execute {
            try {
                val token = SkyNativeBotsRepository(this).rotateToken(bot.id)
                runOnUiThread {
                    AlertDialog.Builder(this).setTitle("Новый токен")
                        .setMessage("Старый токен отозван. Сохрани новый — повторно получить его нельзя:\n\n" + token)
                        .setPositiveButton("Копировать") { _, _ ->
                            val clipboard = getSystemService(CLIPBOARD_SERVICE) as ClipboardManager
                            clipboard.setPrimaryClip(ClipData.newPlainText("SKY bot token", token))
                        }.setNegativeButton("Закрыть", null).show()
                }
            } catch (error: Exception) {
                runOnUiThread { Toast.makeText(this, botErrorText(error), Toast.LENGTH_LONG).show() }
            }
        }
    }

    private fun startBotFromCatalog(botId: String) {
        worker.execute {
            try {
                val repository = SkyNativeBotsRepository(this)
                val chat = repository.startChat(botId)
                val messages = repository.messages(chat.chatId)
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    selectedBotChat = chat
                    botMessages = messages
                    tab = Tab.CHATS
                    chatsFilter = ChatsFilter.BOTS
                    render()
                }
            } catch (error: Exception) {
                runOnUiThread { Toast.makeText(this, botErrorText(error), Toast.LENGTH_LONG).show() }
            }
        }
    }

    private fun openBotChat(chat: SkyNativeBotChat) {
        botChatLoading = true
        selectedBotChat = chat
        botMessages = emptyList()
        render()
        worker.execute {
            try {
                val result = SkyNativeBotsRepository(this).messages(chat.chatId)
                runOnUiThread {
                    if (isFinishing || isDestroyed || selectedBotChat?.chatId != chat.chatId) return@runOnUiThread
                    botMessages = result
                    botChatLoading = false
                    render()
                }
            } catch (error: Exception) {
                runOnUiThread {
                    botChatLoading = false
                    Toast.makeText(this, botErrorText(error), Toast.LENGTH_LONG).show()
                    render()
                }
            }
        }
    }

    private fun botChatScreen(parent: LinearLayout, chat: SkyNativeBotChat) {
        parent.addView(info(chat.botName, chat.botDescription.ifBlank { "Диалог с ботом SKY" }, "БОТ"))
        parent.addView(primary("Обновить сообщения") {
            botChatLoading = true
            render()
            worker.execute {
                try {
                    val result = SkyNativeBotsRepository(this).messages(chat.chatId)
                    runOnUiThread { botMessages = result; botChatLoading = false; render() }
                } catch (error: Exception) {
                    runOnUiThread { botChatLoading = false; Toast.makeText(this, botErrorText(error), Toast.LENGTH_LONG).show(); render() }
                }
            }
        })
        if (botChatLoading) parent.addView(info("Бот", "Обновляем сообщения…", "SKY"))
        botMessages.forEach { message ->
            val card = vCard().apply {
                background = rounded(if (message.sender == "user") c.soft else c.card, 15)
                setPadding(dp(12), dp(10), dp(12), dp(10))
            }
            card.addView(txt(if (message.sender == "user") "Вы" else chat.botName, 11f, c.accent, true))
            card.addView(txt(message.text, 14f, c.text, false).apply { setPadding(0, dp(4), 0, 0) })
            parent.addView(card)
        }
        val editor = EditText(this).apply {
            hint = "Сообщение боту"
            setText(botMessageDraft)
            minLines = 1
            maxLines = 4
            addTextChangedListener(object : TextWatcher {
                override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
                override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) { botMessageDraft = s?.toString().orEmpty() }
                override fun afterTextChanged(s: Editable?) = Unit
            })
        }
        parent.addView(editor)
        parent.addView(primary("Отправить") {
            val text = editor.text.toString()
            if (text.isNotBlank()) sendBotMessage(chat, text)
        })
    }

    private fun sendBotMessage(chat: SkyNativeBotChat, text: String) {
        botChatLoading = true
        botMessageDraft = text
        render()
        worker.execute {
            try {
                val repository = SkyNativeBotsRepository(this)
                repository.sendMessage(chat.chatId, text)
                val result = repository.messages(chat.chatId)
                runOnUiThread {
                    if (isFinishing || isDestroyed || selectedBotChat?.chatId != chat.chatId) return@runOnUiThread
                    botMessages = result
                    botMessageDraft = ""
                    botChatLoading = false
                    loadBots()
                    render()
                }
            } catch (error: Exception) {
                runOnUiThread {
                    botChatLoading = false
                    Toast.makeText(this, botErrorText(error), Toast.LENGTH_LONG).show()
                    render()
                }
            }
        }
    }

    private fun loadBots() {
        if (botsLoading || SkySessionStore(this).read() == null) return
        botsLoading = true
        botsError = null
        if ((tab == Tab.BOTS || (tab == Tab.CHATS && chatsFilter == ChatsFilter.BOTS)) && selectedBotChat == null) render()
        worker.execute {
            try {
                val repository = SkyNativeBotsRepository(this)
                val mine = repository.ownedBots()
                val catalog = repository.catalog()
                val chats = repository.chats()
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    ownedBots = mine
                    publicBots = catalog
                    botChats = chats
                    botsLoading = false
                    botsError = null
                    if (tab == Tab.BOTS || (tab == Tab.CHATS && chatsFilter == ChatsFilter.BOTS)) render()
                }
            } catch (error: Exception) {
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    botsLoading = false
                    botsError = botErrorText(error)
                    if (tab == Tab.BOTS || (tab == Tab.CHATS && chatsFilter == ChatsFilter.BOTS)) render()
                }
            }
        }
    }

    private fun botErrorText(error: Exception): String = when ((error as? SkyNativeMessagingException)?.code) {
        "bot_creation_rate_limited" -> "Можно создать не более пяти ботов в час."
        "invalid_bot_username", "bot_username_taken" -> "Этот username некорректен или уже занят."
        "invalid_bot_visibility" -> "Выбери личный или общедоступный доступ."
        "invalid_bot_token_response" -> "Сервер не вернул токен бота."
        "bot_chat_not_found", "bot_not_found" -> "Бот или диалог больше недоступен."
        "session_missing", "not_authenticated" -> "Сессия истекла. Войди снова."
        "network_unavailable" -> "Нет соединения с сервером."
        else -> error.message ?: "Не удалось выполнить действие с ботом."
    }


    private fun ensureCallManager(): SkyNativeCallManager {
        callManager?.let { return it }
        val created = SkyNativeCallManager(this, object : SkyNativeCallListener {
            override fun onCallState(state: SkyNativeCallUiState?) {
                handleCallState(state)
            }
            override fun onCallFinished(entry: SkyNativeCallLogEntry) {
                try { SkyNativeCallHistoryStore(this@MainActivity).add(entry) } catch (_: Exception) { }
                if (tab == Tab.CALLS && !isFinishing && !isDestroyed) render()
            }
            override fun onCallError(message: String) {
                if (!isFinishing && !isDestroyed) {
                    Toast.makeText(this@MainActivity, message, Toast.LENGTH_LONG).show()
                }
            }
            override fun onLiveConnected() {
                reconcileAfterLiveReconnect()
            }
            override fun onLiveEvent(type: String, conversationId: String?) {
                handleNativeLiveEvent(type, conversationId)
            }
        })
        callManager = created
        return created
    }

    private fun prepareCallSignaling(currentAccount: SkyNativeAccount) {
        if (callSignalingPreparing || isFinishing || isDestroyed) return
        callSignalingPreparing = true
        worker.execute {
            try {
                SkyNativeDeviceRegistrationRepository(this).ensureRegistered(currentAccount.id)
                val latestContacts = try {
                    SkyNativeMessagingRepository(this).contacts()
                } catch (_: Exception) {
                    emptyList()
                }
                runOnUiThread {
                    callSignalingPreparing = false
                    if (isFinishing || isDestroyed || account?.id != currentAccount.id) return@runOnUiThread
                    contacts = latestContacts
                    ensureCallManager().connect()
                    if (tab == Tab.CALLS) render()
                }
            } catch (error: Exception) {
                runOnUiThread {
                    callSignalingPreparing = false
                    if (!isFinishing && !isDestroyed && tab == Tab.CALLS) {
                        Toast.makeText(this, "Не удалось подключить звонки: " + (error.message ?: "ошибка устройства"), Toast.LENGTH_LONG).show()
                        render()
                    }
                }
            }
        }
    }

    private fun startCallWithPermissions(conversationId: String, peerName: String, media: String) {
        val needed = mutableListOf(android.Manifest.permission.RECORD_AUDIO)
        if (media == "video") needed.add(android.Manifest.permission.CAMERA)
        val missing = needed.filter {
            checkSelfPermission(it) != android.content.pm.PackageManager.PERMISSION_GRANTED
        }
        if (missing.isNotEmpty()) {
            pendingOutgoingCall = Triple(conversationId, peerName, media)
            pendingIncomingCallAccept = false
            requestPermissions(missing.toTypedArray(), CALL_PERMISSION_REQUEST)
            return
        }
        startCallWhenConnected(conversationId, peerName, media, 10)
    }

    private fun startCallWhenConnected(conversationId: String, peerName: String, media: String, attempts: Int) {
        val manager = ensureCallManager()
        if (manager.isConnected()) {
            manager.startOutgoing(conversationId, peerName, media)
            return
        }
        manager.connect()
        if (attempts <= 0) {
            Toast.makeText(this, "Сервер звонков пока не подключился. Повтори попытку.", Toast.LENGTH_LONG).show()
            return
        }
        android.os.Handler(mainLooper).postDelayed({
            if (!isFinishing && !isDestroyed) startCallWhenConnected(conversationId, peerName, media, attempts - 1)
        }, 400)
    }

    private fun requestIncomingCallPermissions(media: String) {
        val needed = mutableListOf(android.Manifest.permission.RECORD_AUDIO)
        if (media == "video") needed.add(android.Manifest.permission.CAMERA)
        val missing = needed.filter {
            checkSelfPermission(it) != android.content.pm.PackageManager.PERMISSION_GRANTED
        }
        if (missing.isNotEmpty()) {
            pendingIncomingCallAccept = true
            pendingOutgoingCall = null
            requestPermissions(missing.toTypedArray(), CALL_PERMISSION_REQUEST)
        } else ensureCallManager().acceptIncoming()
    }

    private fun handleCallState(state: SkyNativeCallUiState?) {
        currentCallUiState = state
        if (state == null) {
            callDialog?.dismiss()
            callDialog = null
            callStatusView = null
            callMuteButton = null
            callSpeakerButton = null
            callCameraButton = null
            callManager?.detachVideoRenderers()
            if (tab == Tab.CALLS && !isFinishing && !isDestroyed) render()
            return
        }
        if (state.incoming) {
            if (shouldAcceptIncomingCall(state.conversationId)) {
                showIncomingCallDialog(state)
            } else {
                callDialogIncoming = true
                callManager?.rejectIncoming()
                Toast.makeText(this, "Входящий звонок отклонён настройками конфиденциальности.", Toast.LENGTH_SHORT).show()
            }
        } else {
            showActiveCallDialog(state)
        }
    }

    private fun showIncomingCallDialog(state: SkyNativeCallUiState) {
        if (callDialog?.isShowing == true && callDialogIncoming) {
            callStatusView?.text = state.status
            return
        }
        callDialog?.dismiss()
        callDialogIncoming = true
        val text = TextView(this).apply {
            text = if (state.media == "video") "Входящий видеозвонок" else "Входящий аудиозвонок"
            textSize = 17f
            setTextColor(c.text)
            setPadding(dp(20), dp(18), dp(20), dp(18))
        }
        val dialog = AlertDialog.Builder(this)
            .setTitle(state.peerName)
            .setView(text)
            .setNegativeButton("Отклонить", null)
            .setPositiveButton("Ответить", null)
            .create()
        dialog.setCancelable(false)
        dialog.setOnShowListener {
            dialog.getButton(AlertDialog.BUTTON_NEGATIVE).setOnClickListener {
                dialog.dismiss()
                ensureCallManager().rejectIncoming()
            }
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                dialog.dismiss()
                requestIncomingCallPermissions(state.media)
            }
        }
        dialog.setOnDismissListener {
            if (callDialog === dialog) callDialog = null
        }
        callDialog = dialog
        dialog.show()
    }

    private fun showActiveCallDialog(state: SkyNativeCallUiState) {
        if (callDialog?.isShowing == true && !callDialogIncoming) {
            callStatusView?.text = state.status
            callMuteButton?.text = if (state.muted) "Включить микрофон" else "Выключить микрофон"
            callSpeakerButton?.text = if (state.speaker) "Слуховой динамик" else "Громкая связь"
            callCameraButton?.text = if (state.cameraEnabled) "Выключить камеру" else "Включить камеру"
            return
        }
        callDialog?.dismiss()
        callDialogIncoming = false
        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(14), dp(8), dp(14), dp(8))
        }
        val status = txt(state.status, 14f, c.muted, false).apply {
            gravity = Gravity.CENTER
            setPadding(dp(8), dp(12), dp(8), dp(12))
        }
        callStatusView = status
        content.addView(status)
        if (state.media == "video") {
            val remote = SurfaceViewRenderer(this).apply {
                setZOrderMediaOverlay(false)
            }
            val local = SurfaceViewRenderer(this).apply {
                setZOrderMediaOverlay(true)
            }
            content.addView(remote, LinearLayout.LayoutParams(MATCH, dp(260)))
            content.addView(local, LinearLayout.LayoutParams(dp(112), dp(150)).apply {
                gravity = Gravity.END
                topMargin = dp(8)
            })
            remoteCallRenderer = remote
            localCallRenderer = local
            ensureCallManager().attachVideoRenderers(local, remote)
        }
        val controls = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER }
        val mute = txt(if (state.muted) "Включить микрофон" else "Выключить микрофон", 11f, c.accent, true).apply {
            setPadding(dp(6), dp(10), dp(6), dp(10))
            setOnClickListener {
                val value = !((currentCallUiState?.muted) ?: state.muted)
                ensureCallManager().setMuted(value)
                text = if (value) "Включить микрофон" else "Выключить микрофон"
            }
        }
        val speaker = txt(if (state.speaker) "Слуховой динамик" else "Громкая связь", 11f, c.accent, true).apply {
            setPadding(dp(6), dp(10), dp(6), dp(10))
            setOnClickListener {
                val value = !((currentCallUiState?.speaker) ?: state.speaker)
                ensureCallManager().setSpeaker(value)
                text = if (value) "Слуховой динамик" else "Громкая связь"
            }
        }
        callMuteButton = mute
        callSpeakerButton = speaker
        controls.addView(mute, LinearLayout.LayoutParams(0, WRAP, 1f))
        controls.addView(speaker, LinearLayout.LayoutParams(0, WRAP, 1f))
        if (state.media == "video") {
            val camera = txt(if (state.cameraEnabled) "Выключить камеру" else "Включить камеру", 11f, c.accent, true).apply {
                setPadding(dp(6), dp(10), dp(6), dp(10))
                setOnClickListener {
                    val value = !((currentCallUiState?.cameraEnabled) ?: state.cameraEnabled)
                    ensureCallManager().setCameraEnabled(value)
                    text = if (value) "Выключить камеру" else "Включить камеру"
                }
            }
            callCameraButton = camera
            controls.addView(camera, LinearLayout.LayoutParams(0, WRAP, 1f))
            val switch = txt("↻", 19f, c.accent, true).apply {
                setPadding(dp(8), dp(8), dp(8), dp(8))
                setOnClickListener { ensureCallManager().switchCamera() }
            }
            controls.addView(switch)
        }
        content.addView(controls)
        val dialog = AlertDialog.Builder(this).setTitle(state.peerName)
            .setView(content)
            .setNegativeButton("Завершить") { _, _ -> ensureCallManager().endCall() }
            .create()
        dialog.setCancelable(false)
        dialog.setOnDismissListener {
            if (callDialog === dialog) {
                callDialog = null
                ensureCallManager().detachVideoRenderers()
            }
        }
        callDialog = dialog
        dialog.show()
    }

    private fun currentCallUiState(): SkyNativeCallUiState? = currentCallUiState

    private fun contactList(parent: LinearLayout) {
        parent.addView(heading("Контакты и поиск"))
        parent.addView(info("Поиск по SKY ID", "Найди пользователя по его уникальному публичному ID. Номер телефона и данные для входа не раскрываются.", "Приватность"))
        parent.addView(primary("Найти по SKY ID") { promptContactSearch() })
        parent.addView(secondaryAction("Сканировать QR-код") { scanSkyQr() })
        parent.addView(primary("Добавить из телефонной книги") { launchPhoneBookContactPicker() })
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
            val subtitle = "@" + item.publicId + " · " + state
            parent.addView(row(initials(item.displayName), item.displayName, subtitle, "›", item.verified) {
                showContactProfile(item.publicId)
            })
        }
        parent.addView(primary(if (loading) "Загрузка…" else "Обновить контакты") { loadContacts() })
    }

    private fun launchPhoneBookContactPicker() {
        val picker = Intent(Intent.ACTION_PICK, ContactsContract.CommonDataKinds.Phone.CONTENT_URI)
        try {
            startActivityForResult(picker, PHONEBOOK_CONTACT_PICK_REQUEST)
        } catch (_: Exception) {
            Toast.makeText(this, "Не удалось открыть телефонную книгу Android.", Toast.LENGTH_LONG).show()
        }
    }

    private fun handlePhoneBookContactPick(uri: Uri) {
        val selected = try {
            contentResolver.query(
                uri,
                arrayOf(ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME, ContactsContract.CommonDataKinds.Phone.NUMBER),
                null,
                null,
                null,
            )?.use { cursor ->
                if (!cursor.moveToFirst()) null else {
                    val name = cursor.getString(cursor.getColumnIndexOrThrow(ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME)).orEmpty().trim()
                    val number = cursor.getString(cursor.getColumnIndexOrThrow(ContactsContract.CommonDataKinds.Phone.NUMBER)).orEmpty().trim()
                    if (name.isBlank() || number.isBlank()) null else name to number
                }
            }
        } catch (_: Exception) { null }
        if (selected == null) {
            Toast.makeText(this, "Не удалось прочитать выбранный контакт.", Toast.LENGTH_LONG).show()
            return
        }
        showPhoneBookContactLinkDialog(selected.first, selected.second)
    }

    private fun showPhoneBookContactLinkDialog(name: String, phone: String) {
        val skyId = EditText(this).apply {
            hint = "SKY ID (9 цифр)"
            inputType = InputType.TYPE_CLASS_NUMBER
            isSingleLine = true
        }
        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(6), dp(20), dp(4))
            addView(txt(name, 15f, c.text, true))
            addView(txt(phone, 12f, c.muted, false).apply { setPadding(0, dp(4), 0, dp(10)) })
            addView(txt("Номер остаётся в телефонной книге и не отправляется на сервер. Для добавления в SKY укажи публичный SKY ID этого человека.", 12f, c.muted, false).apply {
                setPadding(0, 0, 0, dp(10))
            })
            addView(skyId, LinearLayout.LayoutParams(MATCH, WRAP))
        }
        val dialog = AlertDialog.Builder(this).setTitle("Добавить контакт в SKY").setView(content)
            .setNegativeButton("Отмена", null).setPositiveButton("Отправить запрос", null).create()
        dialog.setOnShowListener {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val publicId = skyId.text.toString().trim()
                if (!Regex("^[0-9]{9}$").matches(publicId)) {
                    skyId.error = "Введи корректный 9-значный SKY ID"
                    return@setOnClickListener
                }
                dialog.dismiss()
                performContactAction("request", publicId)
            }
        }
        dialog.show()
    }

    private fun saveProfileToPhoneBook(profile: SkyNativeContactProfile) {
        val insert = Intent(ContactsContract.Intents.Insert.ACTION).apply {
            type = ContactsContract.Contacts.CONTENT_TYPE
            putExtra(ContactsContract.Intents.Insert.NAME, profile.displayName)
            putExtra(ContactsContract.Intents.Insert.NOTES, "SKY ID: ${profile.publicId}")
        }
        try { startActivity(insert) }
        catch (_: Exception) {
            Toast.makeText(this, "Не удалось открыть создание контакта Android.", Toast.LENGTH_LONG).show()
        }
    }

    private fun showNewMessageDialog() {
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
            .setTitle("Новое сообщение")
            .setMessage("Введи публичный SKY ID пользователя, чтобы открыть личную переписку.")
            .setView(container)
            .setNegativeButton("Отмена", null)
            .setPositiveButton("Открыть чат", null)
            .create()
        dialog.setOnShowListener {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val publicId = field.text.toString().trim()
                if (!Regex("^(1|[0-9]{9})$").matches(publicId)) {
                    field.error = "Введи корректный SKY ID"
                    return@setOnClickListener
                }
                dialog.dismiss()
                createDirectConversation(publicId)
            }
        }
        dialog.show()
    }

    private fun createDirectConversation(publicId: String) {
        if (loading) return
        loading = true
        worker.execute {
            try {
                val repository = SkyNativeMessagingRepository(this)
                val opened = repository.openDirectConversation(publicId)
                val refreshed = repository.conversations()
                val refreshedContacts = repository.contacts()
                val conversation = refreshed.firstOrNull { it.id == opened.conversationId }
                    ?: throw SkyNativeMessagingException("conversation_not_found")
                runOnUiThread {
                    loading = false
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    conversations = refreshed
                    contacts = refreshedContacts
                    tab = Tab.CHATS
                    settingsPage = null
                    selectedContactProfile = null
                    selectedBotChat = null
                    render()
                    openConversation(conversation)
                }
            } catch (error: Exception) {
                runOnUiThread {
                    loading = false
                    if (!isFinishing && !isDestroyed) {
                        Toast.makeText(this, contactError(error), Toast.LENGTH_LONG).show()
                    }
                }
            }
        }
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
        selectedContactProfile = profile
        loading = false
        render()
        loadProfileAvatar(profile.publicId)
    }

    private fun copySkyId(publicId: String) {
        val clipboard = getSystemService(CLIPBOARD_SERVICE) as ClipboardManager
        clipboard.setPrimaryClip(ClipData.newPlainText("SKY ID", publicId))
        Toast.makeText(this, "SKY ID скопирован.", Toast.LENGTH_SHORT).show()
    }

    private fun showProfileQr(publicId: String) {
        try {
            val hints = hashMapOf<EncodeHintType, Any>(
                EncodeHintType.ERROR_CORRECTION to ErrorCorrectionLevel.M,
                EncodeHintType.MARGIN to 2,
            )
            val matrix = QRCodeWriter().encode("SKY:" + publicId, BarcodeFormat.QR_CODE, 480, 480, hints)
            val qr = Bitmap.createBitmap(matrix.width, matrix.height, Bitmap.Config.ARGB_8888)
            for (y in 0 until matrix.height) {
                for (x in 0 until matrix.width) {
                    qr.setPixel(x, y, if (matrix.get(x, y)) Color.rgb(23, 63, 88) else Color.WHITE)
                }
            }
            val content = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                gravity = Gravity.CENTER
                setPadding(dp(18), dp(12), dp(18), dp(8))
            }
            content.addView(ImageView(this).apply {
                setImageBitmap(qr)
                scaleType = ImageView.ScaleType.FIT_CENTER
                background = rounded(Color.WHITE, 18)
                setPadding(dp(10), dp(10), dp(10), dp(10))
            }, LinearLayout.LayoutParams(dp(244), dp(244)))
            content.addView(txt("SKY ID · " + publicId, 14f, c.accent, true).apply {
                gravity = Gravity.CENTER
                setPadding(0, dp(12), 0, dp(3))
            })
            content.addView(txt("Отсканируй код в разделе «Контакты» приложения SKY.", 12f, c.muted, false).apply {
                gravity = Gravity.CENTER
                textAlignment = View.TEXT_ALIGNMENT_CENTER
            })
            val dialog = AlertDialog.Builder(this)
                .setTitle("QR-код профиля")
                .setView(content)
                .setPositiveButton("Скопировать SKY ID") { _, _ -> copySkyId(publicId) }
                .setNegativeButton("Готово", null)
                .create()
            dialog.setOnDismissListener { qr.recycle() }
            dialog.show()
        } catch (_: Exception) {
            Toast.makeText(this, "Не удалось создать QR-код профиля.", Toast.LENGTH_LONG).show()
        }
    }

    private fun scanSkyQr() {
        val options = GmsBarcodeScannerOptions.Builder()
            .setBarcodeFormats(Barcode.FORMAT_QR_CODE)
            .enableAutoZoom()
            .build()
        GmsBarcodeScanning.getClient(this, options).startScan()
            .addOnSuccessListener { barcode ->
                val value = barcode.rawValue.orEmpty().trim()
                val publicId = when {
                    value.startsWith("SKY:") -> value.removePrefix("SKY:")
                    value.startsWith("sky://user/") -> value.removePrefix("sky://user/")
                    else -> value
                }
                if (!Regex("^(1|[0-9]{9})$").matches(publicId)) {
                    Toast.makeText(this, "Этот QR-код не содержит SKY ID.", Toast.LENGTH_LONG).show()
                } else {
                    showContactProfile(publicId)
                }
            }
            .addOnCanceledListener { }
            .addOnFailureListener {
                Toast.makeText(this, "Не удалось отсканировать QR-код.", Toast.LENGTH_LONG).show()
            }
    }

    private fun showContactProfileMenu(anchor: View, profile: SkyNativeContactProfile) {
        val popup = PopupMenu(this, anchor)
        popup.menu.add(0, 1, 0, "Сохранить в телефонную книгу")
        val incoming = contacts.any {
            it.publicId == profile.publicId && it.status == "pending" && it.direction == "incoming"
        }
        val outgoing = contacts.any {
            it.publicId == profile.publicId && it.status == "pending" && it.direction != "incoming"
        }
        when {
            profile.blockedByMe -> popup.menu.add(0, 5, 1, "Разблокировать")
            incoming -> popup.menu.add(0, 3, 1, "Принять запрос")
            outgoing -> popup.menu.add(0, 4, 1, "Отменить запрос")
            profile.isContact -> popup.menu.add(0, 6, 1, "Удалить из контактов")
            !profile.blockedByThem -> popup.menu.add(0, 2, 1, "Добавить контакт")
        }
        if (!profile.blockedByMe && !profile.blockedByThem) {
            popup.menu.add(0, 7, 2, "Заблокировать")
        }
        popup.setOnMenuItemClickListener { item ->
            when (item.itemId) {
                1 -> saveProfileToPhoneBook(profile)
                2 -> performContactAction("request", profile.publicId)
                3 -> performContactAction("accept", profile.publicId)
                4 -> performContactAction("cancel", profile.publicId)
                5 -> performContactAction("unblock", profile.publicId)
                6 -> confirmContactAction("delete", profile.publicId)
                7 -> confirmContactAction("block", profile.publicId)
            }
            true
        }
        popup.show()
    }

    private fun contactProfileScreen(parent: LinearLayout, profile: SkyNativeContactProfile) {
        val profileCard = vCard().apply {
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(dp(20), dp(24), dp(20), dp(22))
        }
        val profileAvatar = if (profile.publicId == conversationAvatarPublicId) conversationAvatarBitmap
            else chatListAvatarBitmaps[profile.publicId]
        profileCard.addView(conversationAvatarView(profile.displayName, profileAvatar, 104),
            LinearLayout.LayoutParams(dp(104), dp(104)))
        profileCard.addView(txt(profile.displayName, 23f, c.text, true).apply {
            gravity = Gravity.CENTER
            text = verifiedName(profile.displayName, profile.verified)
            setPadding(0, dp(14), 0, dp(3))
        })
        profileCard.addView(txt(if (profile.verified) "Подтверждённый профиль SKY" else "Пользователь SKY", 12f, c.muted, false).apply {
            gravity = Gravity.CENTER
        })
        profileCard.addView(txt("SKY ID · " + profile.publicId, 13f, c.accent, true).apply {
            gravity = Gravity.CENTER
            setPadding(0, dp(8), 0, 0)
            isClickable = true
            isFocusable = true
            contentDescription = "Скопировать SKY ID"
            setOnClickListener { copySkyId(profile.publicId) }
        })
        parent.addView(profileCard)
        val actions = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            setPadding(0, dp(2), 0, dp(4))
        }
        actions.addView(profileAction(R.drawable.ic_action_send, "Сообщение") { createDirectConversation(profile.publicId) },
            LinearLayout.LayoutParams(0, dp(76), 1f).apply { marginEnd = dp(6) })
        actions.addView(profileAction(R.drawable.ic_action_audio, "Аудио") { startProfileCall(profile, "audio") },
            LinearLayout.LayoutParams(0, dp(76), 1f).apply { marginEnd = dp(6) })
        actions.addView(profileAction(R.drawable.ic_action_video, "Видео") { startProfileCall(profile, "video") },
            LinearLayout.LayoutParams(0, dp(76), 1f).apply { marginEnd = dp(6) })
        actions.addView(profileAction(R.drawable.ic_action_qr, "QR-код") { showProfileQr(profile.publicId) },
            LinearLayout.LayoutParams(0, dp(76), 1f))
        parent.addView(actions)
        val relation = when {
            profile.blockedByMe -> "Пользователь заблокирован тобой."
            profile.blockedByThem -> "Этот пользователь ограничил взаимодействие с тобой."
            profile.isContact -> "Уже находится в твоих контактах."
            contacts.any { it.publicId == profile.publicId && it.status == "pending" && it.direction == "incoming" } -> "Входящий запрос на добавление."
            contacts.any { it.publicId == profile.publicId && it.status == "pending" } -> "Запрос на добавление отправлен."
            else -> "Пока не добавлен в контакты."
        }
        parent.addView(info("Статус контакта", relation, "SKY"))
        parent.addView(info("Публичный идентификатор", profile.publicId, "SKY ID"))

    }

    private fun startProfileCall(profile: SkyNativeContactProfile, media: String) {
        val existingConversationId = profile.conversationId
            ?: selectedConversation?.takeIf { it.kind == "direct" && it.otherPublicId == profile.publicId }?.id
        if (existingConversationId != null) {
            startCallWithPermissions(existingConversationId, profile.displayName, media)
            return
        }
        if (loading) return
        loading = true
        worker.execute {
            try {
                val opened = SkyNativeMessagingRepository(this).openDirectConversation(profile.publicId)
                runOnUiThread {
                    loading = false
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    val conversationId = opened.conversationId
                    if (conversationId.isNullOrBlank()) {
                        Toast.makeText(this, "Не удалось открыть переписку для звонка.", Toast.LENGTH_LONG).show()
                    } else startCallWithPermissions(conversationId, profile.displayName, media)
                }
            } catch (error: Exception) {
                runOnUiThread {
                    loading = false
                    if (!isFinishing && !isDestroyed) Toast.makeText(this, contactError(error), Toast.LENGTH_LONG).show()
                }
            }
        }
    }

    private fun confirmContactAction(action: String, publicId: String) {
        val isBlock = action == "block"
        AlertDialog.Builder(this)
            .setTitle(if (isBlock) "Заблокировать пользователя?" else "Удалить из контактов?")
            .setMessage(if (isBlock) "Пользователь не сможет начать с тобой переписку." else "История переписки останется сохранённой.")
            .setNegativeButton("Отмена", null)
            .setPositiveButton("Продолжить") { _, _ -> performContactAction(action, publicId) }
            .show()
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
                    val shouldRefreshProfile = selectedContactProfile?.publicId == publicId && action != "open"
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
                    if (shouldRefreshProfile) showContactProfile(publicId)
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
        parent.addView(hero("Звонки SKY", "Аудио- и видеозвонки через защищённое соединение с ретрансляцией TURN.", "◉"))
        val entries = SkyNativeCallHistoryStore(this).list()
        parent.addView(heading("Недавние звонки"))
        if (entries.isEmpty()) {
            parent.addView(emptyState("История звонков пуста", "Здесь появятся входящие и исходящие аудио- и видеозвонки."))
        } else {
            entries.forEach { entry ->
                val date = SimpleDateFormat("dd.MM · HH:mm", Locale.getDefault()).format(Date(entry.startedAt))
                val direction = if (entry.direction == "incoming") "Входящий" else "Исходящий"
                val media = if (entry.media == "video") "видео" else "аудио"
                val result = when (entry.result) {
                    "completed" -> " · " + entry.durationSeconds + " сек."
                    "missed" -> " · пропущен"
                    "declined" -> " · отклонён"
                    "no-answer" -> " · нет ответа"
                    "failed" -> " · ошибка соединения"
                    else -> ""
                }
                parent.addView(row(
                    if (entry.direction == "incoming") "↙" else "↗",
                    entry.peerName,
                    "$direction · $media · $date$result",
                    "Позвонить",
                ) {
                    startCallWithPermissions(entry.conversationId, entry.peerName, entry.media)
                })
            }
        }
        parent.addView(info("Звонки по WebRTC", "Голос и видео идут по прямому соединению или через ретрансляцию TURN. Технические параметры подключения здесь не отображаются.", "WebRTC"))
    }

    private fun settings(parent: LinearLayout) {
        parent.addView(profileCard())
        parent.addView(heading("Аккаунт и безопасность"))
        settingRow(parent, "Аккаунт", "Профиль, имя и уникальный ID", "♙")
        settingRow(parent, "Конфиденциальность и безопасность", "Доступ к перепискам, видимость и устройства", "◇")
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

    private fun accountProfilePanel(parent: LinearLayout) {
        val profile = ownProfile
        val displayName = profile?.displayName ?: account?.name ?: "Аккаунт SKY"
        val publicId = profile?.publicId ?: account?.id ?: "—"
        val card = vCard().apply { setPadding(dp(14), dp(14), dp(14), dp(12)) }
        val identity = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val avatar = FrameLayout(this).apply {
            clipChildren = false
            clipToPadding = false
        }
        avatar.addView(
            conversationAvatarView(displayName, ownProfileAvatar, 72),
            FrameLayout.LayoutParams(dp(72), dp(72)),
        )
        avatar.addView(txt("✎", 12f, Color.WHITE, true).apply {
            gravity = Gravity.CENTER
            background = rounded(c.accent, 14)
            setPadding(dp(5), dp(3), dp(5), dp(3))
        }, FrameLayout.LayoutParams(WRAP, WRAP, Gravity.BOTTOM or Gravity.END))
        avatar.setOnClickListener { if (!ownProfileLoading) launchProfileAvatarPicker() }
        identity.addView(avatar, LinearLayout.LayoutParams(dp(72), dp(72)))
        val details = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(14), 0, 0, 0)
        }
        details.addView(txt(displayName, 17f, c.text, true))
        details.addView(txt("SKY ID · $publicId", 12f, c.accent, true).apply {
            setPadding(0, dp(5), 0, 0)
        })
        details.addView(txt(
            if (profile?.avatarUpdatedAt != null) "Фото профиля установлено" else "Добавь фото профиля",
            11f, c.muted, false,
        ).apply { setPadding(0, dp(5), 0, 0) })
        identity.addView(details, LinearLayout.LayoutParams(0, WRAP, 1f))
        card.addView(identity)
        val actions = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            setPadding(0, dp(14), 0, 0)
        }
        actions.addView(compactProfileAction("Изменить фото") {
            if (!ownProfileLoading) launchProfileAvatarPicker()
        }, LinearLayout.LayoutParams(0, dp(38), 1f).apply { marginEnd = dp(6) })
        if (profile?.avatarUpdatedAt != null) {
            actions.addView(compactProfileAction("Удалить", danger = true) { confirmDeleteProfileAvatar() },
                LinearLayout.LayoutParams(0, dp(38), 1f).apply { marginEnd = dp(6) })
        }
        actions.addView(compactProfileAction("Обновить") { loadOwnProfile(force = true) },
            LinearLayout.LayoutParams(0, dp(38), 1f))
        card.addView(actions)
        parent.addView(card)
    }

    private fun compactProfileAction(
        label: String,
        danger: Boolean = false,
        click: () -> Unit,
    ): View = txt(label, 11f, if (danger) Color.rgb(204, 74, 81) else c.accent, true).apply {
        gravity = Gravity.CENTER
        includeFontPadding = false
        background = rounded(if (danger) Color.rgb(255, 239, 240) else c.soft, 11)
        setOnClickListener { click() }
    }

    private fun deviceManagementSection(parent: LinearLayout) {
        parent.addView(heading("Устройства"))
        if (devicesLoading) info("Обновляем список", "Получаем зарегистрированные устройства аккаунта.", "Защищённое соединение")
        devicesError?.let { info("Не удалось загрузить устройства", it, "Проверка") }
        val activeDevices = registeredDevices.filter { it.revokedAt == null }
        val revokedDevices = registeredDevices.filter { it.revokedAt != null }
        parent.addView(heading("Активные · ${activeDevices.size}"))
        if (activeDevices.isEmpty()) {
            parent.addView(emptyState("Нет активных устройств", "Зарегистрируй это устройство, чтобы управлять сеансами."))
        } else {
            activeDevices.forEach { device ->
                val subtitle = "Последняя активность · ${formatDeviceDate(device.lastSeenAt)} · ключ ${device.fingerprint.take(10)}…"
                if (device.isCurrentDevice) {
                    parent.addView(info("Это устройство", subtitle, "Текущий сеанс"))
                } else {
                    parent.addView(row("▣", "Другое устройство", subtitle, "Отозвать") {
                        confirmRevokeDevice(device.id)
                    })
                }
            }
        }
        parent.addView(heading("Неактивные · ${revokedDevices.size}"))
        if (revokedDevices.isEmpty()) {
            parent.addView(txt("Отключённых устройств пока нет.", 12f, c.muted, false).apply {
                setPadding(dp(3), dp(2), dp(3), dp(8))
            })
        } else {
            revokedDevices.forEach { device ->
                parent.addView(info(
                    "Доступ отозван",
                    "Последняя активность · ${formatDeviceDate(device.lastSeenAt)} · ключ ${device.fingerprint.take(10)}…",
                    "Неактивное устройство",
                ))
            }
        }
        if (activeDevices.none { it.isCurrentDevice }) {
            parent.addView(primary(
                if (deviceRegistrationLoading) "Регистрируем устройство…" else "Зарегистрировать это устройство",
            ) { registerCurrentDevice() })
        }
        parent.addView(secondaryAction(if (devicesLoading) "Обновляем…" else "Обновить устройства") { loadDevices() })
    }

    private fun formatDeviceDate(timestamp: Long): String =
        if (timestamp <= 0L) "неизвестно"
        else SimpleDateFormat("dd.MM.yyyy · HH:mm", Locale.getDefault()).format(Date(timestamp))

    private fun confirmRevokeDevice(deviceId: String) {
        AlertDialog.Builder(this)
            .setTitle("Отключить устройство?")
            .setMessage("Это устройство потеряет доступ к аккаунту SKY. Отменить действие после отзыва нельзя.")
            .setNegativeButton("Отмена", null)
            .setPositiveButton("Отключить") { _, _ -> revokeRegisteredDevice(deviceId) }
            .show()
    }

    private fun secondaryAction(title: String, click: () -> Unit): View =
        txt(title, 13f, c.accent, true).apply {
            gravity = Gravity.CENTER
            setPadding(dp(12), dp(11), dp(12), dp(11))
            background = rounded(c.soft, 13)
            layoutParams = LinearLayout.LayoutParams(MATCH, WRAP).apply { bottomMargin = dp(8) }
            setOnClickListener { click() }
        }

    private fun currentDeviceDisplayName(): String {
        val model = Build.MODEL.orEmpty().trim()
        val friendly = when (model.uppercase(Locale.ROOT)) {
            "SM-S721B", "SM-S721U", "SM-S721W", "SM-S721N" -> "Samsung Galaxy S24 FE"
            else -> model.ifBlank { "Android" }
        }
        return "SKY Android · " + friendly
    }

    private fun callPrivacyLabel(): String = when (prefs.getString("privacy_call_access", "all")) {
        "contacts" -> "Мои контакты"
        "nobody" -> "Никто"
        else -> "Все"
    }

    private fun showCallPrivacyChooser() {
        val labels = arrayOf("Все", "Мои контакты", "Никто")
        val keys = arrayOf("all", "contacts", "nobody")
        val selected = keys.indexOf(prefs.getString("privacy_call_access", "all")).coerceAtLeast(0)
        AlertDialog.Builder(this)
            .setTitle("Кто может звонить")
            .setSingleChoiceItems(labels, selected) { dialog, which ->
                prefs.edit().putString("privacy_call_access", keys[which]).apply()
                dialog.dismiss()
                render()
            }
            .setNegativeButton("Закрыть", null)
            .show()
    }

    private fun shouldAcceptIncomingCall(conversationId: String): Boolean {
        val peerId = conversations.firstOrNull { it.id == conversationId }?.otherPublicId
        if (!peerId.isNullOrBlank() && contacts.any {
                it.publicId == peerId && it.status == "blocked"
            }) return false
        return when (prefs.getString("privacy_call_access", "all")) {
            "nobody" -> false
            "contacts" -> !peerId.isNullOrBlank() && contacts.any {
                it.publicId == peerId && it.status == "accepted"
            }
            else -> true
        }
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
                note(parent, SkyNativeFirebaseMessaging.statusLabel(this))
                parent.addView(secondaryAction("Повторно зарегистрировать push-токен") {
                    account?.let { SkyNativeFirebaseMessaging.register(this, it.id) }
                    Toast.makeText(this, "Проверяем регистрацию push…", Toast.LENGTH_SHORT).show()
                    render()
                })
                parent.addView(secondaryAction("Настройки уведомлений Android") {
                    val intent = Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                        putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, packageName)
                    }
                    startActivity(intent)
                })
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
                note(parent, "Ключи и локальная идентичность хранятся в Android Keystore. Настройки видимости, помеченные как «Все», пока являются значениями по умолчанию: серверный API ещё не умеет ограничивать их по категориям.")
                info(
                    "Кто может читать переписку",
                    "Личные сообщения доступны участникам личного чата, групповые — участникам группы. SKY использует облачное шифрование для синхронизации; сервер обрабатывает содержимое сообщений. Это не сквозное E2EE.",
                    "Доступ к сообщениям",
                )
                info(
                    "Номер телефона",
                    "Скрыт. Номер не является публичным идентификатором SKY и не показывается в профиле собеседникам.",
                    "Скрыт",
                )
                info(
                    "Кто видит время последнего посещения",
                    "Все. API пока не поддерживает серверные правила видимости времени посещения и статуса «В сети».",
                    "По умолчанию · Все",
                )
                info(
                    "Кто видит фотографии профиля",
                    "Все авторизованные пользователи, которым доступен профиль. Разделения «Все / контакты / никто» на сервере пока нет.",
                    "По умолчанию · Все",
                )
                info(
                    "Пересылка сообщений",
                    "Все. Отдельная серверная политика пересылки и действие «Переслать» пока не подключены.",
                    "По умолчанию · Все",
                )
                parent.addView(row("☎", "Кто может звонить", callPrivacyLabel()) {
                    showCallPrivacyChooser()
                })
                parent.addView(row("▣", "Устройства", "Активные сеансы и отключённые устройства") {
                    openSettings("Устройства")
                })
                parent.addView(row("⊘", "Чёрный список", "Заблокированные аккаунты") {
                    openSettings("Заблокированные контакты")
                })
                info(
                    "Пароль и фраза восстановления",
                    "Не выводятся на экран и не сохраняются приложением в открытом виде.",
                    "Защита аккаунта",
                )
            }
            "Заблокированные контакты" -> {
                note(parent, "Здесь можно проверить список заблокированных аккаунтов и вернуть им возможность писать тебе.")
                val blocked = contacts.filter { it.status == "blocked" }
                if (blocked.isEmpty()) {
                    parent.addView(emptyState("Список пуст", "У тебя пока нет заблокированных контактов."))
                } else {
                    blocked.forEach { item ->
                        parent.addView(row(
                            initials(item.displayName),
                            item.displayName + if (item.verified) " ✓" else "",
                            "@" + item.publicId,
                            "Разблокировать",
                        ) {
                            AlertDialog.Builder(this)
                                .setTitle("Разблокировать пользователя?")
                                .setMessage(item.displayName + " снова сможет отправлять тебе запросы и сообщения.")
                                .setNegativeButton("Отмена", null)
                                .setPositiveButton("Разблокировать") { _, _ ->
                                    performContactAction("unblock", item.publicId)
                                }
                                .show()
                        })
                    }
                }
                parent.addView(primary(if (loading) "Обновляем…" else "Обновить список") { loadContacts() })
            }
            "Устройства" -> {
                note(parent, "Сервер передаёт fingerprint и время активности, но не название модели для других устройств. Текущий телефон определяется Android и показывается с его локальной моделью.")
                if (devicesLoading) info("Обновляем список", "Получаем устройства аккаунта.", "Защищённое соединение")
                devicesError?.let { info("Не удалось загрузить устройства", it, "Проверка") }
                registeredDevices.forEach { device ->
                    val current = device.isCurrentDevice
                    val revoked = device.revokedAt != null
                    val title = when {
                        current -> currentDeviceDisplayName()
                        revoked -> "Отключённое устройство"
                        else -> "Другое устройство"
                    }
                    val subtitle = "Последняя активность · " + formatDeviceDate(device.lastSeenAt) +
                        " · ключ " + device.fingerprint.take(10) + "…"
                    parent.addView(row(
                        "▣",
                        title,
                        subtitle,
                        if (current) "Текущее" else if (revoked) "Отключено" else "Отозвать",
                    ) {
                        if (!current && !revoked) confirmRevokeDevice(device.id)
                    })
                }
                val currentRegistered = registeredDevices.any { it.isCurrentDevice && it.revokedAt == null }
                if (!currentRegistered) {
                    parent.addView(primary(
                        if (deviceRegistrationLoading) "Регистрируем устройство…" else "Зарегистрировать это устройство",
                    ) { registerCurrentDevice() })
                }
                parent.addView(secondaryAction(if (devicesLoading) "Обновляем…" else "Обновить список устройств") { loadDevices() })
            }
            "Аккаунт" -> {
                loadOwnProfile()
                ownProfileError?.let { info("Профиль", it, "Проверка") }
                if (ownProfileLoading) info("Профиль", "Загружаем данные аккаунта…", "SKY")
                accountProfilePanel(parent)
                note(parent, "Номер телефона не обязателен для использования SKY и не показывается другим пользователям.")
            }
            "Звонки и видео" -> {
                prefSwitch(parent, "Громкая связь по умолчанию", "Использовать динамик при начале нового звонка", "call_default_speaker", false)
                prefSwitch(parent, "Передняя камера по умолчанию", "Включать фронтальную камеру в видеозвонках", "call_front_camera", true)
                prefSwitch(parent, "Высокое качество видео", "720p при хорошем соединении; выключи для 480p", "call_video_hd", true)
                info(
                    "Подавление шума и эха",
                    "WebRTC использует аппаратное подавление эха и шума, когда эти функции поддерживаются телефоном.",
                    "Автоматически",
                )
                info(
                    "Управление во время звонка",
                    "Микрофон, камера, громкая связь и разговорный динамик переключаются прямо в окне звонка.",
                    "Аудио и видео",
                )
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
                    current?.id?.let { restoreUnreadState(it) }
                    authChecking = false
                    render()
                    if (current != null) {
                        prepareNotifications(current)
                        prepareCallSignaling(current)
                    }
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
                    restoreUnreadState(createdAccount.id)
                    prepareNotifications(createdAccount)
                    prepareCallSignaling(createdAccount)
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
                    restoreUnreadState(result.account.id)
                    prepareNotifications(result.account)
                    prepareCallSignaling(result.account)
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
                    restoreUnreadState(result.account.id)
                    prepareNotifications(result.account)
                    prepareCallSignaling(result.account)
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
        loadOwnProfile()
        val card = hCard()
        val avatarFrame = FrameLayout(this)
        val avatar = ImageView(this).apply {
            scaleType = ImageView.ScaleType.CENTER_CROP
            background = rounded(c.soft, 30)
            clipToOutline = true
            if (ownProfileAvatar != null) setImageBitmap(ownProfileAvatar)
            else setImageDrawable(null)
        }
        avatarFrame.addView(avatar, FrameLayout.LayoutParams(dp(56), dp(56)))
        avatarFrame.addView(txt("📷", 10f, Color.WHITE, true).apply {
            gravity = Gravity.CENTER
            background = rounded(c.accent, 16)
            setOnClickListener { launchProfileAvatarPicker() }
        }, FrameLayout.LayoutParams(dp(22), dp(22), Gravity.BOTTOM or Gravity.END))
        card.addView(avatarFrame, LinearLayout.LayoutParams(dp(56), dp(56)))
        val details = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(12), 0, 0, 0) }
        details.addView(txt((ownProfile?.displayName ?: account?.name ?: "Аккаунт SKY") + if (ownProfile?.verified == true) " ✓" else "", 15f, c.text, true))
        details.addView(txt("ID: " + (ownProfile?.publicId ?: account?.id ?: "—"), 12f, c.muted, false))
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
        if (page == "Конфиденциальность и безопасность" || page == "Устройства") {
            loadDevices()
            loadContacts()
        }
        if (page == "Аккаунт") loadOwnProfile()
        if (page == "Заблокированные контакты") loadContacts()
    }

    private fun loadOwnProfile(force: Boolean = false) {
        val currentAccount = account ?: return
        if (ownProfileLoading || (ownProfileLoaded && !force)) return
        ownProfileLoading = true
        ownProfileError = null
        worker.execute {
            var avatarBytes: ByteArray? = null
            var bitmap: Bitmap? = null
            try {
                val repository = SkyNativeProfileRepository(this)
                val profile = repository.currentProfile()
                if (profile.avatarUpdatedAt != null) {
                    avatarBytes = repository.avatar(profile.publicId)
                    if (avatarBytes != null) {
                        bitmap = BitmapFactory.decodeByteArray(avatarBytes, 0, avatarBytes.size)
                            ?: throw SkyNativeMessagingException("profile_avatar_decode_failed")
                    }
                }
                runOnUiThread {
                    ownProfile = profile
                    ownProfileAvatar?.recycle()
                    ownProfileAvatar = bitmap
                    ownProfileLoaded = true
                    ownProfileLoading = false
                    ownProfileError = null
                    if (!isFinishing && !isDestroyed && account?.id == currentAccount.id) render()
                    else { ownProfileAvatar?.recycle(); ownProfileAvatar = null }
                }
            } catch (error: Exception) {
                bitmap?.recycle()
                runOnUiThread {
                    ownProfileLoading = false
                    ownProfileLoaded = true
                    ownProfileError = error.message ?: "Не удалось загрузить профиль."
                    if (!isFinishing && !isDestroyed) render()
                }
            } finally {
                avatarBytes?.fill(0)
            }
        }
    }

    private fun launchProfileAvatarPicker() {
        try {
            startActivityForResult(mediaPickerIntent("image/*"), PROFILE_AVATAR_REQUEST)
        } catch (_: Exception) {
            try {
                startActivityForResult(documentPickerIntent("image/*"), PROFILE_AVATAR_REQUEST)
            } catch (_: Exception) {
                Toast.makeText(this, "Не удалось открыть выбор фотографии.", Toast.LENGTH_SHORT).show()
            }
        }
    }

    private fun publishProfileAvatar(uri: Uri) {
        if (ownProfileLoading) return
        ownProfileLoading = true
        ownProfileError = null
        render()
        worker.execute {
            var jpeg: ByteArray? = null
            var bitmap: Bitmap? = null
            try {
                jpeg = prepareProfileAvatar(uri)
                val updatedAt = SkyNativeProfileRepository(this).uploadAvatar(jpeg)
                bitmap = BitmapFactory.decodeByteArray(jpeg, 0, jpeg.size)
                    ?: throw SkyNativeMessagingException("profile_avatar_decode_failed")
                val current = SkyNativeProfileRepository(this).currentProfile().copy(avatarUpdatedAt = updatedAt)
                runOnUiThread {
                    if (isFinishing || isDestroyed) { bitmap?.recycle(); ownProfileLoading = false; return@runOnUiThread }
                    ownProfileAvatar?.recycle()
                    ownProfileAvatar = bitmap
                    ownProfile = current
                    ownProfileLoaded = true
                    ownProfileLoading = false
                    ownProfileError = null
                    render()
                    Toast.makeText(this, "Фотография профиля обновлена.", Toast.LENGTH_SHORT).show()
                }
            } catch (error: Exception) {
                bitmap?.recycle()
                runOnUiThread {
                    ownProfileLoading = false
                    ownProfileError = error.message ?: "Не удалось загрузить фотографию."
                    if (!isFinishing && !isDestroyed) render()
                }
            } finally {
                jpeg?.fill(0)
            }
        }
    }

    private fun prepareProfileAvatar(uri: Uri): ByteArray {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
            ?: throw IllegalArgumentException("Не удалось прочитать фотографию.")
        require(bounds.outWidth > 0 && bounds.outHeight > 0) { "Файл не является изображением." }
        var sample = 1
        while (maxOf(bounds.outWidth, bounds.outHeight) / sample > 1600) sample *= 2
        val options = BitmapFactory.Options().apply { inSampleSize = sample; inPreferredConfig = Bitmap.Config.ARGB_8888 }
        val bitmap = contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, options) }
            ?: throw IllegalArgumentException("Не удалось обработать фотографию.")
        return try { encodeStoryJpeg(bitmap, 256 * 1024, 640) } finally { bitmap.recycle() }
    }

    private fun confirmDeleteProfileAvatar() {
        AlertDialog.Builder(this)
            .setTitle("Удалить фотографию?")
            .setMessage("Вместо неё будет показываться инициалы аккаунта.")
            .setNegativeButton("Отмена", null)
            .setPositiveButton("Удалить") { _, _ -> deleteProfileAvatar() }
            .show()
    }

    private fun deleteProfileAvatar() {
        if (ownProfileLoading) return
        ownProfileLoading = true
        worker.execute {
            try {
                SkyNativeProfileRepository(this).deleteAvatar()
                val current = SkyNativeProfileRepository(this).currentProfile()
                runOnUiThread {
                    ownProfileAvatar?.recycle()
                    ownProfileAvatar = null
                    ownProfile = current
                    ownProfileLoaded = true
                    ownProfileLoading = false
                    ownProfileError = null
                    if (!isFinishing && !isDestroyed) render()
                }
            } catch (error: Exception) {
                runOnUiThread {
                    ownProfileLoading = false
                    ownProfileError = error.message ?: "Не удалось удалить фотографию."
                    if (!isFinishing && !isDestroyed) render()
                }
            }
        }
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

    private fun row(icon: String, title: String, subtitle: String, click: () -> Unit): View =
        row(icon, title, subtitle, "›", false, click)

    private fun row(icon: String, title: String, subtitle: String, trailing: String, click: () -> Unit): View =
        row(icon, title, subtitle, trailing, false, click)

    private fun row(icon: String, title: String, subtitle: String, trailing: String, verified: Boolean, click: () -> Unit): View {
        val card = hCard()
        card.addView(txt(icon, 17f, c.accent, true).apply {
            gravity = Gravity.CENTER
            background = rounded(c.soft, 13)
        }, LinearLayout.LayoutParams(dp(40), dp(40)))
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(11), 0, dp(6), 0)
        }
        column.addView(txt(title, 13f, c.text, true).apply { text = verifiedName(title, verified) })
        column.addView(txt(subtitle, 11f, c.muted, false).apply { setPadding(0, dp(3), 0, 0) })
        card.addView(column, LinearLayout.LayoutParams(0, WRAP, 1f))
        card.addView(txt(trailing, 19f, c.muted, false))
        card.setOnClickListener { click() }
        return card
    }

    private fun verifiedName(name: String, verified: Boolean): CharSequence {
        if (!verified) return name
        return SpannableString(name + "  ✓").apply {
            setSpan(ForegroundColorSpan(c.accent), name.length + 2, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
    }

    private fun requestChatListAvatars() {
        conversations.asSequence().filter { it.kind == "direct" }.mapNotNull { it.otherPublicId }.distinct().forEach { publicId ->
            if (chatListAvatarBitmaps.containsKey(publicId) || !chatListAvatarRequests.add(publicId)) return@forEach
            worker.execute {
                var bytes: ByteArray? = null
                var decoded: Bitmap? = null
                var requestFailed = false
                try {
                    bytes = SkyNativeProfileRepository(this).avatar(publicId)
                    if (bytes != null) {
                        decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
                        if (decoded == null) requestFailed = true
                    }
                } catch (_: Exception) {
                    // A temporary network error may be retried on the next chat-list refresh.
                    requestFailed = true
                } finally { bytes?.fill(0) }
                runOnUiThread {
                    if (isFinishing || isDestroyed) {
                        decoded?.recycle()
                        return@runOnUiThread
                    }
                    if (requestFailed) chatListAvatarRequests.remove(publicId)
                    if (decoded != null && conversations.any { it.kind == "direct" && it.otherPublicId == publicId }) {
                        chatListAvatarBitmaps[publicId] = decoded!!
                        if (tab == Tab.CHATS && chatsFilter == ChatsFilter.COMMON && selectedConversation == null) render()
                    } else decoded?.recycle()
                }
            }
        }
    }

    private fun loadConversationAvatar(conversation: SkyNativeConversation) {
        val publicId = conversation.otherPublicId?.takeIf { conversation.kind == "direct" } ?: return
        loadProfileAvatar(publicId)
    }

    private fun loadProfileAvatar(publicId: String) {
        if (chatListAvatarBitmaps.containsKey(publicId)) return
        if (conversationAvatarPublicId != publicId) {
            conversationAvatarBitmap?.recycle()
            conversationAvatarBitmap = null
            conversationAvatarPublicId = publicId
        }
        if (conversationAvatarBitmap != null || conversationAvatarLoadingFor == publicId) return
        conversationAvatarLoadingFor = publicId
        worker.execute {
            var bytes: ByteArray? = null
            var decoded: Bitmap? = null
            try {
                bytes = SkyNativeProfileRepository(this).avatar(publicId)
                if (bytes != null) decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
            } catch (_: Exception) {
                // A missing avatar must not block opening the chat or profile.
            } finally { bytes?.fill(0) }
            runOnUiThread {
                if (conversationAvatarLoadingFor == publicId) conversationAvatarLoadingFor = null
                val isVisible = selectedConversation?.otherPublicId == publicId || selectedContactProfile?.publicId == publicId
                if (!isFinishing && !isDestroyed && isVisible) {
                    conversationAvatarBitmap?.recycle()
                    conversationAvatarBitmap = decoded
                    if (decoded != null) render()
                } else decoded?.recycle()
            }
        }
    }

    private fun conversationAvatarView(name: String, bitmap: Bitmap?, sizeDp: Int): View {
        val frame = FrameLayout(this).apply {
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(c.soft)
            }
            clipToOutline = true
            layoutParams = LinearLayout.LayoutParams(dp(sizeDp), dp(sizeDp))
        }
        if (bitmap != null) {
            frame.addView(ImageView(this).apply {
                scaleType = ImageView.ScaleType.CENTER_CROP
                setImageBitmap(bitmap)
                clipToOutline = true
            }, FrameLayout.LayoutParams(MATCH, MATCH))
        } else {
            frame.addView(txt(initials(name), (sizeDp * 0.34f).coerceAtLeast(13f), Color.WHITE, true).apply {
                gravity = Gravity.CENTER
            }, FrameLayout.LayoutParams(MATCH, MATCH))
        }
        return frame
    }

    private fun iconAction(drawableId: Int, description: String, click: () -> Unit): View {
        return FrameLayout(this).apply {
            background = rounded(c.soft, 20)
            contentDescription = description
            isClickable = true
            isFocusable = true
            addView(ImageView(this@MainActivity).apply {
                setImageResource(drawableId)
                setColorFilter(c.accent)
                scaleType = ImageView.ScaleType.FIT_CENTER
                contentDescription = description
            }, FrameLayout.LayoutParams(dp(20), dp(20), Gravity.CENTER))
            layoutParams = LinearLayout.LayoutParams(dp(40), dp(40)).apply {
                marginStart = dp(3)
                marginEnd = dp(3)
            }
            setOnClickListener { click() }
        }
    }

    private fun profileAction(drawableId: Int, label: String, click: () -> Unit): View =
        LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(6), dp(10), dp(6), dp(8))
            background = rounded(c.soft, 17)
            addView(ImageView(this@MainActivity).apply {
                setImageResource(drawableId)
                setColorFilter(c.accent)
                scaleType = ImageView.ScaleType.FIT_CENTER
                contentDescription = label
            }, LinearLayout.LayoutParams(dp(25), dp(25)))
            addView(txt(label, 11f, c.text, true).apply {
                gravity = Gravity.CENTER
                textAlignment = View.TEXT_ALIGNMENT_CENTER
                setPadding(0, dp(5), 0, 0)
            })
            setOnClickListener { click() }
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
        account?.id?.let { restoreUnreadState(it) }
        loading = true
        worker.execute {
            try {
                val result = SkyNativeMessagingRepository(this).conversations()
                runOnUiThread {
                    val selectedId = selectedConversation?.id
                    conversations = result
                    // Missing cursors are established by the first foreground poll so
                    // direct-chat unread receipts can be initialized accurately.
                    persistUnreadState()
                    if (selectedId != null) {
                        val refreshedSelection = result.firstOrNull { it.id == selectedId }
                        if (refreshedSelection != null) selectedConversation = refreshedSelection
                        else {
                            selectedConversation = null
                            cloudMessages = emptyList()
                            conversationLoadError = "Доступ к этой переписке изменился."
                        }
                    }
                    loading = false
                    if ((tab == Tab.CHATS || tab == Tab.GROUPS) && selectedContactProfile == null && settingsPage == null) render()
                }
            } catch (_: Exception) { runOnUiThread { loading = false } }
        }
    }

    private fun announceIncomingMessage(
        conversationId: String,
        messageId: String,
        fallbackName: String?,
    ) {
        if (!activityResumed || !announcedMessageIds.add(messageId)) return
        while (announcedMessageIds.size > 256) announcedMessageIds.remove(announcedMessageIds.first())
        val conversation = conversations.firstOrNull { it.id == conversationId }
            ?: selectedConversation?.takeIf { it.id == conversationId }
        val name = (conversation?.otherDisplayName ?: conversation?.groupName ?: fallbackName)
            ?.takeIf { it.isNotBlank() } ?: "Новый контакт"
        val text = if (conversation?.kind == "group") {
            "Новое сообщение в группе «$name»"
        } else {
            "$name написал вам"
        }
        Toast.makeText(this, text, Toast.LENGTH_LONG).show()
    }

    /**
     * FCM is the fast wake-up path. This foreground poll also refreshes live
     * conversations when a push is delayed or no Firebase app is configured.
     */
    private fun pollIncomingMessages() {
        val currentAccount = account ?: return
        if (!activityResumed || loading || incomingPollInFlight) return
        val activeConversation = selectedConversation?.takeIf { selectedContactProfile == null }
        val knownIds = activeConversation?.let {
            observedMessageIdsByConversation[it.id]?.toSet() ?: emptySet()
        } ?: emptySet()
        val latestSnapshot = latestMessageAtByConversation.toMap()
        val unreadSnapshot = unreadMessageCounts.toMap()
        incomingPollInFlight = true
        worker.execute {
            var activeMessages: List<SkyNativeCloudMessage>? = null
            var freshConversations: List<SkyNativeConversation>? = null
            val latestUpdates = mutableMapOf<String, Long>()
            val unreadUpdates = mutableMapOf<String, Int>()
            val notices = mutableListOf<IncomingNotice>()
            try {
                val repository = SkyNativeMessagingRepository(this)
                // Refresh all chats even while a different conversation is open.
                val fresh = repository.conversations()
                freshConversations = fresh
                fresh.forEach { conversation ->
                    val latestAt = conversation.latestMessageAt ?: 0L
                    if (latestAt <= 0L) return@forEach
                    val previousAt = latestSnapshot[conversation.id]
                    if (previousAt == null) {
                        if (activeConversation?.id == conversation.id) {
                            latestUpdates[conversation.id] = latestAt
                            unreadUpdates[conversation.id] = 0
                            return@forEach
                        }
                        if (conversation.kind == "direct") {
                            val recent = try {
                                repository.cloudMessages(conversation.id, limit = 100)
                            } catch (_: Exception) {
                                return@forEach
                            }
                            val unread = recent.count {
                                !it.senderIsSelf &&
                                    it.senderPublicId != currentAccount.id &&
                                    it.readCount == 0
                            }
                            if (unread > 0) unreadUpdates[conversation.id] = unread
                        }
                        // Establish a cursor after checking existing one-to-one receipts.
                        latestUpdates[conversation.id] = latestAt
                        return@forEach
                    }
                    if (latestAt <= previousAt) {
                        // Direct chats expose one receipt per recipient, so this also
                        // synchronizes a read action performed on the Web client.
                        if (conversation.kind == "direct" && (unreadSnapshot[conversation.id] ?: 0) > 0) {
                            val recent = try {
                                repository.cloudMessages(conversation.id, limit = 100)
                            } catch (_: Exception) {
                                return@forEach
                            }
                            val unread = recent.count {
                                !it.senderIsSelf &&
                                    it.senderPublicId != currentAccount.id &&
                                    it.readCount == 0
                            }
                            unreadUpdates[conversation.id] = unread
                        }
                        return@forEach
                    }
                    if (activeConversation?.id == conversation.id) {
                        latestUpdates[conversation.id] = latestAt
                        unreadUpdates[conversation.id] = 0
                        return@forEach
                    }
                    val recent = try {
                        repository.cloudMessages(conversation.id, limit = 100)
                    } catch (_: Exception) {
                        // Preserve the old cursor so the next poll can retry this chat.
                        return@forEach
                    }
                    latestUpdates[conversation.id] = latestAt
                    if (conversation.kind == "direct") {
                        // One-to-one conversations have exactly one recipient receipt.
                        val unread = recent.count {
                            !it.senderIsSelf &&
                                it.senderPublicId != currentAccount.id &&
                                it.readCount == 0
                        }
                        unreadUpdates[conversation.id] = unread
                    } else {
                        // Group receipts are aggregate across members; count new local arrivals.
                        val incoming = recent.filter {
                            it.createdAt > previousAt &&
                                !it.senderIsSelf &&
                                it.senderPublicId != currentAccount.id
                        }
                        if (incoming.isNotEmpty()) {
                            unreadUpdates[conversation.id] = (unreadSnapshot[conversation.id] ?: 0) + incoming.size
                        }
                    }
                    val incoming = recent.filter {
                        it.createdAt > previousAt &&
                            !it.senderIsSelf &&
                            it.senderPublicId != currentAccount.id &&
                            (conversation.kind != "direct" || it.readCount == 0)
                    }
                    if (incoming.isNotEmpty()) {
                        val newest = incoming.maxByOrNull { it.createdAt }!!
                        notices += IncomingNotice(
                            conversation.id,
                            newest.id,
                            conversation.otherDisplayName ?: conversation.groupName,
                        )
                    }
                }

                if (activeConversation != null) {
                    val fetched = repository.cloudMessages(activeConversation.id, limit = HISTORY_PAGE_SIZE)
                    activeMessages = fetched
                    val incoming = fetched.filter {
                        it.id !in knownIds && !it.senderIsSelf && it.senderPublicId != currentAccount.id
                    }
                    if (incoming.isNotEmpty()) {
                        try { repository.markConversationRead(activeConversation.id) } catch (_: Exception) { }
                        val latestIncoming = incoming.maxByOrNull { it.createdAt }!!
                        notices += IncomingNotice(
                            activeConversation.id,
                            latestIncoming.id,
                            activeConversation.otherDisplayName ?: activeConversation.groupName,
                        )
                    }
                    fetched.maxOfOrNull { it.createdAt }?.let {
                        latestUpdates[activeConversation.id] = maxOf(
                            latestUpdates[activeConversation.id] ?: 0L,
                            it,
                        )
                    }
                    unreadUpdates[activeConversation.id] = 0
                }
            } catch (_: Exception) {
                // Keep the last known state; the next foreground poll retries.
            } finally {
                runOnUiThread {
                    incomingPollInFlight = false
                    if (!activityResumed || isFinishing || isDestroyed || account?.id != currentAccount.id) {
                        return@runOnUiThread
                    }
                    if (activeConversation != null) {
                        val fetched = activeMessages
                        if (selectedConversation?.id == activeConversation.id && fetched != null) {
                            val observed = observedMessageIdsByConversation.getOrPut(activeConversation.id) { mutableSetOf() }
                            observed.addAll(fetched.map { it.id })
                            val merged = if (historyHasLoadedOlder) {
                                mergeCloudMessages(fetched, cloudMessages)
                            } else {
                                mergeCloudMessages(fetched, cloudMessages.filter { it.legacyEncrypted })
                            }
                            if (merged != cloudMessages) {
                                cloudMessages = merged
                                render()
                            }
                        }
                    }
                    val fresh = freshConversations
                    if (fresh != null) {
                        conversations = fresh
                        fresh.forEach { conversation ->
                            val latest = latestUpdates[conversation.id]
                            if (latest != null && latest > 0L) {
                                latestMessageAtByConversation[conversation.id] = maxOf(
                                    latestMessageAtByConversation[conversation.id] ?: 0L,
                                    latest,
                                )
                            } else if (!latestMessageAtByConversation.containsKey(conversation.id)) {
                                latestMessageAtByConversation[conversation.id] = conversation.latestMessageAt ?: 0L
                            }
                        }
                        var unreadChanged = false
                        unreadUpdates.forEach { (conversationId, count) ->
                            val oldCount = unreadMessageCounts[conversationId] ?: 0
                            if (oldCount != count) unreadChanged = true
                            if (count > 0) unreadMessageCounts[conversationId] = count
                            else unreadMessageCounts.remove(conversationId)
                        }
                        persistUnreadState()
                        val shouldRefreshChatList =
                            ((tab == Tab.CHATS && chatsFilter != ChatsFilter.BOTS) || tab == Tab.GROUPS) &&
                                selectedConversation == null &&
                                selectedContactProfile == null &&
                                settingsPage == null
                        // The Chats-tab badge remains visible on Calls, Contacts and Settings.
                        if (selectedConversation == null && (shouldRefreshChatList || unreadChanged)) render()
                    }
                    notices.forEach { announceIncomingMessage(it.conversationId, it.messageId, it.senderName) }
                }
            }
        }
    }

    private fun restoreUnreadState(publicId: String) {
        if (unreadStateAccountId == publicId) return
        unreadMessageCounts.clear()
        latestMessageAtByConversation.clear()
        unreadStateAccountId = publicId
        val serialized = prefs.getString("sky_unread_state_$publicId", null) ?: return
        try {
            val items = JSONObject(serialized).optJSONArray("items") ?: return
            for (index in 0 until items.length()) {
                val item = items.optJSONObject(index) ?: continue
                val conversationId = item.optString("conversationId")
                if (conversationId.isBlank()) continue
                val latestAt = item.optLong("latestAt", 0L)
                val unread = item.optInt("unread", 0).coerceAtLeast(0)
                if (latestAt > 0L) latestMessageAtByConversation[conversationId] = latestAt
                if (unread > 0) unreadMessageCounts[conversationId] = unread
            }
        } catch (_: Exception) {
            unreadMessageCounts.clear()
            latestMessageAtByConversation.clear()
        }
    }

    private fun persistUnreadState() {
        val publicId = account?.id ?: unreadStateAccountId ?: return
        val items = JSONArray()
        (latestMessageAtByConversation.keys + unreadMessageCounts.keys).toSet().forEach { conversationId ->
            items.put(
                JSONObject()
                    .put("conversationId", conversationId)
                    .put("latestAt", latestMessageAtByConversation[conversationId] ?: 0L)
                    .put("unread", unreadMessageCounts[conversationId] ?: 0),
            )
        }
        prefs.edit()
            .putString("sky_unread_state_$publicId", JSONObject().put("items", items).toString())
            .apply()
    }

    private fun markConversationLocallyRead(conversationId: String, latestAt: Long) {
        unreadMessageCounts.remove(conversationId)
        if (latestAt > 0L) {
            latestMessageAtByConversation[conversationId] = maxOf(
                latestMessageAtByConversation[conversationId] ?: 0L,
                latestAt,
            )
        }
        persistUnreadState()
    }

    private fun unreadChatCount(): Int = unreadMessageCounts.values.count { it > 0 }

    private fun loadContacts() {
        if (loading || SkySessionStore(this).read() == null) return
        loading = true
        worker.execute {
            try {
                val result = SkyNativeMessagingRepository(this).contacts()
                runOnUiThread { contacts = result; loading = false; if ((tab == Tab.CONTACTS && settingsPage == null) || settingsPage == "Заблокированные контакты") render() }
            } catch (_: Exception) { runOnUiThread { loading = false } }
        }
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()
    companion object {
        @Volatile
        var isInForeground: Boolean = false

        const val ACTION_FOREGROUND_MESSAGE = "com.sky.messenger.android.FOREGROUND_MESSAGE"
        const val EXTRA_PUSH_CONVERSATION_ID = "sky.push.conversation_id"
        const val EXTRA_PUSH_MESSAGE_ID = "sky.push.message_id"
        private const val NOTIFICATION_PERMISSION_REQUEST = 708
        private const val CALL_PERMISSION_REQUEST = 709
        private const val PROFILE_AVATAR_REQUEST = 710
        private const val HISTORY_PAGE_SIZE = 50
        private const val VOICE_RECORD_PERMISSION_REQUEST = 5204
        private const val MAX_VOICE_RECORD_BYTES = 6 * 1024 * 1024
        private const val MAX_VOICE_RECORD_DURATION_MS = 120_000
        private const val MAX_LEGACY_VOICE_DURATION_MS = 180_000
        private const val MAX_VOICE_ENCODED_CHARS = 437_000
        private const val VOICE_MESSAGE_PREFIX = "SKYVOICE2|"
        private const val LEGACY_VOICE_MESSAGE_PREFIX = "SKYVOICE1|"
        private const val STORY_MEDIA_REQUEST = 711
        private const val PHONEBOOK_CONTACT_PICK_REQUEST = 712
        private val UUID_PATTERN = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$")
        private const val MATCH = ViewGroup.LayoutParams.MATCH_PARENT
        private const val WRAP = ViewGroup.LayoutParams.WRAP_CONTENT
    }
}
