package com.sky.messenger.nativeapp

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

private val SkyBlue = Color(0xFF55A8E8)
private val SkyInk = Color(0xFF203449)
private val SkyMuted = Color(0xFF718397)
private val SkyBackground = Color(0xFFF7FAFD)

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            SkyNativeTheme {
                SkyNativeRoot()
            }
        }
    }
}

@Composable
private fun SkyNativeTheme(content: @Composable () -> Unit) {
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
        content = content,
    )
}

@Composable
private fun SkyNativeRoot() {
    var selectedDestination by rememberSaveable { mutableIntStateOf(0) }
    val destinations = listOf("Чаты", "Контакты", "Звонки", "Настройки")

    Scaffold(
        containerColor = SkyBackground,
        bottomBar = {
            NavigationBar(containerColor = Color.White) {
                destinations.forEachIndexed { index, label ->
                    NavigationBarItem(
                        selected = selectedDestination == index,
                        onClick = { selectedDestination = index },
                        icon = {
                            Text(
                                text = when (index) {
                                    0 -> "●"
                                    1 -> "◉"
                                    2 -> "⌕"
                                    else -> "⚙"
                                },
                                fontSize = 19.sp,
                            )
                        },
                        label = { Text(label) },
                    )
                }
            }
        },
    ) { contentPadding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(contentPadding),
        ) {
            NativeHeader(destinations[selectedDestination])
            when (selectedDestination) {
                0 -> NativeChatsHome()
                1 -> NativeEmptySection(
                    title = "Контакты",
                    description = "Контакты будут загружаться после защищённого входа в аккаунт.",
                )
                2 -> NativeEmptySection(
                    title = "Звонки",
                    description = "Нативная инфраструктура звонков подключается отдельно от старого WebView-клиента.",
                )
                else -> NativeEmptySection(
                    title = "Настройки",
                    description = "Здесь будут безопасность, устройства, конфиденциальность и настройки чатов.",
                )
            }
        }
    }
}

@Composable
private fun NativeHeader(title: String) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .background(Color.White)
            .padding(start = 22.dp, end = 22.dp, top = 18.dp, bottom = 16.dp),
    ) {
        Text(
            text = "SKY",
            color = SkyBlue,
            fontSize = 28.sp,
            fontWeight = FontWeight.Bold,
            letterSpacing = 1.4.sp,
        )
        Spacer(Modifier.height(3.dp))
        Text(
            text = title,
            color = SkyInk,
            fontSize = 19.sp,
            fontWeight = FontWeight.SemiBold,
        )
    }
}

@Composable
private fun NativeChatsHome() {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = 22.dp, vertical = 22.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Box(
            modifier = Modifier
                .size(76.dp)
                .background(SkyBlue.copy(alpha = 0.12f), CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Text("S", color = SkyBlue, fontSize = 35.sp, fontWeight = FontWeight.Bold)
        }
        Spacer(Modifier.height(20.dp))
        Text(
            text = "Нативный SKY",
            color = SkyInk,
            fontSize = 22.sp,
            fontWeight = FontWeight.SemiBold,
        )
        Spacer(Modifier.height(8.dp))
        Text(
            text = "Самостоятельное Android-приложение. Старый WebView-клиент 1.4.4 не используется.",
            color = SkyMuted,
            fontSize = 14.sp,
            lineHeight = 21.sp,
        )
        Spacer(Modifier.height(16.dp))
        Surface(
            color = Color.White,
            shape = MaterialTheme.shapes.large,
            shadowElevation = 1.dp,
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(16.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(
                    modifier = Modifier
                        .size(9.dp)
                        .background(SkyBlue, CircleShape),
                )
                Spacer(Modifier.size(11.dp))
                Column {
                    Text(
                        text = "Основа Android готова",
                        color = SkyInk,
                        fontWeight = FontWeight.Medium,
                        fontSize = 14.sp,
                    )
                    Text(
                        text = "Следующий этап — нативная защищённая авторизация.",
                        color = SkyMuted,
                        fontSize = 12.sp,
                    )
                }
            }
        }
    }
}

@Composable
private fun NativeEmptySection(title: String, description: String) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = 24.dp, vertical = 28.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(title, color = SkyInk, fontSize = 21.sp, fontWeight = FontWeight.SemiBold)
        Spacer(Modifier.height(10.dp))
        Text(
            text = description,
            color = SkyMuted,
            fontSize = 14.sp,
            lineHeight = 21.sp,
        )
    }
}
