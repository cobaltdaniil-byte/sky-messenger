package com.sky.messenger.nativeapp

import android.app.NotificationManager
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.provider.Settings
import android.widget.Toast
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Call
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.outlined.ChevronRight
import androidx.compose.material.icons.outlined.Contacts
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.Devices
import androidx.compose.material.icons.outlined.HelpOutline
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.Notifications
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.Shield
import androidx.compose.material.icons.outlined.Storage
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.lightColorScheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.sky.messenger.nativeapp.auth.SkyNativeAuthSession

internal object SkyLuxuryPalette {
    val ink = Color(0xFF172A3A)
    val muted = Color(0xFF788795)
    val background = Color(0xFFF5F6F5)
    val surface = Color(0xFFFFFFFF)
    val surfaceSoft = Color(0xFFFAFAF8)
    val border = Color(0xFFE7E8E5)
    val gold = Color(0xFFB99A65)
    val goldSoft = Color(0xFFF4EEDF)
    val blue = Color(0xFF79AFC7)
    val blueSoft = Color(0xFFEAF3F7)
    val danger = Color(0xFFB64B4B)
}

@Composable
internal fun SkyLuxuryTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = lightColorScheme(
            primary = SkyLuxuryPalette.gold,
            onPrimary = Color.White,
            secondary = SkyLuxuryPalette.blue,
            onSecondary = SkyLuxuryPalette.ink,
            tertiary = SkyLuxuryPalette.blue,
            background = SkyLuxuryPalette.background,
            onBackground = SkyLuxuryPalette.ink,
            surface = SkyLuxuryPalette.surface,
            onSurface = SkyLuxuryPalette.ink,
            surfaceVariant = SkyLuxuryPalette.surfaceSoft,
            onSurfaceVariant = SkyLuxuryPalette.muted,
            outline = SkyLuxuryPalette.border,
            error = SkyLuxuryPalette.danger,
            onError = Color.White,
        ),
        typography = Typography(),
        shapes = Shapes(
            small = RoundedCornerShape(12.dp),
            medium = RoundedCornerShape(18.dp),
            large = RoundedCornerShape(24.dp),
            extraLarge = RoundedCornerShape(30.dp),
        ),
        content = content,
    )
}

@Composable
internal fun SkyLuxuryProfileHeader(
    displayName: String,
    skyId: String,
    verified: Boolean,
    modifier: Modifier = Modifier,
) {
    val initials = displayName.trim()
        .split(Regex("\\s+"))
        .filter { it.isNotBlank() }
        .take(2)
        .joinToString("") { it.take(1).uppercase() }
        .ifBlank { "S" }

    Surface(
        modifier = modifier.fillMaxWidth(),
        shape = RoundedCornerShape(26.dp),
        color = SkyLuxuryPalette.surface,
        border = BorderStroke(1.dp, SkyLuxuryPalette.border),
        shadowElevation = 2.dp,
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 16.dp, vertical = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                modifier = Modifier
                    .size(52.dp)
                    .clip(CircleShape)
                    .background(
                        Brush.linearGradient(
                            listOf(Color(0xFF203C50), Color(0xFF5E8192), SkyLuxuryPalette.gold),
                        ),
                    ),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    initials,
                    color = Color.White,
                    fontWeight = FontWeight.SemiBold,
                    fontSize = 18.sp,
                    letterSpacing = 1.sp,
                )
            }
            Spacer(Modifier.width(14.dp))
            Column(modifier = Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("SKY", color = SkyLuxuryPalette.gold, fontSize = 10.sp, fontWeight = FontWeight.Bold, letterSpacing = 2.4.sp)
                    Spacer(Modifier.width(8.dp))
                    Text("PRIVATE MESSENGER", color = SkyLuxuryPalette.muted, fontSize = 9.sp, letterSpacing = 1.15.sp)
                }
                Spacer(Modifier.height(3.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        displayName.ifBlank { "Профиль SKY" },
                        color = SkyLuxuryPalette.ink,
                        fontSize = 17.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (verified) {
                        Spacer(Modifier.width(5.dp))
                        Surface(shape = CircleShape, color = SkyLuxuryPalette.blueSoft) {
                            Text(
                                "✓",
                                color = Color(0xFF4D8BA9),
                                fontSize = 11.sp,
                                fontWeight = FontWeight.Bold,
                                modifier = Modifier.padding(horizontal = 5.dp, vertical = 1.dp),
                            )
                        }
                    }
                }
                Text("Sky ID  $skyId", color = SkyLuxuryPalette.muted, fontSize = 12.sp, letterSpacing = 0.15.sp)
            }
            Surface(shape = CircleShape, color = SkyLuxuryPalette.goldSoft) {
                Icon(
                    imageVector = Icons.Outlined.Lock,
                    contentDescription = "Защищённый профиль",
                    tint = SkyLuxuryPalette.gold,
                    modifier = Modifier.padding(10.dp).size(18.dp),
                )
            }
        }
    }
}

@Composable
internal fun SkyLuxuryBottomBar(
    selectedDestination: Int,
    onDestinationChange: (Int) -> Unit,
) {
    val labels = listOf("Чаты", "Контакты", "Звонки", "Настройки")
    val icons = listOf(
        Icons.Outlined.ChatBubbleOutline,
        Icons.Outlined.Contacts,
        Icons.Outlined.Call,
        Icons.Outlined.Settings,
    )
    NavigationBar(containerColor = SkyLuxuryPalette.surface, tonalElevation = 0.dp) {
        labels.forEachIndexed { index, label ->
            NavigationBarItem(
                selected = selectedDestination == index,
                onClick = { onDestinationChange(index) },
                icon = {
                    Icon(
                        imageVector = icons[index],
                        contentDescription = label,
                        modifier = Modifier.size(21.dp),
                    )
                },
                label = {
                    Text(
                        label,
                        fontSize = 11.sp,
                        fontWeight = if (selectedDestination == index) FontWeight.SemiBold else FontWeight.Normal,
                    )
                },
                alwaysShowLabel = true,
            )
        }
    }
}

@Composable
internal fun SkySettingsMenu(
    session: SkyNativeAuthSession,
    onSelect: (String) -> Unit,
    onLogout: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier.verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(18.dp),
    ) {
        Surface(shape = RoundedCornerShape(24.dp), color = SkyLuxuryPalette.ink, modifier = Modifier.fillMaxWidth()) {
            Column(modifier = Modifier.padding(20.dp)) {
                Text("МОЙ АККАУНТ", color = Color(0xFFD8C39C), fontSize = 10.sp, fontWeight = FontWeight.Bold, letterSpacing = 1.8.sp)
                Spacer(Modifier.height(8.dp))
                Text(session.account.name, color = Color.White, fontSize = 22.sp, fontWeight = FontWeight.SemiBold)
                Spacer(Modifier.height(4.dp))
                Text("Sky ID  " + session.account.id, color = Color(0xFFD0D8DD), fontSize = 13.sp)
                Spacer(Modifier.height(12.dp))
                Text(
                    if (session.account.verified) "✓  Аккаунт подтверждён" else "Защищённая сессия SKY",
                    color = Color(0xFFE0D1B4),
                    fontSize = 12.sp,
                )
            }
        }

        SkySettingsGroup("АККАУНТ") {
            SkySettingsRow(Icons.Outlined.Person, "Мой профиль", "Имя, Sky ID и статус аккаунта") { onSelect("profile") }
            SkySettingsRow(Icons.Outlined.Devices, "Устройства", "Сеансы и подключённые устройства") { onSelect("devices") }
        }
        SkySettingsGroup("КОНФИДЕНЦИАЛЬНОСТЬ И ЗАЩИТА") {
            SkySettingsRow(Icons.Outlined.Shield, "Конфиденциальность", "Кто может находить тебя и видеть данные") { onSelect("privacy") }
            SkySettingsRow(Icons.Outlined.Lock, "Безопасность", "Защита ключей и входа на устройстве") { onSelect("security") }
        }
        SkySettingsGroup("НАСТРОЙКИ ПРИЛОЖЕНИЯ") {
            SkySettingsRow(Icons.Outlined.ChatBubbleOutline, "Настройки чатов", "Оформление и поведение переписок") { onSelect("chats") }
            SkySettingsRow(Icons.Outlined.Notifications, "Уведомления", "Звуки, значки и уведомления Android") { onSelect("notifications") }
        }
        SkySettingsGroup("ДАННЫЕ И ПОДДЕРЖКА") {
            SkySettingsRow(Icons.Outlined.Storage, "Данные и память", "Хранение и управление файлами") { onSelect("storage") }
            SkySettingsRow(Icons.Outlined.HelpOutline, "Помощь", "Диагностика и решение проблем") { onSelect("help") }
            SkySettingsRow(Icons.Outlined.Info, "О приложении", "Версия и сведения о SKY") { onSelect("about") }
        }

        OutlinedButton(
            onClick = onLogout,
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(16.dp),
            border = BorderStroke(1.dp, Color(0xFFE8D7D4)),
            colors = ButtonDefaults.outlinedButtonColors(contentColor = SkyLuxuryPalette.danger),
        ) {
            Text("Выйти из аккаунта", fontWeight = FontWeight.SemiBold)
        }
        Spacer(Modifier.height(8.dp))
    }
}

@Composable
private fun SkySettingsGroup(
    title: String,
    content: @Composable ColumnScope.() -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(title, color = SkyLuxuryPalette.muted, fontSize = 10.sp, fontWeight = FontWeight.Bold, letterSpacing = 1.55.sp, modifier = Modifier.padding(start = 4.dp))
        Surface(shape = RoundedCornerShape(20.dp), color = SkyLuxuryPalette.surface, border = BorderStroke(1.dp, SkyLuxuryPalette.border)) {
            Column(content = content)
        }
    }
}

@Composable
private fun SkySettingsRow(
    icon: ImageVector,
    title: String,
    subtitle: String,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 14.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Surface(shape = RoundedCornerShape(12.dp), color = SkyLuxuryPalette.surfaceSoft) {
            Icon(imageVector = icon, contentDescription = null, tint = SkyLuxuryPalette.gold, modifier = Modifier.padding(10.dp).size(19.dp))
        }
        Spacer(Modifier.width(12.dp))
        Column(modifier = Modifier.weight(1f)) {
            Text(title, color = SkyLuxuryPalette.ink, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
            Text(subtitle, color = SkyLuxuryPalette.muted, fontSize = 11.sp, lineHeight = 15.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        Icon(Icons.Outlined.ChevronRight, contentDescription = "Открыть", tint = SkyLuxuryPalette.muted, modifier = Modifier.size(19.dp))
    }
}

@Composable
internal fun SkySettingsDetailPage(
    page: String,
    session: SkyNativeAuthSession,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val notificationsEnabled = context.getSystemService(NotificationManager::class.java)?.areNotificationsEnabled() ?: false
    val title = when (page) {
        "profile" -> "Мой профиль"
        "devices" -> "Устройства"
        "privacy" -> "Конфиденциальность"
        "security" -> "Безопасность"
        "chats" -> "Настройки чатов"
        "notifications" -> "Уведомления"
        "storage" -> "Данные и память"
        "help" -> "Помощь"
        else -> "О приложении"
    }

    Column(modifier = modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(title, color = SkyLuxuryPalette.ink, fontSize = 18.sp, fontWeight = FontWeight.SemiBold)
        when (page) {
            "profile" -> {
                SkySettingsInfoCard("Имя", session.account.name)
                SkySettingsInfoCard("Sky ID", session.account.id)
                SkySettingsInfoCard("Статус", if (session.account.verified) "Подтверждён" else "Не подтверждён")
                OutlinedButton(
                    onClick = {
                        val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                        clipboard.setPrimaryClip(ClipData.newPlainText("SKY ID", session.account.id))
                        Toast.makeText(context, "Sky ID скопирован", Toast.LENGTH_SHORT).show()
                    },
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(16.dp),
                ) {
                    Icon(Icons.Outlined.ContentCopy, contentDescription = null, modifier = Modifier.size(17.dp))
                    Spacer(Modifier.width(8.dp))
                    Text("Скопировать Sky ID")
                }
            }
            "privacy" -> SkySettingsInfoCard(
                "Поиск по номеру телефона",
                "Управление поиском по номеру доступно в этом разделе. Без SMS-подтверждения владения номер не публикуется.",
            )
            "notifications" -> {
                SkySettingsInfoCard("Разрешение Android", if (notificationsEnabled) "Уведомления разрешены" else "Уведомления отключены")
                Text(
                    "Системные разрешения и каналы уведомлений настраиваются Android. Приватный текст сообщений не передаётся в push-уведомлениях.",
                    color = SkyLuxuryPalette.muted,
                    fontSize = 13.sp,
                    lineHeight = 19.sp,
                )
                Button(
                    onClick = {
                        context.startActivity(
                            Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName),
                        )
                    },
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(16.dp),
                    colors = ButtonDefaults.buttonColors(containerColor = SkyLuxuryPalette.ink),
                ) {
                    Text("Открыть настройки уведомлений Android")
                }
            }
            "security" -> {
                SkySettingsInfoCard("Локальная защита", "Ключ подписи устройства хранится в Android Keystore.")
                SkySettingsInfoCard("Вход", "Авторизация использует нативный OPAQUE-клиент.")
                Text(
                    "Состояние MLS и защищённых переписок отображается отдельно в каждом чате. Соединение считается готовым только после подтверждения приложения.",
                    color = SkyLuxuryPalette.muted,
                    fontSize = 13.sp,
                    lineHeight = 19.sp,
                )
            }
            "devices" -> SkySettingsInfoCard("Управление устройствами", "Список сеансов и отзыв устройств пока не подключены к нативному интерфейсу. Здесь не показываются фиктивные устройства.")
            "chats" -> SkySettingsInfoCard("Параметры переписок", "Надёжная отправка и синхронизация E2EE-сообщений находятся в работе. Неактивные переключатели здесь не добавлены.")
            "storage" -> SkySettingsInfoCard("Зашифрованные данные", "Локальное хранилище защищено ключом Android Keystore. Управление файлами и очисткой пока не подключено.")
            "help" -> SkySettingsInfoCard("Диагностика", "Ошибки MLS выводятся прямо в соответствующем чате. Там же можно скопировать диагностический отчёт.")
            else -> {
                SkySettingsInfoCard("SKY Messenger", "Нативное приложение Android.")
                SkySettingsInfoCard("Версия", BuildConfig.VERSION_NAME)
                SkySettingsInfoCard("Аккаунт", session.account.id)
            }
        }
    }
}

@Composable
private fun SkySettingsInfoCard(label: String, value: String) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(18.dp),
        colors = CardDefaults.cardColors(containerColor = SkyLuxuryPalette.surface),
        border = BorderStroke(1.dp, SkyLuxuryPalette.border),
        elevation = CardDefaults.cardElevation(defaultElevation = 0.dp),
    ) {
        Column(modifier = Modifier.padding(16.dp)) {
            Text(label, color = SkyLuxuryPalette.muted, fontSize = 11.sp, fontWeight = FontWeight.Medium)
            Spacer(Modifier.height(5.dp))
            Text(value, color = SkyLuxuryPalette.ink, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, lineHeight = 20.sp)
        }
    }
}
