package com.sky.messenger.nativeapp

import android.Manifest
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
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
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.sky.messenger.nativeapp.auth.SkyNativeAuthException
import com.sky.messenger.nativeapp.auth.SkyNativeAuthRepository
import com.sky.messenger.nativeapp.auth.SkyNativeAuthSession
import com.sky.messenger.nativeapp.auth.SkyPendingNativeRegistration
import kotlinx.coroutines.launch

private val SkyBlue = Color(0xFF55A8E8)
private val SkyInk = Color(0xFF203449)
private val SkyMuted = Color(0xFF718397)
private val SkyBackground = Color(0xFFF7FAFD)
private const val SKY_NOTIFICATION_PERMISSION_REQUEST = 4017

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        SkyNativeNotificationCenter.createChannels(this)
        if (
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED
        ) {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), SKY_NOTIFICATION_PERMISSION_REQUEST)
        }
        setContent {
            MaterialTheme(
                colorScheme = lightColorScheme(
                    primary = SkyBlue,
                    onPrimary = Color.White,
                    background = SkyBackground,
                    onBackground = SkyInk,
                    surface = Color.White,
                    onSurface = SkyInk,
                    secondary = SkyBlue,
                ),
            ) {
                SkyNativeRoot()
            }
        }
    }
}

@Composable
private fun SkyNativeRoot() {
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
        Text("SKY", color = SkyBlue, fontSize = 34.sp, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(6.dp))
        Text(
            if (registering) "Создание аккаунта" else "Вход в аккаунт",
            color = SkyInk,
            fontSize = 23.sp,
            fontWeight = FontWeight.SemiBold,
        )
        Spacer(Modifier.height(8.dp))
        Text(serverStatus, color = SkyMuted, fontSize = 13.sp)
        Spacer(Modifier.height(22.dp))

        if (pending == null) {
            OutlinedTextField(
                value = login,
                onValueChange = onLoginChange,
                modifier = Modifier.fillMaxWidth(),
                label = { Text("Телефон или логин") },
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
                color = Color.White,
                shape = MaterialTheme.shapes.large,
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
            Text(message, color = if (message.startsWith("Не удалось")) Color(0xFFB3261E) else SkyInk, fontSize = 13.sp)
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
    session: SkyNativeAuthSession,
    selectedDestination: Int,
    onDestinationChange: (Int) -> Unit,
    onLogout: () -> Unit,
    message: String?,
) {
    val destinations = listOf("Чаты", "Контакты", "Звонки", "Настройки")
    Scaffold(
        containerColor = SkyBackground,
        bottomBar = {
            NavigationBar(containerColor = Color.White) {
                destinations.forEachIndexed { index, label ->
                    NavigationBarItem(
                        selected = selectedDestination == index,
                        onClick = { onDestinationChange(index) },
                        icon = { Text(listOf("●", "◉", "⌕", "⚙")[index], fontSize = 19.sp) },
                        label = { Text(label) },
                    )
                }
            }
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .padding(22.dp),
        ) {
            Text("SKY", color = SkyBlue, fontSize = 28.sp, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(8.dp))
            Text(destinations[selectedDestination], color = SkyInk, fontSize = 22.sp, fontWeight = FontWeight.SemiBold)
            Spacer(Modifier.height(18.dp))
            Text("Аккаунт: ${session.account.name}", color = SkyInk, fontWeight = FontWeight.Medium)
            Text("ID: ${session.account.id}", color = SkyMuted, fontSize = 13.sp)
            Spacer(Modifier.height(18.dp))
            Text(
                when (selectedDestination) {
                    0 -> "Авторизация подтверждена. Личные сообщения пока не включены: сначала требуется нативная регистрация устройства и проверенная совместимость MLS."
                    1 -> "Контакты станут доступны после подключения защищённого обмена и синхронизации."
                    2 -> "Аудиозвонки пока отключены: нельзя запускать вызов без проверенной привязки медиаключей к устройствам."
                    else -> "Нативная защищённая сессия активна на этом устройстве."
                },
                color = SkyMuted,
                fontSize = 14.sp,
                lineHeight = 21.sp,
            )
            if (message != null) {
                Spacer(Modifier.height(12.dp))
                Text(message, color = Color(0xFFB3261E), fontSize = 13.sp)
            }
            Spacer(Modifier.height(24.dp))
            Button(onClick = onLogout) { Text("Выйти") }
        }
    }
}

private fun errorCode(error: Throwable): String =
    (error as? SkyNativeAuthException)?.code
        ?: error.message?.takeIf { it.matches(Regex("^[a-zA-Z0-9_.-]{1,100}$")) }
        ?: "native_auth_failed"
