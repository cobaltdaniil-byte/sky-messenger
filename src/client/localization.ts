export type SkyLanguage = "ru" | "en" | "de" | "tr" | "zh";

export const SKY_LANGUAGES: ReadonlyArray<{ value: SkyLanguage; label: string }> = [
  { value: "ru", label: "Русский" },
  { value: "en", label: "English" },
  { value: "de", label: "Deutsch" },
  { value: "tr", label: "Türkçe" },
  { value: "zh", label: "中文（简体）" },
];

const STORAGE_KEY = "sky-messenger-language";

const MESSAGES: Record<SkyLanguage, Record<string, string>> = {
  ru: {
    "nav.chats": "Чаты", "nav.settings": "Настройки", "nav.groups": "Группы",
    "nav.calls": "Звонки", "nav.bots": "Боты", "nav.contacts": "Контакты",
    "category.all": "Общие", "category.groups": "Группы", "category.bots": "Боты",
    "bot.catalog": "Каталог", "bot.chats": "Мои диалоги", "bot.father": "BotFather",
    "settings.account": "Аккаунт", "settings.themes": "Темы",
    "settings.privacy": "Конфиденциальность", "settings.notifications": "Уведомления",
    "settings.storage": "Данные и память", "settings.devices": "Устройства",
    "settings.language": "Язык", "settings.title": "Настройки",
    "settings.intro": "Управляй профилем, темами и безопасностью KOBA.",
    "themes.heading": "Настройки тем", "themes.description": "Оформление применяется ко всему мессенджеру, включая переписки.",
    "themes.title": "Оформление", "themes.help": "Выбери внешний вид KOBA. Настройка сохранится на этом устройстве.",
    "theme.name.light": "Светлая", "theme.desc.light": "Небесная · чистая и воздушная",
    "theme.name.dark": "Тёмная", "theme.desc.dark": "Звёздная · глубокий синий",
    "theme.name.ocean": "Океан", "theme.desc.ocean": "Бирюзовая · спокойная",
    "theme.name.amethyst": "Аметист", "theme.desc.amethyst": "Лавандовая · мягкая",
    "theme.name.sunset": "Закат", "theme.desc.sunset": "Тёплая · персиковая",
    "theme.name.graphite": "Графит", "theme.desc.graphite": "Тёмная · минималистичная",
    "theme.status.light": "Включена светлая тема.", "theme.status.dark": "Включена тёмная тема.",
    "theme.status.ocean": "Включена тема «Океан».", "theme.status.amethyst": "Включена тема «Аметист».",
    "theme.status.sunset": "Включена тема «Закат».", "theme.status.graphite": "Включена тема «Графит».",
    "language.title": "Язык приложения", "language.description": "Выбери язык интерфейса KOBA.", "language.label": "Язык интерфейса",
    "language.note": "Навигация и основные разделы настроек переведены. Остальные экраны будут локализованы постепенно.",
    "bot.title.catalog": "Каталог ботов", "bot.title.chats": "Мои диалоги",
    "bot.title.manage": "BotFather", "bot.subtitle.catalog": "Найди бота и начни диалог",
    "bot.subtitle.chats": "Боты, с которыми ты уже общаешься",
    "bot.subtitle.manage": "Создавай и настраивай своих ботов",
    "chatList.title": "Чаты", "chatList.subtitle": "Личные и групповые переписки",
  },
  en: {
    "nav.chats": "Chats", "nav.settings": "Settings", "nav.groups": "Groups",
    "nav.calls": "Calls", "nav.bots": "Bots", "nav.contacts": "Contacts",
    "category.all": "All", "category.groups": "Groups", "category.bots": "Bots",
    "bot.catalog": "Discover", "bot.chats": "My chats", "bot.father": "BotFather",
    "settings.account": "Account", "settings.themes": "Themes",
    "settings.privacy": "Privacy", "settings.notifications": "Notifications",
    "settings.storage": "Data & Storage", "settings.devices": "Devices",
    "settings.language": "Language", "settings.title": "Settings",
    "settings.intro": "Manage your profile, themes and KOBA security.",
    "themes.heading": "Theme settings", "themes.description": "The appearance applies across KOBA, including conversations.",
    "themes.title": "Appearance", "themes.help": "Choose how KOBA looks. This setting is saved on this device.",
    "theme.name.light": "Light", "theme.desc.light": "Sky · clean and airy",
    "theme.name.dark": "Dark", "theme.desc.dark": "Starlight · deep blue",
    "theme.name.ocean": "Ocean", "theme.desc.ocean": "Turquoise · calm",
    "theme.name.amethyst": "Amethyst", "theme.desc.amethyst": "Lavender · soft",
    "theme.name.sunset": "Sunset", "theme.desc.sunset": "Warm · peach",
    "theme.name.graphite": "Graphite", "theme.desc.graphite": "Dark · minimal",
    "theme.status.light": "Light theme enabled.", "theme.status.dark": "Dark theme enabled.",
    "theme.status.ocean": "Ocean theme enabled.", "theme.status.amethyst": "Amethyst theme enabled.",
    "theme.status.sunset": "Sunset theme enabled.", "theme.status.graphite": "Graphite theme enabled.",
    "language.title": "App language", "language.description": "Choose the KOBA interface language.", "language.label": "Interface language",
    "language.note": "Navigation and the main settings sections are translated. Other screens will be localized gradually.",
    "bot.title.catalog": "Bot directory", "bot.title.chats": "My bot chats",
    "bot.title.manage": "BotFather", "bot.subtitle.catalog": "Find a bot and start a conversation",
    "bot.subtitle.chats": "Bots you already chat with",
    "bot.subtitle.manage": "Create and manage your bots",
    "chatList.title": "Chats", "chatList.subtitle": "Private and group conversations",
  },
  de: {
    "nav.chats": "Chats", "nav.settings": "Einstellungen", "nav.groups": "Gruppen",
    "nav.calls": "Anrufe", "nav.bots": "Bots", "nav.contacts": "Kontakte",
    "category.all": "Alle", "category.groups": "Gruppen", "category.bots": "Bots",
    "bot.catalog": "Entdecken", "bot.chats": "Meine Chats", "bot.father": "BotFather",
    "settings.account": "Konto", "settings.themes": "Design",
    "settings.privacy": "Datenschutz", "settings.notifications": "Benachrichtigungen",
    "settings.storage": "Daten & Speicher", "settings.devices": "Geräte",
    "settings.language": "Sprache", "settings.title": "Einstellungen",
    "settings.intro": "Verwalte dein Profil, das Design und die KOBA-Sicherheit.",
    "themes.heading": "Designeinstellungen", "themes.description": "Das Design gilt für den gesamten Messenger einschließlich der Chats.",
    "themes.title": "Darstellung", "themes.help": "Wähle das Erscheinungsbild von KOBA. Die Einstellung wird auf diesem Gerät gespeichert.",
    "theme.name.light": "Hell", "theme.desc.light": "Himmel · klar und luftig",
    "theme.name.dark": "Dunkel", "theme.desc.dark": "Sternennacht · tiefes Blau",
    "theme.name.ocean": "Ozean", "theme.desc.ocean": "Türkis · ruhig",
    "theme.name.amethyst": "Amethyst", "theme.desc.amethyst": "Lavendel · sanft",
    "theme.name.sunset": "Sonnenuntergang", "theme.desc.sunset": "Warm · pfirsichfarben",
    "theme.name.graphite": "Graphit", "theme.desc.graphite": "Dunkel · minimalistisch",
    "theme.status.light": "Helles Design aktiviert.", "theme.status.dark": "Dunkles Design aktiviert.",
    "theme.status.ocean": "Ozean-Design aktiviert.", "theme.status.amethyst": "Amethyst-Design aktiviert.",
    "theme.status.sunset": "Sonnenuntergang-Design aktiviert.", "theme.status.graphite": "Graphit-Design aktiviert.",
    "language.title": "App-Sprache", "language.description": "Wähle die Sprache der KOBA-Oberfläche.", "language.label": "Oberflächensprache",
    "language.note": "Navigation und die wichtigsten Einstellungsbereiche sind übersetzt. Weitere Ansichten folgen schrittweise.",
    "bot.title.catalog": "Bot-Verzeichnis", "bot.title.chats": "Meine Bot-Chats",
    "bot.title.manage": "BotFather", "bot.subtitle.catalog": "Finde einen Bot und starte einen Chat",
    "bot.subtitle.chats": "Bots, mit denen du bereits chattest",
    "bot.subtitle.manage": "Erstelle und verwalte deine Bots",
    "chatList.title": "Chats", "chatList.subtitle": "Private und Gruppengespräche",
  },
  tr: {
    "nav.chats": "Sohbetler", "nav.settings": "Ayarlar", "nav.groups": "Gruplar",
    "nav.calls": "Aramalar", "nav.bots": "Botlar", "nav.contacts": "Kişiler",
    "category.all": "Tümü", "category.groups": "Gruplar", "category.bots": "Botlar",
    "bot.catalog": "Keşfet", "bot.chats": "Sohbetlerim", "bot.father": "BotFather",
    "settings.account": "Hesap", "settings.themes": "Temalar",
    "settings.privacy": "Gizlilik", "settings.notifications": "Bildirimler",
    "settings.storage": "Veriler ve Depolama", "settings.devices": "Cihazlar",
    "settings.language": "Dil", "settings.title": "Ayarlar",
    "settings.intro": "Profilini, temaları ve KOBA güvenliğini yönet.",
    "themes.heading": "Tema ayarları", "themes.description": "Görünüm, sohbetler dahil tüm mesajlaşma uygulamasına uygulanır.",
    "themes.title": "Görünüm", "themes.help": "KOBA görünümünü seç. Bu ayar bu cihazda saklanır.",
    "theme.name.light": "Açık", "theme.desc.light": "Gökyüzü · temiz ve ferah",
    "theme.name.dark": "Koyu", "theme.desc.dark": "Yıldızlı · derin mavi",
    "theme.name.ocean": "Okyanus", "theme.desc.ocean": "Turkuaz · sakin",
    "theme.name.amethyst": "Ametist", "theme.desc.amethyst": "Lavanta · yumuşak",
    "theme.name.sunset": "Gün Batımı", "theme.desc.sunset": "Sıcak · şeftali",
    "theme.name.graphite": "Grafit", "theme.desc.graphite": "Koyu · minimal",
    "theme.status.light": "Açık tema etkin.", "theme.status.dark": "Koyu tema etkin.",
    "theme.status.ocean": "Okyanus teması etkin.", "theme.status.amethyst": "Ametist teması etkin.",
    "theme.status.sunset": "Gün Batımı teması etkin.", "theme.status.graphite": "Grafit teması etkin.",
    "language.title": "Uygulama dili", "language.description": "KOBA arayüzünün dilini seç.", "language.label": "Arayüz dili",
    "language.note": "Gezinme ve temel ayarlar bölümleri çevrildi. Diğer ekranlar aşamalı olarak yerelleştirilecek.",
    "bot.title.catalog": "Bot kataloğu", "bot.title.chats": "Bot sohbetlerim",
    "bot.title.manage": "BotFather", "bot.subtitle.catalog": "Bir bot bul ve sohbet başlat",
    "bot.subtitle.chats": "Zaten sohbet ettiğin botlar",
    "bot.subtitle.manage": "Botlarını oluştur ve yönet",
    "chatList.title": "Sohbetler", "chatList.subtitle": "Bireysel ve grup sohbetleri",
  },
  zh: {
    "nav.chats": "聊天", "nav.settings": "设置", "nav.groups": "群组",
    "nav.calls": "通话", "nav.bots": "机器人", "nav.contacts": "联系人",
    "category.all": "全部", "category.groups": "群组", "category.bots": "机器人",
    "bot.catalog": "发现", "bot.chats": "我的对话", "bot.father": "BotFather",
    "settings.account": "账户", "settings.themes": "主题",
    "settings.privacy": "隐私", "settings.notifications": "通知",
    "settings.storage": "数据与存储", "settings.devices": "设备",
    "settings.language": "语言", "settings.title": "设置",
    "settings.intro": "管理你的个人资料、主题和 KOBA 安全设置。",
    "themes.heading": "主题设置", "themes.description": "此外观设置适用于整个 Messenger，包括聊天。",
    "themes.title": "外观", "themes.help": "选择 KOBA 的外观。设置将保存在此设备上。",
    "theme.name.light": "浅色", "theme.desc.light": "天空 · 清爽通透",
    "theme.name.dark": "深色", "theme.desc.dark": "星夜 · 深蓝",
    "theme.name.ocean": "海洋", "theme.desc.ocean": "青绿 · 宁静",
    "theme.name.amethyst": "紫水晶", "theme.desc.amethyst": "薰衣草 · 柔和",
    "theme.name.sunset": "日落", "theme.desc.sunset": "暖色 · 蜜桃",
    "theme.name.graphite": "石墨", "theme.desc.graphite": "深色 · 极简",
    "theme.status.light": "已启用浅色主题。", "theme.status.dark": "已启用深色主题。",
    "theme.status.ocean": "已启用海洋主题。", "theme.status.amethyst": "已启用紫水晶主题。",
    "theme.status.sunset": "已启用日落主题。", "theme.status.graphite": "已启用石墨主题。",
    "language.title": "应用语言", "language.description": "选择 KOBA 界面语言。", "language.label": "界面语言",
    "language.note": "导航和主要设置页面已翻译。其他页面将逐步本地化。",
    "bot.title.catalog": "机器人目录", "bot.title.chats": "我的机器人对话",
    "bot.title.manage": "BotFather", "bot.subtitle.catalog": "查找机器人并开始对话",
    "bot.subtitle.chats": "你已经开始对话的机器人",
    "bot.subtitle.manage": "创建和管理你的机器人",
    "chatList.title": "聊天", "chatList.subtitle": "私聊和群组对话",
  },
};

export function getSavedSkyLanguage(): SkyLanguage {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved === "en" || saved === "de" || saved === "tr" || saved === "zh" ? saved : "ru";
  } catch {
    return "ru";
  }
}

export function saveSkyLanguage(language: SkyLanguage): void {
  try {
    localStorage.setItem(STORAGE_KEY, language);
  } catch {
    // The chosen language still applies for this page even when storage is unavailable.
  }
}

export function translateSkyText(key: string, language: SkyLanguage = getSavedSkyLanguage()): string {
  return MESSAGES[language][key] ?? MESSAGES.ru[key] ?? key;
}

export function applySkyLanguage(language: SkyLanguage): void {
  document.documentElement.lang = language === "zh" ? "zh-CN" : language;
  for (const element of document.querySelectorAll<HTMLElement>("[data-i18n]")) {
    const key = element.dataset.i18n;
    if (key) element.textContent = translateSkyText(key, language);
  }
  for (const element of document.querySelectorAll<HTMLElement>("[data-i18n-aria-label]")) {
    const key = element.dataset.i18nAriaLabel;
    if (key) element.setAttribute("aria-label", translateSkyText(key, language));
  }
}
