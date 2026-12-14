package com.sky.messenger.nativeapp

import android.Manifest
import android.content.Intent
import android.content.Context
import android.content.ClipData
import android.content.ClipboardManager
import android.os.Build
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.foundation.layout.size
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.sky.messenger.nativeapp.auth.SkyNativeAuthException
import com.sky.messenger.nativeapp.auth.SkyNativeAuthRepository
import com.sky.messenger.nativeapp.auth.SkyNativeAuthSession
import com.sky.messenger.nativeapp.auth.SkyPendingNativeRegistration
import com.sky.messenger.nativeapp.network.SkyContactDiscoveryApi
import com.sky.messenger.nativeapp.network.SkyContactMatch
import com.sky.messenger.nativeapp.messaging.SkyMessageStatus
import com.sky.messenger.nativeapp.messaging.SkyMessageStatusReducer
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.launch

private val SkyBlue = SkyLuxuryPalette.blue
private val SkyInk = SkyLuxuryPalette.ink
private val SkyMuted = SkyLuxuryPalette.muted
private val SkyBackground = SkyLuxuryPalette.background
private const val SKY_NOTIFICATION_PERMISSION_REQUEST = 4017
private val SKY_NOTIFICATION_CONVERSATION_ID = Regex("^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", RegexOption.IGNORE_CASE)

private data class SkyResolvedPhonebookContact(
    val localName: String,
    val match: SkyContactMatch,
)

class MainActivity : ComponentActivity() {
    private var pendingNotificationConversationId by mutableStateOf<String?>(null)
        private set

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        pendingNotificationConversationId = messageConversationFromIntent(intent)
        SkyNativeNotificationCenter.createChannels(this)
        if (
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED
        ) {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), SKY_NOTIFICATION_PERMISSION_REQUEST)
        }
        setContent {
            SkyLuxuryTheme {
                SkyNativeRoot(
                    notificationConversationId = pendingNotificationConversationId,
                    onNotificationHandled = { pendingNotificationConversationId = null },
                )
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        pendingNotificationConversationId = messageConversationFromIntent(intent)
    }

    private fun messageConversationFromIntent(intent: Intent?): String? {
        if (intent?.action != SkyNativeNotificationCenter.ACTION_OPEN_NOTIFICATION) return null
        if (intent.getStringExtra(SkyNativeNotificationCenter.EXTRA_NOTIFICATION_TYPE) != "message") {
            return null
        }
        val conversationId = intent.getStringExtra(SkyNativeNotificationCenter.EXTRA_NOTIFICATION_TARGET)
            ?: return null
        return conversationId.takeIf { SKY_NOTIFICATION_CONVERSATION_ID.matches(it) }
    }
}

@Composable
private fun SkyNativeRoot(
    notificationConversationId: String?,
    onNotificationHandled: () -> Unit,
) {
    val context = LocalContext.current
    val repository = remember(context) { SkyNativeAuthRepository(context) }
    val scope = rememberCoroutineScope()
    var session by remember { mutableStateOf<SkyNativeAuthSession?>(null) }
    var pending by remember { mutableStateOf<SkyPendingNativeRegistration?>(null) }
    var login by rememberSaveable { mutableStateOf("") }
    var displayName by rememberSaveable { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var answer3 by rememberSaveable { mutableStateOf("") }
    var answer5 by rememberSaveable { mutableStateOf("") }
    var answer11 by rememberSaveable { mutableStateOf("") }
    var registering by rememberSaveable { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf<String?>(null) }
    var serverStatus by remember { mutableStateOf("Проверяем доступность сервера…") }
    var selectedDestination by rememberSaveable { mutableIntStateOf(0) }

    LaunchedEffect(notificationConversationId) {
        if (notificationConversationId != null) selectedDestination = 0
    }

    LaunchedEffect(repository) {
        serverStatus = if (!repository.isOpaqueServerPinned()) {
            "Вход заблокирован: в нативной сборке не закреплён публичный ключ OPAQUE-сервера."
        } else {
            try {
                val status = repository.status()
                if (status.authenticationConfigured && status.loginEnabled) {
                    "Сервер авторизации доступен."
                } else {
                    "Сервер пока не разрешает вход в аккаунт."
                }
            } catch (error: Exception) {
                "Сервер недоступен: ${errorCode(error)}"
            }
        }
        if (repository.isOpaqueServerPinned()) {
            try {
                session = repository.restoreSession()
            } catch (_: Exception) {
                // A missing session is expected before the first successful login.
            }
        }
    }

    val activeSession = session
    if (activeSession == null) {
        AuthScreen(
            login = login,
            onLoginChange = { login = it },
            displayName = displayName,
            onDisplayNameChange = { displayName = it },
            password = password,
            onPasswordChange = { password = it },
            registering = registering,
            onModeChange = {
                pending?.dispose()
                pending = null
                registering = it
                message = null
            },
            pending = pending,
            answer3 = answer3,
            onAnswer3Change = { answer3 = it },
            answer5 = answer5,
            onAnswer5Change = { answer5 = it },
            answer11 = answer11,
            onAnswer11Change = { answer11 = it },
            serverStatus = serverStatus,
            message = message,
            busy = busy,
            onSubmit = {
                if (busy) return@AuthScreen
                busy = true
                message = null
                scope.launch {
                    try {
                        val secret = password.toCharArray()
                        password = ""
                        try {
                            if (!registering) {
                                session = repository.login(login.trim(), secret)
                            } else {
                                val currentPending = pending
                                if (currentPending == null) {
                                    val created = repository.beginRegistration(
                                        login.trim(),
                                        displayName.trim(),
                                        secret,
                                    )
                                    pending = created
                                    if (created.firstAccountSetup) {
                                        message = "Первичная регистрация владельца требует отдельного безопасного bootstrap-процесса. Продолжение отключено; обходить эту проверку нельзя."
                                    } else {
                                        message = "Фраза восстановления создана. Сохрани её и подтверди слова ниже."
                                    }
                                } else {
                                    session = repository.completeRegistration(
                                        currentPending,
                                        mapOf(3 to answer3, 5 to answer5, 11 to answer11),
                                    )
                                    pending = null
                                }
                            }
                        } finally {
                            secret.fill('\u0000')
                        }
                    } catch (error: Exception) {
                        message = "Не удалось выполнить действие: ${errorCode(error)}"
                    } finally {
                        busy = false
                    }
                }
            },
        )
    } else {
        NativeAuthenticatedShell(
            authRepository = repository,
            session = activeSession,
            selectedDestination = selectedDestination,
            onDestinationChange = { selectedDestination = it },
            onLogout = {
                if (!busy) {
                    busy = true
                    scope.launch {
                        try {
                            repository.logout()
                            session = null
                            selectedDestination = 0
                        } catch (error: Exception) {
                            message = "Выход не подтверждён сервером: ${errorCode(error)}"
                        } finally {
                            busy = false
                        }
                    }
                }
            },
            message = message,
            notificationConversationId = notificationConversationId,
            onNotificationHandled = onNotificationHandled,
        )
    }
}

@Composable
private fun AuthScreen(
    login: String,
    onLoginChange: (String) -> Unit,
    displayName: String,
    onDisplayNameChange: (String) -> Unit,
    password: String,
    onPasswordChange: (String) -> Unit,
    registering: Boolean,
    onModeChange: (Boolean) -> Unit,
    pending: SkyPendingNativeRegistration?,
    answer3: String,
    onAnswer3Change: (String) -> Unit,
    answer5: String,
    onAnswer5Change: (String) -> Unit,
    answer11: String,
    onAnswer11Change: (String) -> Unit,
    serverStatus: String,
    message: String?,
    busy: Boolean,
    onSubmit: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(SkyBackground)
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 24.dp, vertical = 34.dp),
        verticalArrangement = Arrangement.Center,
    ) {
        Surface(
            modifier = Modifier.fillMaxWidth().padding(bottom = 22.dp),
            shape = RoundedCornerShape(28.dp),
            color = SkyLuxuryPalette.ink,
        ) {
            Column(modifier = Modifier.padding(horizontal = 22.dp, vertical = 24.dp)) {
                Text(
                    "SKY",
                    color = Color.White,
                    fontSize = 32.sp,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = 4.sp,
                )
                Spacer(Modifier.height(5.dp))
                Text(
                    "PRIVATE MESSENGER",
                    color = Color(0xFFD8C39C),
                    fontSize = 10.sp,
                    fontWeight = FontWeight.SemiBold,
                    letterSpacing = 2.2.sp,
                )
                Spacer(Modifier.height(18.dp))
                Text(
                    if (registering) "Создание аккаунта" else "Добро пожаловать",
                    color = Color.White,
                    fontSize = 22.sp,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    if (registering) "Создай защищённый аккаунт SKY" else "Войди в своё личное пространство",
                    color = Color(0xFFD5DEE3),
                    fontSize = 13.sp,
                    modifier = Modifier.padding(top = 5.dp),
                )
            }
        }
        Surface(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(16.dp),
            color = SkyLuxuryPalette.surface,
            border = BorderStroke(1.dp, SkyLuxuryPalette.border),
        ) {
            Text(
                serverStatus,
                color = SkyLuxuryPalette.muted,
                fontSize = 12.sp,
                lineHeight = 17.sp,
                modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
            )
        }
        Spacer(Modifier.height(18.dp))

        if (pending == null) {
            OutlinedTextField(
                value = login,
                onValueChange = onLoginChange,
                modifier = Modifier.fillMaxWidth(),
                label = { Text("Телефон или логин") },
                keyboardOptions = KeyboardOptions(
                    capitalization = KeyboardCapitalization.None,
                    keyboardType = KeyboardType.Text,
                    autoCorrectEnabled = false,
                ),
                singleLine = true,
            )
            if (registering) {
                Spacer(Modifier.height(10.dp))
                OutlinedTextField(
                    value = displayName,
                    onValueChange = onDisplayNameChange,
                    modifier = Modifier.fillMaxWidth(),
                    label = { Text("Имя в SKY") },
                    singleLine = true,
                )
            }
            Spacer(Modifier.height(10.dp))
            OutlinedTextField(
                value = password,
                onValueChange = onPasswordChange,
                modifier = Modifier.fillMaxWidth(),
                label = { Text("Пароль") },
                visualTransformation = PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(
                    capitalization = KeyboardCapitalization.None,
                    keyboardType = KeyboardType.Password,
                    autoCorrectEnabled = false,
                ),
                singleLine = true,
            )
            Text(
                if (registering) "Минимум 10 символов. Пароль обрабатывается через OPAQUE."
                else "Пароль не отправляется серверу в открытом виде.",
                color = SkyMuted,
                fontSize = 12.sp,
                modifier = Modifier.padding(top = 8.dp),
            )
        } else {
            Text("Фраза восстановления (12 слов)", color = SkyInk, fontWeight = FontWeight.SemiBold)
            Surface(
                color = SkyLuxuryPalette.surface,
                shape = RoundedCornerShape(22.dp),
                border = BorderStroke(1.dp, SkyLuxuryPalette.border),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(
                    pending.recoveryPhrase,
                    color = SkyInk,
                    modifier = Modifier.padding(16.dp),
                    lineHeight = 24.sp,
                    fontSize = 15.sp,
                )
            }
            Text(
                "Запиши все 12 слов в правильном порядке. Не отправляй их никому и не делай скриншот.",
                color = SkyMuted,
                fontSize = 12.sp,
                modifier = Modifier.padding(top = 8.dp),
            )
            Spacer(Modifier.height(14.dp))
            OutlinedTextField(answer3, onAnswer3Change, modifier = Modifier.fillMaxWidth(), label = { Text("Слово №3") }, singleLine = true)
            OutlinedTextField(answer5, onAnswer5Change, modifier = Modifier.fillMaxWidth(), label = { Text("Слово №5") }, singleLine = true)
            OutlinedTextField(answer11, onAnswer11Change, modifier = Modifier.fillMaxWidth(), label = { Text("Слово №11") }, singleLine = true)
        }

        if (message != null) {
            Spacer(Modifier.height(14.dp))
            Surface(
                color = SkyLuxuryPalette.surface,
                shape = RoundedCornerShape(16.dp),
                border = BorderStroke(1.dp, if (message.startsWith("Не удалось")) SkyLuxuryPalette.danger else SkyLuxuryPalette.border),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(
                    message,
                    color = if (message.startsWith("Не удалось")) SkyLuxuryPalette.danger else SkyLuxuryPalette.ink,
                    fontSize = 13.sp,
                    modifier = Modifier.padding(14.dp),
                )
            }
        }
        Spacer(Modifier.height(18.dp))
        Button(
            onClick = onSubmit,
            enabled = !busy && (pending != null || (login.isNotBlank() && password.isNotEmpty() && (!registering || displayName.isNotBlank()))),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text(if (busy) "Подождите…" else if (pending != null) "Подтвердить фразу" else if (registering) "Продолжить регистрацию" else "Войти")
        }
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center) {
            TextButton(
                onClick = { onModeChange(!registering) },
                enabled = pending == null && !busy,
            ) {
                Text(if (registering) "Уже есть аккаунт? Войти" else "Создать аккаунт")
            }
        }
    }
}

@Composable
private fun NativeAuthenticatedShell(
    authRepository: SkyNativeAuthRepository,
    session: SkyNativeAuthSession,
    selectedDestination: Int,
    onDestinationChange: (Int) -> Unit,
    onLogout: () -> Unit,
    message: String?,
    notificationConversationId: String?,
    onNotificationHandled: () -> Unit,
) {
    var selectedSettingsPage by rememberSaveable(session.account.id) { mutableStateOf<String?>(null) }

    LaunchedEffect(notificationConversationId) {
        if (notificationConversationId != null) {
            onDestinationChange(0)
            selectedSettingsPage = null
        }
    }

    LaunchedEffect(selectedDestination) {
        if (selectedDestination != 3) selectedSettingsPage = null
    }

    Scaffold(
        containerColor = SkyLuxuryPalette.background,
        bottomBar = {
            SkyLuxuryBottomBar(
                selectedDestination = selectedDestination,
                onDestinationChange = onDestinationChange,
            )
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .padding(horizontal = 18.dp, vertical = 14.dp),
        ) {
            SkyLuxuryProfileHeader(
                displayName = session.account.name,
                skyId = session.account.id,
                verified = session.account.verified,
                modifier = Modifier.padding(bottom = 16.dp),
            )

            if (selectedDestination == 3 && selectedSettingsPage != null) {
                TextButton(onClick = { selectedSettingsPage = null }) {
                    Text("‹  Все настройки", color = SkyLuxuryPalette.gold, fontWeight = FontWeight.SemiBold)
                }
                when (selectedSettingsPage) {
                    "privacy" -> PhoneDiscoverySettingsScreen(
                        session = session,
                        modifier = Modifier.weight(1f),
                    )
                    else -> SkySettingsDetailPage(
                        page = selectedSettingsPage ?: "about",
                        session = session,
                        modifier = Modifier.weight(1f),
                    )
                }
            } else {
                Text(
                    listOf("Общение", "Контакты", "Звонки", "Настройки")[selectedDestination.coerceIn(0, 3)],
                    color = SkyLuxuryPalette.ink,
                    fontSize = 23.sp,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.padding(bottom = 14.dp),
                )

                when (selectedDestination) {
                    0 -> NativeChatsScreen(
                        authRepository = authRepository,
                        session = session,
                        notificationConversationId = notificationConversationId,
                        onNotificationHandled = onNotificationHandled,
                        modifier = Modifier.weight(1f),
                    )
                    1 -> PhonebookContactsScreen(
                        session = session,
                        modifier = Modifier.weight(1f),
                    )
                    2 -> Surface(
                        modifier = Modifier.fillMaxWidth().weight(1f),
                        shape = RoundedCornerShape(24.dp),
                        color = SkyLuxuryPalette.surface,
                        border = BorderStroke(1.dp, SkyLuxuryPalette.border),
                    ) {
                        Column(modifier = Modifier.padding(20.dp)) {
                            Text("Звонки", color = SkyLuxuryPalette.ink, fontSize = 19.sp, fontWeight = FontWeight.SemiBold)
                            Spacer(Modifier.height(8.dp))
                            Text(
                                "Звонки появятся после завершения проверки защищённой привязки медиасессии к устройствам.",
                                color = SkyLuxuryPalette.muted,
                                fontSize = 13.sp,
                                lineHeight = 19.sp,
                            )
                        }
                    }
                    else -> SkySettingsMenu(
                        session = session,
                        onSelect = { selectedSettingsPage = it },
                        onLogout = onLogout,
                        modifier = Modifier.weight(1f),
                    )
                }
            }

            if (message != null) {
                Spacer(Modifier.height(10.dp))
                Text(
                    message,
                    color = SkyLuxuryPalette.danger,
                    fontSize = 12.sp,
                    lineHeight = 17.sp,
                )
            }
        }
    }
}

@Composable
private fun NativeChatsScreen(
    authRepository: SkyNativeAuthRepository,
    session: SkyNativeAuthSession,
    notificationConversationId: String?,
    onNotificationHandled: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val api = remember(context, session.account.id) { SkyNativeMessagingApi(context) }
    val runtime = remember(context, authRepository, session.account.id) {
        SkyNativeMlsRuntime(context, authRepository, session)
    }
    val scope = rememberCoroutineScope()
    var conversations by remember { mutableStateOf<List<SkyNativeConversation>>(emptyList()) }
    var selectedConversationId by rememberSaveable(session.account.id) { mutableStateOf<String?>(null) }
    var messages by remember { mutableStateOf<List<SkyNativeMlsMessage>>(emptyList()) }
    var loading by remember { mutableStateOf(false) }
    var runtimeReady by remember { mutableStateOf(false) }
    var sending by remember { mutableStateOf(false) }
    var conversationReady by remember { mutableStateOf(false) }
    var pendingOutboxConversationId by rememberSaveable(session.account.id) { mutableStateOf<String?>(null) }
    var chatCategory by rememberSaveable(session.account.id) { mutableStateOf("common") }
    var messageDraft by rememberSaveable(session.account.id, selectedConversationId) {
        mutableStateOf("")
    }
    var chatStatus by remember { mutableStateOf("Подготавливаем защищённые переписки…") }
    var error by remember { mutableStateOf<String?>(null) }
    var diagnosticText by remember { mutableStateOf("") }
    var diagnosticVisible by remember { mutableStateOf(false) }

    LaunchedEffect(notificationConversationId) {
        val target = notificationConversationId
        if (target != null) {
            if (SKY_NOTIFICATION_CONVERSATION_ID.matches(target)) {
                selectedConversationId = target
            }
            onNotificationHandled()
        }
    }

    val selectedConversation = conversations.firstOrNull {
        it.id == selectedConversationId
    }
    val chatCanSend = runtimeReady && conversationReady && !sending &&
        pendingOutboxConversationId != selectedConversationId && messageDraft.isNotBlank()

    suspend fun refreshConversations() {
        try {
            conversations = api.loadConversations()
        } catch (failure: Exception) {
            error = "Не удалось загрузить список чатов: ${nativeMessagingError(failure)}"
        }
    }

    suspend fun refreshOpenConversation(conversationId: String) {
        val kind = selectedConversation?.kind ?: "direct"
        try {
            val conversation = selectedConversation?.takeIf { it.id == conversationId }
            val result = runtime.syncConversation(
                conversationId = conversationId,
                kind = kind,
                isCreator = conversation?.createdByPublicId == session.account.id,
                peerPublicId = conversation?.otherPublicId,
            )
            messages = result.messages
            conversationReady = result.status == "ready"
            chatStatus = when (result.status) {
                "ready" -> if (result.messages.isEmpty()) {
                    "Защищённое подключение готово. Здесь пока нет сообщений."
                } else {
                    "Защищённая переписка синхронизирована."
                }
                "waiting_for_welcome" -> result.detail
                    ?: "Ожидаем защищённый Welcome от устройства собеседника."
                "waiting_for_source" -> result.detail
                    ?: "Ожидаем другое сохранённое устройство для безопасного подключения."
                "waiting_for_peer_package" -> result.detail
                    ?: "Ожидаем ключевой пакет собеседника для защищённого подключения."
                "local_state_missing" -> result.detail
                    ?: "Локальное MLS-состояние отсутствует. Нужен персональный Welcome."
                else -> "Ожидаем защищённое подключение."
            }
            diagnosticVisible = result.status != "ready"
            diagnosticText = formatNativeMlsDiagnostic(
                operation = "sync",
                conversationId = conversationId,
                kind = kind,
                runtimeReady = runtimeReady,
                displayStatus = chatStatus,
                result = result,
            )
        } catch (failure: Exception) {
            conversationReady = false
            error = "Не удалось синхронизировать переписку: ${nativeMessagingError(failure)}"
            diagnosticVisible = true
            diagnosticText = formatNativeMlsDiagnostic(
                operation = "sync",
                conversationId = conversationId,
                kind = kind,
                runtimeReady = runtimeReady,
                displayStatus = chatStatus,
                failure = failure,
            )
        }
    }

    LaunchedEffect(runtime) {
        loading = true
        try {
            val bootstrap = runtime.initialize()
            runtimeReady = true
            val restored = bootstrap.optInt("restoredMessages", 0).coerceAtLeast(0)
            chatStatus = if (restored > 0) {
                "Восстановлена зашифрованная история: $restored сообщений."
            } else {
                "Нативный MLS-клиент готов. Подключаем переписки…"
            }
        } catch (failure: Exception) {
            error = "Не удалось запустить защищённый MLS-клиент: ${nativeMessagingError(failure)}"
        } finally {
            loading = false
        }
        refreshConversations()
    }

    LaunchedEffect(
        runtime,
        selectedConversationId,
        runtimeReady,
        selectedConversation?.kind,
        selectedConversation?.createdByPublicId,
        selectedConversation?.otherPublicId,
    ) {
        val selected = selectedConversationId
        if (selected != null && runtimeReady) {
            loading = true
            conversationReady = false
            error = null
            refreshOpenConversation(selected)
            loading = false
        } else if (selected == null) {
            messages = emptyList()
        }
    }

    DisposableEffect(
        api,
        runtime,
        runtimeReady,
        selectedConversationId,
        selectedConversation?.kind,
        selectedConversation?.createdByPublicId,
        selectedConversation?.otherPublicId,
    ) {
        // Recreate only the live socket when the selected chat changes. The
        // MLS runtime owns device signing/session state and must outlive chat
        // navigation; closing it here made the next chat use a dead runtime.
        val socket = if (runtimeReady) {
            api.openLiveEvents { changedConversationId ->
                scope.launch {
                    refreshConversations()
                    val selected = selectedConversationId
                    if (runtimeReady && selected != null &&
                        (changedConversationId == null || changedConversationId == selected)
                    ) {
                        refreshOpenConversation(selected)
                    }
                }
            }
        } else null
        onDispose {
            socket?.close()
        }
    }

    DisposableEffect(runtime) {
        onDispose {
            runtime.close()
        }
    }

    Column(modifier = modifier.fillMaxSize()) {
        // The conversation UI remains native Compose. This 1dp host runs only
        // the bundled local MLS protocol engine for cryptography and storage.
        AndroidView(
            factory = { runtime.webView },
            modifier = Modifier.size(1.dp).alpha(0f),
            update = {},
        )

        if (selectedConversationId == null) {
            Text(
                "Твои переписки",
                color = SkyLuxuryPalette.ink,
                fontWeight = FontWeight.SemiBold,
                fontSize = 19.sp,
            )
            Text(
                "Личные сообщения и группы с защитой MLS",
                color = SkyLuxuryPalette.muted,
                fontSize = 12.sp,
                modifier = Modifier.padding(top = 3.dp, bottom = 12.dp),
            )

            Row(
                modifier = Modifier.fillMaxWidth().padding(bottom = 14.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                listOf("common" to "Общие", "group" to "Группы", "bots" to "Боты").forEach { (key, label) ->
                    Surface(
                        shape = RoundedCornerShape(18.dp),
                        color = if (chatCategory == key) SkyLuxuryPalette.ink else SkyLuxuryPalette.surface,
                        border = BorderStroke(1.dp, if (chatCategory == key) SkyLuxuryPalette.ink else SkyLuxuryPalette.border),
                        modifier = Modifier.clickable { chatCategory = key },
                    ) {
                        Text(
                            label,
                            color = if (chatCategory == key) Color.White else SkyLuxuryPalette.muted,
                            fontSize = 12.sp,
                            fontWeight = if (chatCategory == key) FontWeight.SemiBold else FontWeight.Medium,
                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 9.dp),
                        )
                    }
                }
            }

            val visibleConversations = when (chatCategory) {
                "group" -> conversations.filter { it.kind == "group" }
                "bots" -> emptyList()
                else -> conversations.filter { it.kind == "direct" }
            }

            if (chatCategory == "bots") {
                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(22.dp),
                    color = SkyLuxuryPalette.surface,
                    border = BorderStroke(1.dp, SkyLuxuryPalette.border),
                ) {
                    Column(modifier = Modifier.padding(18.dp)) {
                        Text("Боты SKY", color = SkyLuxuryPalette.ink, fontWeight = FontWeight.SemiBold, fontSize = 16.sp)
                        Text(
                            "Каталог и диалоги с ботами ещё не подключены к нативному клиенту.",
                            color = SkyLuxuryPalette.muted,
                            fontSize = 12.sp,
                            lineHeight = 18.sp,
                            modifier = Modifier.padding(top = 5.dp),
                        )
                    }
                }
            } else if (loading && conversations.isEmpty()) {
                Box(modifier = Modifier.fillMaxWidth().weight(1f), contentAlignment = androidx.compose.ui.Alignment.Center) {
                    CircularProgressIndicator(color = SkyLuxuryPalette.gold)
                }
            } else if (visibleConversations.isEmpty()) {
                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(22.dp),
                    color = SkyLuxuryPalette.surface,
                    border = BorderStroke(1.dp, SkyLuxuryPalette.border),
                ) {
                    Column(modifier = Modifier.padding(18.dp)) {
                        Text(
                            if (chatCategory == "group") "Групп пока нет" else "Личных переписок пока нет",
                            color = SkyLuxuryPalette.ink,
                            fontWeight = FontWeight.SemiBold,
                            fontSize = 15.sp,
                        )
                        Text(
                            "Когда появится защищённая переписка, она будет показана здесь.",
                            color = SkyLuxuryPalette.muted,
                            fontSize = 12.sp,
                            lineHeight = 18.sp,
                            modifier = Modifier.padding(top = 5.dp),
                        )
                    }
                }
            } else {
                LazyColumn(
                    modifier = Modifier.fillMaxSize(),
                    verticalArrangement = Arrangement.spacedBy(9.dp),
                ) {
                    items(visibleConversations, key = { it.id }) { conversation ->
                        Surface(
                            color = SkyLuxuryPalette.surface,
                            shape = RoundedCornerShape(20.dp),
                            border = BorderStroke(1.dp, SkyLuxuryPalette.border),
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable {
                                    conversationReady = false
                                    selectedConversationId = conversation.id
                                    error = null
                                },
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 14.dp, vertical = 13.dp),
                                verticalAlignment = androidx.compose.ui.Alignment.CenterVertically,
                            ) {
                                Surface(
                                    shape = CircleShape,
                                    color = if (conversation.kind == "group") SkyLuxuryPalette.goldSoft else SkyLuxuryPalette.blueSoft,
                                ) {
                                    Text(
                                        conversation.displayName.take(1).uppercase(),
                                        color = if (conversation.kind == "group") SkyLuxuryPalette.gold else SkyLuxuryPalette.blue,
                                        fontSize = 16.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        modifier = Modifier.padding(12.dp),
                                    )
                                }
                                Column(modifier = Modifier.weight(1f).padding(start = 12.dp)) {
                                    Text(
                                        conversation.displayName,
                                        color = SkyLuxuryPalette.ink,
                                        fontWeight = FontWeight.SemiBold,
                                        fontSize = 14.sp,
                                    )
                                    Text(
                                        if (conversation.kind == "group") {
                                            "Группа · участников: " + conversation.memberCount
                                        } else {
                                            "Личная переписка"
                                        },
                                        color = SkyLuxuryPalette.muted,
                                        fontSize = 11.sp,
                                        modifier = Modifier.padding(top = 3.dp),
                                    )
                                }
                                Text("›", color = SkyLuxuryPalette.muted, fontSize = 22.sp)
                            }
                        }
                    }
                }
            }

        } else {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                TextButton(onClick = {
                    conversationReady = false
                    selectedConversationId = null
                    messageDraft = ""
                    error = null
                    diagnosticVisible = false
                }) {
                    Text("‹ Все чаты")
                }
                Text(
                    selectedConversation?.displayName ?: "Переписка",
                    color = SkyInk,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.padding(top = 12.dp),
                )
            }

            Text(
                chatStatus,
                color = if (chatStatus.contains("отсутствует") || chatStatus.contains("Ошибка")) {
                    SkyLuxuryPalette.danger
                } else SkyLuxuryPalette.muted,
                fontSize = 12.sp,
                lineHeight = 17.sp,
                modifier = Modifier.padding(bottom = 4.dp),
            )

            if (pendingOutboxConversationId != null &&
                pendingOutboxConversationId == selectedConversationId
            ) {
                TextButton(
                    onClick = {
                        val retryId = selectedConversationId ?: return@TextButton
                        val retryKind = selectedConversation?.kind ?: "direct"
                        scope.launch {
                            sending = true
                            error = null
                            try {
                                val result = runtime.retryPendingMessages(retryId, retryKind)
                                messages = result.messages
                                conversationReady = result.status == "ready"
                                if (result.deliveredPackets > 0) {
                                    pendingOutboxConversationId = null
                                    messageDraft = ""
                                    chatStatus = "Сохранённое сообщение доставлено. Пакетов: " + result.deliveredPackets + "."
                                } else {
                                    chatStatus = "Сохранённый пакет остаётся в очереди. Повтори попытку при восстановлении сети."
                                }
                                diagnosticVisible = result.status != "ready"
                                diagnosticText = formatNativeMlsDiagnostic(
                                    operation = "retry_outbox",
                                    conversationId = retryId,
                                    kind = retryKind,
                                    runtimeReady = runtimeReady,
                                    displayStatus = chatStatus,
                                    result = result,
                                )
                            } catch (failure: Exception) {
                                error = "Не удалось повторить доставку: " + nativeMessagingError(failure)
                                diagnosticVisible = true
                                diagnosticText = formatNativeMlsDiagnostic(
                                    operation = "retry_outbox",
                                    conversationId = retryId,
                                    kind = retryKind,
                                    runtimeReady = runtimeReady,
                                    displayStatus = chatStatus,
                                    failure = failure,
                                )
                            } finally {
                                sending = false
                            }
                        }
                    },
                    enabled = !sending && runtimeReady,
                ) {
                    Text(if (sending) "Повторяем доставку…" else "Повторить отправку сохранённого сообщения", color = SkyLuxuryPalette.gold)
                }
            } else if (!conversationReady && !loading && runtimeReady) {
                val retryConversationId = selectedConversationId
                if (retryConversationId != null) {
                    TextButton(
                        onClick = {
                            scope.launch {
                                loading = true
                                error = null
                                refreshOpenConversation(retryConversationId)
                                loading = false
                            }
                        },
                        enabled = !sending,
                    ) {
                        Text("Повторить защищённое подключение", color = SkyLuxuryPalette.gold)
                    }
                }
            }

            if (diagnosticVisible && diagnosticText.isNotBlank()) {
                Surface(
                    color = SkyLuxuryPalette.surface,
                    shape = RoundedCornerShape(18.dp),
                    border = BorderStroke(1.dp, SkyLuxuryPalette.border),
                    modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp),
                ) {
                    Column(modifier = Modifier.padding(10.dp)) {
                        Text(
                            "Диагностика защищённого подключения",
                            color = SkyInk,
                            fontWeight = FontWeight.SemiBold,
                            fontSize = 13.sp,
                        )
                        OutlinedTextField(
                            value = diagnosticText,
                            onValueChange = {},
                            readOnly = true,
                            modifier = Modifier.fillMaxWidth().padding(top = 6.dp),
                            minLines = 4,
                            maxLines = 7,
                            textStyle = MaterialTheme.typography.bodySmall,
                        )
                        Button(
                            onClick = {
                                val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                                clipboard.setPrimaryClip(ClipData.newPlainText("SKY MLS diagnostic", diagnosticText))
                                Toast.makeText(context, "Диагностика скопирована", Toast.LENGTH_SHORT).show()
                            },
                            modifier = Modifier.fillMaxWidth().padding(top = 6.dp),
                        ) {
                            Text("Скопировать диагностику")
                        }
                    }
                }
            }

            if (loading && messages.isEmpty()) {
                CircularProgressIndicator()
            } else if (messages.isEmpty()) {
                Text(
                    if (chatStatus.startsWith("Защищён")) {
                        "Здесь пока нет сообщений. Напиши первым."
                    } else {
                        "Ожидаем защищённое подключение и расшифровку истории."
                    },
                    color = SkyMuted,
                    fontSize = 14.sp,
                    modifier = Modifier.weight(1f).padding(top = 12.dp),
                )
            } else {
                LazyColumn(
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    items(messages, key = { it.id }) { item ->
                        Surface(
                            color = if (item.direction == "outbound") SkyLuxuryPalette.blueSoft else SkyLuxuryPalette.surface,
                            shape = RoundedCornerShape(20.dp),
                            border = BorderStroke(
                                1.dp,
                                if (item.direction == "outbound") Color(0xFFDCEAF0) else SkyLuxuryPalette.border,
                            ),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Column(modifier = Modifier.padding(12.dp)) {
                                Text(
                                    if (item.direction == "outbound") "Ты" else "Собеседник",
                                    color = SkyMuted,
                                    fontSize = 11.sp,
                                )
                                Text(
                                    item.text,
                                    color = SkyInk,
                                    fontSize = 14.sp,
                                    lineHeight = 20.sp,
                                    modifier = Modifier.padding(top = 4.dp),
                                )
                                if (item.archived) {
                                    Text(
                                        "Восстановлено из зашифрованной истории",
                                        color = SkyMuted,
                                        fontSize = 10.sp,
                                        modifier = Modifier.padding(top = 4.dp),
                                    )
                                }
                            }
                        }
                    }
                }
            }

            OutlinedTextField(
                value = messageDraft,
                onValueChange = { messageDraft = it },
                modifier = Modifier.fillMaxWidth().padding(top = 8.dp),
                placeholder = { Text("Напиши сообщение…") },
                enabled = runtimeReady && !sending &&
                    pendingOutboxConversationId != selectedConversationId,
                maxLines = 4,
            )
            Button(
                onClick = {
                    val conversationId = selectedConversationId ?: return@Button
                    val text = messageDraft
                    if (text.isBlank() || sending || !runtimeReady) return@Button
                    val kind = selectedConversation?.kind ?: "direct"
                    scope.launch {
                        sending = true
                        error = null
                        chatStatus = "Шифруем и отправляем сообщение…"
                        try {
                            val result = runtime.sendMessage(conversationId, kind, text)
                            messages = result.messages
                            diagnosticVisible = result.status != "ready"
                            diagnosticText = formatNativeMlsDiagnostic(
                                operation = "send",
                                conversationId = conversationId,
                                kind = kind,
                                runtimeReady = runtimeReady,
                                displayStatus = result.detail ?: result.status,
                                result = result,
                            )
                            conversationReady = result.status == "ready"
                            if (result.deliveredPackets > 0) {
                                // A successful outbox flush confirms server acceptance
                                // even if the follow-up inbox refresh is still pending.
                                pendingOutboxConversationId = null
                                messageDraft = ""
                                chatStatus = if (result.status == "ready") {
                                    "Сообщение зашифровано и отправлено. Пакетов: ${result.deliveredPackets}."
                                } else {
                                    result.detail ?: "Сообщение принято сервером. История обновится после восстановления соединения."
                                }
                            } else {
                                pendingOutboxConversationId = conversationId
                                chatStatus = "Сообщение сохранено в защищённой очереди. Ожидаем подтверждения доставки."
                            }
                        } catch (failure: Exception) {
                            conversationReady = false
                            if (nativeMessagingError(failure).startsWith("native_mls_outbox_delivery_pending:")) {
                                pendingOutboxConversationId = conversationId
                                chatStatus = "Сообщение зашифровано и сохранено. Доставка ожидает повтора."
                            }
                            error = "Не удалось отправить сообщение: ${nativeMessagingError(failure)}"
                            chatStatus = "Отправка не завершена."
                            diagnosticVisible = true
                            diagnosticText = formatNativeMlsDiagnostic(
                                operation = "send",
                                conversationId = conversationId,
                                kind = kind,
                                runtimeReady = runtimeReady,
                                displayStatus = chatStatus,
                                failure = failure,
                            )
                        } finally {
                            sending = false
                        }
                    }
                },
                enabled = chatCanSend,
                modifier = Modifier.fillMaxWidth().padding(top = 6.dp),
            ) {
                Text(if (sending) "Отправляем…" else "Отправить")
            }
        }
        if (error != null) {
            Text(
                error.orEmpty(),
                color = Color(0xFFB3261E),
                fontSize = 12.sp,
                modifier = Modifier.padding(top = 8.dp),
            )
        }
    }
}

private fun nativeMessagingError(error: Throwable): String =
    error.message?.takeIf { it.matches(Regex("^[a-zA-Z0-9_.:-]{1,120}$")) }
        ?: "messaging_unavailable"

private fun formatNativeMlsDiagnostic(
    operation: String,
    conversationId: String,
    kind: String,
    runtimeReady: Boolean,
    displayStatus: String,
    result: SkyNativeMlsSyncResult? = null,
    failure: Throwable? = null,
): String = buildString {
    appendLine("SKY Android MLS diagnostic")
    appendLine("operation=$operation")
    appendLine("status=${result?.status ?: if (failure != null) "exception" else "unknown"}")
    appendLine("detail=${result?.detail?.replace(Regex("[\\r\\n]+"), " ")?.take(1000) ?: "-"}")
    appendLine("display_status=${displayStatus.replace(Regex("[\\r\\n]+"), " ").take(300)}")
    appendLine("conversation_kind=${if (kind == "group") "group" else "direct"}")
    appendLine("conversation_id=$conversationId")
    appendLine("runtime_ready=$runtimeReady")
    appendLine("messages_decrypted=${result?.messages?.size ?: 0}")
    appendLine("processed=${result?.processed ?: 0}")
    appendLine("acknowledged=${result?.acknowledged ?: 0}")
    appendLine("delivered_packets=${result?.deliveredPackets ?: 0}")
    appendLine("android_sdk=${Build.VERSION.SDK_INT}")
    appendLine("device=${Build.MANUFACTURER} ${Build.MODEL}")
    if (failure != null) {
        appendLine("exception_type=${failure.javaClass.simpleName}")
        appendLine("exception_code=${nativeMessagingError(failure)}")
    }
    appendLine("captured_at_epoch_ms=${System.currentTimeMillis()}")
}.trim()

@Composable
private fun PhonebookContactsScreen(
    session: SkyNativeAuthSession,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val repository = remember(context) { SkyPhonebookRepository(context) }
    val discoveryApi = remember(context) { SkyContactDiscoveryApi(context) }
    val scope = rememberCoroutineScope()
    var hasPermission by remember {
        mutableStateOf(repository.hasReadPermission())
    }
    var contacts by remember { mutableStateOf<List<SkyPhonebookContact>>(emptyList()) }
    var matches by remember { mutableStateOf<List<SkyResolvedPhonebookContact>>(emptyList()) }
    var loading by remember { mutableStateOf(false) }
    var searching by remember { mutableStateOf(false) }
    var hasSearched by remember { mutableStateOf(false) }
    var errorMessage by remember { mutableStateOf<String?>(null) }
    var lookupMessage by remember { mutableStateOf<String?>(null) }
    var reloadVersion by remember { mutableIntStateOf(0) }

    val permissionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestPermission(),
    ) { granted ->
        hasPermission = granted
        errorMessage = if (granted) null else "Доступ не разрешён. Разрешение можно включить в настройках Android."
    }

    LaunchedEffect(hasPermission, reloadVersion) {
        if (!hasPermission) {
            contacts = emptyList()
            matches = emptyList()
            hasSearched = false
            return@LaunchedEffect
        }

        loading = true
        errorMessage = null
        try {
            contacts = withContext(Dispatchers.IO) {
                repository.readContacts()
            }
            matches = emptyList()
            hasSearched = false
        } catch (_: SecurityException) {
            hasPermission = false
            contacts = emptyList()
            errorMessage = "Android не разрешил чтение телефонной книги."
        } catch (_: Exception) {
            contacts = emptyList()
            errorMessage = "Не удалось прочитать телефонную книгу. Попробуй обновить список."
        } finally {
            loading = false
        }
    }

    Column(modifier = modifier.fillMaxWidth()) {
        Text("Телефонная книга", color = SkyInk, fontWeight = FontWeight.SemiBold)
        Text(
            "Для поиска номера контактов отправляются по HTTPS на одноразовую проверку. Список контактов не сохраняется; сервер хранит только HMAC-хэши номеров пользователей, включивших поиск.",
            color = SkyMuted,
            fontSize = 12.sp,
            lineHeight = 18.sp,
            modifier = Modifier.padding(top = 4.dp, bottom = 10.dp),
        )

        if (!hasPermission) {
            Text(
                "Разреши SKY доступ к контактам, чтобы показать сохранённые имена и номера.",
                color = SkyMuted,
                fontSize = 13.sp,
                lineHeight = 19.sp,
            )
            Spacer(Modifier.height(10.dp))
            Button(
                onClick = { permissionLauncher.launch(Manifest.permission.READ_CONTACTS) },
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text("Разрешить доступ к контактам")
            }
            if (errorMessage != null) {
                Text(
                    errorMessage.orEmpty(),
                    color = Color(0xFFB3261E),
                    fontSize = 12.sp,
                    modifier = Modifier.padding(top = 8.dp),
                )
            }
        } else {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text("Контактов: ${contacts.size}", color = SkyMuted, fontSize = 12.sp)
                TextButton(
                    onClick = { reloadVersion += 1 },
                    enabled = !loading && !searching,
                ) {
                    Text("Обновить")
                }
            }

            Button(
                onClick = {
                    if (searching || contacts.isEmpty()) return@Button
                    scope.launch {
                        searching = true
                        errorMessage = null
                        lookupMessage = null
                        try {
                            val phoneToContact = withContext(Dispatchers.Default) {
                                LinkedHashMap<String, SkyPhonebookContact>().apply {
                                    contacts.forEach { contact ->
                                        contact.phoneNumbers.forEach { raw ->
                                            val normalized = repository.normalizePhoneNumber(raw)
                                            if (normalized != null) putIfAbsent(normalized, contact)
                                        }
                                    }
                                }
                            }
                            if (phoneToContact.isEmpty()) {
                                throw IllegalStateException("no_valid_phone_numbers")
                            }
                            val selectedNumbers = phoneToContact.keys.take(250)
                            val found = discoveryApi.matchContacts(selectedNumbers)
                            matches = found.mapNotNull { match ->
                                phoneToContact[match.phoneNumber]?.let { localContact ->
                                    SkyResolvedPhonebookContact(localContact.displayName, match)
                                }
                            }
                            hasSearched = true
                            lookupMessage = if (phoneToContact.size > selectedNumbers.size) {
                                "Проверены первые ${selectedNumbers.size} из ${phoneToContact.size} номеров."
                            } else {
                                "Проверено номеров: ${selectedNumbers.size}."
                            }
                        } catch (error: Exception) {
                            errorMessage = "Поиск не выполнен: ${errorCode(error)}"
                        } finally {
                            searching = false
                        }
                    }
                },
                enabled = !loading && !searching && contacts.isNotEmpty(),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(if (searching) "Ищем пользователей…" else "Найти пользователей SKY")
            }

            if (loading || searching) CircularProgressIndicator()
            if (errorMessage != null) {
                Text(
                    errorMessage.orEmpty(),
                    color = Color(0xFFB3261E),
                    fontSize = 13.sp,
                    modifier = Modifier.padding(top = 8.dp),
                )
            }
            if (lookupMessage != null) {
                Text(
                    lookupMessage.orEmpty(),
                    color = SkyMuted,
                    fontSize = 12.sp,
                    modifier = Modifier.padding(top = 6.dp, bottom = 6.dp),
                )
            }

            LazyColumn(modifier = Modifier.weight(1f)) {
                if (hasSearched) {
                    item {
                        Text(
                            "Найдено пользователей SKY: ${matches.size}",
                            color = SkyInk,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.padding(top = 10.dp, bottom = 6.dp),
                        )
                    }
                    if (matches.isEmpty()) {
                        item {
                            Text(
                                "Совпадений нет. Пользователь появится здесь, когда включит поиск по своему номеру.",
                                color = SkyMuted,
                                fontSize = 13.sp,
                                lineHeight = 19.sp,
                                modifier = Modifier.padding(vertical = 8.dp),
                            )
                        }
                    }
                    items(
                        matches,
                        key = { "${it.match.accountId}:${it.match.phoneNumber}" },
                    ) { result ->
                        Surface(
                            color = Color.White,
                            shape = MaterialTheme.shapes.medium,
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = 3.dp),
                        ) {
                            Column(modifier = Modifier.padding(12.dp)) {
                                Text(
                                    result.localName,
                                    color = SkyInk,
                                    fontWeight = FontWeight.Medium,
                                )
                                Text(
                                    "SKY: ${result.match.accountName} · ID ${result.match.accountId}" +
                                        if (result.match.accountVerified) " · ✓" else "",
                                    color = SkyMuted,
                                    fontSize = 13.sp,
                                )
                                if (!result.match.phoneOwnershipVerified) {
                                    Text(
                                        "Номер не подтверждён SMS",
                                        color = SkyMuted,
                                        fontSize = 11.sp,
                                    )
                                }
                            }
                        }
                    }
                }

                item {
                    Text(
                        "Все контакты",
                        color = SkyInk,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.padding(top = 12.dp, bottom = 6.dp),
                    )
                }
                if (contacts.isEmpty()) {
                    item {
                        Text(
                            "В телефонной книге нет контактов с сохранёнными номерами.",
                            color = SkyMuted,
                            fontSize = 13.sp,
                        )
                    }
                }
                items(contacts, key = { it.contactId }) { contact ->
                    Surface(
                        color = Color.White,
                        shape = MaterialTheme.shapes.medium,
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(vertical = 3.dp),
                    ) {
                        Column(modifier = Modifier.padding(12.dp)) {
                            Text(
                                contact.displayName,
                                color = SkyInk,
                                fontWeight = FontWeight.Medium,
                            )
                            Text(
                                contact.phoneNumbers.joinToString(separator = "\n"),
                                color = SkyMuted,
                                fontSize = 13.sp,
                                lineHeight = 18.sp,
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun PhoneDiscoverySettingsScreen(
    session: SkyNativeAuthSession,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val phonebook = remember(context) { SkyPhonebookRepository(context) }
    val discoveryApi = remember(context) { SkyContactDiscoveryApi(context) }
    val scope = rememberCoroutineScope()
    var phone by rememberSaveable(session.account.id) {
        mutableStateOf(session.privateProfile?.optString("phone").orEmpty())
    }
    var enabled by remember { mutableStateOf(false) }
    var loading by remember { mutableStateOf(true) }
    var saving by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(session.account.id) {
        loading = true
        try {
            enabled = discoveryApi.isOwnPhoneDiscoveryEnabled()
        } catch (error: Exception) {
            message = "Не удалось проверить настройку: ${errorCode(error)}"
        } finally {
            loading = false
        }
    }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState()),
    ) {
        Text("Поиск по номеру телефона", color = SkyInk, fontWeight = FontWeight.SemiBold)
        Text(
            "Добавь свой номер, чтобы люди из твоей телефонной книги могли найти твой аккаунт SKY. Это отдельная настройка — без твоего согласия номер в поиске не появится.",
            color = SkyMuted,
            fontSize = 13.sp,
            lineHeight = 19.sp,
            modifier = Modifier.padding(top = 6.dp, bottom = 12.dp),
        )
        OutlinedTextField(
            value = phone,
            onValueChange = { phone = it },
            modifier = Modifier.fillMaxWidth(),
            label = { Text("Твой номер телефона") },
            placeholder = { Text("+79991234567") },
            singleLine = true,
            enabled = !saving,
        )
        Text(
            "Перед включением сервер должен подтвердить владение номером по SMS. Пока отправка SMS не настроена, номер не сохраняется и поиск не включается.",
            color = SkyMuted,
            fontSize = 12.sp,
            lineHeight = 18.sp,
            modifier = Modifier.padding(top = 8.dp, bottom = 12.dp),
        )
        Button(
            onClick = {
                if (saving) return@Button
                scope.launch {
                    saving = true
                    message = null
                    try {
                        val normalized = withContext(Dispatchers.Default) {
                            phonebook.normalizePhoneNumber(phone)
                        } ?: throw IllegalArgumentException("phone_number_invalid")
                        discoveryApi.enableOwnPhone(normalized)
                        phone = normalized
                        enabled = true
                        message = "Поиск по номеру включён. Твой номер не показывается другим пользователям."
                    } catch (error: Exception) {
                        message = if (errorCode(error) == "phone_ownership_verification_required") {
                            "Поиск пока не включён: требуется SMS-подтверждение владения номером. Номер не сохранён."
                        } else {
                            "Не удалось включить поиск: ${errorCode(error)}"
                        }
                    } finally {
                        saving = false
                    }
                }
            },
            enabled = !loading && !saving && phone.isNotBlank(),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text(if (saving) "Сохраняем…" else "Разрешить находить меня по номеру")
        }
        if (enabled) {
            Text(
                "Поиск по номеру сейчас включён.",
                color = SkyBlue,
                fontSize = 13.sp,
                modifier = Modifier.padding(top = 10.dp),
            )
            TextButton(
                onClick = {
                    if (saving) return@TextButton
                    scope.launch {
                        saving = true
                        message = null
                        try {
                            discoveryApi.disableOwnPhone()
                            enabled = false
                            message = "Поиск по номеру отключён, индекс удалён."
                        } catch (error: Exception) {
                            message = "Не удалось отключить поиск: ${errorCode(error)}"
                        } finally {
                            saving = false
                        }
                    }
                },
                enabled = !saving,
            ) {
                Text("Отключить поиск по номеру")
            }
        } else if (loading) {
            CircularProgressIndicator()
        }
        if (message != null) {
            Text(
                message.orEmpty(),
                color = if (message!!.startsWith("Не удалось")) Color(0xFFB3261E) else SkyInk,
                fontSize = 13.sp,
                lineHeight = 19.sp,
                modifier = Modifier.padding(top = 8.dp),
            )
        }
    }
}

private fun errorCode(error: Throwable): String =
    (error as? SkyNativeAuthException)?.code
        ?: error.message?.takeIf { it.matches(Regex("^[a-zA-Z0-9_.-]{1,100}$")) }
        ?: "native_auth_failed"
