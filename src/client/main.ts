// Web-chat UX: encrypted voice notes, unread-message totals and desktop notifications.
import "./styles.css";
import { createVoiceAudioPlayer } from "./voice-audio-player.js";
import { applySkyLanguage, getSavedSkyLanguage, saveSkyLanguage, translateSkyText, type SkyLanguage } from "./localization.js";
// [deploy-vds] Publish explicit SVG play/pause button states for voice playback.
import { WebRtcCallController, type CallHistoryEntry } from "./calls.js";

type SkyTheme = "light" | "dark" | "ocean" | "amethyst" | "sunset" | "graphite";
const SKY_THEMES: Record<SkyTheme, { color: string; colorScheme: "light" | "dark"; background: string }> = {
  light: { color: "#f4faff", colorScheme: "light", background: "#f4faff" },
  dark: { color: "#081a31", colorScheme: "dark", background: "#081a31" },
  ocean: { color: "#eaf7f7", colorScheme: "light", background: "#eaf7f7" },
  amethyst: { color: "#f3efff", colorScheme: "light", background: "#f3efff" },
  sunset: { color: "#fff3ec", colorScheme: "light", background: "#fff3ec" },
  graphite: { color: "#171b24", colorScheme: "dark", background: "#171b24" },
};
const CLOUD_MESSAGE_MODE = true;
const SKY_THEME_STORAGE_KEY = "sky-messenger-theme";
function readSavedSkyTheme(): SkyTheme {
  try {
    const saved = localStorage.getItem(SKY_THEME_STORAGE_KEY);
    return saved && Object.prototype.hasOwnProperty.call(SKY_THEMES, saved)
      ? saved as SkyTheme
      : "light";
  } catch {
    return "light";
  }
}
document.documentElement.dataset.theme = readSavedSkyTheme();
let activeSkyLanguage: SkyLanguage = getSavedSkyLanguage();
applySkyLanguage(activeSkyLanguage);

import {
  adminConsoleApi,
  submitUserReport,
  type AdminUser,
  type AdminDevice,
  type AdminReport,
  type AdminAuditEvent,
  type AdminBot,
  type AdminRuntimeMetrics,
} from "./admin-console-api.js";
import { createCoalescedAsyncRunner } from "./coalesced-async-runner.js";
import { authApi } from "./auth-api.js";
import { botsApi, type BotChatSummary, type BotDirectoryEntry, type BotChatMessage, type OwnedBotEntry } from "./bots-api.js";
import { adminAuthFlow } from "./admin-auth-flow.js";
import { createIndexedDbAccountKeyStore } from "./account-key-store.js";
import { createAccountKeyStoreProof, verifyAccountKeyStoreProof } from "./key-envelopes.js";
import { getAuthAvailability } from "./auth-availability.js";
import { authFlow } from "./auth-flow.js";
import { deviceRegistration, type ActiveDeviceSession } from "./device-registration.js";
import { androidNativePushPlugin } from "./android-native-runtime.js";
import { deviceManagementApi, type ManagedDevice } from "./device-management-api.js";
import { isOpaqueClientConfigured } from "./opaque-client.js";
import { mountRecoveryEnrollmentPrompt, mountRecoverySetup } from "./recovery-setup.js";
import { messagingApi, retryGroupRosterLookup, type ContactEntry, type ContactProfile, type ConversationEntry, type StoredMessage, type CloudMessageCryptoConfig } from "./messaging-api.js";
import { encryptCloudMessage } from "../cloud-message-crypto.js";
import { encryptCloudMedia } from "../cloud-media-crypto.js";
import { createVoiceMessageMarker, parseVoiceMessageMarker, resolveVoiceAudioContentType, resolveVoiceMessageDisplayState } from "../voice-message-format.js";
import { mountStoriesUI } from "./stories-ui.js";
import { createMlsGroupManager, loadMlsConversationGroup, type MlsGroupManager } from "./mls-group-manager.js";
import { createMlsTransportApi, type MlsMessageReceiptSummary, type MlsTransportApi } from "./mls-transport-api.js";
import { canEnableMlsMessageSend, canInitializeCreatorOnlyMlsGroup, canQueuePendingMlsGroupMessage, canUseLocalMlsGroupState, getGroupMlsSendBlockCode, ensureMlsConversationGroup, flushMlsConversationOutbox, prepareMlsConversationInvitation, queueMlsConversationMessage, shouldDiscoverMlsKeyPackages, shouldReconcileMlsGroupsAfterAccountWideChange, shouldRetryMlsGroupKeyPackageDiscovery, shouldWaitForMlsGroupOperationIdle, findPendingDirectDeviceKeyPackage, shouldMarkMlsOutboxDeliveryRecovered, syncMlsConversation, syncMlsConversationInbox } from "./mls-conversation-service.js";
import { mlsHistoryBackupApi } from "./mls-history-backup-api.js";
import { createIndexedDbMlsHistoryArchiveStore } from "./mls-history-archive-store.js";
import { countUnreadMessages } from "./unread-chat-count.js";
import {
  CONVERSATION_HISTORY_PAGE_SIZE,
  mergeConversationMessagePages,
  restoreMessageScrollTopAfterPrepend,
  shouldLoadOlderConversationMessages,
} from "./conversation-history.js";
import { renderQrCodeSvg } from "./qr-code.js";
import { mlsStateVault } from "./mls-vault.js";
import { decodeMlsInboxRecord } from "./mls-inbox-record.js";
import type { MlsHistoryArchiveRecord } from "./mls-history-backup.js";
import { restoreMlsHistoryBackupFromStore } from "./mls-history-backup.js";
import {
  decodeMlsHistoryArchiveMessages,
  mergeMlsConversationMessages,
  wipeMlsHistoryArchiveMap,
  renderMlsConversationMessages,
  type MlsConversationDisplayMessage,
  type MlsMessageAuthor,
} from "./mls-history-view.js";

const groupInviteFragmentMatch = window.location.hash.match(/^#join=([A-Za-z0-9_-]{43})$/);
let pendingGroupInviteToken: string | null = groupInviteFragmentMatch?.[1] ?? null;

type AdminPortalMode = "login" | "setup" | "register" | null;
let adminPortalMode: AdminPortalMode =
  window.location.pathname === "/admin/setup" ? "setup" :
    window.location.pathname === "/admin/register" ? "register" :
      window.location.pathname === "/admin" ? "login" : null;
let adminSetupAvailable = false;
let adminInvitationToken = "";

const app = document.querySelector<HTMLElement>("#app");

if (!app) {
  throw new Error("SKY application root is missing");
}

app.innerHTML = `
  <main class="page-shell">
    <section class="auth-card" aria-labelledby="brand-title">
      <header class="brand-header">
        <div class="brand-mark" aria-hidden="true">
          <img src="/sky-brand-mark.svg" alt="" />
        </div>
        <p class="eyebrow">ЛИЧНОЕ ПРОСТРАНСТВО</p>
        <h1 id="brand-title">SKY</h1>
        <p class="brand-subtitle">Общение, которое принадлежит тебе.</p>
      </header>

      <div class="install-panel pwa-install-panel" id="pwa-install-panel">
        <div>
          <strong>SKY всегда под рукой</strong>
          <p>Установи приложение на главный экран телефона.</p>
        </div>
        <button class="install-button" id="pwa-install-button" type="button">Скачать приложение</button>
        <p class="pwa-install-help" id="pwa-install-help" role="status" aria-live="polite" hidden></p>
      </div>

      <div class="tab-list" role="tablist" aria-label="Раздел авторизации">
        <button class="tab-button is-active" id="tab-login" type="button" role="tab" aria-selected="true" aria-controls="panel-login" data-tab="login">Войти</button>
        <button class="tab-button" id="tab-register" type="button" role="tab" aria-selected="false" aria-controls="panel-register" data-tab="register">Создать аккаунт</button>
      </div>

      <section id="panel-login" class="form-panel" role="tabpanel" aria-labelledby="tab-login">
        <h2>С возвращением</h2>
        <p class="section-copy">Войди в свой аккаунт SKY.</p>
        <form id="login-form" autocomplete="on">
          <label for="login-identifier">Логин</label>
          <input id="login-identifier" name="username" type="text" autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="Твой логин" required />
          <label for="login-password">Пароль</label>
          <input id="login-password" name="password" type="password" autocomplete="current-password" placeholder="Твой пароль" required />
          <button class="primary-button" id="login-submit" type="submit" disabled>Вход временно отключён</button>
          <p class="form-message" id="login-message" role="status" aria-live="polite"></p>
        </form>
        <button class="text-button mobile-register-link" type="button" data-tab="register" aria-controls="panel-register">Создать аккаунт</button>
        <button class="text-button" type="button" data-tab="recoveryInfo">Восстановить доступ</button>
      </section>

      <section id="panel-register" class="form-panel" role="tabpanel" aria-labelledby="tab-register" hidden>
        <h2>Создай свой SKY</h2>
        <p class="section-copy">Данные аккаунта защищаются на устройстве до передачи серверу.</p>
        <form id="register-form" autocomplete="on">
          <label for="register-name">Имя</label>
          <input id="register-name" name="name" type="text" autocomplete="name" maxlength="48" placeholder="Как тебя будут видеть" required />
          <label for="register-login">Логин</label>
          <input id="register-login" name="username" type="text" autocomplete="username" autocapitalize="none" spellcheck="false" minlength="3" maxlength="32" placeholder="От 3 до 32 символов" required />
          <label for="register-phone">Номер телефона</label>
          <input id="register-phone" name="tel" type="tel" autocomplete="tel" inputmode="tel" placeholder="+7..." required />
          <p class="field-help">Номер попадёт только в зашифрованный приватный профиль. Сервер не получит его открытым текстом.</p>
          <label for="register-password">Пароль</label>
          <input id="register-password" name="new-password" type="password" autocomplete="new-password" minlength="8" placeholder="Надёжный пароль" required />
          <button class="primary-button" id="register-submit" type="submit" disabled>Регистрация временно отключена</button>
          <p class="form-message" id="register-message" role="status" aria-live="polite"></p>
        </form>
      </section>

      <section id="panel-admin-setup" class="form-panel admin-portal-card" hidden>
        <p class="eyebrow">ЗАЩИЩЁННАЯ НАСТРОЙКА</p>
        <h2>Создание владельца SKY</h2>
        <p class="section-copy">Одноразовая регистрация главного администратора. После завершения этот адрес автоматически закроется.</p>
        <form id="admin-setup-form" autocomplete="on">
          <label for="admin-register-name">Имя</label>
          <input id="admin-register-name" name="name" type="text" autocomplete="name" maxlength="48" placeholder="Как тебя будут видеть" required />
          <label for="admin-register-login">Логин</label>
          <input id="admin-register-login" name="username" type="text" autocomplete="username" autocapitalize="none" spellcheck="false" minlength="3" maxlength="32" placeholder="От 3 до 32 символов" required />
          <label for="admin-register-password">Пароль</label>
          <input id="admin-register-password" name="new-password" type="password" autocomplete="new-password" minlength="8" placeholder="Надёжный пароль" required />
          <input id="admin-bootstrap-token" name="admin-bootstrap-token" type="hidden" />
          <button class="primary-button" id="admin-setup-submit" type="submit">Создать администратора</button>
          <p class="form-message" id="admin-setup-message" role="status" aria-live="polite"></p>
        </form>
        <a class="admin-portal-link" href="/admin">Уже есть аккаунт? Войти в админ-панель</a>
      </section>

      <section id="panel-recovery-info" class="form-panel" role="tabpanel" aria-labelledby="tab-login" hidden>
        <h2>Восстановление доступа</h2>
        <p class="section-copy">Введи логин и все 12 слов. Фраза проверяется и используется только локально; сервер получит одноразовую криптографическую подпись, но не сами слова и не производный секрет.</p>
        <form id="recovery-form" autocomplete="off">
          <label for="recovery-login">Логин аккаунта</label>
          <input id="recovery-login" name="username" type="text" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="32" placeholder="Твой логин" required />
          <label for="recovery-phrase">Полная recovery phrase (12 слов по порядку)</label>
          <textarea id="recovery-phrase" name="recovery-phrase" rows="4" maxlength="240" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="Введи 12 слов через пробел" required></textarea>
          <p class="field-help">Не вставляй фразу в чаты и не делай скриншоты. После восстановления она будет очищена из формы.</p>
          <button class="primary-button" id="recovery-submit" type="submit" disabled>Восстановление временно отключено</button>
          <p class="form-message" id="recovery-message" role="status" aria-live="polite"></p>
        </form>
        <p class="privacy-note">Recovery phrase восстанавливает master key и приватный профиль. История старых сообщений и MLS-состояние не восстанавливаются без отдельной зашифрованной резервной копии или передачи с доверенного устройства.</p>
        <button class="text-button" type="button" data-tab="login">Вернуться ко входу</button>
      </section>

      <section id="recovery-root" class="form-panel" hidden></section>
      <section id="account-panel" class="form-panel" hidden>
        <div class="messenger-app">
          <header class="messenger-topbar">
            <div class="messenger-brand">
              <span class="messenger-brand-mark" aria-hidden="true"><img src="/sky-brand-mark.svg" alt="" /></span>
              <span class="messenger-brand-copy">
                <strong>SKY</strong>
                <span>Твоё пространство общения</span>
              </span>

            </div>
            <label class="messenger-search" id="main-search-field">
              <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 5 5"/></svg>
              <span class="visually-hidden">Поиск по чатам и контактам</span>
              <input id="main-search" type="search" autocomplete="off" placeholder="Поиск по чатам и контактам" />
            </label>
            <div class="messenger-account-chip" aria-label="Текущий аккаунт">
              <span class="messenger-account-avatar" aria-hidden="true">S</span>
              <span class="messenger-account-meta">
                <strong id="messenger-top-name">SKY</strong>
                <span id="messenger-top-id">Аккаунт</span>
              </span>
            </div>
              <button class="messenger-search-toggle" id="main-search-toggle" type="button"
                aria-label="Открыть поиск по чатам и контактам" title="Поиск по чатам и контактам"
                aria-controls="main-search" aria-expanded="false">
                <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 5 5"/></svg>
              </button>
          </header>

          <div class="messenger-main-area">
            <section class="main-view" id="main-view-chats" data-main-view="chats">
              <div class="chat-workspace">
                <aside class="chat-sidebar" id="chat-sidebar" aria-label="Список переписок">
                <section class="stories-panel" id="stories-panel" aria-label="Истории">
                <div class="stories-heading">
                <div>
                <h2>Истории</h2>
                <p>Короткие моменты от твоих контактов</p>
                </div>
                <span class="feature-note">Публикации ещё не подключены</span>
                </div>
                <div class="stories-rail">
                <button class="story-create" type="button" disabled aria-label="Моя история. Создание историй пока недоступно">
                <span class="story-create-circle" aria-hidden="true">
                <svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>
                </span>
                <span>Моя история</span>
                </button>
                <p class="stories-empty">Здесь появятся истории твоих контактов</p>
                </div>
                </section>
                
                <nav class="chat-category-tabs" id="chat-category-tabs" aria-label="Категории переписок">
                <button class="chat-category is-active" type="button" data-chat-category="all" aria-current="true" data-i18n="category.all">Общие</button>
                <button class="chat-category" type="button" data-chat-category="groups" disabled aria-label="Группы — ожидается настройка тестовой базы" data-i18n="category.groups">Группы</button>
                <button class="chat-category" type="button" data-chat-category="bots" data-i18n="category.bots">Боты</button>
                </nav>
                <nav class="bot-platform-tabs" id="bot-platform-tabs" aria-label="Разделы ботов" hidden>
                  <button class="bot-platform-tab is-active" type="button" data-bot-view="catalog" aria-pressed="true" data-i18n="bot.catalog">Каталог</button>
                  <button class="bot-platform-tab" type="button" data-bot-view="chats" aria-pressed="false" data-i18n="bot.chats">Мои диалоги</button>
                  <button class="bot-platform-tab" type="button" data-bot-view="manage" aria-pressed="false" data-i18n="bot.father">BotFather</button>
                </nav>
                <p class="bot-directory-note" id="bot-directory-note" hidden>
                  Бот-чаты не используют сквозное шифрование: текст хранится на сервере SKY и доступен боту, его владельцу и операторам сервиса с доступом к серверным данным.
                </p>
                <p class="form-message bot-list-status" id="bot-list-status" role="status" aria-live="polite"></p>
                  <div class="main-view-heading">
                <div>
                  <h2 id="chat-list-title" data-i18n="chatList.title">Чаты</h2>
                  <p id="chat-list-subtitle" data-i18n="chatList.subtitle">Личные и групповые переписки</p>
                </div>
                <button class="add-contact-button" id="contact-add-open" type="button"
                  aria-label="Найти контакт по SKY ID" title="Добавить контакт">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
                </button>
                <button class="small-action group-create-toggle" id="group-create-toggle"
                  type="button" aria-label="Создать группу" title="Создать группу"
                  aria-expanded="false" aria-controls="group-create-form" disabled hidden>
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
                </button>
              </div>
              <form class="group-create-form group-link-join-form" id="group-link-join-form" hidden>
                <strong>Приглашение в группу</strong>
                <p class="privacy-note">По этой ссылке можно отправить запрос создателю группы. Доступ к сообщениям появится только после одобрения и защищённого подключения.</p>
                <p class="form-message group-link-join-status" id="group-link-join-status" role="status" aria-live="polite"></p>
                <div class="group-create-actions">
                  <button class="install-button" id="group-link-join-submit" type="submit">Запросить вступление</button>
                </div>
              </form>
              <form class="group-create-form" id="group-create-form" hidden>
                <div class="group-create-fields">
                  <label for="group-create-name">
                    Название группы
                    <input id="group-create-name" type="text" maxlength="64" autocomplete="off"
                      placeholder="Например, Друзья" required />
                  </label>
                  <label for="group-create-member">
                    Первый участник
                    <select id="group-create-member" required>
                      <option value="">Выбери подтверждённый контакт</option>
                    </select>
                  </label>
                </div>
                <p class="privacy-note">Выбери первого участника группы. После создания ты сможешь приглашать другие подтверждённые контакты в разделе «Участники».</p>
                <p class="form-message group-create-help" id="group-create-help" role="status" aria-live="polite"></p>
                <div class="group-create-actions">
                  <button class="install-button" id="group-create-submit" type="submit" disabled>Создать группу</button>
                  <button class="small-action" id="group-create-cancel" type="button">Отмена</button>
                </div>
              </form>
              <p class="form-message group-create-status" id="group-create-status" role="status" aria-live="polite"></p>
              <section class="bot-owner-studio" id="bot-owner-studio" hidden aria-label="Управление моими ботами">
                <div class="bot-studio-heading">
                  <div>
                    <p class="eyebrow">ОФИЦИАЛЬНЫЙ ПОМОЩНИК SKY</p>
                    <h3>BotFather <span class="botfather-verified-badge" role="img" aria-label="Официальный проверенный BotFather SKY" title="Официальный BotFather SKY">✓</span></h3>
                    <p>Здесь можно создавать ботов, менять их профиль, команды и получать токен для подключения через Bot API.</p>
                  </div>
                </div>
                <form class="bot-create-form" id="bot-create-form">
                  <label for="bot-create-name">Имя бота<input id="bot-create-name" maxlength="64" required placeholder="Например, SKY Helper" /></label>
                  <label for="bot-create-username">Username<input id="bot-create-username" maxlength="32" pattern="[a-z][a-z0-9_]{1,28}bot" required autocomplete="off" placeholder="sky_helper_bot" /></label>
                  <label for="bot-create-description">Описание<textarea id="bot-create-description" rows="2" maxlength="500" placeholder="Кратко расскажи, что умеет бот"></textarea></label>
                  <label for="bot-create-commands">Команды через запятую<input id="bot-create-commands" maxlength="500" autocomplete="off" placeholder="start, help, status" /></label>
                  <label for="bot-create-visibility">Доступ к боту
                    <select id="bot-create-visibility">
                      <option value="private" selected>Личный — только ты</option>
                      <option value="public">Общедоступный — открыт другим пользователям</option>
                    </select>
                  </label>
                  <p class="privacy-note">Личный бот виден только тебе. Общедоступный сможет использовать любой пользователь; в каталог его отдельно публикует администрация SKY.</p>
                  <button class="install-button" type="submit" id="bot-create-submit">Создать бота и получить токен</button>
                </form>
                <p class="form-message bot-owner-status" id="bot-owner-status" role="status" aria-live="polite"></p>
                <section class="bot-token-reveal" id="bot-token-reveal" hidden aria-label="Токен бота">
                  <strong>Токен бота — скопируй и сохрани</strong>
                  <p>Он показывается только сейчас. SKY хранит только хеш токена. Не отправляй его другим людям и не публикуй в коде.</p>
                  <code id="bot-token-value"></code>
                  <div class="bot-token-actions">
                    <button class="small-action" id="bot-token-copy" type="button">Скопировать токен</button>
                    <button class="small-action" id="bot-token-hide" type="button">Скрыть</button>
                  </div>
                </section>
                <div class="bot-owned-heading">
                  <h4>Управление ботами</h4>
                  <button class="small-action" id="my-bots-refresh" type="button">Обновить</button>
                </div>
                <div class="bot-owned-list" id="my-bots-list" aria-live="polite">
                  <p class="empty-state">Загружаем твоих ботов…</p>
                </div>
              </section>
              <div id="conversation-list" class="messenger-list conversation-list" aria-live="polite">
                <p class="empty-state">Загружаем переписки…</p>
              </div>
                </aside>
                <section class="chat-empty-panel" id="chat-empty-panel">
                  <div class="chat-empty-content">
                    <span class="chat-empty-icon" aria-hidden="true">
                      <svg viewBox="0 0 48 48"><path d="M8 11.5A5.5 5.5 0 0 1 13.5 6h21A5.5 5.5 0 0 1 40 11.5v15a5.5 5.5 0 0 1-5.5 5.5H22l-9 7v-7.5a5.5 5.5 0 0 1-5-5.5Z"/><path d="M16 17h16M16 23h10"/></svg>
                    </span>
                    <h3>Выбери переписку</h3>
                    <p>Открой чат слева, чтобы продолжить общение.</p>
                  </div>
                </section>
                <section class="conversation-preview" id="conversation-preview" hidden>
                  <header class="conversation-header">
                    <button class="chat-back-button" id="conversation-back-button" type="button"
                      aria-label="Вернуться к списку переписок" title="Назад">
                      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 18 9 12l6-6M10 12h10"/></svg>
                    </button>
                    <button class="conversation-avatar" id="conversation-avatar" type="button" aria-label="Открыть профиль пользователя" disabled>?</button>
                    <div class="conversation-heading-copy" id="group-info-trigger"
                      tabindex="-1" aria-controls="group-members-panel">
                      <h3 id="conversation-title">Переписка</h3>
                      <p id="conversation-subtitle">Защищённый чат</p>
                    </div>
                    <div class="conversation-header-actions">
                      <button class="chat-header-action" id="conversation-audio-call" type="button"
                        aria-label="Голосовой звонок" title="Позвонить голосом">
                        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3.8 10 3l2 4.7-2 1.8a14 14 0 0 0 4.5 4.5l1.8-2 4.7 2-.8 3a2 2 0 0 1-2.2 1.5A16 16 0 0 1 5.5 6a2 2 0 0 1 1.5-2.2Z"/></svg>
                      </button>
                      <button class="chat-header-action" id="conversation-video-call" type="button"
                        aria-label="Видеозвонок" title="Позвонить с видео">
                        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="12" height="12" rx="2"/><path d="m15 10 6-3v10l-6-3"/></svg>
                      </button>
                    </div>
                  </header>
                <section class="group-members-panel" id="group-members-panel" hidden
                  aria-labelledby="group-members-title">
                  <div class="group-members-heading">
                    <h4 id="group-members-title">Участники группы</h4>
                    <button class="small-action" id="group-members-refresh" type="button">Обновить</button>
                  </div>
                  <p class="group-description-text" id="group-description-text">
                    Описание не добавлено.
                  </p>
                  <form class="group-create-form group-rename-form" id="group-rename-form" hidden>
                    <label for="group-rename-name">
                      Название группы
                      <input id="group-rename-name" type="text" maxlength="64"
                        autocomplete="off" required />
                    </label>
                    <p class="form-message group-rename-status" id="group-rename-status"
                      role="status" aria-live="polite"></p>
                    <div class="group-create-actions">
                      <button class="install-button" id="group-rename-submit"
                        type="submit" disabled>Сохранить название</button>
                    </div>
                  </form>
                  <form class="group-create-form group-description-form" id="group-description-form" hidden>
                    <label for="group-description-input">
                      Описание группы
                      <textarea id="group-description-input" rows="3" maxlength="280"
                        placeholder="Расскажи, для чего эта группа"></textarea>
                    </label>
                    <p class="form-message group-description-status" id="group-description-status"
                      role="status" aria-live="polite"></p>
                    <div class="group-create-actions">
                      <button class="install-button" id="group-description-submit"
                        type="submit" disabled>Сохранить описание</button>
                    </div>
                  </form>
                  <section class="group-invite-link-panel" id="group-invite-link-panel" hidden>
                    <h5>Приглашение по ссылке</h5>
                    <label for="group-invite-link-expiry">Срок действия</label>
                    <div class="group-create-actions">
                      <select id="group-invite-link-expiry">
                        <option value="24">24 часа</option>
                        <option value="168" selected>7 дней</option>
                        <option value="720">30 дней</option>
                      </select>
                      <button class="install-button" id="group-invite-link-create" type="button">Создать ссылку</button>
                    </div>
                    <input id="group-invite-link-value" type="text" readonly hidden aria-label="Ссылка-приглашение" />
                    <div class="group-create-actions" id="group-invite-link-actions" hidden>
                      <button class="small-action" id="group-invite-link-copy" type="button">Копировать ссылку</button>
                      <button class="small-action" id="group-invite-link-revoke" type="button">Отозвать</button>
                    </div>
                    <p class="form-message group-invite-link-status" id="group-invite-link-status" role="status" aria-live="polite"></p>
                  </section>
                  <section class="group-join-requests-panel" id="group-join-requests-panel" hidden>
                    <h5>Запросы на вступление</h5>
                    <div class="messenger-list group-join-requests-list" id="group-join-requests-list"></div>
                    <p class="form-message group-join-requests-status" id="group-join-requests-status" role="status" aria-live="polite"></p>
                  </section>
                  <p class="form-message group-members-status" id="group-members-status"
                    role="status" aria-live="polite">Загружаем участников…</p>
                  <div class="messenger-list group-members-list" id="group-members-list"></div>
                  <form class="group-create-form group-member-add-form" id="group-member-add-form" hidden>
                    <label for="group-member-add-select">
                      Следующий участник
                      <select id="group-member-add-select" required>
                        <option value="">Выбери подтверждённый контакт</option>
                      </select>
                    </label>
                    <p class="privacy-note">Добавь подтверждённый контакт. SKY подключит его к группе автоматически.</p>
                    <div class="group-create-actions">
                      <button class="install-button" id="group-member-add-submit" type="submit" disabled>Добавить участника</button>
                    </div>
                  </form>
                </section>
                <div id="message-history" class="message-history" tabindex="0" aria-label="История переписки" aria-busy="false"></div>
                <section class="mls-setup-panel" id="mls-setup-panel" hidden aria-label="Защищённое подключение устройств">
                  <h4>Защита переписки</h4>
                  <p class="empty-state" id="mls-setup-status">Проверяем состояние MLS…</p>
                  <div class="mls-setup-actions" hidden>
                    <button class="small-action" id="mls-publish-key-package" type="button">Опубликовать ключ моего устройства</button>
                    <button class="small-action" id="mls-refresh-key-packages" type="button">Найти устройства собеседника</button>
                    <button class="small-action" id="mls-sync-inbox" type="button">Проверить приглашения</button>
                  </div>
                  <div class="messenger-list" id="mls-key-package-list" hidden></div>
                </section>
                <p class="form-message visually-hidden" id="mls-message-status" role="alert" aria-live="assertive"></p>
                <form class="mls-message-form" id="mls-message-form" hidden>
                  <label class="visually-hidden" for="mls-message-input">Сообщение</label>
                  <textarea id="mls-message-input" rows="1" maxlength="12000" placeholder="Напиши сообщение…"></textarea>
                  <div class="mls-voice-preview" id="mls-voice-preview" hidden aria-label="Предпросмотр голосового сообщения"></div>
                  <div class="mls-message-actions">
                    <button class="mls-voice-action" id="mls-voice-record" type="button"
                      aria-label="Записать голосовое сообщение" title="Нажми, чтобы начать запись">
                      <svg class="mls-voice-mic-icon" viewBox="0 0 24 24" aria-hidden="true">
                        <rect x="9" y="2.5" width="6" height="12" rx="3"></rect>
                        <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3M9 21h6"></path>
                      </svg>
                      <span class="mls-voice-stop-icon" aria-hidden="true">■</span>
                      <span class="mls-voice-delete-icon" aria-hidden="true">×</span>
                    </button>
                    <button class="install-button mls-send-button" id="mls-message-send" type="submit" aria-label="Отправить сообщение">
                      <img class="mls-send-dove" src="/sky-send-dove-v17.svg?rev=18" alt="" aria-hidden="true" />
                      <span class="visually-hidden">Отправить</span>
                    </button>
                  </div>
                  <p class="mls-voice-status" id="mls-voice-status" role="status" aria-live="off" hidden></p>
                </form>
                  <p class="privacy-note conversation-privacy-note">Сообщения передаются по защищённому соединению и хранятся на сервере в зашифрованном виде.</p>
                </section>
                <section class="conversation-preview bot-conversation-preview" id="bot-conversation-preview" hidden
                  aria-label="Переписка с ботом">
                  <header class="conversation-header">
                    <button class="chat-back-button" id="bot-conversation-back" type="button"
                      aria-label="Вернуться к списку ботов" title="Назад">
                      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 18 9 12l6-6M10 12h10"/></svg>
                    </button>
                    <span class="conversation-avatar bot-conversation-avatar" id="bot-conversation-avatar" aria-hidden="true">⌘</span>
                    <div class="conversation-heading-copy">
                      <h3 id="bot-conversation-title">Бот</h3>
                      <p>Автоматизированный сервис SKY</p>
                    </div>
                    <span class="bot-account-badge">БОТ</span>
                  </header>
                  <p class="bot-trust-note">Этот диалог не является сквозно зашифрованным. Текст хранится на сервере SKY и передаётся боту; его могут читать владелец бота и операторы сервиса с доступом к серверным данным. Не отправляй пароли, коды и личные секреты.</p>
                  <div class="bot-command-shortcuts" id="bot-command-shortcuts" hidden aria-label="Команды бота"></div>
                  <div class="message-history bot-message-history" id="bot-message-history"
                    aria-live="polite" aria-label="Сообщения бота">
                    <p class="empty-state">Загружаем переписку…</p>
                  </div>
                  <p class="form-message bot-chat-status" id="bot-chat-status" role="status" aria-live="polite"></p>
                  <form class="mls-message-form bot-message-form" id="bot-message-form">
                    <label class="visually-hidden" for="bot-message-input">Сообщение боту</label>
                    <textarea id="bot-message-input" rows="1" maxlength="4000"
                      placeholder="Напиши боту…" required></textarea>
                    <div class="mls-message-actions">
                      <button class="install-button mls-send-button" id="bot-message-send" type="submit"
                        aria-label="Отправить сообщение боту">
                        <img class="mls-send-dove" src="/sky-send-dove-v17.svg?rev=18" alt="" aria-hidden="true" />
                        <span class="visually-hidden">Отправить</span>
                      </button>
                    </div>
                  </form>
                </section>
              </div>
            </section>

            <section class="main-view" id="main-view-contacts" data-main-view="contacts" hidden>
              <div class="main-view-heading">
                <div>
                  <h2>Контакты</h2>
                  <p>Находи людей по публичному SKY ID</p>
                </div>
              </div>
              <form class="contact-add-form" id="contact-add-form">
                <label for="contact-sky-id">Добавить контакт по SKY ID</label>
                <div class="contact-add-row">
                  <input id="contact-sky-id" inputmode="numeric" autocomplete="off" placeholder="SKY ID" required />
                  <button class="install-button" type="submit">Найти</button>
                </div>
                <p class="form-message" id="contact-message" role="status" aria-live="polite"></p>
              </form>
              <div id="contact-list" class="messenger-list contact-list" aria-live="polite">
                <p class="empty-state">Загружаем контакты…</p>
              </div>
              <section class="user-report-panel" aria-labelledby="user-report-title">
                <h3 id="user-report-title">Пожаловаться на пользователя</h3>
                <p>Жалоба отправляется модераторам. Не прикладывай секретные ключи или содержимое личной переписки.</p>
                <form id="user-report-form" class="user-report-form">
                  <label for="user-report-sky-id">SKY ID пользователя</label>
                  <input id="user-report-sky-id" inputmode="numeric" maxlength="9" required placeholder="123456789" />
                  <label for="user-report-category">Причина</label>
                  <select id="user-report-category" required>
                    <option value="spam">Спам</option><option value="harassment">Оскорбления или травля</option>
                    <option value="impersonation">Выдаёт себя за другого</option><option value="scam">Мошенничество</option>
                    <option value="inappropriate">Недопустимое поведение</option><option value="other">Другое</option>
                  </select>
                  <label for="user-report-details">Описание</label>
                  <textarea id="user-report-details" rows="3" maxlength="2000" minlength="10" required placeholder="Опиши ситуацию (10–2000 символов)"></textarea>
                  <button class="small-action" type="submit">Отправить жалобу</button>
                </form>
                <p class="form-message" id="user-report-status" role="status" aria-live="polite"></p>
              </section>
            </section>

            <section class="main-view" id="main-view-calls" data-main-view="calls" hidden>
              <div class="main-view-heading">
                <div>
                  <h2>Звонки</h2>
                  <p>История входящих и исходящих аудио- и видеозвонков.</p>
                </div>
              </div>
              <section class="calls-history-panel" aria-label="История звонков">
                <div id="call-history-list" class="calls-history-list" aria-live="polite">
                  <p class="empty-state">Здесь пока нет звонков.</p>
                </div>
                <p class="privacy-note calls-history-note">История сохраняется на этом устройстве.</p>
                <button class="install-button" id="call-open-chats" type="button">Открыть чаты</button>
              </section>
            </section>

            
<section class="main-view settings-view" id="main-view-profile" data-main-view="profile" hidden>
  <div class="profile-heading"><div><p class="eyebrow">ПРОФИЛЬ И ПАРАМЕТРЫ</p><h2 id="account-heading">Настройки</h2><p class="section-copy" id="account-copy">Управляй профилем, темами и безопасностью SKY.</p></div></div>
  <nav class="settings-nav" aria-label="Разделы настроек" role="tablist">
    <button class="settings-nav-item is-active" type="button" role="tab" aria-selected="true" aria-controls="settings-section-account" data-settings-target="account"><span class="settings-nav-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="3.3"/><path d="M4 20a8 8 0 0 1 16 0"/></svg></span><span data-i18n="settings.account">Аккаунт</span></button>
    <button class="settings-nav-item" type="button" role="tab" aria-selected="false" aria-controls="settings-section-chats" data-settings-target="chats"><span class="settings-nav-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-5 4v-4.5a2.5 2.5 0 0 1-1-2Z"/></svg></span><span data-i18n="settings.themes">Темы</span></button>
    <button class="settings-nav-item" type="button" role="tab" aria-selected="false" aria-controls="settings-section-privacy" data-settings-target="privacy"><span class="settings-nav-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 3 19 6v5c0 4.5-2.8 7.7-7 10-4.2-2.3-7-5.5-7-10V6l7-3Z"/><path d="m9 12 2 2 4-4"/></svg></span><span data-i18n="settings.privacy">Конфиденциальность</span></button>
    <button class="settings-nav-item" type="button" role="tab" aria-selected="false" aria-controls="settings-section-notifications" data-settings-target="notifications"><span class="settings-nav-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9ZM10 21h4"/></svg></span><span data-i18n="settings.notifications">Уведомления</span></button>
    <button class="settings-nav-item" type="button" role="tab" aria-selected="false" aria-controls="settings-section-storage" data-settings-target="storage"><span class="settings-nav-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v7c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12v7c0 1.7 3.6 3 8 3s8-1.3 8-3v-7"/></svg></span><span data-i18n="settings.storage">Данные и память</span></button>
    <button class="settings-nav-item" type="button" role="tab" aria-selected="false" aria-controls="settings-section-devices" data-settings-target="devices"><span class="settings-nav-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></svg></span><span data-i18n="settings.devices">Устройства</span></button>
    <button class="settings-nav-item" type="button" role="tab" aria-selected="false" aria-controls="settings-section-language" data-settings-target="language"><span class="settings-nav-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18"/></svg></span><span data-i18n="settings.language">Язык</span></button>
  </nav>
  <section class="settings-page" id="settings-section-account" data-settings-section="account" role="tabpanel">
<section class="profile-avatar-panel settings-profile-hero" id="profile-avatar-panel" aria-label="Мой профиль">
  <div class="settings-profile-hero-inner">
    <div class="settings-profile-avatar-wrap">
      <div class="profile-avatar-preview" id="profile-avatar-preview" aria-hidden="true">K</div>
      <button class="settings-profile-camera-button" id="profile-avatar-choose" type="button" aria-label="Сменить фотографию профиля" title="Сменить фотографию">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7.5h3l1.5-2h7l1.5 2h3A1.5 1.5 0 0 1 21.5 9v9A1.5 1.5 0 0 1 20 19.5H4A1.5 1.5 0 0 1 2.5 18V9A1.5 1.5 0 0 1 4 7.5Z"/><circle cx="12" cy="13.5" r="3.5"/></svg>
      </button>
    </div>
    <div class="settings-profile-details">
      <p class="eyebrow">МОЙ АККАУНТ</p><h3 id="settings-account-name">—</h3>
      <p class="settings-profile-id">SKY ID <strong id="settings-account-id">—</strong></p>
      <div class="settings-profile-actions">
        <input id="profile-avatar-file" type="file" accept="image/jpeg,image/png,image/webp" hidden />
        <button class="settings-photo-trigger" type="button">Сменить фотографию</button>
        <button class="small-action" id="profile-avatar-remove" type="button" hidden>Удалить фото</button>
        <button class="small-action" id="settings-copy-sky-id" type="button" disabled>Скопировать SKY ID</button>
      </div>
      <p class="form-message settings-copy-status" id="settings-copy-status" role="status" aria-live="polite"></p>
    </div>
  </div>
  <p class="form-message settings-avatar-status" id="profile-avatar-status" role="status" aria-live="polite">Фотография отображается в твоём профиле и переписках. Подойдут JPEG, PNG или WebP.</p>
</section><section class="settings-session-panel" aria-labelledby="settings-session-title">
                <div>
                  <h3 id="settings-session-title">Сеанс на этом устройстве</h3>
                  <p>Для быстрого входа SKY хранит здесь только неэкспортируемый мастер-ключ с локальной проверкой. Пароль и фраза восстановления не сохраняются. Используй эту функцию только на личном устройстве.</p>
                </div>
                <button class="text-button settings-logout-button" id="logout-button" type="button">Выйти из аккаунта на этом устройстве</button>
              </section></section>
  <section class="settings-page" id="settings-section-chats" data-settings-section="chats" role="tabpanel" hidden><div class="settings-page-intro"><h3 data-i18n="themes.heading">Настройки тем</h3><p data-i18n="themes.description">Оформление применяется ко всему мессенджеру, включая переписки.</p></div><section class="settings-theme-panel" aria-labelledby="settings-theme-title">
                <div class="settings-section-heading">
                  <div>
                    <h3 id="settings-theme-title" data-i18n="themes.title">Оформление</h3>
                    <p data-i18n="themes.help">Выбери внешний вид SKY. Настройка сохранится на этом устройстве.</p>
                  </div>
                </div>
                <div class="settings-theme-options" role="group" aria-label="Тема приложения">
                  <button class="settings-theme-option is-selected" type="button" data-theme-choice="light" aria-pressed="true">
                    <span class="settings-theme-preview settings-theme-preview-light" aria-hidden="true"><i></i><i></i><i></i></span>
                    <span><strong data-i18n="theme.name.light">Светлая</strong><small data-i18n="theme.desc.light">Небесная · чистая и воздушная</small></span>
                  </button>
                  <button class="settings-theme-option" type="button" data-theme-choice="dark" aria-pressed="false">
                    <span class="settings-theme-preview settings-theme-preview-dark" aria-hidden="true"><i></i><i></i><i></i></span>
                    <span><strong data-i18n="theme.name.dark">Тёмная</strong><small data-i18n="theme.desc.dark">Звёздная · глубокий синий</small></span>
                  </button>
                  <button class="settings-theme-option" type="button" data-theme-choice="ocean" aria-pressed="false">
                    <span class="settings-theme-preview settings-theme-preview-ocean" aria-hidden="true"><i></i><i></i><i></i></span>
                    <span><strong data-i18n="theme.name.ocean">Океан</strong><small data-i18n="theme.desc.ocean">Бирюзовая · спокойная</small></span>
                  </button>
                  <button class="settings-theme-option" type="button" data-theme-choice="amethyst" aria-pressed="false">
                    <span class="settings-theme-preview settings-theme-preview-amethyst" aria-hidden="true"><i></i><i></i><i></i></span>
                    <span><strong data-i18n="theme.name.amethyst">Аметист</strong><small data-i18n="theme.desc.amethyst">Лавандовая · мягкая</small></span>
                  </button>
                  <button class="settings-theme-option" type="button" data-theme-choice="sunset" aria-pressed="false">
                    <span class="settings-theme-preview settings-theme-preview-sunset" aria-hidden="true"><i></i><i></i><i></i></span>
                    <span><strong data-i18n="theme.name.sunset">Закат</strong><small data-i18n="theme.desc.sunset">Тёплая · персиковая</small></span>
                  </button>
                  <button class="settings-theme-option" type="button" data-theme-choice="graphite" aria-pressed="false">
                    <span class="settings-theme-preview settings-theme-preview-graphite" aria-hidden="true"><i></i><i></i><i></i></span>
                    <span><strong data-i18n="theme.name.graphite">Графит</strong><small data-i18n="theme.desc.graphite">Тёмная · минималистичная</small></span>
                  </button>
                </div>
                <p class="form-message settings-theme-status" id="settings-theme-status" role="status" aria-live="polite"></p>
              </section></section>
  <section class="settings-page" id="settings-section-privacy" data-settings-section="privacy" role="tabpanel" hidden><section class="settings-privacy-panel" aria-labelledby="settings-privacy-title">
                <div class="settings-section-heading">
                  <div>
                    <h3 id="settings-privacy-title">Конфиденциальность</h3>
                    <p>Личные данные не должны становиться частью публичного профиля.</p>
                  </div>
                </div>
                <div class="settings-privacy-row">
                  <span class="settings-privacy-icon" aria-hidden="true">⌁</span>
                  <div>
                    <strong>Номер телефона</strong>
                    <p>Хранится в зашифрованном приватном профиле и не показывается собеседникам в чатах или в публичной карточке.</p>
                  </div>
                  <span class="settings-state-label">Скрыт</span>
                </div>
                <div class="settings-privacy-row">
                  <span class="settings-privacy-icon" aria-hidden="true">⌑</span>
                  <div>
                    <strong>Пароль и фраза восстановления</strong>
                    <p>Не отображаются в настройках и не сохраняются приложением в открытом виде.</p>
                  </div>
                  <span class="settings-state-label">Защищены</span>
                </div>
              </section></section>
  <section class="settings-page" id="settings-section-notifications" data-settings-section="notifications" role="tabpanel" hidden>
    <section class="settings-info-panel settings-notifications-panel"><div class="settings-section-heading"><div><h3>Уведомления браузера</h3><p>Управление разрешением на показ системных уведомлений в этом браузере.</p></div></div>
      <div class="settings-notification-row"><span class="settings-notification-symbol" aria-hidden="true">♢</span><div><strong>Разрешение уведомлений</strong><p id="settings-notification-status" role="status" aria-live="polite">Проверяем разрешение браузера…</p></div><button class="small-action" id="settings-notification-enable" type="button">Разрешить</button></div>
      <p class="privacy-note">Разрешение браузера само по себе не включает доставку push. Системная доставка новых сообщений подключается отдельно и не меняет настройки конфиденциальности переписок.</p>
    </section>
  </section>
  <section class="settings-page" id="settings-section-storage" data-settings-section="storage" role="tabpanel" hidden><div class="settings-page-intro"><h3>Данные и память</h3><p>Резервная копия переписок и восстановление истории.</p></div><section class="history-backup-panel" id="history-backup-panel" aria-labelledby="history-backup-title">
                <div class="history-backup-heading">
                  <h3 id="history-backup-title">Резервная копия истории</h3>
                  <p>Копия содержит завершённые сообщения в зашифрованном виде. Состояние MLS-групп и ключи устройств в неё не входят.</p>
                </div>
                <div class="history-backup-actions">
                  <button class="small-action" id="history-backup-save" type="button" disabled>Создать копию на сервере</button>
                  <button class="small-action" id="history-backup-download" type="button" disabled>Скачать и восстановить историю</button>
                </div>
                <p class="form-message" id="history-backup-status" role="status" aria-live="polite">После подтверждения устройства можно создать копию или восстановить сохранённую историю.</p>
                <p class="privacy-note">После проверки архивные сообщения появятся в соответствующих переписках как история только для чтения. Старые MLS-состояния и ratchets не импортируются; для продолжения отправки это устройство отдельно принимает новое приглашение в MLS-группу.</p>
              </section></section>
  <section class="settings-page" id="settings-section-devices" data-settings-section="devices" role="tabpanel" hidden><div class="settings-page-intro"><h3>Устройства</h3><p>Сессии и устройства, подключённые к твоему аккаунту.</p></div><section class="device-management-panel" aria-labelledby="device-management-title">
                <div class="device-management-heading">
                  <div>
                    <h3 id="device-management-title">Устройства</h3>
                    <p>Проверь, какие устройства имеют доступ к аккаунту. Отзыв завершает их сессию и отключает MLS-доставку.</p>
                  </div>
                  <button class="small-action" id="device-management-refresh" type="button" disabled>Обновить</button>
                </div>
                <p class="form-message" id="device-management-status" role="status" aria-live="polite">Загружаем устройства после подтверждения ключа…</p>
                <div class="device-management-list" id="device-management-list">
                  <p class="empty-state">Список появится после подтверждения устройства.</p>
                </div>
              </section></section>
  <section class="settings-page" id="settings-section-language" data-settings-section="language" role="tabpanel" hidden>
    <section class="settings-info-panel settings-language-panel">
      <div class="settings-section-heading"><div><h3 data-i18n="language.title">Язык приложения</h3><p data-i18n="language.description">Выбери язык интерфейса SKY.</p></div></div>
      <label class="settings-language-control" for="settings-language-select">
        <span class="settings-language-flag" aria-hidden="true">文</span>
        <span class="settings-language-label" data-i18n="language.label">Язык интерфейса</span>
        <select id="settings-language-select" aria-label="Язык интерфейса SKY" data-i18n-aria-label="language.label">
          <option value="ru">Русский</option><option value="en">English</option>
          <option value="de">Deutsch</option><option value="tr">Türkçe</option>
          <option value="zh">中文（简体）</option>
        </select>
      </label>
      <p class="privacy-note" data-i18n="language.note">Навигация и основные разделы настроек переведены. Остальные экраны будут локализованы постепенно.</p>
    </section>
  </section>
</section>
<section class="main-view admin-view" id="main-view-admin" data-main-view="admin" hidden>
              <div class="admin-layout">
                <aside class="admin-sidebar" aria-label="Навигация по админ-панели">
                  <div class="admin-sidebar-brand">
                    <span class="admin-sidebar-mark" aria-hidden="true"><img src="/sky-brand-mark.svg" alt="" /></span>
                    <span class="admin-sidebar-brand-copy"><strong>SKY</strong><small>Управление</small></span>
                  </div>
                  <nav class="admin-tabs" id="admin-tabs" role="tablist" aria-label="Разделы администрирования">
                    <button type="button" class="is-active" data-admin-panel="overview" role="tab" aria-selected="true"><span class="admin-nav-glyph">◫</span><span>Обзор</span></button>
                    <button type="button" data-admin-panel="reports" role="tab" aria-selected="false"><span class="admin-nav-glyph">⚑</span><span>Жалобы</span></button>
                    <button type="button" data-admin-panel="users" role="tab" aria-selected="false"><span class="admin-nav-glyph">♙</span><span>Пользователи</span></button>
                    <button type="button" data-admin-panel="bots" role="tab" aria-selected="false"><span class="admin-nav-glyph">⌘</span><span>Боты</span></button>
                    <button type="button" data-admin-panel="roles" role="tab" aria-selected="false"><span class="admin-nav-glyph">◇</span><span>Роли и права</span></button>
                    <button type="button" data-admin-panel="audit" role="tab" aria-selected="false"><span class="admin-nav-glyph">≡</span><span>Журнал действий</span></button>
                    <button type="button" data-admin-panel="resources" role="tab" aria-selected="false"><span class="admin-nav-glyph">▥</span><span>Ресурсы</span></button>
                  </nav>
                  <div class="admin-sidebar-footer">
                    <p>Сессия администратора активна</p>
                    <button class="admin-logout-button" id="admin-logout-button" type="button">
                      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5M15 16l4-4-4-4M19 12H9"/></svg>
                      <span>Выйти</span>
                    </button>
                  </div>
                </aside>
                <div class="admin-content-column">
                  <div class="admin-heading">
                    <div><p class="eyebrow">УПРАВЛЕНИЕ SKY</p><h2>Админ-панель</h2><p>Пользователи, безопасность, модерация, боты и эксплуатация.</p></div>
                    <button class="small-action" id="admin-refresh" type="button">Обновить</button>
                  </div>
                  <div class="admin-content-scroll">
                    <p class="form-message admin-status" id="admin-status" role="status" aria-live="polite">Загружаем настройки панели…</p>

              <section class="admin-console-panel" data-admin-content="overview" id="admin-console-overview">
                <div class="admin-stats-grid" id="admin-stats-grid">
                  <article><span>Аккаунты</span><strong id="admin-stat-accounts">—</strong><small id="admin-stat-signups">Регистрации: —</small></article>
                  <article><span>Верифицированы</span><strong id="admin-stat-verified">—</strong><small id="admin-stat-unverified">Ожидают: —</small></article>
                  <article><span>Устройства</span><strong id="admin-stat-devices">—</strong><small>Активные зарегистрированные</small></article>
                  <article><span>Группы</span><strong id="admin-stat-groups">—</strong><small>Групповые переписки</small></article>
                  <article><span>Жалобы</span><strong id="admin-stat-reports">—</strong><small id="admin-stat-open-reports">Открытые: —</small></article>
                  <article><span>Ограничения</span><strong id="admin-stat-restricted">—</strong><small>Блокировки и приостановки</small></article>
                  <article><span>Боты</span><strong id="admin-stat-bots">—</strong><small id="admin-stat-active-bots">Активные: —</small></article>
                  <article><span>Администраторы</span><strong id="admin-stat-admins">—</strong><small>Назначенные роли</small></article>
                </div>
                <p class="privacy-note">Админка показывает только метаданные аккаунтов и системные события. Сервер не предоставляет доступ к текстам, ключам или содержимому E2EE-переписок.</p>
              </section>

              <section class="admin-console-panel" data-admin-content="users" id="admin-console-users" hidden>
                <div class="admin-section-heading">
                  <div><h3>Пользователи SKY</h3><p>Поиск по SKY ID, отображаемому имени или внутреннему ID аккаунта.</p></div>
                  <button class="small-action" id="admin-users-refresh" type="button">Обновить</button>
                </div>
                <div class="admin-table-toolbar">
                  <input id="admin-user-search" type="search" maxlength="80" placeholder="Например, 483920175 или имя" aria-label="Поиск пользователей" />
                  <button class="small-action" id="admin-user-search-button" type="button">Найти</button>
                </div>
                <div class="admin-user-list" id="admin-users-list"><p class="empty-state">Выполни поиск пользователей.</p></div>
              </section>

              <section class="admin-console-panel" data-admin-content="reports" id="admin-console-reports" hidden>
                <div class="admin-section-heading">
                  <div><h3>Жалобы пользователей</h3><p>Разбор обращений без просмотра содержимого зашифрованных переписок.</p></div>
                  <select id="admin-report-filter" aria-label="Фильтр жалоб">
                    <option value="">Все статусы</option><option value="new">Новые</option>
                    <option value="reviewing">На рассмотрении</option><option value="resolved">Решены</option><option value="rejected">Отклонены</option>
                  </select>
                </div>
                <div class="admin-report-list" id="admin-reports-list"><p class="empty-state">Жалобы пока не загружены.</p></div>
              </section>

              <section class="admin-console-panel" data-admin-content="bots" id="admin-console-bots" hidden>
                <div class="admin-section-heading"><div><h3>Каталог ботов</h3><p>Публикуй только активные общедоступные боты. Личные боты остаются скрытыми и не могут попасть в каталог.</p></div></div>
                <form class="admin-bot-form" id="admin-bot-form">
                  <label>Название бота<input id="admin-bot-name" maxlength="64" required placeholder="Например, SKY Helper" /></label>
                  <label>Описание<input id="admin-bot-description" maxlength="500" placeholder="Что умеет этот бот" /></label>
                  <label>Команды через запятую<input id="admin-bot-commands" maxlength="500" placeholder="start, help, status" /></label>
                  <label for="admin-bot-visibility">Доступ к боту
                    <select id="admin-bot-visibility">
                      <option value="public" selected>Общедоступный</option>
                      <option value="private">Личный</option>
                    </select>
                  </label>
                  <label>Разрешения
                    <select id="admin-bot-permissions" multiple size="2" aria-label="Разрешения бота">
                      <option value="messages:read" selected>Получение сообщений</option>
                      <option value="messages:send" selected>Отправка ответов</option>
                    </select>
                    <small class="item-meta">Группы и контакты боту пока не доступны.</small>
                  </label>
                  <button class="small-action" type="submit" id="admin-bot-create">Создать выключенного бота</button>
                </form>
                <p class="form-message" id="admin-bot-status" role="status" aria-live="polite"></p>
                <div class="admin-bot-token" id="admin-bot-token" hidden></div>
                <div class="admin-bot-list" id="admin-bots-list"><p class="empty-state">Боты пока не загружены.</p></div>
              </section>

              <section class="admin-console-panel" data-admin-content="roles" id="admin-console-roles" hidden>
                <div class="admin-section-heading"><div><h3>Роли и разрешения</h3><p>Владелец имеет полный доступ. Административные роли назначаются только владельцем.</p></div></div>
                <div class="admin-role-grid">
                  <article><strong>Владелец</strong><p>Полный доступ, назначение ролей, настройки безопасности, аудит и управление всеми разделами.</p></article>
                  <article><strong>Администратор</strong><p>Пользователи, SKY ID, верификация, блокировки, устройства, жалобы, статистика, боты и аудит. Не может назначать владельцев или других администраторов.</p></article>
                  <article><strong>Модератор</strong><p>Просмотр пользователей, проверка аккаунтов, обработка жалоб, статистика и журнал действий.</p></article>
                  <article><strong>Поддержка</strong><p>Просмотр аккаунтов, зарегистрированных устройств и обращений. Без блокировок и изменения идентификаторов.</p></article>
                </div>
                <section id="admin-role-management" hidden>
                  <div class="admin-section-heading">
                    <div><h3>Отдельные административные учётные записи</h3><p>Приглашённые сотрудники создаются в отдельной системе управления — без SKY ID, пользовательских чатов и устройств.</p></div>
                  </div>
                  <form class="admin-bot-form" id="admin-role-invite-form">
                    <label for="admin-role-invite-name">Имя сотрудника</label>
                    <input id="admin-role-invite-name" type="text" maxlength="48" required placeholder="Имя для панели управления" />
                    <label for="admin-role-invite-login">Логин для входа</label>
                    <input id="admin-role-invite-login" type="text" minlength="3" maxlength="32" required autocapitalize="none" spellcheck="false" placeholder="Логин сотрудника" />
                    <label for="admin-role-invite-role">Роль</label>
                    <select id="admin-role-invite-role">
                      <option value="admin">Администратор</option>
                      <option value="moderator">Модератор</option>
                      <option value="support">Поддержка</option>
                    </select>
                    <button class="small-action" id="admin-role-invite-submit" type="submit">Создать приглашение</button>
                  </form>
                  <p class="form-message" id="admin-role-invite-status" role="status" aria-live="polite"></p>
                  <div class="admin-bot-token" id="admin-role-invite-output" hidden>
                    <label for="admin-role-invite-url">Одноразовая ссылка регистрации</label>
                    <input id="admin-role-invite-url" type="text" readonly />
                    <button class="small-action" id="admin-role-invite-copy" type="button">Скопировать ссылку</button>
                    <p class="privacy-note">Передай ссылку и указанный логин только приглашённому сотруднику. Ссылка действует 24 часа и используется один раз.</p>
                  </div>
                  <div class="admin-section-heading"><div><h3>Административные учётные записи</h3><p>Изменение роли действует сразу. Отключение отзывает все активные admin-сессии.</p></div></div>
                  <div class="admin-user-list" id="admin-principals-list"><p class="empty-state">Список сотрудников ещё не загружен.</p></div>
                  <div class="admin-section-heading"><div><h3>Ожидают регистрации</h3><p>Неиспользованные приглашения можно отменить.</p></div></div>
                  <div class="admin-user-list" id="admin-invitations-list"><p class="empty-state">Приглашения ещё не загружены.</p></div>
                </section>
                <p class="privacy-note">Роли работают на сервере: скрытие кнопок в интерфейсе не заменяет проверку разрешений API. Владелец единственный и не может быть назначен через приглашение.</p>
              </section>

              <section class="admin-console-panel" data-admin-content="audit" id="admin-console-audit" hidden>
                <div class="admin-section-heading"><div><h3>Журнал действий</h3><p>Кто, когда и над каким объектом выполнил административное действие.</p></div>
                  <button class="small-action" id="admin-audit-refresh" type="button">Обновить</button>
                </div>
                <div class="admin-audit-list" id="admin-audit-list"><p class="empty-state">Журнал пока не загружен.</p></div>
              </section>

              <section class="admin-console-panel" data-admin-content="resources" id="admin-console-resources" hidden>
                <div class="admin-section-heading">
                  <div><h3>Использование VDS</h3><p>Фактические запросы, трафик, нагрузка Node.js и PostgreSQL.</p></div>
                  <button class="small-action" id="admin-runtime-refresh" type="button">Обновить</button>
                </div>
                <div class="admin-summary-row">
                  <div class="admin-summary-card"><span>HTTP-запросы сегодня</span><strong id="admin-runtime-today-requests">—</strong></div>
                  <div class="admin-summary-card"><span>Трафик сегодня</span><strong id="admin-runtime-today-traffic">—</strong></div>
                  <div class="admin-summary-card"><span>Время работы процесса</span><strong id="admin-runtime-uptime">—</strong></div>
                </div>
                <section class="admin-section" aria-labelledby="admin-runtime-usage-title">
                  <div class="admin-section-heading"><div><h3 id="admin-runtime-usage-title">Счётчики сервера</h3><p>Сегодня и за всё время сбора статистики.</p></div><span class="admin-source-state" id="admin-runtime-source">Ожидает данных</span></div>
                  <div class="admin-metrics-grid" id="admin-runtime-metrics"><p class="empty-state">Загружаем статистику…</p></div>
                </section>
                <p class="privacy-note">Трафик учитывает тела HTTP-запросов и ответов, а также WebSocket-пакеты. Заголовки и расходы TCP/TLS сюда не входят. Содержимое сообщений не сохраняется.</p>
              </section>
                  </div>
                </div>
              </div>
            </section>
          </div>

          <nav class="messenger-bottom-nav" aria-label="Основная навигация">
            <div class="rail-brand" aria-label="SKY Messenger">
              <img src="/sky-brand-mark.svg" alt="" />
              <strong>SKY</strong>
            </div>
            <button class="bottom-nav-item is-active" type="button" data-main-nav="chats" aria-current="page" aria-label="Чаты" data-i18n-aria-label="nav.chats">
              <span class="bottom-nav-icon" data-nav-icon="chats" aria-hidden="true"><svg viewBox="0 0 32 32" aria-hidden="true"><path d="M7.2 6.7h17.6a3.7 3.7 0 0 1 3.7 3.7v8.4a3.7 3.7 0 0 1-3.7 3.7H15l-6.1 4.1v-4.1H7.2a3.7 3.7 0 0 1-3.7-3.7v-8.4a3.7 3.7 0 0 1 3.7-3.7Z"/><path d="M10 13h12M10 17h8"/><path class="nav-icon-accent" d="M21 25h3"/></svg></span>
              <span data-i18n="nav.chats">Чаты</span>
              <span class="nav-unread-badge" id="unread-chat-badge" hidden></span>
            </button>
            <button class="bottom-nav-item rail-groups-button" type="button" data-rail-groups disabled aria-label="Группы" data-i18n-aria-label="nav.groups">
              <span class="bottom-nav-icon" data-nav-icon="groups" aria-hidden="true"><svg viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="10" r="4"/><path d="M7.5 26c.6-4.5 3.8-7.1 8.5-7.1s7.9 2.6 8.5 7.1"/><path d="M7.2 12a3.1 3.1 0 1 0 1.2 6M3.5 25c.4-2.7 2-4.5 4.9-5.2"/><path d="M24.8 12a3.1 3.1 0 1 1-1.2 6M28.5 25c-.4-2.7-2-4.5-4.9-5.2"/><path class="nav-icon-accent" d="M13.4 10h5.2"/></svg></span>
              <span data-i18n="nav.groups">Группы</span>
            </button>
            <button class="bottom-nav-item" type="button" data-main-nav="calls" aria-label="Звонки" data-i18n-aria-label="nav.calls">
              <span class="bottom-nav-icon" data-nav-icon="calls" aria-hidden="true"><svg viewBox="0 0 32 32" aria-hidden="true"><path d="m9.2 5.5 4.1 5a2.2 2.2 0 0 1-.2 3l-2.1 1.8a17.4 17.4 0 0 0 5.7 5.7l1.8-2.1a2.2 2.2 0 0 1 3-.2l5 4.1a2.1 2.1 0 0 1 .5 2.7l-1.2 2a3.2 3.2 0 0 1-3.6 1.4C13.1 26 6 18.9 3.1 9.8a3.2 3.2 0 0 1 1.4-3.6l2-1.2a2.1 2.1 0 0 1 2.7.5Z"/><path class="nav-icon-accent" d="M20.5 7.5c2.2 1.5 3.6 4 3.6 6.7M23.6 4.5c3.1 2.3 5 5.8 5 9.7"/></svg></span>
              <span data-i18n="nav.calls">Звонки</span>
            </button>
            <button class="bottom-nav-item rail-bots-button" type="button" data-rail-bots aria-label="Боты" title="Открыть каталог ботов" data-i18n-aria-label="nav.bots">
              <span class="bottom-nav-icon" data-nav-icon="bots" aria-hidden="true"><svg viewBox="0 0 32 32" aria-hidden="true"><path d="M16 4v4M13.5 4h5"/><rect x="5.5" y="9" width="21" height="17.5" rx="5"/><circle cx="12" cy="15.7" r="1.25"/><circle cx="20" cy="15.7" r="1.25"/><path d="M11.5 21h9M3.5 14v7M28.5 14v7"/><path class="nav-icon-accent" d="M14 11.6h4"/></svg></span>
              <span data-i18n="nav.bots">Боты</span>
            </button>
            <button class="bottom-nav-item" type="button" data-main-nav="contacts" aria-label="Контакты" data-i18n-aria-label="nav.contacts">
              <span class="bottom-nav-icon" data-nav-icon="contacts" aria-hidden="true"><svg viewBox="0 0 32 32" aria-hidden="true"><rect x="4.5" y="5.5" width="23" height="21" rx="4"/><circle cx="12" cy="13" r="3"/><path d="M7 22c.9-3.1 2.6-4.6 5-4.6s4.1 1.5 5 4.6M20.5 12h4M20.5 17h4M20.5 22h3"/><path class="nav-icon-accent" d="M20.5 22h3"/></svg></span>
              <span data-i18n="nav.contacts">Контакты</span>
            </button>
            <button class="bottom-nav-item admin-nav-item" type="button" data-main-nav="admin" aria-label="Админ-панель" hidden>
              <span class="bottom-nav-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 3 19 6v5c0 4.5-2.8 7.7-7 10-4.2-2.3-7-5.5-7-10V6l7-3Z"/><path d="m9 12 2 2 4-4"/></svg></span>
              <span>Админка</span>
            </button>
            <button class="bottom-nav-item settings-nav-bottom" type="button" data-main-nav="profile" aria-label="Настройки" data-i18n-aria-label="nav.settings">
              <span class="bottom-nav-icon" data-nav-icon="settings" aria-hidden="true"><svg viewBox="0 0 32 32" aria-hidden="true"><path d="m16 3.8 2.3 1.1 2.7-.3 1.2 2.4 2.4 1.2-.3 2.7 1.1 2.3-1.1 2.3.3 2.7-2.4 1.2-1.2 2.4-2.7-.3-2.3 1.1-2.3-1.1-2.7.3-1.2-2.4-2.4-1.2.3-2.7-1.1-2.3 1.1-2.3-.3-2.7 2.4-1.2 1.2-2.4 2.7.3Z"/><circle cx="16" cy="13.8" r="3.3"/><path class="nav-icon-accent" d="M16 8.6v1.1"/></svg></span>
              <span data-i18n="nav.settings">Настройки</span>
            </button>
          </nav>
        </div>
      </section>

      <div class="server-status" id="server-status" role="status" aria-live="polite">
        <span class="status-indicator" aria-hidden="true"></span>
        Проверяем настройки безопасной авторизации…
      </div>
      <footer class="security-footer">
        <span>SKY · защищённое пространство</span>
        <span id="footer-state">Функции включаются после проверки сервера</span>
      </footer>
    </section>
  </main>
`;
applySkyLanguage(activeSkyLanguage);

const callDialog = document.createElement("dialog");
callDialog.id = "sky-call-dialog";
callDialog.className = "sky-call-dialog";
callDialog.setAttribute("aria-labelledby", "sky-call-title");
callDialog.innerHTML = `
  <section class="sky-call-screen">
    <header class="sky-call-topbar">
      <span class="sky-call-brand">SKY</span>
      <span class="sky-call-security"><span class="sky-call-security-dot"></span> Защищённый звонок</span>
      <button class="sky-call-minimize" id="sky-call-minimize" type="button"
        aria-label="Свернуть звонок" title="Свернуть звонок" hidden>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14"/></svg>
      </button>
    </header>
    <div class="sky-call-main">
      <div class="sky-call-identity">
        <div class="sky-call-avatar" id="sky-call-avatar" aria-hidden="true">SKY</div>
        <h2 id="sky-call-title">Звонок</h2>
        <p id="sky-call-status" role="status" aria-live="polite">Подключаемся…</p>
        <p id="sky-call-duration" class="sky-call-duration" aria-live="off"></p>
      </div>
      <div class="sky-call-media">
        <video id="sky-call-remote-video" autoplay playsinline hidden></video>
        <video id="sky-call-local-video" autoplay muted playsinline hidden></video>
        <audio id="sky-call-remote-audio" autoplay></audio>
      </div>
    </div>
    <footer class="sky-call-footer">
      <div class="sky-call-control-grid">
        <button class="sky-call-control" id="sky-call-mute" type="button" hidden aria-pressed="false">
          <span class="sky-call-control-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24"><rect x="9" y="2.5" width="6" height="12" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3.5M9 21.5h6"/></svg>
          </span><span class="sky-call-control-label">Микрофон</span>
        </button>
        <div class="sky-call-route-control">
          <button class="sky-call-control" id="sky-call-speaker" type="button" hidden aria-pressed="false" aria-haspopup="menu" aria-expanded="false">
            <span class="sky-call-control-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24"><path d="M3 9v6h4l5 4V5L7 9H3Z"/><path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11"/></svg>
            </span><span class="sky-call-control-label">Громкая связь</span>
          </button>
          <div class="sky-call-route-menu" id="sky-call-audio-route-menu" role="menu" aria-label="Режим вывода звука" hidden>
            <button class="sky-call-route-option" id="sky-call-route-earpiece" type="button" role="menuitemradio" aria-checked="false">
              <span aria-hidden="true">▯</span><span>Телефон у уха</span>
            </button>
            <button class="sky-call-route-option" id="sky-call-route-speaker" type="button" role="menuitemradio" aria-checked="true">
              <span aria-hidden="true">◖))</span><span>Громкая связь</span>
            </button>
          </div>
        </div>
        <button class="sky-call-control" id="sky-call-audio-mute" type="button" hidden aria-pressed="false">
          <span class="sky-call-control-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path d="M3 9v6h4l5 4V5L7 9H3Z"/><path d="m16 9 5 6m0-6-5 6"/></svg>
          </span><span class="sky-call-control-label">Звук</span>
        </button>
        <button class="sky-call-control" id="sky-call-camera" type="button" hidden aria-pressed="false">
          <span class="sky-call-control-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24"><rect x="3" y="6" width="12" height="12" rx="2"/><path d="m15 10 6-3v10l-6-3"/></svg>
          </span><span class="sky-call-control-label">Камера</span>
        </button>
        <button class="sky-call-control" id="sky-call-switch-camera" type="button" hidden>
          <span class="sky-call-control-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path d="M20 7v5h-5M4 17v-5h5"/><path d="M5.5 9A7 7 0 0 1 17 6l3 6M4 12l3 6a7 7 0 0 0 11.5-3"/></svg>
          </span><span class="sky-call-control-label">Сменить камеру</span>
        </button>
      </div>
      <div class="sky-call-primary-actions">
        <button class="sky-call-answer" id="sky-call-answer" type="button" hidden>
          <span class="sky-call-answer-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path d="M5 10c3.7-3.6 10.3-3.6 14 0l1.5 1.5a1.8 1.8 0 0 1-2.5 2.5l-2-2-2.1 2.1a2.7 2.7 0 0 1-3.8 0L8 12l-2 2a1.8 1.8 0 0 1-2.5-2.5Z"/></svg>
          </span><span>Ответить</span>
        </button>
        <button class="sky-call-reject" id="sky-call-reject" type="button" hidden>
          <span class="sky-call-hangup-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path d="M5 10c3.7-3.6 10.3-3.6 14 0l1.5 1.5a1.8 1.8 0 0 1-2.5 2.5l-2-2-2.1 2.1a2.7 2.7 0 0 1-3.8 0L8 12l-2 2a1.8 1.8 0 0 1-2.5-2.5Z"/></svg>
          </span><span>Отклонить</span>
        </button>
        <button class="sky-call-end" id="sky-call-end" type="button" hidden>
          <span class="sky-call-hangup-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path d="M5 10c3.7-3.6 10.3-3.6 14 0l1.5 1.5a1.8 1.8 0 0 1-2.5 2.5l-2-2-2.1 2.1a2.7 2.7 0 0 1-3.8 0L8 12l-2 2a1.8 1.8 0 0 1-2.5-2.5Z"/></svg>
          </span><span class="sky-call-control-label">Завершить</span>
        </button>
      </div>
      <details class="sky-call-diagnostics" id="sky-call-diagnostics" open>
        <summary><span class="sky-call-diagnostics-title">Диагностика звонка</span>
          <span class="sky-call-diagnostics-summary" id="sky-call-diagnostics-summary">Собираем данные подключения…</span>
        </summary>
        <div class="sky-call-diagnostics-body">
          <pre class="sky-call-diagnostics-log" id="sky-call-diagnostics-log" role="log"
            aria-live="polite">Ожидаем сетевые события…</pre>
          <button class="sky-call-diagnostics-copy" id="sky-call-diagnostics-copy" type="button">
            Скопировать отчёт для ChatGPT
          </button>
        </div>
      </details>
      <p class="sky-call-footer-note" id="sky-call-footer-note">Аудио и видео передаются по защищённому медиаканалу.</p>
    </footer>
  </section>`;
app.append(callDialog);

const callMiniPanel = document.createElement("aside");
callMiniPanel.id = "sky-call-mini";
callMiniPanel.className = "sky-call-mini";
callMiniPanel.hidden = true;
callMiniPanel.innerHTML = `
  <button class="sky-call-mini-open" id="sky-call-mini-open" type="button"
    aria-label="Вернуться к звонку">
    <span class="sky-call-mini-pulse" aria-hidden="true"></span>
    <span class="sky-call-mini-copy">
      <strong id="sky-call-mini-title">Звонок</strong>
      <span id="sky-call-mini-status">Соединяемся…</span>
    </span>
  </button>
  <button class="sky-call-mini-end" id="sky-call-mini-end" type="button"
    aria-label="Завершить звонок" title="Завершить звонок">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 10c3.7-3.6 10.3-3.6 14 0l1.5 1.5a1.8 1.8 0 0 1-2.5 2.5l-2-2-2.1 2.1a2.7 2.7 0 0 1-3.8 0L8 12l-2 2a1.8 1.8 0 0 1-2.5-2.5Z"/></svg>
  </button>`;
app.append(callMiniPanel);

// Place the global header inside the chat list so the desktop workspace follows
// the familiar messenger layout: navigation rail, searchable chat list, conversation.
const messengerTopbar = document.querySelector<HTMLElement>(".messenger-topbar");
const chatSidebarRoot = document.querySelector<HTMLElement>("#chat-sidebar");
if (messengerTopbar && chatSidebarRoot) chatSidebarRoot.prepend(messengerTopbar);

const tabButtons = [...document.querySelectorAll<HTMLButtonElement>("[data-tab]")];
const tabList = document.querySelector<HTMLElement>(".tab-list");
const contactSearchDialog = document.createElement("dialog");
contactSearchDialog.id = "contact-search-dialog";
contactSearchDialog.className = "sky-dialog contact-search-dialog";
contactSearchDialog.innerHTML = `
  <form id="contact-search-form" class="sky-dialog-card">
    <header class="sky-dialog-header">
      <div><p class="eyebrow">НОВЫЙ КОНТАКТ</p><h2>Найти по SKY ID</h2></div>
      <button class="dialog-close-button" type="button" data-close-search aria-label="Закрыть">×</button>
    </header>
    <p class="sky-dialog-copy">Введи девятизначный SKY ID пользователя. Номер телефона и имя для поиска не нужны.</p>
    <label for="contact-search-public-id">SKY ID</label>
    <div class="contact-search-row">
      <input id="contact-search-public-id" inputmode="numeric" maxlength="9"
        autocomplete="off" placeholder="Например, 123456789" required />
      <button class="install-button" id="contact-search-submit" type="submit">Найти</button>
    </div>
    <p class="form-message" id="contact-search-status" role="status" aria-live="polite"></p>
  </form>`;
const contactProfileDialog = document.createElement("dialog");
contactProfileDialog.id = "contact-profile-dialog";
contactProfileDialog.className = "sky-dialog contact-profile-dialog";
contactProfileDialog.innerHTML = `
  <section class="profile-dialog-card" aria-labelledby="contact-profile-name">
    <header class="profile-dialog-header">
      <span class="profile-dialog-label">ПРОФИЛЬ SKY</span>
      <div class="profile-menu-anchor">
        <button class="profile-menu-trigger" id="profile-menu-trigger" type="button"
          aria-label="Действия с контактом" aria-expanded="false" aria-controls="profile-actions-menu">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/></svg>
        </button>
        <div class="profile-actions-menu" id="profile-actions-menu" hidden>
          <button type="button" data-profile-action="share">Поделиться контактом</button>
          <button type="button" data-profile-action="block">Заблокировать</button>
          <button type="button" data-profile-action="edit">Изменить контакт</button>
          <button type="button" data-profile-action="delete">Удалить контакт</button>
          <button type="button" class="profile-report-action" data-profile-action="report">Пожаловаться</button>
        </div>
      </div>
      <button class="dialog-close-button" type="button" data-close-profile aria-label="Закрыть">×</button>
    </header>
    <div class="profile-identity">
      <div class="profile-large-avatar" id="contact-profile-avatar" aria-hidden="true">SK</div>
      <h2 id="contact-profile-name">Пользователь SKY</h2>
      <p class="profile-id-line">SKY ID <strong id="contact-profile-id"></strong></p>
      <span class="profile-verified" id="contact-profile-verified" hidden>✓ Подтверждённый аккаунт</span>
      <p class="profile-alias-note" id="contact-profile-alias-note" hidden>Имя контакта задано тобой на этом устройстве</p>
    </div>
    <div class="profile-primary-actions">
      <button class="profile-secondary-button contact-add-button" id="contact-profile-add" type="button">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
        <span>Добавить в контакты</span>
      </button>
      <button class="profile-primary-button" id="contact-profile-message" type="button">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-5 4v-4.5a2.5 2.5 0 0 1-1-2Z"/></svg>
        <span>Написать</span>
      </button>
      <button class="profile-secondary-button" type="button" disabled title="Голосовые звонки пока не подключены">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h4l2 5-2.5 1.8a15 15 0 0 0 4.7 4.7L15 13l5 2v4a2 2 0 0 1-2.2 2A17.8 17.8 0 0 1 3 6.2 2 2 0 0 1 5 4Z"/></svg>
        <span>Звонок</span>
      </button>
      <button class="profile-secondary-button" type="button" disabled title="Видеозвонки пока не подключены">
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="13" height="12" rx="2"/><path d="m16 10 5-3v10l-5-3z"/></svg>
        <span>Видео</span>
      </button>
    </div>
    <section class="profile-detail-section">
      <div class="profile-id-copy">
        <div><span class="profile-detail-caption">SKY ID</span><strong id="contact-profile-id-copy"></strong></div>
        <button type="button" class="profile-copy-button" id="contact-profile-copy-id">Копировать</button>
      </div>
      <div class="profile-qr-panel">
        <div class="profile-qr-code" id="contact-profile-qr-code"></div>
        <strong>QR-код профиля</strong>
        <p>Отсканируй, чтобы открыть этот профиль в SKY.</p>
      </div>
    </section>
    <section class="profile-media-section">
      <div><h3>Фото и видео</h3><span>Общие медиа</span></div>
      <p>Здесь появятся фотографии и видео из переписки после подключения отправки медиафайлов.</p>
    </section>
    <p class="form-message profile-dialog-status" id="contact-profile-status" role="status" aria-live="polite"></p>
  </section>`;
app.append(contactSearchDialog, contactProfileDialog);

const themeChoiceButtons = [...document.querySelectorAll<HTMLButtonElement>("[data-theme-choice]")];
const themeStatus = document.querySelector<HTMLElement>("#settings-theme-status");
function applySkyTheme(theme: SkyTheme, persist = true): void {
  const palette = SKY_THEMES[theme];
  document.documentElement.dataset.theme = theme;
  themeChoiceButtons.forEach((button) => {
    const selected = button.dataset.themeChoice === theme;
    button.classList.toggle("is-selected", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
  const themeColor = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (themeColor) themeColor.content = palette.color;
  const colorScheme = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (colorScheme) colorScheme.content = palette.colorScheme;
  document.documentElement.style.colorScheme = palette.colorScheme;
  document.documentElement.style.backgroundColor = palette.background;
  document.body.style.backgroundColor = palette.background;
  const appleStatus = document.querySelector<HTMLMetaElement>('meta[name="apple-mobile-web-app-status-bar-style"]');
  if (appleStatus) appleStatus.content = palette.colorScheme === "dark" ? "black-translucent" : "default";
  if (persist) {
    try { localStorage.setItem(SKY_THEME_STORAGE_KEY, theme); } catch { /* Theme still applies for this session. */ }
  }
  if (themeStatus) themeStatus.textContent = translateSkyText("theme.status." + theme, activeSkyLanguage);
}
themeChoiceButtons.forEach((button) => {
  button.addEventListener("click", () => {
    const candidate = button.dataset.themeChoice;
    if (candidate && Object.prototype.hasOwnProperty.call(SKY_THEMES, candidate)) {
      applySkyTheme(candidate as SkyTheme);
    }
  });
});
applySkyTheme(readSavedSkyTheme(), false);

const mobileAuthLayout = window.matchMedia("(max-width: 760px), (pointer: coarse)");

type DeferredPwaInstallPrompt = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
};
type NavigatorWithWebAppInstall = Navigator & { install?: () => Promise<void> };

const pwaInstallPanel = document.querySelector<HTMLElement>("#pwa-install-panel");
const pwaInstallButton = document.querySelector<HTMLButtonElement>("#pwa-install-button");
const pwaInstallHelp = document.querySelector<HTMLElement>("#pwa-install-help");
const navigatorWithWebAppInstall = navigator as NavigatorWithWebAppInstall;
const supportsWebAppInstall = typeof navigatorWithWebAppInstall.install === "function";
const isAppleMobile = /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const capacitorPlatform = (window as Window & {
  Capacitor?: { getPlatform?: () => string };
}).Capacitor?.getPlatform?.();
const isSkyNativeAndroidApp = Boolean(
  (window as Window & { __SKY_NATIVE_ANDROID_APP__?: boolean }).__SKY_NATIVE_ANDROID_APP__,
) || capacitorPlatform === "android";
const isStandalonePwa = isSkyNativeAndroidApp ||
  window.matchMedia("(display-mode: standalone)").matches ||
  Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
let deferredPwaInstallPrompt: DeferredPwaInstallPrompt | null = null;

// Android: show our button only after the browser confirms it can display
// the real, browser-owned install dialog. iPhone uses the supported Home Screen flow.
if (pwaInstallPanel) {
  pwaInstallPanel.hidden = isStandalonePwa || (!isAppleMobile && !supportsWebAppInstall);
}
if (isAppleMobile && pwaInstallHelp && !isStandalonePwa) {
  pwaInstallHelp.textContent = "На iPhone: нажми «Поделиться» в Safari, затем «На экран Домой» и «Добавить».";
  pwaInstallHelp.hidden = false;
}

window.addEventListener("beforeinstallprompt", (event: Event) => {
  if (isSkyNativeAndroidApp) return;
  event.preventDefault();
  deferredPwaInstallPrompt = event as DeferredPwaInstallPrompt;
  if (pwaInstallPanel && !isStandalonePwa) pwaInstallPanel.hidden = false;
});

function showManualPwaInstallHelp(): void {
  if (!pwaInstallHelp) return;
  pwaInstallHelp.textContent = isAppleMobile
    ? "На iPhone: открой SKY в Safari, нажми «Поделиться», затем «На экран Домой»."
    : "В этом браузере нет встроенного окна установки. Открой меню браузера и выбери «Установить приложение» или «Добавить на главный экран».";
  pwaInstallHelp.hidden = false;
}

pwaInstallButton?.addEventListener("click", async () => {
  if (pwaInstallButton.getAttribute("aria-disabled") === "true") return;
  pwaInstallButton.setAttribute("aria-disabled", "true");
  try {
    if (supportsWebAppInstall) {
      // Call from the click handler so the browser receives the user gesture.
      await navigatorWithWebAppInstall.install!.call(navigator);
      if (pwaInstallHelp) {
        pwaInstallHelp.textContent = "SKY установлено или уже добавлено на главный экран.";
        pwaInstallHelp.hidden = false;
      }
      pwaInstallPanel?.setAttribute("hidden", "");
    } else if (deferredPwaInstallPrompt) {
      const installPrompt = deferredPwaInstallPrompt;
      deferredPwaInstallPrompt = null;
      await installPrompt.prompt();
      const choice = await installPrompt.userChoice;
      if (choice.outcome === "accepted") {
        if (pwaInstallHelp) {
          pwaInstallHelp.textContent = "Подтверди установку SKY в окне браузера. Значок появится на главном экране.";
          pwaInstallHelp.hidden = false;
        }
      } else {
        showManualPwaInstallHelp();
      }
    } else {
      showManualPwaInstallHelp();
    }
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      if (pwaInstallHelp) {
        pwaInstallHelp.textContent = "Установка отменена. Её можно запустить ещё раз из меню браузера.";
        pwaInstallHelp.hidden = false;
      }
    } else {
      showManualPwaInstallHelp();
    }
  } finally {
    pwaInstallButton.removeAttribute("aria-disabled");
  }
});

window.addEventListener("appinstalled", () => {
  deferredPwaInstallPrompt = null;
  if (pwaInstallPanel) pwaInstallPanel.hidden = true;
});

const panels = {
  login: document.querySelector<HTMLElement>("#panel-login"),
  register: document.querySelector<HTMLElement>("#panel-register"),
  recoveryInfo: document.querySelector<HTMLElement>("#panel-recovery-info"),
};

// Hide the desktop auth tabs immediately on phones/touch-first devices,
// including when the browser requests a desktop-width viewport.
if (tabList && mobileAuthLayout.matches) {
  tabList.hidden = true;
  tabList.style.setProperty("display", "none", "important");
}

const loginForm = document.querySelector<HTMLFormElement>("#login-form");
const registerForm = document.querySelector<HTMLFormElement>("#register-form");
const adminSetupPanel = document.querySelector<HTMLElement>("#panel-admin-setup");
const adminSetupForm = document.querySelector<HTMLFormElement>("#admin-setup-form");
const adminSetupNameInput = document.querySelector<HTMLInputElement>("#admin-register-name");
const adminSetupLoginInput = document.querySelector<HTMLInputElement>("#admin-register-login");
const adminSetupPasswordInput = document.querySelector<HTMLInputElement>("#admin-register-password");
const adminBootstrapTokenInput = document.querySelector<HTMLInputElement>("#admin-bootstrap-token");
const adminSetupSubmit = document.querySelector<HTMLButtonElement>("#admin-setup-submit");
const adminSetupMessage = document.querySelector<HTMLElement>("#admin-setup-message");
const recoveryForm = document.querySelector<HTMLFormElement>("#recovery-form");
const recoveryButton = document.querySelector<HTMLButtonElement>("#recovery-submit");
const recoveryMessage = document.querySelector<HTMLElement>("#recovery-message");
const recoveryLoginInput = document.querySelector<HTMLInputElement>("#recovery-login");
const recoveryPhraseInput = document.querySelector<HTMLTextAreaElement>("#recovery-phrase");
const loginButton = document.querySelector<HTMLButtonElement>("#login-submit");
const registerButton = document.querySelector<HTMLButtonElement>("#register-submit");
const loginMessage = document.querySelector<HTMLElement>("#login-message");
const registerMessage = document.querySelector<HTMLElement>("#register-message");
const statusElement = document.querySelector<HTMLElement>("#server-status");
const footerState = document.querySelector<HTMLElement>("#footer-state");
const recoveryRoot = document.querySelector<HTMLElement>("#recovery-root");
const accountPanel = document.querySelector<HTMLElement>("#account-panel");
const accountHeading = document.querySelector<HTMLElement>("#account-heading");
const accountCopy = document.querySelector<HTMLElement>("#account-copy");
const settingsAccountName = document.querySelector<HTMLElement>("#settings-account-name");
const settingsAccountId = document.querySelector<HTMLElement>("#settings-account-id");
const settingsCopySkyIdButton = document.querySelector<HTMLButtonElement>("#settings-copy-sky-id");
const settingsCopyStatus = document.querySelector<HTMLElement>("#settings-copy-status");
const topAccountName = document.querySelector<HTMLElement>("#messenger-top-name");
const topAccountId = document.querySelector<HTMLElement>("#messenger-top-id");
const mainSearchInput = document.querySelector<HTMLInputElement>("#main-search");
const mainSearchToggle = document.querySelector<HTMLButtonElement>("#main-search-toggle");
const unreadChatBadge = document.querySelector<HTMLElement>("#unread-chat-badge");
const chatsNavButton = document.querySelector<HTMLButtonElement>('[data-main-nav="chats"]');
const botRailButton = document.querySelector<HTMLButtonElement>("[data-rail-bots]");
const chatListTitle = document.querySelector<HTMLElement>("#chat-list-title");
const chatListSubtitle = document.querySelector<HTMLElement>("#chat-list-subtitle");
const botCommandShortcuts = document.querySelector<HTMLElement>("#bot-command-shortcuts");
const settingsSectionButtons = [...document.querySelectorAll<HTMLButtonElement>("[data-settings-target]")];
const settingsSectionPanels = [...document.querySelectorAll<HTMLElement>("[data-settings-section]")];
const settingsNotificationButton = document.querySelector<HTMLButtonElement>("#settings-notification-enable");
const settingsNotificationStatus = document.querySelector<HTMLElement>("#settings-notification-status");
const settingsLanguageSelect = document.querySelector<HTMLSelectElement>("#settings-language-select");
if (settingsLanguageSelect) settingsLanguageSelect.value = activeSkyLanguage;
const botPlatformTabs = document.querySelector<HTMLElement>("#bot-platform-tabs");
const botViewButtons = [...document.querySelectorAll<HTMLButtonElement>("[data-bot-view]")];
let activeBotView: "catalog" | "chats" | "manage" = "catalog";
let activeChatCategory: "all" | "groups" | "bots" = "all";
const mainNavButtons = [...document.querySelectorAll<HTMLButtonElement>("[data-main-nav]")];
const mainViewPanels = [...document.querySelectorAll<HTMLElement>("[data-main-view]")];
const storiesPanel = document.querySelector<HTMLElement>("#stories-panel");
const chatCategoryTabs = document.querySelector<HTMLElement>("#chat-category-tabs");
const logoutButton = document.querySelector<HTMLButtonElement>("#logout-button");
const adminLogoutButton = document.querySelector<HTMLButtonElement>("#admin-logout-button");
const adminNavButton = document.querySelector<HTMLButtonElement>('[data-main-nav="admin"]');
const adminRefreshButton = document.querySelector<HTMLButtonElement>("#admin-refresh");
const adminPanelButtons = [...document.querySelectorAll<HTMLButtonElement>("[data-admin-panel]")];
const adminPanelContents = [...document.querySelectorAll<HTMLElement>("[data-admin-content]")];
const adminUserSearch = document.querySelector<HTMLInputElement>("#admin-user-search");
const adminUserSearchButton = document.querySelector<HTMLButtonElement>("#admin-user-search-button");
const adminUsersRefreshButton = document.querySelector<HTMLButtonElement>("#admin-users-refresh");
const adminUsersList = document.querySelector<HTMLElement>("#admin-users-list");
const adminReportsList = document.querySelector<HTMLElement>("#admin-reports-list");
const adminReportFilter = document.querySelector<HTMLSelectElement>("#admin-report-filter");
const adminAuditList = document.querySelector<HTMLElement>("#admin-audit-list");
const adminAuditRefreshButton = document.querySelector<HTMLButtonElement>("#admin-audit-refresh");
const adminRoleManagement = document.querySelector<HTMLElement>("#admin-role-management");
const adminRoleInviteForm = document.querySelector<HTMLFormElement>("#admin-role-invite-form");
const adminRoleInviteName = document.querySelector<HTMLInputElement>("#admin-role-invite-name");
const adminRoleInviteLogin = document.querySelector<HTMLInputElement>("#admin-role-invite-login");
const adminRoleInviteRole = document.querySelector<HTMLSelectElement>("#admin-role-invite-role");
const adminRoleInviteSubmit = document.querySelector<HTMLButtonElement>("#admin-role-invite-submit");
const adminRoleInviteStatus = document.querySelector<HTMLElement>("#admin-role-invite-status");
const adminRoleInviteOutput = document.querySelector<HTMLElement>("#admin-role-invite-output");
const adminRoleInviteUrl = document.querySelector<HTMLInputElement>("#admin-role-invite-url");
const adminRoleInviteCopy = document.querySelector<HTMLButtonElement>("#admin-role-invite-copy");
const adminPrincipalsList = document.querySelector<HTMLElement>("#admin-principals-list");
const adminInvitationsList = document.querySelector<HTMLElement>("#admin-invitations-list");
const adminBotsList = document.querySelector<HTMLElement>("#admin-bots-list");
const adminBotForm = document.querySelector<HTMLFormElement>("#admin-bot-form");
const adminBotName = document.querySelector<HTMLInputElement>("#admin-bot-name");
const adminBotDescription = document.querySelector<HTMLInputElement>("#admin-bot-description");
const adminBotCommands = document.querySelector<HTMLInputElement>("#admin-bot-commands");
const adminBotVisibility = document.querySelector<HTMLSelectElement>("#admin-bot-visibility");
const adminBotPermissions = document.querySelector<HTMLSelectElement>("#admin-bot-permissions");
const adminBotStatus = document.querySelector<HTMLElement>("#admin-bot-status");
const adminBotToken = document.querySelector<HTMLElement>("#admin-bot-token");
const adminStatus = document.querySelector<HTMLElement>("#admin-status");
const adminRuntimeRefreshButton = document.querySelector<HTMLButtonElement>("#admin-runtime-refresh");
const adminRuntimeGrid = document.querySelector<HTMLElement>("#admin-runtime-metrics");
const adminRuntimeTodayRequests = document.querySelector<HTMLElement>("#admin-runtime-today-requests");
const adminRuntimeTodayTraffic = document.querySelector<HTMLElement>("#admin-runtime-today-traffic");
const adminRuntimeUptime = document.querySelector<HTMLElement>("#admin-runtime-uptime");
const adminRuntimeSource = document.querySelector<HTMLElement>("#admin-runtime-source");
const deviceManagementRefreshButton = document.querySelector<HTMLButtonElement>("#device-management-refresh");
const deviceManagementStatus = document.querySelector<HTMLElement>("#device-management-status");
const deviceManagementList = document.querySelector<HTMLElement>("#device-management-list");
const profileAvatarPanel = document.querySelector<HTMLElement>("#profile-avatar-panel");
const profileAvatarPreview = document.querySelector<HTMLElement>("#profile-avatar-preview");
const profileAvatarFile = document.querySelector<HTMLInputElement>("#profile-avatar-file");
const profileAvatarChoose = document.querySelector<HTMLButtonElement>("#profile-avatar-choose");
const profileAvatarRemove = document.querySelector<HTMLButtonElement>("#profile-avatar-remove");
const profileAvatarStatus = document.querySelector<HTMLElement>("#profile-avatar-status");
const ownAccountAvatar = document.querySelector<HTMLElement>(".messenger-account-avatar");
const historyBackupSaveButton = document.querySelector<HTMLButtonElement>("#history-backup-save");
const historyBackupDownloadButton = document.querySelector<HTMLButtonElement>("#history-backup-download");
const historyBackupStatus = document.querySelector<HTMLElement>("#history-backup-status");
const historyBackupArchiveStore = createIndexedDbMlsHistoryArchiveStore();
const accountKeyStore = createIndexedDbAccountKeyStore();
let canLogin = false;
let canRegister = false;
let activeRecoveryDispose: (() => void) | null = null;
let accountMasterKey: CryptoKey | null = null;
let activeAccountPublicId: string | null = null;
let activeAccountRole: "owner" | "admin" | "moderator" | "support" | "user" = "user";
let adminRefreshBusy = false;
let adminConsoleBusy = false;
let activeAdminPanel = "overview";
// A just-verified recovery phrase may prepare a local draft beside archived history.
// This is memory-only and never authorizes MLS delivery before a fresh Welcome.
let recoveryProofAllowsLocalDrafts = false;
let activeDeviceSession: ActiveDeviceSession | null = null;
let mlsGroupManager: MlsGroupManager | null = null;
let activeMlsReceiptTransport: Pick<MlsTransportApi, "markConversationRead" | "getMessageReceiptSummaries" | "getUnreadConversationCounts" | "getAvailableKeyPackageCount"> | null = null;
let activeMlsReadReceiptFingerprint = "";
let disposePendingRegistration: (() => void) | null = null;
let busy = false;
let deviceManagementBusy = false;
let historyBackupBusy = false;
let restoredHistoryMessages = new Map<string, MlsConversationDisplayMessage[]>();

let liveSocket: WebSocket | null = null;
let liveReconnectTimer: number | null = null;
let liveConnectTimeout: number | null = null;
let liveHeartbeatTimer: number | null = null;
let livePongTimeout: number | null = null;
let liveRetryDelay = 1000;
let liveStopped = true;
let liveAccountPublicId: string | null = null;
let mlsKeyPackagePoolBusy = false;
let mlsKeyPackagePoolRefreshPending = false;
let mlsKeyPackagePoolRetryTimer: number | null = null;
let mlsKeyPackagePoolRetryDelay = 1_000;
const MLS_KEY_PACKAGE_POOL_TARGET = 8;

function clearMlsKeyPackagePoolRetry(): void {
  if (mlsKeyPackagePoolRetryTimer !== null) {
    window.clearTimeout(mlsKeyPackagePoolRetryTimer);
    mlsKeyPackagePoolRetryTimer = null;
  }
  mlsKeyPackagePoolRetryDelay = 1_000;
  mlsKeyPackagePoolRefreshPending = false;
}

function scheduleMlsKeyPackagePoolRetry(
  session: ActiveDeviceSession,
  manager: MlsGroupManager,
): void {
  if (CLOUD_MESSAGE_MODE) {
    clearMlsKeyPackagePoolRetry();
    return;
  }
  if (mlsKeyPackagePoolRetryTimer !== null) window.clearTimeout(mlsKeyPackagePoolRetryTimer);
  const delay = mlsKeyPackagePoolRetryDelay;
  mlsKeyPackagePoolRetryDelay = Math.min(mlsKeyPackagePoolRetryDelay * 2, 60_000);
  mlsKeyPackagePoolRetryTimer = window.setTimeout(() => {
    mlsKeyPackagePoolRetryTimer = null;
    if (session !== activeDeviceSession || manager !== mlsGroupManager) return;
    void replenishMlsKeyPackagePool();
  }, delay);
}

async function replenishMlsKeyPackagePool(): Promise<void> {
  if (CLOUD_MESSAGE_MODE) {
    clearMlsKeyPackagePoolRetry();
    return;
  }
  const session = activeDeviceSession;
  const manager = mlsGroupManager;
  const transport = activeMlsReceiptTransport;
  if (!session || !manager || !transport) return;
  if (mlsKeyPackagePoolBusy) {
    mlsKeyPackagePoolRefreshPending = true;
    return;
  }
  if (mlsKeyPackagePoolRetryTimer !== null) {
    window.clearTimeout(mlsKeyPackagePoolRetryTimer);
    mlsKeyPackagePoolRetryTimer = null;
  }

  mlsKeyPackagePoolBusy = true;
  try {
    let available = await transport.getAvailableKeyPackageCount(session);
    while (available < MLS_KEY_PACKAGE_POOL_TARGET) {
      if (session !== activeDeviceSession || manager !== mlsGroupManager) return;
      await manager.publishKeyPackage(crypto.randomUUID());
      available += 1;
    }
    mlsKeyPackagePoolRetryDelay = 1_000;
  } catch (error) {
    console.warn("[SKY] Background MLS KeyPackage pool replenishment failed:", publicError(error));
    if (session === activeDeviceSession && manager === mlsGroupManager &&
        isRetryableMlsOutboxError(error)) {
      scheduleMlsKeyPackagePoolRetry(session, manager);
    }
  } finally {
    mlsKeyPackagePoolBusy = false;
    if (mlsKeyPackagePoolRefreshPending) {
      mlsKeyPackagePoolRefreshPending = false;
      if (!CLOUD_MESSAGE_MODE) void replenishMlsKeyPackagePool();
    }
  }
}

function clearLiveSocketTimers(): void {
  if (liveReconnectTimer !== null) window.clearTimeout(liveReconnectTimer);
  if (liveConnectTimeout !== null) window.clearTimeout(liveConnectTimeout);
  if (liveHeartbeatTimer !== null) window.clearInterval(liveHeartbeatTimer);
  if (livePongTimeout !== null) window.clearTimeout(livePongTimeout);
  liveReconnectTimer = null;
  liveConnectTimeout = null;
  liveHeartbeatTimer = null;
  livePongTimeout = null;
}

function openLiveEventsSocket(): void {
  if (liveStopped || !liveAccountPublicId) return;
  if (liveSocket && (liveSocket.readyState === WebSocket.OPEN ||
      liveSocket.readyState === WebSocket.CONNECTING)) return;

  const endpoint = new URL("/api/v1/live", window.location.href);
  endpoint.protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(endpoint);
  liveSocket = socket;
  // A stalled handshake must not leave the messenger permanently disconnected.
  liveConnectTimeout = window.setTimeout(() => {
    liveConnectTimeout = null;
    if (liveSocket === socket && socket.readyState === WebSocket.CONNECTING) {
      socket.close(4000, "Live connection timed out");
    }
  }, 15_000);

  socket.addEventListener("open", () => {
    if (liveConnectTimeout !== null) window.clearTimeout(liveConnectTimeout);
    liveConnectTimeout = null;
    if (liveSocket !== socket || liveStopped) {
      socket.close(1000, "Session changed");
      return;
    }
    liveRetryDelay = 1000;
    liveHeartbeatTimer = window.setInterval(() => {
      if (socket.readyState !== WebSocket.OPEN) return;
      try {
        socket.send("ping");
        if (livePongTimeout !== null) window.clearTimeout(livePongTimeout);
        livePongTimeout = window.setTimeout(() => {
          if (liveSocket === socket) socket.close(4000, "Live heartbeat timed out");
        }, 10_000);
      } catch {
        socket.close();
      }
    }, 25_000);

    // Reconcile the chat list and refresh an open cloud conversation after reconnect.
    void refreshMessenger().then(() => {
      if (activeConversationId) void refreshCloudMessages(activeConversationId);
    });
  });

  socket.addEventListener("message", (message) => {
    if (liveSocket !== socket) return;
    if (message.data === "pong") {
      if (livePongTimeout !== null) window.clearTimeout(livePongTimeout);
      livePongTimeout = null;
      return;
    }

    let event: unknown;
    try { event = JSON.parse(String(message.data)); } catch { return; }
    if (!event || typeof event !== "object" || Array.isArray(event)) return;
    const value = event as Record<string, unknown>;
    if (typeof value.type === "string" && value.type.startsWith("call.")) {
      void callController.handleSignal(value).catch((error) => {
        console.warn("[SKY] Call signalling failed:", publicError(error));
      });
      return;
    }

    if ((value.type !== "message.created" && value.type !== "conversation.changed" &&
         value.type !== "receipt.updated" && value.type !== "stories.changed") ||
        !(value.conversationId === null || typeof value.conversationId === "string")) return;

    if (value.type === "stories.changed") {
      void storiesUI.refresh();
      return;
    }

    if (value.type === "receipt.updated") {
      if (typeof value.conversationId === "string" &&
          activeConversationId === value.conversationId &&
          activeConversation && isActiveConversationViewVisible()) {
        void refreshCloudMessages(value.conversationId);
      }
      return;
    }

    // The event already carries the conversation and timestamp. Update ordering
    // locally rather than re-reading the whole conversation list from D1.
    if (value.type === "message.created" &&
        typeof value.conversationId === "string" &&
        typeof value.createdAt === "number" && Number.isSafeInteger(value.createdAt)) {
      const updatedConversation = loadedConversations.find(
        (conversation) => conversation.conversation_uuid === value.conversationId,
      );
      void refreshUnreadConversationBadges();
      void notifyIncomingMessage(value.conversationId);
      if (updatedConversation) {
        updatedConversation.latest_message_at = Math.max(
          updatedConversation.latest_message_at ?? updatedConversation.created_at,
          value.createdAt,
        );
        loadedConversations.sort((left, right) =>
          (right.latest_message_at ?? right.created_at) -
          (left.latest_message_at ?? left.created_at),
        );
        renderConversations(loadedConversations);
      }
    }

    // Group membership changes must refresh the roster before MLS sync. For a
    // same-device re-invite, pendingInvite must be known before an old local
    // ClientState can make the composer look joined. Ordinary message events
    // keep the fast path and do not wait for the full conversation-list refresh.
    if (value.type === "conversation.changed" && typeof value.conversationId === "string") {
      pendingGroupInviteCheckedAt.delete(value.conversationId);
    }
    // Message delivery already identifies the conversation. Do not reload the
    // contacts and conversation lists for every new message; only structural
    // changes need the full list refresh.
    const messengerRefresh = value.type === "conversation.changed"
      ? refreshMessenger()
      : Promise.resolve();
    if (typeof value.conversationId === "string") {
      if (activeConversationId === value.conversationId && activeConversation &&
          isActiveConversationViewVisible()) {
        void (async () => {
          if (activeConversation?.kind === "group") {
            if (value.type === "conversation.changed") await messengerRefresh;
            const rosterNeedsReconciliation = value.type === "conversation.changed" ||
              activeGroupMembersResult?.pendingInvite !== null ||
              Boolean(activeGroupMembersResult?.isJoinedAccount && !activeGroupMembersResult.isJoinedDevice);
            if (rosterNeedsReconciliation) {
              await refreshGroupMembers(value.conversationId as string);
            }
          } else if (activeConversation?.kind === "direct" &&
              value.type === "conversation.changed" && activeMlsJoined) {
            await messengerRefresh;
            await refreshAvailableMlsKeyPackages();
          }
          await refreshCloudMessages(value.conversationId as string);
        })();
      } else {
        void messengerRefresh.then(() => refreshUnreadConversationBadges());
      }
    }
  });

  socket.addEventListener("error", () => {
    if (liveSocket === socket) socket.close();
  });

  socket.addEventListener("close", () => {
    if (liveSocket !== socket) return;
    liveSocket = null;
    clearLiveSocketTimers();
    if (liveStopped || !liveAccountPublicId) return;
    const delay = liveRetryDelay;
    liveRetryDelay = Math.min(liveRetryDelay * 2, 30_000);
    liveReconnectTimer = window.setTimeout(() => {
      liveReconnectTimer = null;
      openLiveEventsSocket();
    }, delay);
  });
}

function startLiveEvents(accountPublicId: string): void {
  stopLiveEvents();
  liveStopped = false;
  liveAccountPublicId = accountPublicId;
  liveRetryDelay = 1000;
  openLiveEventsSocket();
  void refreshUnreadConversationBadges();
}

function pauseLiveEvents(): void {
  if (liveReconnectTimer !== null) window.clearTimeout(liveReconnectTimer);
  liveReconnectTimer = null;
  clearLiveSocketTimers();
  const socket = liveSocket;
  liveSocket = null;
  if (socket && socket.readyState < WebSocket.CLOSING) socket.close(1000, "Page suspended");
}

function stopLiveEvents(): void {
  callController.stop();
  liveStopped = true;
  liveAccountPublicId = null;
  pauseLiveEvents();
}

let nativePushSyncInFlight = false;
let nativePushSyncPendingToken: string | null = null;
let nativePushTokenSyncedDeviceId: string | null = null;

async function syncAndroidPushToken(token?: string): Promise<void> {
  if (!androidNativePushPlugin || !activeAccountPublicId || !activeDeviceSession) return;
  if (token) nativePushSyncPendingToken = token;
  if (nativePushSyncInFlight) return;
  nativePushSyncInFlight = true;
  try {
    const session = activeDeviceSession;
    const accountId = activeAccountPublicId;
    const registrationToken = nativePushSyncPendingToken ??
      (await androidNativePushPlugin.getToken()).token;
    nativePushSyncPendingToken = null;
    if (!/^[A-Za-z0-9:_-]{20,4096}$/u.test(registrationToken)) {
      throw new Error("Firebase вернул некорректный токен устройства.");
    }
    if (activeDeviceSession !== session || activeAccountPublicId !== accountId) return;
    const response = await fetch("/api/v1/devices/push-token", {
      method: "POST",
      cache: "no-store",
      credentials: "same-origin",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      },
      body: JSON.stringify({ token: registrationToken }),
    });
    const body = await response.json().catch(() => null) as { registered?: unknown; error?: unknown } | null;
    if (!response.ok || body?.registered !== true) {
      const code = typeof body?.error === "string" ? body.error : "push_token_registration_failed";
      throw new Error("Сервер не зарегистрировал Firebase-токен: " + code);
    }
    nativePushTokenSyncedDeviceId = session.deviceId;
  } finally {
    nativePushSyncInFlight = false;
    if (nativePushSyncPendingToken) {
      void syncAndroidPushToken().catch((error) => {
        console.warn("[SKY] FCM token refresh sync failed:", publicError(error));
      });
    }
  }
}

async function ensureActiveDevice(accountPublicId: string, masterKey: CryptoKey): Promise<void> {
  clearRestoredHistoryMessages();
  activeMlsReceiptTransport = null;
  activeMlsReadReceiptFingerprint = "";
  activeMlsRenderedFingerprint = "";
  activeMlsOutboundMessageIds = [];
  activeMlsReceiptSummaryCache.clear();
  backgroundMlsInboxCursors.clear();
  backgroundMlsSyncInFlight.clear();
  pendingBackgroundMlsSync.clear();

  mlsOutboxRetrySchedules.clear();
  clearAllMlsOutboxRetryTimers();
  clearAllMlsConversationSyncRetries();
  clearMlsKeyPackagePoolRetry();

  mlsOutboxRetryInFlight.clear();
  activeDeviceSession?.dispose();
  activeDeviceSession = null;
  mlsGroupManager = null;
  stopLiveEvents();
  activeDeviceSession = await deviceRegistration.ensureRegistered(accountPublicId, masterKey);
  void syncAndroidPushToken().catch((error) => {
    console.warn("[SKY] FCM token registration failed:", publicError(error));
  });
  activeMlsReceiptTransport = createMlsTransportApi(fetch, activeDeviceSession);
  startLiveEvents(accountPublicId);
  mlsGroupManager = createMlsGroupManager({ session: activeDeviceSession, masterKey });
  // Device registration remains available for device inventory and calls.
  // Cloud chat messaging does not wait for MLS KeyPackages or device Welcome.
  await refreshDeviceManagement();

  let localRestoredCount: number | null = null;
  try {
    const cachedRecords = await restoreMlsHistoryBackupFromStore(
      historyBackupArchiveStore,
      masterKey,
      accountPublicId,
    );
    if (cachedRecords) {
      localRestoredCount = replaceRestoredHistoryMessages(cachedRecords);
    }
  } catch (error) {
    if (historyBackupStatus) {
      historyBackupStatus.textContent =
        "Локальный архив не удалось проверить: " + publicError(error);
    }
  }

  // Always check the server's active revision, even when a local cache exists.
  // This updates a second device after another device has uploaded newer history.
  try {
    const remote = await mlsHistoryBackupApi.download({
      accountPublicId,
      masterKey,
      archiveStore: historyBackupArchiveStore,
    });
    if (remote) {
      const restoredCount = replaceRestoredHistoryMessages(remote.records);
      if (historyBackupStatus) {
        historyBackupStatus.textContent = restoredCount > 0
          ? `Зашифрованная история синхронизирована. Сообщений в переписках: ${restoredCount}.`
          : "Резервная копия проверена, но отображаемых сообщений в ней нет.";
      }
    } else if (historyBackupStatus) {
      historyBackupStatus.textContent = localRestoredCount !== null
        ? `Локальная резервная копия открыта. Сообщений в переписках: ${localRestoredCount}; новой серверной копии пока нет.`
        : "Резервной копии истории этого аккаунта пока нет.";
    }
  } catch (error) {
    if (historyBackupStatus) {
      historyBackupStatus.textContent = localRestoredCount !== null
        ? `Открыта локальная резервная копия (${localRestoredCount} сообщений); серверную версию проверить не удалось: ${publicError(error)}`
        : "Не удалось восстановить зашифрованную историю: " + publicError(error);
    }
  }
  updateHistoryBackupControls();
}

function showTab(name: "login" | "register" | "recoveryInfo"): void {
  if (adminPortalMode === "setup" || adminPortalMode === "register") return;
  if (adminPortalMode === "login") {
    if (name !== "login") return;
    if (tabList) tabList.hidden = true;
    if (recoveryRoot) recoveryRoot.hidden = true;
    if (accountPanel) accountPanel.hidden = true;
    for (const [panelName, panel] of Object.entries(panels)) {
      if (panel) panel.hidden = panelName !== "login";
    }
    return;
  }

  if (recoveryRoot) recoveryRoot.hidden = true;
  if (accountPanel) accountPanel.hidden = true;

  for (const [panelName, panel] of Object.entries(panels)) {
    if (panel) panel.hidden = panelName !== name;
  }

  if (tabList) {
    const hideAuthTabs = mobileAuthLayout.matches;
    tabList.hidden = hideAuthTabs;
    if (hideAuthTabs) tabList.style.setProperty("display", "none", "important");
    else tabList.style.removeProperty("display");
  }

  for (const button of tabButtons) {
    const active = button.dataset.tab === name;
    if (button.classList.contains("tab-button")) {
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-selected", String(active));
    }
  }
}

type MainViewName = "chats" | "contacts" | "calls" | "profile" | "admin";

function showSettingsSection(section: "account" | "chats" | "privacy" | "notifications" | "storage" | "devices" | "language"): void {
  for (const panel of settingsSectionPanels) panel.hidden = panel.dataset.settingsSection !== section;
  for (const button of settingsSectionButtons) {
    const active = button.dataset.settingsTarget === section;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-selected", String(active));
  }
  if (section === "notifications") syncSettingsNotificationStatus();
}
function syncSettingsNotificationStatus(): void {
  if (!settingsNotificationButton || !settingsNotificationStatus) return;
  if (androidNativePushPlugin) {
    settingsNotificationButton.disabled = true;
    settingsNotificationButton.textContent = "Проверяем";
    settingsNotificationStatus.textContent = "Проверяем Firebase и разрешение Android…";
    void androidNativePushPlugin.getNotificationPermission().then(({ granted, configured }) => {
      if (!settingsNotificationButton || !settingsNotificationStatus) return;
      if (!configured) {
        settingsNotificationButton.disabled = true;
        settingsNotificationButton.textContent = "Firebase не подключён";
        settingsNotificationStatus.textContent = "В эту сборку APK не добавлена конфигурация Firebase.";
        return;
      }
      settingsNotificationButton.disabled = granted;
      settingsNotificationButton.textContent = granted ? "Разрешено" : "Разрешить";
      settingsNotificationStatus.textContent = granted
        ? (nativePushTokenSyncedDeviceId === activeDeviceSession?.deviceId
          ? "Системные уведомления Firebase включены для этого устройства."
          : "Разрешение есть. Регистрируем устройство для получения push…")
        : "Разреши SKY показывать системные уведомления Android.";
    }).catch((error) => {
      if (!settingsNotificationButton || !settingsNotificationStatus) return;
      settingsNotificationButton.disabled = true;
      settingsNotificationButton.textContent = "Недоступно";
      settingsNotificationStatus.textContent = "Не удалось проверить Firebase: " + publicError(error);
    });
    return;
  }
  if (!("Notification" in window)) {
    settingsNotificationButton.disabled = true;
    settingsNotificationStatus.textContent = "Этот браузер не поддерживает системные уведомления.";
    settingsNotificationButton.textContent = "Недоступно";
    return;
  }
  const permission = Notification.permission;
  settingsNotificationButton.disabled = permission === "granted" || permission === "denied";
  settingsNotificationButton.textContent = permission === "granted" ? "Разрешено" : permission === "denied" ? "Запрещено в браузере" : "Разрешить";
  settingsNotificationStatus.textContent = permission === "granted" ? "Браузер разрешил SKY показывать уведомления." : permission === "denied" ? "Уведомления запрещены в настройках браузера." : "Разрешение ещё не запрошено.";
}
function showMainView(name: MainViewName): void {
  if (name === "profile") showSettingsSection("account");
  if (name !== "chats") setMainSearchOpen(false);
  const activePanel = mainViewPanels.find((panel) => panel.dataset.mainView === name) ?? null;
  for (const panel of mainViewPanels) {
    panel.hidden = panel !== activePanel;
  }

  // Keep the account header attached to the active section. The search control
  // itself is exposed only from the Chats list; the header is moved, not cloned.
  if (messengerTopbar) {
    if (name === "chats" && chatSidebarRoot) {
      chatSidebarRoot.prepend(messengerTopbar);
    } else if (activePanel) {
      activePanel.prepend(messengerTopbar);
    }
  }

  for (const button of mainNavButtons) {
    const active = button.dataset.mainNav === name;
    button.classList.toggle("is-active", active);
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  const botsActive = name === "chats" && activeChatCategory === "bots";
  botRailButton?.classList.toggle("is-active", botsActive);
  if (botsActive) botRailButton?.setAttribute("aria-current", "page");
  else botRailButton?.removeAttribute("aria-current");
  if (storiesPanel) storiesPanel.hidden = name !== "chats";
  if (chatCategoryTabs) chatCategoryTabs.hidden = name !== "chats";
  if (name === "calls") renderCallHistory();
}

function notifyIncomingMessage(conversationId: string): void {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  if (document.visibilityState === "visible" && document.hasFocus() &&
      activeConversationId === conversationId && isActiveConversationViewVisible()) return;
  const conversation = loadedConversations.find((item) =>
    item.conversation_uuid === conversationId,
  );
  const title = conversation?.kind === "group"
    ? (conversation.group_name || "Групповой чат")
    : (conversation?.other_display_name || "Новое сообщение");
  const options: NotificationOptions = {
    body: "Новое сообщение",
    icon: "/icon-192.svg",
    badge: "/favicon.svg",
    tag: "sky-message-" + conversationId,
    data: { conversationId },
  };
  void (async () => {
    try {
      const registration = await navigator.serviceWorker?.getRegistration();
      if (registration) await registration.showNotification(title, options);
      else new Notification(title, options);
    } catch {
      try { new Notification(title, options); } catch { /* browser notification surface unavailable */ }
    }
  })();
}

function updateUnreadChatBadge(count: number): void {
  if (!unreadChatBadge) return;
  const safeCount = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  unreadChatBadge.hidden = safeCount === 0;
  unreadChatBadge.textContent = safeCount > 0 ? String(safeCount) : "";
  unreadChatBadge.setAttribute("aria-label", safeCount + " непрочитанных чатов");
  chatsNavButton?.setAttribute(
    "aria-label",
    safeCount > 0 ? "Чаты, непрочитанных переписок: " + safeCount : "Чаты",
  );
}

function setStatus(message: string, state: "online" | "offline" | "locked"): void {
  if (!statusElement) return;
  statusElement.dataset.state = state;
  statusElement.textContent = message;
}

function setAvailability(registration: boolean, authentication: boolean): void {
  canRegister = registration;
  canLogin = authentication;

  if (loginButton) {
    loginButton.disabled = !canLogin || busy;
    loginButton.textContent = canLogin ? "Войти" : "Вход временно отключён";
  }
  if (registerButton) {
    registerButton.disabled = !canRegister || busy;
    registerButton.textContent = canRegister ? "Создать аккаунт" : "Регистрация временно отключена";
  }
  if (recoveryButton) {
    recoveryButton.disabled = !canLogin || busy;
    recoveryButton.textContent = canLogin ? "Восстановить доступ" : "Восстановление временно отключено";
  }
}

function showAdminAccount(name: string, role: "owner" | "admin" | "moderator" | "support"): void {
  if (tabList) tabList.hidden = true;
  for (const panel of Object.values(panels)) if (panel) panel.hidden = true;
  if (adminSetupPanel) adminSetupPanel.hidden = true;
  if (recoveryRoot) recoveryRoot.hidden = true;
  if (accountPanel) accountPanel.hidden = false;
  if (accountHeading) accountHeading.textContent = "Отдельная административная система";
  if (accountCopy) accountCopy.textContent = name + " · Администратор";
  if (topAccountName) topAccountName.textContent = name;
  if (profileAvatarPanel) profileAvatarPanel.hidden = true;
  if (topAccountId) {
    topAccountId.textContent = "Административная сессия";
    topAccountId.hidden = true;
  }
  if (mainSearchInput) mainSearchInput.value = "";
  if (logoutButton) logoutButton.hidden = true;
  if (adminLogoutButton) {
    adminLogoutButton.hidden = false;
    adminLogoutButton.disabled = false;
  }
  activeAccountRole = role;
  refreshAdminPanelAccess();
  if (adminNavButton) adminNavButton.hidden = true;
  showMainView("admin");
  setAdminPanel("overview");
  void refreshAdminPanel();
}

function showAccount(name: string, id: string, message: string, role: "owner" | "admin" | "moderator" | "support" | "user" = "user", verified = false): void {
  storiesUI.setAccount(role === "user" ? id : null);
  if (tabList) tabList.hidden = true;
  for (const panel of Object.values(panels)) if (panel) panel.hidden = true;
  if (adminSetupPanel) adminSetupPanel.hidden = true;
  if (recoveryRoot) recoveryRoot.hidden = true;

  if (accountPanel) accountPanel.hidden = false;
  if (accountHeading) accountHeading.textContent = translateSkyText("settings.title", activeSkyLanguage);
  if (accountCopy) {
    accountCopy.replaceChildren(document.createTextNode(`${name} · SKY ID ${id} · Управляй данными аккаунта и его защитой.`));
    if (verified) accountCopy.append(createVerifiedBadge());
  }
  if (settingsAccountName) {
    settingsAccountName.replaceChildren(document.createTextNode(name));
    if (verified) settingsAccountName.append(createVerifiedBadge());
  }
  if (settingsAccountId) settingsAccountId.textContent = id;
  if (settingsCopySkyIdButton) settingsCopySkyIdButton.disabled = !id;
  if (settingsCopyStatus) settingsCopyStatus.textContent = "";
  if (topAccountName) {
    topAccountName.replaceChildren(document.createTextNode(name));
    if (verified) topAccountName.append(createVerifiedBadge());
  }
  if (topAccountId) {
    topAccountId.textContent = "SKY ID " + id;
    topAccountId.hidden = false;
  }
  if (logoutButton) logoutButton.hidden = false;
  if (mainSearchInput) mainSearchInput.value = "";
  if (logoutButton) logoutButton.disabled = false;
  if (adminLogoutButton) adminLogoutButton.disabled = false;
  activeAccountRole = role;
  refreshAdminPanelAccess();
  if (profileAvatarPanel) profileAvatarPanel.hidden = role !== "user";
  if (adminNavButton) adminNavButton.hidden = role === "user";
  if (role === "user") void refreshOwnAvatarDisplay();

  if (adminPortalMode === "login") {
    showMainView("admin");
    setAdminPanel("overview");
    void refreshAdminPanel();
  } else {
    showMainView("chats");
    void openSharedProfileLink();
  }
}


function formatRuntimeBytes(value: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let amount = Math.max(0, value);
  let unitIndex = 0;
  while (amount >= 1024 && unitIndex < units.length - 1) {
    amount /= 1024;
    unitIndex += 1;
  }
  return new Intl.NumberFormat("ru-RU", {
    maximumFractionDigits: unitIndex === 0 ? 0 : 2,
  }).format(amount) + " " + units[unitIndex];
}

function formatRuntimeDuration(seconds: number): string {
  const value = Math.max(0, Math.floor(seconds));
  const days = Math.floor(value / 86_400);
  const hours = Math.floor((value % 86_400) / 3_600);
  const minutes = Math.floor((value % 3_600) / 60);
  if (days) return days + " дн. " + hours + " ч.";
  if (hours) return hours + " ч. " + minutes + " мин.";
  return minutes + " мин. " + (value % 60) + " сек.";
}

function createRuntimeMetric(label: string, value: string, note: string): HTMLElement {
  const card = document.createElement("article");
  card.className = "admin-metric-card";
  const heading = document.createElement("div");
  heading.className = "admin-metric-heading";
  const title = document.createElement("strong");
  title.textContent = label;
  heading.append(title);
  const used = document.createElement("div");
  used.className = "admin-metric-used";
  const amount = document.createElement("strong");
  amount.textContent = value;
  used.append(amount);
  const detail = document.createElement("p");
  detail.className = "admin-metric-note";
  detail.textContent = note;
  card.append(heading, used, detail);
  return card;
}

function renderAdminRuntimeMetrics(result: AdminRuntimeMetrics): void {
  if (!adminRuntimeGrid) return;
  const number = (value: number) => new Intl.NumberFormat("ru-RU").format(Math.max(0, value));
  const incomingToday = result.today.httpRequestBytes + result.today.websocketInBytes;
  const outgoingToday = result.today.httpResponseBytes + result.today.websocketOutBytes;
  const incomingAll = result.lifetime.httpRequestBytes + result.lifetime.websocketInBytes;
  const outgoingAll = result.lifetime.httpResponseBytes + result.lifetime.websocketOutBytes;
  const averageToday = result.today.requests > 0
    ? Math.round(result.today.durationMsTotal / result.today.requests) : 0;
  const averageAll = result.lifetime.requests > 0
    ? Math.round(result.lifetime.durationMsTotal / result.lifetime.requests) : 0;
  const metrics: Array<[string, string, string]> = [
    ["Запросы сегодня", number(result.today.requests), "Обработано приложением"],
    ["Запросы за всё время", number(result.lifetime.requests), "С начала постоянного сбора статистики"],
    ["Входящий трафик сегодня", formatRuntimeBytes(incomingToday), "HTTP + WebSocket"],
    ["Исходящий трафик сегодня", formatRuntimeBytes(outgoingToday), "HTTP + WebSocket"],
    ["Трафик за всё время", formatRuntimeBytes(incomingAll + outgoingAll), "Входящий и исходящий вместе"],
    ["Ошибки сегодня", number(result.today.clientErrors) + " / " + number(result.today.serverErrors), "Коды 4xx / 5xx"],
    ["Среднее время ответа", averageToday + " мс", "Сегодня · максимум " + number(result.today.durationMsMax) + " мс"],
    ["Среднее время за всё время", averageAll + " мс", "За весь период"],
    ["PostgreSQL", number(result.database.activeConnections) + " активных", number(result.database.idleConnections) + " свободных · " + number(result.database.waitingConnections) + " ожидают · максимум " + number(result.database.maxConnections)],
    ["Память Node.js", formatRuntimeBytes(result.process.memoryRssBytes), "Текущий RSS процесса"],
    ["CPU процесса", formatRuntimeDuration((result.process.cpuUserMs + result.process.cpuSystemMs) / 1000), "Суммарное CPU-время с запуска"],
    ["Время работы", formatRuntimeDuration(result.process.uptimeSeconds), "Старт: " + adminDate(result.process.startedAt)],
  ];
  adminRuntimeGrid.replaceChildren(...metrics.map(([label, value, note]) =>
    createRuntimeMetric(label, value, note),
  ));
  if (adminRuntimeTodayRequests) adminRuntimeTodayRequests.textContent = number(result.today.requests);
  if (adminRuntimeTodayTraffic) {
    adminRuntimeTodayTraffic.textContent = formatRuntimeBytes(incomingToday + outgoingToday);
  }
  if (adminRuntimeUptime) adminRuntimeUptime.textContent = formatRuntimeDuration(result.process.uptimeSeconds);
  if (adminRuntimeSource) {
    adminRuntimeSource.textContent = "Обновлено " + new Date(result.asOf).toLocaleTimeString("ru-RU");
  }
}

async function refreshAdminRuntimeMetrics(): Promise<void> {
  if (!adminRuntimeGrid) return;
  adminRuntimeGrid.textContent = "Загружаем статистику VDS…";
  const result = await adminConsoleApi.runtime();
  renderAdminRuntimeMetrics(result);
  adminSetStatus("Статистика VDS обновлена · " + adminDate(Date.parse(result.asOf)));
}

function adminSetStatus(message: string, isError = false): void {
  if (!adminStatus) return;
  adminStatus.textContent = message;
  adminStatus.dataset.state = isError ? "error" : "ready";
}

function adminDate(value: number | null): string {
  return value === null ? "—" : new Date(value).toLocaleString("ru-RU", {
    dateStyle: "short", timeStyle: "short",
  });
}

function adminActionButton(label: string, action: () => void | Promise<void>, kind = "small-action"): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = kind;
  button.textContent = label;
  button.addEventListener("click", () => { void action(); });
  return button;
}

function renderAdminOverview(stats: {
  accounts: number; verified: number; unverified: number; signupsToday: number;
  signups7d: number; activeDevices: number; groups: number; reports: number;
  openReports: number; administrators: number; bots: number; activeBots: number;
  restrictedAccounts: number;
}): void {
  const values: Array<[string, number]> = [
    ["admin-stat-accounts", stats.accounts],
    ["admin-stat-verified", stats.verified],
    ["admin-stat-unverified", stats.unverified],
    ["admin-stat-devices", stats.activeDevices],
    ["admin-stat-groups", stats.groups],
    ["admin-stat-reports", stats.reports],
    ["admin-stat-open-reports", stats.openReports],
    ["admin-stat-restricted", stats.restrictedAccounts],
    ["admin-stat-bots", stats.bots],
    ["admin-stat-active-bots", stats.activeBots],
    ["admin-stat-admins", stats.administrators],
  ];
  for (const [id, value] of values) {
    const element = document.querySelector<HTMLElement>("#" + id);
    if (element) {
      const prefix = id.includes("open-reports") ? "Открытые: " :
        id.includes("unverified") ? "Ожидают: " :
        id.includes("signups") ? "Регистрации: " : "";
      element.textContent = prefix + new Intl.NumberFormat("ru-RU").format(value);
    }
  }
  const signups = document.querySelector<HTMLElement>("#admin-stat-signups");
  if (signups) signups.textContent =
    "Сегодня: " + stats.signupsToday + " · за 7 дней: " + stats.signups7d;
}

async function refreshAdminOverview(): Promise<void> {
  const result = await adminConsoleApi.overview();
  renderAdminOverview(result.stats);
  adminSetStatus("Обзор обновлён · " + adminDate(Date.parse(result.asOf)));
}

async function updateAdminUser(accountId: string, changes: Record<string, unknown>): Promise<void> {
  try {
    await adminConsoleApi.updateUser(accountId, changes);
    adminSetStatus("Изменения пользователя сохранены.");
    await refreshAdminUsers(adminUserSearch?.value ?? "");
    await refreshAdminOverview();
  } catch (error) {
    adminSetStatus(error instanceof Error ? error.message : "Не удалось изменить пользователя.", true);
  }
}

function renderAdminDeviceList(container: HTMLElement, devices: AdminDevice[], accountId: string): void {
  const list = document.createElement("div");
  list.className = "admin-device-list";
  if (!devices.length) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = "У устройств пока нет записей.";
    list.append(empty);
  }
  for (const device of devices) {
    const row = document.createElement("article");
    row.className = "admin-device-row";
    const identity = document.createElement("div");
    const id = document.createElement("strong");
    id.textContent = device.id;
    const meta = document.createElement("small");
    meta.textContent = "Создано: " + adminDate(device.createdAt) +
      " · Последняя активность: " + adminDate(device.lastSeenAt);
    const fingerprint = document.createElement("small");
    fingerprint.textContent = "Ключ: " + device.fingerprint.slice(0, 12) + "…";
    identity.append(id, meta, fingerprint);
    row.append(identity);
    const status = document.createElement("span");
    status.className = "admin-status-chip";
    status.textContent = device.active ? "Активно" : "Отозвано";
    row.append(status);
    if (device.active && (activeAccountRole === "owner" || activeAccountRole === "admin")) {
      row.append(adminActionButton("Отозвать устройство", async () => {
        if (!window.confirm("Завершить сессии этого устройства?")) return;
        try {
          await adminConsoleApi.revokeDevice(accountId, device.id);
          adminSetStatus("Устройство отозвано, его серверные сессии завершены.");
          const fresh = await adminConsoleApi.devices(accountId);
          renderAdminDeviceList(container, fresh.devices, accountId);
        } catch (error) {
          adminSetStatus(error instanceof Error ? error.message : "Не удалось отозвать устройство.", true);
        }
      }, "small-action danger-action"));
    }
    list.append(row);
  }
  container.replaceChildren(list);
}

function renderAdminUsers(users: AdminUser[]): void {
  if (!adminUsersList) return;
  adminUsersList.replaceChildren();
  if (!users.length) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = "Пользователи по этому запросу не найдены.";
    adminUsersList.append(empty);
    return;
  }

  for (const user of users) {
    const card = document.createElement("article");
    card.className = "admin-user-card";
    const heading = document.createElement("div");
    heading.className = "admin-user-heading";
    const identity = document.createElement("div");
    const name = document.createElement("strong");
    name.textContent = user.displayName;
    const skyId = document.createElement("span");
    skyId.textContent = user.role === "user" ? "SKY ID " + user.skyId : "Отдельная административная учётная запись";
    identity.append(name, skyId);
    const state = document.createElement("span");
    state.className = "admin-status-chip";
    state.textContent = user.status === "active" ? "Активен" :
      user.status === "suspended" ? "Приостановлен" : "Заблокирован";
    heading.append(identity, state);
    card.append(heading);

    const facts = document.createElement("p");
    facts.className = "admin-user-facts";
    facts.textContent = user.role === "user"
      ? (user.verified ? "Верифицирован" : "Не верифицирован") +
        " · Роль: пользователь · Устройств: " + user.activeDevices +
        " · Создан: " + adminDate(user.createdAt) +
        " · Активность: " + adminDate(user.lastSeenAt)
      : "Роль: " + user.role + " · Создана: " + adminDate(user.createdAt) +
        " · Вход и полномочия хранятся отдельно от мессенджера";
    card.append(facts);
    if (user.statusReason) {
      const reason = document.createElement("p");
      reason.className = "admin-user-reason";
      reason.textContent = "Причина ограничения: " + user.statusReason;
      card.append(reason);
    }

    const actions = document.createElement("div");
    actions.className = "admin-user-actions";

    if (user.role === "user" && (activeAccountRole === "owner" || activeAccountRole === "admin" || activeAccountRole === "moderator")) {
      actions.append(adminActionButton(
        user.verified ? "Снять верификацию" : "Верифицировать",
        () => updateAdminUser(user.id, { verified: !user.verified }),
      ));
    }

    if (user.role === "user" && (activeAccountRole === "owner" || activeAccountRole === "admin")) {
      const idInput = document.createElement("input");
      idInput.className = "admin-inline-input";
      idInput.inputMode = "numeric";
      idInput.maxLength = 9;
      idInput.value = user.skyId;
      idInput.setAttribute("aria-label", "Новый SKY ID для " + user.displayName);
      actions.append(idInput, adminActionButton("Сменить SKY ID", async () => {
        await updateAdminUser(user.id, { skyId: idInput.value.trim() });
      }));
      const reasonInput = document.createElement("input");
      reasonInput.className = "admin-inline-input";
      reasonInput.maxLength = 500;
      reasonInput.placeholder = "Причина ограничения";
      reasonInput.setAttribute("aria-label", "Причина ограничения " + user.displayName);
      actions.append(reasonInput, adminActionButton(
        user.status === "active" ? "Заблокировать" : "Снять блокировку",
        async () => {
          if (user.status === "active" && reasonInput.value.trim().length < 3) {
            adminSetStatus("Перед блокировкой укажи причину (минимум 3 символа).", true);
            reasonInput.focus();
            return;
          }
          await updateAdminUser(user.id, user.status === "active"
            ? { status: "banned", reason: reasonInput.value.trim() }
            : { status: "active" });
        },
        user.status === "active" ? "small-action danger-action" : "small-action",
      ));

    }

    if (user.role === "user" && (activeAccountRole === "owner" || activeAccountRole === "admin" || activeAccountRole === "support")) {
      actions.append(adminActionButton("Устройства", async () => {
        const existing = card.querySelector<HTMLElement>(".admin-device-detail");
        if (existing) { existing.remove(); return; }
        const detail = document.createElement("div");
        detail.className = "admin-device-detail";
        detail.textContent = "Загружаем устройства…";
        card.append(detail);
        try {
          const result = await adminConsoleApi.devices(user.id);
          renderAdminDeviceList(detail, result.devices, user.id);
        } catch (error) {
          detail.textContent = error instanceof Error ? error.message : "Не удалось загрузить устройства.";
        }
      }));
    }
    card.append(actions);
    adminUsersList.append(card);
  }
}

async function refreshAdminUsers(query = ""): Promise<void> {
  if (!adminUsersList) return;
  adminUsersList.textContent = "Загружаем список пользователей…";
  const result = await adminConsoleApi.users(query);
  renderAdminUsers(result.users);
  adminSetStatus("Найдено пользователей: " + result.users.length);
}

function renderAdminReports(reports: AdminReport[]): void {
  if (!adminReportsList) return;
  adminReportsList.replaceChildren();
  if (!reports.length) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = "Жалоб с таким статусом нет.";
    adminReportsList.append(empty);
    return;
  }
  for (const report of reports) {
    const card = document.createElement("article");
    card.className = "admin-report-card";
    const heading = document.createElement("div");
    heading.className = "admin-user-heading";
    const title = document.createElement("strong");
    title.textContent = report.category + " · " + report.target.displayName + " (SKY ID " + report.target.skyId + ")";
    const status = document.createElement("span");
    status.className = "admin-status-chip";
    status.textContent = report.status;
    heading.append(title, status);
    const details = document.createElement("p");
    details.textContent = report.details;
    const meta = document.createElement("small");
    meta.textContent = "Отправитель: " + report.reporter.displayName + " · " +
      adminDate(report.createdAt) + (report.assignedAdminName ? " · Назначено: " + report.assignedAdminName : "");
    card.append(heading, details, meta);
    if (report.resolutionNote) {
      const note = document.createElement("p");
      note.className = "admin-user-reason";
      note.textContent = "Комментарий модератора: " + report.resolutionNote;
      card.append(note);
    }
    if ((report.status === "new" || report.status === "reviewing") &&
        activeAccountRole !== "support") {
      const actions = document.createElement("div");
      actions.className = "admin-user-actions";
      const resolution = document.createElement("input");
      resolution.className = "admin-inline-input";
      resolution.maxLength = 1000;
      resolution.placeholder = "Комментарий к решению";
      resolution.setAttribute("aria-label", "Комментарий по жалобе");
      actions.append(resolution);
      actions.append(adminActionButton("Взять в работу", async () => {
        await updateAdminReport(report.id, { status: "reviewing" });
      }));
      actions.append(adminActionButton("Решить", async () => {
        if (resolution.value.trim().length < 3) {
          adminSetStatus("Добавь комментарий к решению жалобы.", true);
          resolution.focus();
          return;
        }
        await updateAdminReport(report.id, { status: "resolved", resolutionNote: resolution.value.trim() });
      }));
      actions.append(adminActionButton("Отклонить", async () => {
        if (resolution.value.trim().length < 3) {
          adminSetStatus("Укажи причину отклонения жалобы.", true);
          resolution.focus();
          return;
        }
        await updateAdminReport(report.id, { status: "rejected", resolutionNote: resolution.value.trim() });
      }, "small-action danger-action"));
      card.append(actions);
    }
    adminReportsList.append(card);
  }
}

async function updateAdminReport(
  reportId: string,
  changes: { status: "reviewing" | "resolved" | "rejected"; resolutionNote?: string },
): Promise<void> {
  try {
    await adminConsoleApi.updateReport(reportId, changes);
    adminSetStatus("Статус жалобы обновлён.");
    await refreshAdminReports();
    await refreshAdminOverview();
  } catch (error) {
    adminSetStatus(error instanceof Error ? error.message : "Не удалось обновить жалобу.", true);
  }
}

async function refreshAdminReports(): Promise<void> {
  if (!adminReportsList) return;
  adminReportsList.textContent = "Загружаем жалобы…";
  const result = await adminConsoleApi.reports(adminReportFilter?.value ?? "");
  renderAdminReports(result.reports);
  adminSetStatus("Жалоб загружено: " + result.reports.length);
}

function renderAdminBots(bots: AdminBot[]): void {
  if (!adminBotsList) return;
  adminBotsList.replaceChildren();
  if (!bots.length) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = "Пока нет зарегистрированных ботов.";
    adminBotsList.append(empty);
    return;
  }
  for (const bot of bots) {
    const card = document.createElement("article");
    card.className = "admin-bot-card";
    const heading = document.createElement("div");
    heading.className = "admin-user-heading";
    const name = document.createElement("strong");
    name.textContent = bot.name + " · " + bot.botId;
    const status = document.createElement("span");
    status.className = "admin-status-chip";
    status.textContent = bot.status === "active" ? "Активен" : bot.status === "disabled" ? "Выключен" : "Заблокирован";
    heading.append(name, status);
    const description = document.createElement("p");
    description.textContent = bot.description || "Без описания.";
    const meta = document.createElement("small");
    meta.textContent = "Команды: " + (bot.commands.length ? bot.commands.join(", ") : "не заданы") +
      " · Лимит: " + bot.rateLimitPerMinute + " запросов/мин · Создан: " + adminDate(bot.createdAt) + " · Автор: " + bot.createdByName;
    const visibility = document.createElement("small");
    visibility.className = "admin-bot-visibility";
    visibility.textContent = (bot.visibility === "public" ? "Общедоступный" : "Личный") +
      " · В каталоге: " + (bot.catalogPublished ? "опубликован" : "не опубликован");
    card.append(heading, description, meta, visibility);
    if (activeAccountRole === "owner" || activeAccountRole === "admin") {
      const actions = document.createElement("div");
      actions.className = "admin-user-actions";
      if (bot.status !== "blocked") {
        actions.append(adminActionButton(
          bot.status === "active" ? "Выключить" : "Включить",
          async () => {
            await updateAdminBot(bot.id, { status: bot.status === "active" ? "disabled" : "active" });
          },
        ));
        actions.append(adminActionButton("Заблокировать", async () => {
          await updateAdminBot(bot.id, { status: "blocked" });
        }, "small-action danger-action"));
      }
      if (bot.visibility === "public" && bot.status === "active") {
        actions.append(adminActionButton(
          bot.catalogPublished ? "Снять с каталога" : "Опубликовать в каталог",
          async () => {
            await updateAdminBot(bot.id, { catalogPublished: !bot.catalogPublished });
          },
        ));
      } else if (bot.visibility === "private") {
        const privateNote = document.createElement("small");
        privateNote.className = "item-meta";
        privateNote.textContent = "Не публикуется: владелец выбрал личный доступ.";
        card.append(privateNote);
      }
      card.append(actions);
    }
    adminBotsList.append(card);
  }
}

async function updateAdminBot(botId: string, changes: Partial<Pick<AdminBot, "name" | "description" | "status" | "catalogPublished">>): Promise<void> {
  try {
    await adminConsoleApi.updateBot(botId, changes);
    adminSetStatus("Настройки бота сохранены.");
    await refreshAdminBots();
    await refreshAdminOverview();
  } catch (error) {
    adminSetStatus(error instanceof Error ? error.message : "Не удалось изменить бота.", true);
  }
}

async function refreshAdminBots(): Promise<void> {
  if (!adminBotsList) return;
  adminBotsList.textContent = "Загружаем каталог ботов…";
  const result = await adminConsoleApi.bots();
  renderAdminBots(result.bots);
  adminSetStatus("Ботов в каталоге: " + result.bots.length);
}

function renderAdminAudit(events: AdminAuditEvent[]): void {
  if (!adminAuditList) return;
  adminAuditList.replaceChildren();
  if (!events.length) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = "Административных действий пока нет.";
    adminAuditList.append(empty);
    return;
  }
  for (const event of events) {
    const row = document.createElement("article");
    row.className = "admin-audit-row";
    const action = document.createElement("strong");
    action.textContent = event.action;
    const actor = document.createElement("span");
    actor.textContent = event.actor.displayName + " · Администратор";
    const target = document.createElement("small");
    target.textContent = event.targetType + " · " + event.targetId;
    const date = document.createElement("small");
    date.textContent = adminDate(event.createdAt);
    row.append(action, actor, target, date);
    adminAuditList.append(row);
  }
}

async function refreshAdminAudit(): Promise<void> {
  if (!adminAuditList) return;
  adminAuditList.textContent = "Загружаем журнал действий…";
  const result = await adminConsoleApi.audit();
  renderAdminAudit(result.events);
  adminSetStatus("Событий в журнале: " + result.events.length);
}

function adminRoleLabel(role: "owner" | "admin" | "moderator" | "support"): string {
  switch (role) {
    case "owner": return "Владелец";
    case "admin": return "Администратор";
    case "moderator": return "Модератор";
    case "support": return "Поддержка";
  }
}

async function refreshAdminInvitations(): Promise<void> {
  if (activeAccountRole !== "owner") {
    adminSetStatus("Управление административными ролями доступно только владельцу.");
    return;
  }
  if (adminPrincipalsList) adminPrincipalsList.textContent = "Загружаем административные учётные записи…";
  if (adminInvitationsList) adminInvitationsList.textContent = "Загружаем приглашения…";
  const result = await adminConsoleApi.administrators();

  if (adminPrincipalsList) {
    adminPrincipalsList.replaceChildren();
    if (!result.administrators.length) {
      const empty = document.createElement("p");
      empty.className = "empty-state";
      empty.textContent = "Административных учётных записей пока нет.";
      adminPrincipalsList.append(empty);
    }
    for (const admin of result.administrators) {
      const card = document.createElement("article");
      card.className = "admin-user-card";
      const heading = document.createElement("div");
      heading.className = "admin-user-heading";
      const identity = document.createElement("div");
      const name = document.createElement("strong");
      name.textContent = admin.displayName;
      const subtitle = document.createElement("span");
      subtitle.textContent = "Отдельная admin-личность · " + admin.id;
      identity.append(name, subtitle);
      const state = document.createElement("span");
      state.className = "admin-status-chip";
      state.textContent = admin.disabledAt === null ? "Доступ активен" : "Отключён";
      heading.append(identity, state);
      const facts = document.createElement("p");
      facts.className = "admin-user-facts";
      facts.textContent = adminRoleLabel(admin.role) + " · Создана: " + adminDate(admin.createdAt) +
        (admin.disabledAt === null ? "" : " · Отключена: " + adminDate(admin.disabledAt));
      card.append(heading, facts);

      if (admin.role !== "owner") {
        const actions = document.createElement("div");
        actions.className = "admin-user-actions";
        const roleSelect = document.createElement("select");
        roleSelect.className = "admin-inline-select";
        roleSelect.setAttribute("aria-label", "Роль сотрудника " + admin.displayName);
        for (const [value, label] of [
          ["admin", "Администратор"],
          ["moderator", "Модератор"],
          ["support", "Поддержка"],
        ] as const) {
          const option = document.createElement("option");
          option.value = value;
          option.textContent = label;
          roleSelect.append(option);
        }
        roleSelect.value = admin.role;
        actions.append(roleSelect, adminActionButton("Сохранить роль", async () => {
          try {
            await adminConsoleApi.updateAdminPrincipal(admin.id, {
              role: roleSelect.value as "admin" | "moderator" | "support",
            });
            adminSetStatus("Роль сотрудника обновлена.");
            await refreshAdminInvitations();
          } catch (error) {
            adminSetStatus(error instanceof Error ? error.message : "Не удалось изменить роль.", true);
          }
        }));
        actions.append(adminActionButton(
          admin.disabledAt === null ? "Отключить доступ" : "Восстановить доступ",
          async () => {
            try {
              await adminConsoleApi.updateAdminPrincipal(admin.id, {
                disabled: admin.disabledAt === null,
              });
              adminSetStatus(admin.disabledAt === null
                ? "Доступ отключён, активные admin-сессии отозваны."
                : "Доступ восстановлен. Сотрудник может войти снова.");
              await refreshAdminInvitations();
            } catch (error) {
              adminSetStatus(error instanceof Error ? error.message : "Не удалось изменить доступ.", true);
            }
          },
          admin.disabledAt === null ? "small-action danger-action" : "small-action",
        ));
        card.append(actions);
      }
      adminPrincipalsList.append(card);
    }
  }

  if (adminInvitationsList) {
    adminInvitationsList.replaceChildren();
    if (!result.invitations.length) {
      const empty = document.createElement("p");
      empty.className = "empty-state";
      empty.textContent = "Активных неиспользованных приглашений нет.";
      adminInvitationsList.append(empty);
    }
    for (const invitation of result.invitations) {
      const card = document.createElement("article");
      card.className = "admin-user-card";
      const heading = document.createElement("div");
      heading.className = "admin-user-heading";
      const title = document.createElement("strong");
      title.textContent = invitation.displayName;
      const state = document.createElement("span");
      state.className = "admin-status-chip";
      state.textContent = "Ожидает регистрации";
      heading.append(title, state);
      const facts = document.createElement("p");
      facts.className = "admin-user-facts";
      facts.textContent = adminRoleLabel(invitation.role) + " · Логин задан владельцем · До: " +
        adminDate(invitation.expiresAt) + (invitation.createdBy ? " · Создал: " + invitation.createdBy : "");
      const actions = document.createElement("div");
      actions.className = "admin-user-actions";
      actions.append(adminActionButton("Отменить приглашение", async () => {
        try {
          await adminConsoleApi.revokeAdminInvitation(invitation.id);
          adminSetStatus("Приглашение отменено.");
          await refreshAdminInvitations();
        } catch (error) {
          adminSetStatus(error instanceof Error ? error.message : "Не удалось отменить приглашение.", true);
        }
      }, "small-action danger-action"));
      card.append(heading, facts, actions);
      adminInvitationsList.append(card);
    }
  }

  adminSetStatus(
    "Административных учётных записей: " + result.administrators.length +
    " · активных приглашений: " + result.invitations.length,
  );
}

function setAdminPanel(name: string): void {
  activeAdminPanel = name;
  for (const button of adminPanelButtons) {
    const active = button.dataset.adminPanel === name;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-selected", active ? "true" : "false");
  }
  for (const panel of adminPanelContents) panel.hidden = panel.dataset.adminContent !== name;
}

function refreshAdminPanelAccess(): void {
  for (const button of adminPanelButtons) {
    const panel = button.dataset.adminPanel;
    button.hidden =
      (panel === "bots" && activeAccountRole !== "owner" && activeAccountRole !== "admin") ||
      (panel === "resources" && activeAccountRole !== "owner") ||
      (panel === "audit" && activeAccountRole === "support") ||
      (panel === "roles" && activeAccountRole !== "owner");
  }
  if (adminBotForm) adminBotForm.hidden = activeAccountRole !== "owner" && activeAccountRole !== "admin";
  if (adminRoleManagement) adminRoleManagement.hidden = activeAccountRole !== "owner";
}

async function refreshAdminPanel(): Promise<void> {
  if (activeAccountRole === "user" || adminConsoleBusy) return;
  adminConsoleBusy = true;
  if (adminRefreshButton) adminRefreshButton.disabled = true;
  try {
    switch (activeAdminPanel) {
      case "overview": await refreshAdminOverview(); break;
      case "users": await refreshAdminUsers(adminUserSearch?.value ?? ""); break;
      case "reports": await refreshAdminReports(); break;
      case "bots": await refreshAdminBots(); break;
      case "audit": await refreshAdminAudit(); break;
      case "resources":
        if (activeAccountRole === "owner") await refreshAdminRuntimeMetrics();
        break;
      case "roles": await refreshAdminInvitations(); break;
      default: setAdminPanel("overview"); await refreshAdminOverview();
    }
  } catch (error) {
    adminSetStatus(error instanceof Error ? error.message : "Не удалось загрузить раздел администрирования.", true);
  } finally {
    adminConsoleBusy = false;
    if (adminRefreshButton) adminRefreshButton.disabled = false;
  }
}

for (const button of adminPanelButtons) {
  button.addEventListener("click", () => {
    const panel = button.dataset.adminPanel;
    if (!panel) return;
    if ((panel === "bots" && activeAccountRole !== "owner" && activeAccountRole !== "admin") ||
        (panel === "resources" && activeAccountRole !== "owner")) return;
    setAdminPanel(panel);
    void refreshAdminPanel();
  });
}

adminRefreshButton?.addEventListener("click", () => { void refreshAdminPanel(); });
adminRuntimeRefreshButton?.addEventListener("click", () => {
  void refreshAdminRuntimeMetrics().catch((error) =>
    adminSetStatus(error instanceof Error ? error.message : "Не удалось обновить статистику VDS.", true));
});
adminUsersRefreshButton?.addEventListener("click", () => {
  void refreshAdminUsers(adminUserSearch?.value ?? "").catch((error) =>
    adminSetStatus(error instanceof Error ? error.message : "Не удалось загрузить пользователей.", true));
});
adminUserSearchButton?.addEventListener("click", () => {
  void refreshAdminUsers(adminUserSearch?.value ?? "").catch((error) =>
    adminSetStatus(error instanceof Error ? error.message : "Поиск пользователей не выполнен.", true));
});
adminUserSearch?.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    void refreshAdminUsers(adminUserSearch.value).catch((error) =>
      adminSetStatus(error instanceof Error ? error.message : "Поиск пользователей не выполнен.", true));
  }
});
adminReportFilter?.addEventListener("change", () => {
  void refreshAdminReports().catch((error) =>
    adminSetStatus(error instanceof Error ? error.message : "Не удалось загрузить жалобы.", true));
});
adminAuditRefreshButton?.addEventListener("click", () => {
  void refreshAdminAudit().catch((error) =>
    adminSetStatus(error instanceof Error ? error.message : "Не удалось загрузить аудит.", true));
});
adminRoleInviteForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (activeAccountRole !== "owner" || busy || !adminRoleInviteName || !adminRoleInviteLogin || !adminRoleInviteRole) return;
  const displayName = adminRoleInviteName.value.trim();
  const login = adminRoleInviteLogin.value.trim();
  const role = adminRoleInviteRole.value;
  if (!displayName || !login || (role !== "admin" && role !== "moderator" && role !== "support")) {
    if (adminRoleInviteStatus) adminRoleInviteStatus.textContent = "Заполни имя, логин и допустимую роль.";
    return;
  }
  const submit = adminRoleInviteSubmit;
  if (submit) submit.disabled = true;
  if (adminRoleInviteStatus) adminRoleInviteStatus.textContent = "Создаём отдельное административное приглашение…";
  if (adminRoleInviteOutput) adminRoleInviteOutput.hidden = true;
  try {
    const result = await adminConsoleApi.createAdminInvitation({ displayName, login, role });
    if (adminRoleInviteUrl) adminRoleInviteUrl.value = result.invitation.registrationUrl;
    if (adminRoleInviteOutput) adminRoleInviteOutput.hidden = false;
    if (adminRoleInviteStatus) {
      adminRoleInviteStatus.textContent =
        "Приглашение для роли «" + adminRoleLabel(result.invitation.role) +
        "» создано. Передай ссылку и логин только этому сотруднику.";
    }
    adminRoleInviteForm.reset();
    if (adminRoleInviteRole) adminRoleInviteRole.value = "admin";
    await refreshAdminInvitations();
    await refreshAdminOverview();
  } catch (error) {
    if (adminRoleInviteStatus) {
      adminRoleInviteStatus.textContent = error instanceof Error ? error.message : "Не удалось создать приглашение.";
    }
  } finally {
    if (submit) submit.disabled = false;
  }
});
adminRoleInviteCopy?.addEventListener("click", async () => {
  if (!adminRoleInviteUrl?.value) return;
  try {
    await navigator.clipboard.writeText(adminRoleInviteUrl.value);
    if (adminRoleInviteStatus) adminRoleInviteStatus.textContent = "Одноразовая ссылка скопирована.";
  } catch {
    adminRoleInviteUrl.focus();
    adminRoleInviteUrl.select();
    if (adminRoleInviteStatus) adminRoleInviteStatus.textContent = "Скопируй выделенную ссылку вручную.";
  }
});

adminBotForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!adminBotName || !adminBotDescription || !adminBotCommands || !adminBotPermissions || !adminBotVisibility) return;
  if (activeAccountRole !== "owner" && activeAccountRole !== "admin") return;
  const name = adminBotName.value.trim();
  const description = adminBotDescription.value.trim();
  const commands = adminBotCommands.value.split(",").map((value) => value.trim()).filter(Boolean);
  const permissions = [...adminBotPermissions.selectedOptions].map((option) => option.value);
  const visibility = adminBotVisibility.value === "private" ? "private" : "public";
  const submit = adminBotForm.querySelector<HTMLButtonElement>('[type="submit"]');
  if (submit) submit.disabled = true;
  if (adminBotStatus) adminBotStatus.textContent = "Создаём бота…";
  if (adminBotToken) adminBotToken.hidden = true;
  try {
    const result = await adminConsoleApi.createBot({ name, description, commands, permissions, visibility });
    if (adminBotStatus) adminBotStatus.textContent = "Бот создан и выключен. Токен показывается только один раз.";
    if (adminBotToken) {
      adminBotToken.replaceChildren();
      const label = document.createElement("p");
      label.textContent = "Скопируй токен сейчас — повторно он не отображается.";
      const tokenValue = document.createElement("code");
      tokenValue.textContent = result.token;
      const copy = adminActionButton("Скопировать токен", async () => {
        try {
          await navigator.clipboard.writeText(result.token);
          if (adminBotStatus) adminBotStatus.textContent = "Токен скопирован.";
        } catch {
          if (adminBotStatus) adminBotStatus.textContent = "Не удалось скопировать. Выдели токен вручную.";
        }
      });
      adminBotToken.append(label, tokenValue, copy);
      adminBotToken.hidden = false;
    }
    adminBotForm.reset();
    await refreshAdminBots();
    await refreshAdminOverview();
  } catch (error) {
    if (adminBotStatus) adminBotStatus.textContent =
      error instanceof Error ? error.message : "Не удалось создать бота.";
  } finally {
    if (submit) submit.disabled = false;
  }
});

function formatDeviceTimestamp(timestamp: number): string {
  return new Date(timestamp).toLocaleString();
}

function detectDeviceBrowser(): string {
  const ua = navigator.userAgent;
  if (ua.includes("YaBrowser/")) return "Yandex Browser";
  if (ua.includes("EdgA/") || ua.includes("Edg/") || ua.includes("EdgiOS/")) return "Microsoft Edge";
  if (ua.includes("SamsungBrowser/")) return "Samsung Internet";
  if (ua.includes("OPR/")) return "Opera";
  if (ua.includes("Firefox/")) return "Firefox";
  if (ua.includes("Chrome/") && !ua.includes("Chromium/")) return "Google Chrome";
  if (ua.includes("Safari/") && ua.includes("Version/")) return "Safari";
  return "Браузер не определён";
}

function detectDevicePlatform(): string {
  const ua = navigator.userAgent;
  const platform = navigator.platform || "";
  if (/Android/iu.test(ua)) return "Android";
  if (/iPhone|iPad|iPod/iu.test(ua) || /iPhone|iPad|iPod/iu.test(platform)) return "iOS / iPadOS";
  if (/Windows/iu.test(ua) || /^Win/iu.test(platform)) return "Windows";
  if (/Mac OS X|Macintosh/iu.test(ua) || /^Mac/iu.test(platform)) return "macOS";
  if (/CrOS/iu.test(ua)) return "ChromeOS";
  if (/Linux/iu.test(ua) || /^Linux/iu.test(platform)) return "Linux";
  return platform || "Платформа не определена";
}

function renderManagedDevices(devices: ManagedDevice[]): void {
  if (!deviceManagementList) return;
  deviceManagementList.replaceChildren();
  if (devices.length === 0) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = "Для аккаунта ещё не зарегистрировано ни одного устройства.";
    deviceManagementList.append(empty);
    return;
  }

  const orderedDevices = [...devices].sort((left, right) => {
    if (left.isCurrentDevice !== right.isCurrentDevice) return left.isCurrentDevice ? -1 : 1;
    const leftRevoked = left.revokedAt !== null;
    const rightRevoked = right.revokedAt !== null;
    if (leftRevoked !== rightRevoked) return leftRevoked ? 1 : -1;
    return right.lastSeenAt - left.lastSeenAt;
  });
  for (const device of orderedDevices) {
    const item = document.createElement("article");
    item.className = "messenger-item device-item";
    item.dataset.deviceId = device.id;
    item.dataset.currentDevice = String(device.isCurrentDevice);

    const heading = document.createElement("div");
    heading.className = "device-item-heading";
    const title = document.createElement("strong");
    title.textContent = device.deviceName?.trim() ||
      [device.platform, device.browser].filter((value) => Boolean(value)).join(" · ") ||
      (device.isCurrentDevice ? "Текущее устройство" : "Устройство аккаунта");
    heading.append(title);

    const state = document.createElement("span");
    state.className = "device-state";
    if (device.revokedAt !== null) {
      state.dataset.state = "revoked";
      state.textContent = `Отозвано ${formatDeviceTimestamp(device.revokedAt)}`;
    } else if (device.isCurrentDevice) {
      state.dataset.state = "current";
      state.textContent = "Текущая сессия";
    } else {
      state.dataset.state = "active";
      state.textContent = "Активно";
    }
    heading.append(state);
    item.append(heading);

    const addDeviceMeta = (label: string, value: string): void => {
      const row = document.createElement("span");
      row.className = "item-meta device-detail";
      row.textContent = label + ": " + value;
      item.append(row);
    };
    addDeviceMeta("Браузер", device.browser || "пока не определён");
    addDeviceMeta("Компьютер / платформа", device.platform || "пока не определена");
    addDeviceMeta("Часовой пояс", device.timezone || "не передан");
    addDeviceMeta("IP (виден серверу)", device.ipAddress || "появится при следующем открытии раздела на этом устройстве");
    if (typeof device.locationLatitude === "number" && typeof device.locationLongitude === "number") {
      const locationText = device.locationLatitude.toFixed(4) + ", " + device.locationLongitude.toFixed(4) +
        (device.locationUpdatedAt ? " · " + formatDeviceTimestamp(device.locationUpdatedAt) : "");
      addDeviceMeta("Местоположение (GPS, с разрешения)", locationText);
    } else {
      addDeviceMeta("Физическое местоположение", "не предоставлено");
    }

    if (device.revokedAt === null) {
      const nameForm = document.createElement("form");
      nameForm.className = "device-name-form";
      const nameInput = document.createElement("input");
      nameInput.type = "text";
      nameInput.maxLength = 80;
      nameInput.autocomplete = "off";
      nameInput.className = "device-name-input";
      nameInput.placeholder = "Например, Рабочий ноутбук";
      nameInput.setAttribute("aria-label", "Имя устройства");
      nameInput.value = device.deviceName ?? "";
      const nameSave = document.createElement("button");
      nameSave.type = "submit";
      nameSave.className = "small-action";
      nameSave.textContent = "Сохранить имя";
      nameForm.append(nameInput, nameSave);
      nameForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        nameSave.disabled = true;
        try {
          await deviceManagementApi.updateDevice(device.id, { name: nameInput.value.trim() });
          if (deviceManagementStatus) deviceManagementStatus.textContent = "Имя устройства сохранено.";
          await refreshDeviceManagement();
        } catch (error) {
          if (deviceManagementStatus) deviceManagementStatus.textContent = publicError(error);
        } finally {
          nameSave.disabled = false;
        }
      });
      item.append(nameForm);
    }

    if (device.isCurrentDevice && device.revokedAt === null) {
      const locationButton = document.createElement("button");
      locationButton.type = "button";
      locationButton.className = "small-action device-location-button";
      locationButton.textContent = "Определить местоположение";
      locationButton.disabled = !navigator.geolocation;
      locationButton.title = "Запрашивает разрешение браузера и не запускается автоматически";
      locationButton.addEventListener("click", () => {
        if (!navigator.geolocation) {
          if (deviceManagementStatus) deviceManagementStatus.textContent = "Этот браузер не поддерживает определение местоположения.";
          return;
        }
        locationButton.disabled = true;
        if (deviceManagementStatus) deviceManagementStatus.textContent = "Ожидаем разрешение браузера на определение местоположения…";
        navigator.geolocation.getCurrentPosition(async (position) => {
          try {
            await deviceManagementApi.updateDevice(device.id, {
              latitude: position.coords.latitude,
              longitude: position.coords.longitude,
            });
            await refreshDeviceManagement();
            if (deviceManagementStatus) deviceManagementStatus.textContent = "Местоположение устройства сохранено.";
          } catch (error) {
            if (deviceManagementStatus) deviceManagementStatus.textContent = publicError(error);
          } finally {
            locationButton.disabled = false;
          }
        }, (error) => {
          const message = error.code === error.PERMISSION_DENIED
            ? "Разрешение на геолокацию не предоставлено."
            : error.code === error.POSITION_UNAVAILABLE
              ? "Браузер не смог определить местоположение."
              : "Истекло время ожидания геолокации.";
          if (deviceManagementStatus) deviceManagementStatus.textContent = message;
          locationButton.disabled = false;
        }, { enableHighAccuracy: true, timeout: 15_000, maximumAge: 300_000 });
      });
      item.append(locationButton);
    }

    const fingerprint = document.createElement("span");
    fingerprint.className = "item-meta";
    fingerprint.textContent = `Отпечаток ключа: ${device.fingerprint.slice(0, 12)}…`;
    item.append(fingerprint);

    const created = document.createElement("span");
    created.className = "item-meta";
    created.textContent = `Добавлено: ${formatDeviceTimestamp(device.createdAt)}`;
    item.append(created);

    const lastSeen = document.createElement("span");
    lastSeen.className = "item-meta";
    lastSeen.textContent = `Последнее подтверждение: ${formatDeviceTimestamp(device.lastSeenAt)}`;
    item.append(lastSeen);

    if (device.revokedAt === null && !device.isCurrentDevice) {
      const revokeButton = document.createElement("button");
      revokeButton.type = "button";
      revokeButton.className = "small-action device-revoke-button";
      revokeButton.dataset.deviceId = device.id;
      revokeButton.textContent = "Отозвать устройство";
      revokeButton.disabled = deviceManagementBusy;
      revokeButton.addEventListener("click", async () => {
        if (deviceManagementBusy || !window.confirm(
          "Отозвать это устройство? Его сессия завершится, и оно потеряет доступ к перепискам аккаунта.",
        )) return;
        await revokeManagedDevice(device.id);
      });
      item.append(revokeButton);
    } else if (device.revokedAt !== null && !device.isCurrentDevice && mlsGroupManager && !CLOUD_MESSAGE_MODE) {
      const retryButton = document.createElement("button");
      retryButton.type = "button";
      retryButton.className = "small-action device-mls-retry-button";
      retryButton.dataset.deviceId = device.id;
      retryButton.textContent = "Повторить MLS-проверку";
      retryButton.disabled = deviceManagementBusy;
      retryButton.addEventListener("click", () => void retryManagedDeviceMlsCleanup(device.id));
      item.append(retryButton);
    }

    deviceManagementList.append(item);
  }
}

function setDeviceManagementBusy(value: boolean): void {
  deviceManagementBusy = value;
  if (deviceManagementRefreshButton) deviceManagementRefreshButton.disabled = value || !activeDeviceSession;
  for (const button of deviceManagementList?.querySelectorAll<HTMLButtonElement>("button") ?? []) {
    button.disabled = value;
  }
}


async function attemptManagedDeviceMlsCleanup(deviceId: string): Promise<string> {
  const manager = mlsGroupManager;
  if (!manager) {
    return "Проверка MLS недоступна в этой сессии. Серверный отзыв устройства уже выполнен.";
  }
  try {
    const result = await manager.removeDeviceFromConversations(deviceId);
    const submitted = result.groups.filter((group) => group.deliveryStatus === "submitted").length;
    const queued = result.groups.filter((group) => group.deliveryStatus === "queued").length;
    const awaitingCoordinator = result.groups.filter((group) =>
      group.deliveryStatus === "awaiting_coordinator"
    ).length;
    const removedLeaves = result.groups.reduce((total, group) => total + group.removedLeafIndices.length, 0);
    if (result.groups.length === 0) {
      return "Проверка MLS завершена: просмотрено локальных групп: " + result.scannedConversationGroups +
        ". Leaf этого устройства в них не найден. Группы, сохранённые только на других устройствах аккаунта, здесь не проверялись.";
    }
    return "Проверка MLS завершена: локальных групп с Remove Commit: " + result.groups.length +
      "; исключено leaf: " + removedLeaves +
      "; транспорт принял Commit: " + submitted +
      "; осталось в зашифрованной очереди: " + queued +
      "; ожидают Commit другого устройства: " + awaitingCoordinator +
      ". Каждое активное устройство проверяет только собственное локальное хранилище; другие устройства выполнят проверку при следующем обновлении списка.";
  } catch (error) {
    return "Проверка MLS не завершена: " + publicError(error) +
      ". Серверный отзыв уже выполнен; повтори проверку кнопкой ниже.";
  }
}

async function retryManagedDeviceMlsCleanup(deviceId: string): Promise<void> {
  if (deviceManagementBusy || !mlsGroupManager) return;
  setDeviceManagementBusy(true);
  if (deviceManagementStatus) deviceManagementStatus.textContent = "Повторяем MLS-проверку локальных групп…";
  try {
    if (deviceManagementStatus) {
      deviceManagementStatus.textContent = await attemptManagedDeviceMlsCleanup(deviceId);
    }
  } finally {
    setDeviceManagementBusy(false);
  }
}
async function refreshDeviceManagement(): Promise<void> {
  if (!deviceManagementList || deviceManagementBusy || !activeDeviceSession) return;
  setDeviceManagementBusy(true);
  if (deviceManagementStatus) deviceManagementStatus.textContent = "Обновляем список устройств…";
  try {
    try {
      await deviceManagementApi.updateDevice(activeDeviceSession.deviceId, {
        browser: detectDeviceBrowser(),
        platform: detectDevicePlatform(),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "",
      });
    } catch {
      // Device metadata is optional; the device/session list must remain available.
    }
    const devices = await deviceManagementApi.listDevices();
    renderManagedDevices(devices);
    const revokedDevices = devices.filter((device) =>
      device.revokedAt !== null && !device.isCurrentDevice
    );
    const automaticChecks: string[] = [];
    if (!CLOUD_MESSAGE_MODE) {
      for (const device of revokedDevices) {
        automaticChecks.push(await attemptManagedDeviceMlsCleanup(device.id));
      }
    }
    if (deviceManagementStatus) {
      const inventorySummary = devices.length === 1
        ? "Найдено одно устройство. Текущую сессию нельзя отозвать из неё самой."
        : `Найдено устройств: ${devices.length}. Текущее устройство отмечено отдельно.`;
      const revocationSummary = automaticChecks.length > 0
        ? " Проверка MLS для отозванных устройств: " + automaticChecks.join(" ")
        : "";
      deviceManagementStatus.textContent = inventorySummary + revocationSummary;
    }
  } catch (error) {
    if (deviceManagementStatus) {
      deviceManagementStatus.textContent = "Не удалось загрузить список устройств: " + publicError(error);
    }
    deviceManagementList.replaceChildren();
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = "Попробуй обновить список.";
    deviceManagementList.append(empty);
  } finally {
    setDeviceManagementBusy(false);
  }
}

async function revokeManagedDevice(deviceId: string): Promise<void> {
  if (deviceManagementBusy) return;
  setDeviceManagementBusy(true);
  if (deviceManagementStatus) deviceManagementStatus.textContent = "Отзываем устройство и завершаем его сессию…";
  try {
    let result: Awaited<ReturnType<typeof deviceManagementApi.revokeDevice>>;
    try {
      result = await deviceManagementApi.revokeDevice(deviceId);
    } catch (error) {
      if (deviceManagementStatus) {
        deviceManagementStatus.textContent = "Не удалось отозвать устройство: " + publicError(error);
      }
      return;
    }

    let inventoryWarning = "";
    try {
      const devices = await deviceManagementApi.listDevices();
      renderManagedDevices(devices);
    } catch (error) {
      inventoryWarning = " Список устройств не удалось обновить: " + publicError(error) + ".";
    }

    const cleanupSummary = CLOUD_MESSAGE_MODE
      ? "Доступ к облачным перепискам на этом устройстве закрыт."
      : await attemptManagedDeviceMlsCleanup(deviceId);
    if (deviceManagementStatus) {
      const revokedSummary = result.alreadyRevoked
        ? "Устройство уже отозвано на сервере; его авторизационная сессия завершена."
        : "Устройство отозвано на сервере; его авторизационная сессия завершена.";
      deviceManagementStatus.textContent = revokedSummary + " " + cleanupSummary + inventoryWarning;
    }
  } finally {
    setDeviceManagementBusy(false);
  }
}

settingsCopySkyIdButton?.addEventListener("click", async () => {
  const skyId = settingsAccountId?.textContent?.trim() ?? "";
  if (!skyId || skyId === "—") return;
  settingsCopySkyIdButton.disabled = true;
  try {
    await navigator.clipboard.writeText(skyId);
    if (settingsCopyStatus) settingsCopyStatus.textContent = "SKY ID скопирован.";
  } catch {
    if (settingsCopyStatus) settingsCopyStatus.textContent =
      "Не удалось скопировать автоматически. Выдели SKY ID выше и скопируй вручную.";
  } finally {
    settingsCopySkyIdButton.disabled = false;
  }
});

deviceManagementRefreshButton?.addEventListener("click", () => {
  void refreshDeviceManagement();
});

function mountRecoveryEnrollment(
  name: string,
  id: string,
  masterKey: CryptoKey,
  recoveryKeyEnvelope: string,
  role: "owner" | "admin" | "moderator" | "support" | "user",
  verified: boolean,
): void {
  if (!recoveryRoot) {
    setStatus(
      "Вход выполнен, но мастер настройки recovery phrase недоступен. Повтори вход, чтобы завершить настройку восстановления.",
      "offline",
    );
    return;
  }

  activeRecoveryDispose?.();
  for (const panel of Object.values(panels)) if (panel) panel.hidden = true;
  if (tabList) tabList.hidden = true;
  if (accountPanel) accountPanel.hidden = true;
  recoveryRoot.hidden = false;

  activeRecoveryDispose = mountRecoveryEnrollmentPrompt({
    container: recoveryRoot,
    onComplete: async (phrase) => {
      await authFlow.enrollRecoveryPhrase(phrase, masterKey, recoveryKeyEnvelope);
      activeRecoveryDispose = null;
      showAccount(name, id, "Вход выполнен", role, verified);
      setStatus(
        "Прежний код восстановления подтверждён. Фраза не отправлялась серверу.",
        "online",
      );
    },
    onCancel: () => {
      activeRecoveryDispose = null;
      showAccount(name, id, "Вход выполнен", role, verified);
      setStatus(
        "Recovery phrase не настроена. Аккаунт остаётся доступен, но для включения восстановления потребуется повторный вход.",
        "offline",
      );
    },
  });
}

function showFormError(target: HTMLElement | null, message: string): void {
  if (target) target.textContent = message;
}

function publicError(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return "Не удалось выполнить операцию. Попробуй ещё раз.";
}


async function persistAccountKeyForDevice(
  accountPublicId: string,
  masterKey: CryptoKey,
): Promise<string> {
  try {
    const proof = await createAccountKeyStoreProof(masterKey, accountPublicId);
    await accountKeyStore.put({
      accountPublicId,
      masterKey,
      proof,
      savedAt: Date.now(),
    });
    return "Это устройство запомнено автоматически. При следующем запуске SKY вход восстановится без повторного ввода пароля.";
  } catch (error) {
    try {
      await accountKeyStore.remove(accountPublicId);
    } catch {
      // Do not hide the original storage failure.
    }
    return "Вход работает, но браузер не смог сохранить защищённый ключ для автоматического входа: " + publicError(error);
  }
}

async function restoreRememberedSession(): Promise<void> {
  if (adminPortalMode === "setup" || adminPortalMode === "register") return;
  if (adminPortalMode === "login") {
    try {
      const admin = await adminAuthFlow.getCurrentAdmin();
      showAdminAccount(admin.displayName, admin.role);
      setStatus("Административная сессия восстановлена. Загружаем панель управления…", "online");
    } catch (error) {
      const status = typeof error === "object" && error !== null && "status" in error
        ? (error as { status?: unknown }).status : undefined;
      if (status === 401) {
        setStatus("Войди в отдельную административную систему.", "locked");
        return;
      }
      setStatus("Не удалось проверить административную сессию: " + publicError(error), "offline");
    }
    return;
  }
  let account: Awaited<ReturnType<typeof authApi.getCurrentAccount>>;
  try {
    account = await authApi.getCurrentAccount();
  } catch (error) {
    const status = typeof error === "object" && error !== null && "status" in error
      ? (error as { status?: unknown }).status
      : undefined;
    if (status === 401 || status === 503) return;
    setStatus("Не удалось проверить сохранённую серверную сессию: " + publicError(error), "offline");
    return;
  }

  let stored: Awaited<ReturnType<typeof accountKeyStore.get>>;
  try {
    stored = await accountKeyStore.get(account.id);
  } catch (error) {
    setStatus(
      "Серверная сессия найдена, но локальное хранилище ключа недоступно. Войди с паролем: " + publicError(error),
      "locked",
    );
    return;
  }

  if (!stored) {
    setStatus(
      "Серверная сессия активна, но ключ этого браузера не сохранён. Войди с паролем, чтобы разблокировать аккаунт.",
      "locked",
    );
    return;
  }

  if (!(await verifyAccountKeyStoreProof(stored.masterKey, account.id, stored.proof))) {
    try {
      await accountKeyStore.remove(account.id);
    } catch {
      // The invalid record is never used even if IndexedDB refuses cleanup.
    }
    setStatus(
      "Локальный ключ не прошёл проверку для этого аккаунта. Для безопасности войди с паролем ещё раз.",
      "locked",
    );
    return;
  }

  accountMasterKey = stored.masterKey;
  activeAccountPublicId = account.id;
  showAccount(account.name, account.id, "Сессия восстановлена", account.role, account.verified);
  setStatus("Серверная сессия и локальный ключ подтверждены. Восстанавливаем устройство и переписки…", "online");

  try {
    await ensureActiveDevice(account.id, stored.masterKey);
    setStatus("Сессия восстановлена автоматически. Устройство подтверждено.", "online");
  } catch (error) {
    setStatus(
      "Сессия восстановлена, но устройство пока не подтверждено: " + publicError(error),
      "offline",
    );
  }
  if (adminPortalMode === "login") {
    setStatus("Администратор вошёл. Загружаем панель управления…", "online");
    void refreshAdminPanel();
  } else {
    await refreshMessenger();
  }
}

const SESSION_LEASE_REFRESH_INTERVAL_MS = 12 * 60 * 60 * 1000;
let sessionLeaseRefreshInFlight = false;
let lastSessionLeaseRefreshAt = 0;

async function refreshSessionLease(): Promise<void> {
  if (busy || historyBackupBusy || !accountMasterKey || !activeAccountPublicId || sessionLeaseRefreshInFlight) return;
  if (Date.now() - lastSessionLeaseRefreshAt < 5 * 60 * 1000) return;

  sessionLeaseRefreshInFlight = true;
  try {
    await authApi.getCurrentAccount();
    lastSessionLeaseRefreshAt = Date.now();
  } catch (error) {
    const status = typeof error === "object" && error !== null && "status" in error
      ? (error as { status?: unknown }).status
      : undefined;
    if (status === 401) {
      setStatus("Серверная сессия завершена или отозвана. Войди снова, чтобы продолжить.", "locked");
    }
  } finally {
    sessionLeaseRefreshInFlight = false;
  }
}

// The server renews the HttpOnly cookie and its matching database expiry together.
window.setInterval(() => {
  void refreshSessionLease();
}, SESSION_LEASE_REFRESH_INTERVAL_MS);

function prepareAdminLoginPortal(): void {
  if (adminPortalMode !== "login") return;
  document.body.classList.add("admin-portal");
  if (tabList) tabList.hidden = true;
  if (adminSetupPanel) adminSetupPanel.hidden = true;
  for (const panel of Object.values(panels)) if (panel) panel.hidden = panel !== panels.login;
  if (accountPanel) accountPanel.hidden = true;
  if (recoveryRoot) recoveryRoot.hidden = true;

  const heading = panels.login?.querySelector("h2");
  const description = panels.login?.querySelector(".section-copy");
  if (heading) heading.textContent = "Отдельный вход администратора";
  if (description) description.textContent =
    "Эта учётная запись не является аккаунтом мессенджера. Здесь нет SKY ID, устройств и переписок.";
  const loginLabel = panels.login?.querySelector<HTMLLabelElement>('label[for="login-identifier"]');
  const loginInput = panels.login?.querySelector<HTMLInputElement>("#login-identifier");
  if (loginLabel) loginLabel.textContent = "Логин администратора";
  if (loginInput) loginInput.placeholder = "Логин администратора";
  if (loginButton) loginButton.textContent = "Войти в систему управления";
  if (pwaInstallPanel) pwaInstallPanel.hidden = true;
  panels.login?.querySelector<HTMLButtonElement>('[data-tab="recoveryInfo"]')?.setAttribute("hidden", "");
  if (loginMessage) loginMessage.textContent = "";
}

async function prepareAdminSetupPortal(): Promise<void> {
  if (adminPortalMode !== "setup") return;
  document.body.classList.add("admin-portal");
  if (tabList) tabList.hidden = true;
  for (const panel of Object.values(panels)) if (panel) panel.hidden = true;
  if (accountPanel) accountPanel.hidden = true;
  if (recoveryRoot) recoveryRoot.hidden = true;
  if (adminSetupPanel) adminSetupPanel.hidden = false;

  const fragment = window.location.hash.startsWith("#")
    ? window.location.hash.slice(1)
    : "";
  const suppliedToken = new URLSearchParams(fragment).get("token") ?? "";
  // The one-time token is delivered in the URL fragment (never in an HTTP request).
  // Remove it from the visible URL and browser history before any network call.
  window.history.replaceState(null, "", window.location.pathname + window.location.search);

  if (!suppliedToken || !adminBootstrapTokenInput || !adminSetupForm) {
    if (adminSetupForm) adminSetupForm.hidden = true;
    if (adminSetupMessage) adminSetupMessage.textContent =
      "Ссылка первичной настройки неполная или уже недействительна. Используй одноразовую ссылку от владельца SKY.";
    return;
  }

  adminBootstrapTokenInput.value = suppliedToken;
  try {
    const status = await adminAuthFlow.getOwnerSetupStatus();
    adminSetupAvailable = status.available;
    if (!status.available) {
      adminSetupForm.hidden = true;
      if (adminSetupMessage) adminSetupMessage.textContent =
        "Первоначальная настройка уже завершена. Регистрация владельца закрыта. Перейди ко входу в админ-панель.";
      return;
    }
    adminSetupForm.hidden = false;
    if (adminSetupMessage) adminSetupMessage.textContent =
      "Ссылка действительна для первой настройки. Придумай свой логин и пароль администратора.";
  } catch (error) {
    adminSetupAvailable = false;
    adminSetupForm.hidden = true;
    if (adminSetupMessage) adminSetupMessage.textContent =
      "Не удалось проверить состояние первичной настройки: " + publicError(error);
  }
}

async function prepareAdminInvitationPortal(): Promise<void> {
  if (adminPortalMode !== "register") return;
  document.body.classList.add("admin-portal");
  if (tabList) tabList.hidden = true;
  for (const panel of Object.values(panels)) if (panel) panel.hidden = true;
  if (accountPanel) accountPanel.hidden = true;
  if (recoveryRoot) recoveryRoot.hidden = true;
  if (adminSetupPanel) adminSetupPanel.hidden = false;

  const fragment = window.location.hash.startsWith("#")
    ? window.location.hash.slice(1)
    : "";
  const parameters = new URLSearchParams(fragment);
  const suppliedToken = parameters.get("token") ?? "";
  const suppliedLogin = parameters.get("login") ?? "";
  window.history.replaceState(null, "", window.location.pathname + window.location.search);

  const heading = adminSetupPanel?.querySelector("h2");
  const description = adminSetupPanel?.querySelector<HTMLElement>(".section-copy");
  if (heading) heading.textContent = "Регистрация административной учётной записи";
  if (description) description.textContent =
    "Это отдельный вход в систему управления SKY. Пользовательский аккаунт, SKY ID, устройство и переписки не создаются.";
  if (adminSetupSubmit) adminSetupSubmit.textContent = "Создать административную учётную запись";

  if (!suppliedToken || !adminBootstrapTokenInput || !adminSetupForm ||
      !adminSetupNameInput || !adminSetupLoginInput || !adminSetupPasswordInput) {
    adminSetupAvailable = false;
    if (adminSetupForm) adminSetupForm.hidden = true;
    if (adminSetupMessage) adminSetupMessage.textContent =
      "В ссылке нет действительного кода приглашения. Попроси владельца SKY создать новую ссылку.";
    return;
  }

  adminInvitationToken = suppliedToken;
  adminBootstrapTokenInput.value = suppliedToken;
  if (suppliedLogin) {
    adminSetupLoginInput.value = suppliedLogin;
    adminSetupLoginInput.readOnly = true;
  }
  adminSetupNameInput.readOnly = true;
  if (adminSetupMessage) adminSetupMessage.textContent = "Проверяем приглашение…";

  try {
    const invitation = await adminAuthFlow.inspectInvitation(suppliedToken);
    adminSetupNameInput.value = invitation.displayName;
    adminSetupAvailable = true;
    adminSetupForm.hidden = false;
    const roleLabel = adminRoleLabel(invitation.role);
    if (adminSetupMessage) {
      adminSetupMessage.textContent =
        "Приглашение действительно: роль «" + roleLabel + "», срок до " +
        adminDate(invitation.expiresAt) + ". Введи логин из приглашения и придумай пароль.";
    }
  } catch (error) {
    adminSetupAvailable = false;
    adminSetupForm.hidden = true;
    if (adminSetupMessage) {
      adminSetupMessage.textContent = "Приглашение недействительно или истекло: " + publicError(error);
    }
  }
}

async function bootstrapApplication(): Promise<void> {
  busy = true;
  try {
    prepareAdminLoginPortal();
    await prepareAdminSetupPortal();
    await prepareAdminInvitationPortal();
    await refreshAuthAvailability();
    if (adminPortalMode !== "setup" && adminPortalMode !== "register") await restoreRememberedSession();
  } finally {
    busy = false;
    setAvailability(canRegister, canLogin);
  }
}

async function refreshAuthAvailability(): Promise<void> {
  const opaquePinned = isOpaqueClientConfigured();
  try {
    const status = await authApi.getStatus();
    const availability = getAuthAvailability(status, opaquePinned);
    setAvailability(availability.canRegister, availability.canLogin);

    if (availability.reason === "opaque_key_unpinned") {
      setStatus("Авторизация закрыта: публичный ключ OPAQUE-сервера ещё не закреплён в сборке.", "locked");
      if (footerState) footerState.textContent = "Ожидается закрепление ключа сервера";
      return;
    }

    if (availability.reason === "server_not_configured") {
      setStatus("Сервер авторизации ещё не настроен. Регистрация и вход остаются выключенными.", "locked");
      if (footerState) footerState.textContent = "Ожидается настройка сервера";
      return;
    }

    if (availability.reason === "features_disabled") {
      setStatus("Сервер отвечает, но функции входа и регистрации ещё не включены.", "online");
      if (footerState) footerState.textContent = "Функции пока закрыты";
      return;
    }

    setStatus("Защищённая авторизация настроена.", "online");
    if (footerState) footerState.textContent = "Авторизация доступна";
  } catch {
    setAvailability(false, false);
    setStatus("Сервер пока недоступен. Интерфейс работает в предварительном режиме.", "offline");
    if (footerState) footerState.textContent = "Сервер недоступен";
  }
}

for (const button of tabButtons) {
  button.addEventListener("click", () => {
    const tab = button.dataset.tab;
    if (tab === "login" || tab === "register" || tab === "recoveryInfo") {
      showTab(tab);
    }
  });
}

for (const button of settingsSectionButtons) {
  button.addEventListener("click", () => {
    const section = button.dataset.settingsTarget;
    if (section === "account" || section === "chats" || section === "privacy" || section === "notifications" ||
        section === "storage" || section === "devices" || section === "language") showSettingsSection(section);
  });
}
settingsLanguageSelect?.addEventListener("change", () => {
  const value = settingsLanguageSelect.value;
  if (value !== "ru" && value !== "en" && value !== "de" && value !== "tr" && value !== "zh") return;
  activeSkyLanguage = value;
  saveSkyLanguage(activeSkyLanguage);
  applySkyLanguage(activeSkyLanguage);
  syncBotViewNavigation();
});
settingsNotificationButton?.addEventListener("click", async () => {
  if (androidNativePushPlugin) {
    try {
      const current = await androidNativePushPlugin.getNotificationPermission();
      if (!current.configured) {
        syncSettingsNotificationStatus();
        return;
      }
      const result = await androidNativePushPlugin.requestNotificationPermission();
      if (result.granted) {
        await syncAndroidPushToken();
      }
    } catch (error) {
      if (settingsNotificationStatus) {
        settingsNotificationStatus.textContent = "Не удалось включить уведомления: " + publicError(error);
      }
    } finally {
      syncSettingsNotificationStatus();
    }
    return;
  }
  if (!("Notification" in window)) return syncSettingsNotificationStatus();
  try { await Notification.requestPermission(); } finally { syncSettingsNotificationStatus(); }
});
for (const button of mainNavButtons) {
  button.addEventListener("click", () => {
    const view = button.dataset.mainNav;
    if (view === "chats") {
      closeConversation();
      setActiveChatCategory("all");
      showMainView("chats");
    } else if (view === "contacts" || view === "calls" || view === "profile") {
      showMainView(view);
    } else if (view === "admin" && activeAccountRole !== "user") {
      showMainView("admin");
      setAdminPanel("overview");
      refreshAdminPanelAccess();
      void refreshAdminPanel();
    }
  });
}


const contactForm = document.querySelector<HTMLFormElement>("#contact-add-form");
const contactInput = document.querySelector<HTMLInputElement>("#contact-sky-id");
const contactMessage = document.querySelector<HTMLElement>("#contact-message");
const contactList = document.querySelector<HTMLElement>("#contact-list");
const contactAddOpenButton = document.querySelector<HTMLButtonElement>("#contact-add-open");
const contactSearchForm = document.querySelector<HTMLFormElement>("#contact-search-form");
const contactSearchInput = document.querySelector<HTMLInputElement>("#contact-search-public-id");
const contactSearchSubmit = document.querySelector<HTMLButtonElement>("#contact-search-submit");
const contactSearchStatus = document.querySelector<HTMLElement>("#contact-search-status");
const contactProfileStatus = document.querySelector<HTMLElement>("#contact-profile-status");
const contactProfileName = document.querySelector<HTMLElement>("#contact-profile-name");
const contactProfileAvatar = document.querySelector<HTMLElement>("#contact-profile-avatar");
const contactProfileId = document.querySelector<HTMLElement>("#contact-profile-id");
const contactProfileIdCopy = document.querySelector<HTMLElement>("#contact-profile-id-copy");
const contactProfileQr = document.querySelector<HTMLElement>("#contact-profile-qr-code");
const contactProfileVerified = document.querySelector<HTMLElement>("#contact-profile-verified");
const contactProfileAliasNote = document.querySelector<HTMLElement>("#contact-profile-alias-note");
const contactProfileMessageButton = document.querySelector<HTMLButtonElement>("#contact-profile-message");
const contactProfileAddButton = document.querySelector<HTMLButtonElement>("#contact-profile-add");
const profileMenuTrigger = document.querySelector<HTMLButtonElement>("#profile-menu-trigger");
const profileActionsMenu = document.querySelector<HTMLElement>("#profile-actions-menu");
let activeContactProfile: ContactProfile | null = null;
let sharedProfileLinkHandled = false;

const userReportForm = document.querySelector<HTMLFormElement>("#user-report-form");
const userReportSkyId = document.querySelector<HTMLInputElement>("#user-report-sky-id");
const userReportCategory = document.querySelector<HTMLSelectElement>("#user-report-category");
const userReportDetails = document.querySelector<HTMLTextAreaElement>("#user-report-details");
const userReportStatus = document.querySelector<HTMLElement>("#user-report-status");
const conversationList = document.querySelector<HTMLElement>("#conversation-list");
const botOwnerStudio = document.querySelector<HTMLElement>("#bot-owner-studio");
const botCreateForm = document.querySelector<HTMLFormElement>("#bot-create-form");
const botCreateName = document.querySelector<HTMLInputElement>("#bot-create-name");
const botCreateUsername = document.querySelector<HTMLInputElement>("#bot-create-username");
const botCreateDescription = document.querySelector<HTMLTextAreaElement>("#bot-create-description");
const botCreateCommands = document.querySelector<HTMLInputElement>("#bot-create-commands");
const botCreateVisibility = document.querySelector<HTMLSelectElement>("#bot-create-visibility");
const botCreateSubmit = document.querySelector<HTMLButtonElement>("#bot-create-submit");
const botOwnerStatus = document.querySelector<HTMLElement>("#bot-owner-status");
const botTokenReveal = document.querySelector<HTMLElement>("#bot-token-reveal");
const botTokenValue = document.querySelector<HTMLElement>("#bot-token-value");
const botTokenCopy = document.querySelector<HTMLButtonElement>("#bot-token-copy");
const botTokenHide = document.querySelector<HTMLButtonElement>("#bot-token-hide");
const myBotsList = document.querySelector<HTMLElement>("#my-bots-list");
const myBotsRefreshButton = document.querySelector<HTMLButtonElement>("#my-bots-refresh");
const botDirectoryNote = document.querySelector<HTMLElement>("#bot-directory-note");
const botConversationPreview = document.querySelector<HTMLElement>("#bot-conversation-preview");
const botConversationBackButton = document.querySelector<HTMLButtonElement>("#bot-conversation-back");
const botConversationTitle = document.querySelector<HTMLElement>("#bot-conversation-title");
const botConversationAvatar = document.querySelector<HTMLElement>("#bot-conversation-avatar");
const botMessageHistory = document.querySelector<HTMLElement>("#bot-message-history");
const botChatStatus = document.querySelector<HTMLElement>("#bot-chat-status");
const botMessageForm = document.querySelector<HTMLFormElement>("#bot-message-form");
const botMessageInput = document.querySelector<HTMLTextAreaElement>("#bot-message-input");
const botMessageSend = document.querySelector<HTMLButtonElement>("#bot-message-send");
const groupCategoryButton = document.querySelector<HTMLButtonElement>('#chat-category-tabs [data-chat-category="groups"]');
const groupRailButton = document.querySelector<HTMLButtonElement>("[data-rail-groups]");
const groupCreateToggle = document.querySelector<HTMLButtonElement>("#group-create-toggle");
const groupCreateForm = document.querySelector<HTMLFormElement>("#group-create-form");
const groupCreateName = document.querySelector<HTMLInputElement>("#group-create-name");
const groupCreateMember = document.querySelector<HTMLSelectElement>("#group-create-member");
const groupCreateSubmit = document.querySelector<HTMLButtonElement>("#group-create-submit");
const groupCreateCancel = document.querySelector<HTMLButtonElement>("#group-create-cancel");
const groupCreateHelp = document.querySelector<HTMLElement>("#group-create-help");
const groupCreateStatus = document.querySelector<HTMLElement>("#group-create-status");
const groupMembersPanel = document.querySelector<HTMLElement>("#group-members-panel");
const groupLinkJoinForm = document.querySelector<HTMLFormElement>("#group-link-join-form");
const groupLinkJoinSubmit = document.querySelector<HTMLButtonElement>("#group-link-join-submit");
const groupLinkJoinStatus = document.querySelector<HTMLElement>("#group-link-join-status");
const groupInviteLinkPanel = document.querySelector<HTMLElement>("#group-invite-link-panel");
const groupInviteLinkExpiry = document.querySelector<HTMLSelectElement>("#group-invite-link-expiry");
const groupInviteLinkCreate = document.querySelector<HTMLButtonElement>("#group-invite-link-create");
const groupInviteLinkValue = document.querySelector<HTMLInputElement>("#group-invite-link-value");
const groupInviteLinkActions = document.querySelector<HTMLElement>("#group-invite-link-actions");
const groupInviteLinkCopy = document.querySelector<HTMLButtonElement>("#group-invite-link-copy");
const groupInviteLinkRevoke = document.querySelector<HTMLButtonElement>("#group-invite-link-revoke");
const groupInviteLinkStatus = document.querySelector<HTMLElement>("#group-invite-link-status");
const groupJoinRequestsPanel = document.querySelector<HTMLElement>("#group-join-requests-panel");
const groupJoinRequestsList = document.querySelector<HTMLElement>("#group-join-requests-list");
const groupJoinRequestsStatus = document.querySelector<HTMLElement>("#group-join-requests-status");
const groupRenameForm = document.querySelector<HTMLFormElement>("#group-rename-form");
const groupRenameInput = document.querySelector<HTMLInputElement>("#group-rename-name");
const groupRenameSubmit = document.querySelector<HTMLButtonElement>("#group-rename-submit");
const groupRenameStatus = document.querySelector<HTMLElement>("#group-rename-status");
const groupDescriptionText = document.querySelector<HTMLElement>("#group-description-text");
const groupDescriptionForm = document.querySelector<HTMLFormElement>("#group-description-form");
const groupDescriptionInput = document.querySelector<HTMLTextAreaElement>("#group-description-input");
const groupDescriptionSubmit = document.querySelector<HTMLButtonElement>("#group-description-submit");
const groupDescriptionStatus = document.querySelector<HTMLElement>("#group-description-status");
const groupMembersRefresh = document.querySelector<HTMLButtonElement>("#group-members-refresh");
const groupMembersStatus = document.querySelector<HTMLElement>("#group-members-status");
const groupMembersList = document.querySelector<HTMLElement>("#group-members-list");
const groupMemberAddForm = document.querySelector<HTMLFormElement>("#group-member-add-form");
const groupMemberAddSelect = document.querySelector<HTMLSelectElement>("#group-member-add-select");
const groupMemberAddSubmit = document.querySelector<HTMLButtonElement>("#group-member-add-submit");
const chatCategoryButtons = [...document.querySelectorAll<HTMLButtonElement>("#chat-category-tabs [data-chat-category]")];
let loadedBots: BotDirectoryEntry[] = [];
let loadedBotChats: BotChatSummary[] = [];
let loadedOwnedBots: OwnedBotEntry[] = [];
let lastRevealedBotToken: string | null = null;
let activeBotChat: BotChatSummary | null = null;
let botMessagePollingTimer: number | null = null;
let botDirectoryRefreshSequence = 0;
let botMessageBusy = false;
// First-party BotFather is a built-in chat surface; its dialog is isolated from bot API chats.
type BotFatherFlowState =
  | { step: "idle" }
  | { step: "name" }
  | { step: "username"; name: string }
  | { step: "description"; name: string; username: string }
  | { step: "visibility"; name: string; username: string; description: string };
type BotFatherChatMessage = {
  id: number;
  sender: "user" | "bot";
  text: string;
  date: number;
  token?: string;
};
let activeBotFather = false;
let botFatherFlow: BotFatherFlowState = { step: "idle" };
let botFatherMessages: BotFatherChatMessage[] = [];
let botFatherMessageSequence = 0;
const BOT_CHAT_PRIVACY_NOTE = "Этот диалог не является сквозно зашифрованным. Текст хранится на сервере SKY и передаётся боту; его могут читать владелец бота и операторы сервиса с доступом к серверным данным. Не отправляй пароли, коды и личные секреты.";
const BOT_FATHER_PRIVACY_NOTE = "Официальный BotFather SKY. Токен позволяет управлять твоим ботом: сохрани его в менеджере секретов и никому не пересылай. BotFather показывает новый токен только один раз.";
function syncBotViewNavigation(): void {
  if (botPlatformTabs) botPlatformTabs.hidden = activeChatCategory !== "bots";
  for (const button of botViewButtons) {
    const active = button.dataset.botView === activeBotView;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  }
  if (botOwnerStudio) botOwnerStudio.hidden = activeChatCategory !== "bots" || activeBotView !== "manage";
  if (conversationList) conversationList.hidden = activeChatCategory === "bots" && activeBotView === "manage";
  if (botDirectoryNote) botDirectoryNote.hidden = activeChatCategory !== "bots" || activeBotView === "manage";
  if (contactAddOpenButton) contactAddOpenButton.hidden = activeChatCategory === "bots";
  if (chatListTitle && activeChatCategory === "bots") {
    const titleKey = activeBotView === "catalog" ? "bot.title.catalog" : activeBotView === "chats" ? "bot.title.chats" : "bot.title.manage";
    chatListTitle.textContent = translateSkyText(titleKey, activeSkyLanguage);
  } else if (chatListTitle) {
    chatListTitle.textContent = translateSkyText("chatList.title", activeSkyLanguage);
  }
  if (chatListSubtitle && activeChatCategory === "bots") {
    const subtitleKey = activeBotView === "catalog"
      ? "bot.subtitle.catalog"
      : activeBotView === "chats" ? "bot.subtitle.chats" : "bot.subtitle.manage";
    chatListSubtitle.textContent = translateSkyText(subtitleKey, activeSkyLanguage);
  } else if (chatListSubtitle) {
    chatListSubtitle.textContent = translateSkyText("chatList.subtitle", activeSkyLanguage);
  }
}
function setActiveBotView(view: "catalog" | "chats" | "manage"): void {
  activeBotView = view;
  syncBotViewNavigation();
  if (activeChatCategory === "bots") void refreshBotSection();
}
for (const button of botViewButtons) {
  button.addEventListener("click", () => {
    const view = button.dataset.botView;
    if (view === "catalog" || view === "chats" || view === "manage") setActiveBotView(view);
  });
}
let groupConversationsAvailable = false;
let loadedConversations: ConversationEntry[] = [];
let activeStoryAuthorPublicIds = new Set<string>();
let loadedContacts: ContactEntry[] = [];
let acceptedContacts: ContactEntry[] = [];
let groupCreationBusy = false;
let groupMemberAddBusy = false;
let groupRenameBusy = false;
let groupRenameDirty = false;
let groupDescriptionBusy = false;
let groupDescriptionDirty = false;
let activeGroupInviteLinkId: string | null = null;
let activeGroupInviteLinkConversationId: string | null = null;
let activeGroupInviteLinkUrl: string | null = null;
const groupInviteLinkMemory = new Map<string, { inviteLinkId: string; inviteUrl: string }>();
let groupInviteLinkBusy = false;
let groupMembersRequestSequence = 0;
let activeGroupMembersResult: Awaited<ReturnType<typeof messagingApi.groupMembers>> | null = null;
let activeGroupPendingRejoin = false;
let activeGroupRosterVerified = false;
let groupDetailsExpanded = false;
const automaticGroupInvitationInFlight = new Set<string>();
const automaticGroupInvitationRetryAt = new Map<string, number>();
const groupDeviceJoinInFlight = new Set<string>();
const directDeviceJoinInFlight = new Set<string>();
const backgroundGroupInvitationRetryTimers = new Map<string, number>();
const backgroundGroupInvitationTasks = new Map<string, Promise<void>>();
const backgroundDirectDeviceInvitationTasks = new Map<string, Promise<void>>();
const automaticMlsGroupInitializationInFlight = new Set<string>();
const pendingGroupInviteCheckedAt = new Map<string, number>();
const groupMemberSelections = new Map<string, string>();
const groupMemberDisplayNames = new Map<string, Map<string, string>>();
const groupMemberAvatarVersions = new Map<string, Map<string, number | null>>();
const groupMemberVerified = new Map<string, Map<string, boolean>>();

function updateGroupMemberAddSubmitState(): void {
  if (!groupMemberAddSubmit) return;
  const hasSelectedContact = Boolean(groupMemberAddSelect?.value);
  const state = activeGroupMembersResult;
  const canInvite = Boolean(state?.canInvite && state.isCreatorDevice);
  groupMemberAddSubmit.disabled = !canInvite || groupMemberAddBusy || !hasSelectedContact;
}

groupMemberAddSelect?.addEventListener("change", () => {
  const conversationId = activeConversationId;
  if (conversationId && groupMemberAddSelect) {
    const selectedMemberPublicId = groupMemberAddSelect.value;
    if (selectedMemberPublicId) {
      groupMemberSelections.set(conversationId, selectedMemberPublicId);
    } else {
      groupMemberSelections.delete(conversationId);
    }
  }
  updateGroupMemberAddSubmitState();
});

interface PendingGroupCreation {
  conversationId: string;
  groupName: string;
  memberPublicId: string;
}

let pendingGroupCreation: PendingGroupCreation | null = null;
let pendingGroupCreationAccountId: string | null = null;

function pendingGroupCreationStorageKey(accountPublicId: string): string {
  return "sky.pending-group-creation.v1:" + accountPublicId;
}

function restorePendingGroupCreationForActiveAccount(): void {
  const accountPublicId = activeAccountPublicId;
  if (!accountPublicId || pendingGroupCreationAccountId === accountPublicId) return;

  pendingGroupCreationAccountId = accountPublicId;
  pendingGroupCreation = null;
  try {
    const serialized = sessionStorage.getItem(pendingGroupCreationStorageKey(accountPublicId));
    if (!serialized) return;
    const value: unknown = JSON.parse(serialized);
    if (!value || typeof value !== "object") return;
    const record = value as Record<string, unknown>;
    const validConversationId = typeof record.conversationId === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu
        .test(record.conversationId);
    const validGroupName = typeof record.groupName === "string" &&
      Array.from(record.groupName.trim()).length >= 1 &&
      Array.from(record.groupName.trim()).length <= 64;
    const validMemberId = typeof record.memberPublicId === "string" &&
      /^(1|[0-9]{9})$/u.test(record.memberPublicId);
    if (validConversationId && validGroupName && validMemberId) {
      pendingGroupCreation = {
        conversationId: record.conversationId as string,
        groupName: (record.groupName as string).trim(),
        memberPublicId: record.memberPublicId as string,
      };
    }
  } catch {
    // Session storage is optional; the in-memory retry remains available.
  }
}

function persistPendingGroupCreation(accountPublicId: string, pending: PendingGroupCreation): void {
  try {
    sessionStorage.setItem(pendingGroupCreationStorageKey(accountPublicId), JSON.stringify(pending));
  } catch {
    // The operation still remains retryable in memory for this page session.
  }
}

function clearPendingGroupCreation(accountPublicId: string): void {
  try {
    sessionStorage.removeItem(pendingGroupCreationStorageKey(accountPublicId));
  } catch {
    // The operation is also cleared from memory; stale storage is validated on next load.
  }
  if (pendingGroupCreationAccountId === accountPublicId) {
    pendingGroupCreation = null;
    pendingGroupCreationAccountId = accountPublicId;
  }
}

function filterMessengerLists(rawQuery: string): void {
  const query = rawQuery.trim().toLocaleLowerCase();
  for (const button of conversationList?.querySelectorAll<HTMLButtonElement>("button.conversation-button") ?? []) {
    button.hidden = query.length > 0 && !(button.textContent ?? "").toLocaleLowerCase().includes(query);
  }
  for (const item of contactList?.querySelectorAll<HTMLElement>(".messenger-item") ?? []) {
    item.hidden = query.length > 0 && !(item.textContent ?? "").toLocaleLowerCase().includes(query);
  }
}

function setMainSearchOpen(open: boolean): void {
  if (!messengerTopbar || !mainSearchToggle) return;
  const chatsPanel = mainViewPanels.find((panel) => panel.dataset.mainView === "chats");
  const conversationPanel = document.querySelector<HTMLElement>("#conversation-preview");
  const shouldOpen = open && Boolean(chatsPanel && !chatsPanel.hidden) &&
    Boolean(!conversationPanel || conversationPanel.hidden);
  messengerTopbar.classList.toggle("search-open", shouldOpen);
  mainSearchToggle.setAttribute("aria-expanded", String(shouldOpen));
  mainSearchToggle.setAttribute(
    "aria-label",
    shouldOpen ? "Закрыть поиск по чатам и контактам" : "Открыть поиск по чатам и контактам",
  );
  mainSearchToggle.title = shouldOpen ? "Закрыть поиск" : "Поиск по чатам и контактам";
  if (shouldOpen) {
    window.requestAnimationFrame(() => mainSearchInput?.focus());
    return;
  }
  if (mainSearchInput) {
    mainSearchInput.value = "";
    if (document.activeElement === mainSearchInput) mainSearchInput.blur();
  }
  filterMessengerLists("");
}

mainSearchToggle?.addEventListener("click", () => {
  setMainSearchOpen(!messengerTopbar?.classList.contains("search-open"));
});

mainSearchInput?.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  setMainSearchOpen(false);
  mainSearchToggle?.focus();
});

mainSearchInput?.addEventListener("input", () => {
  filterMessengerLists(mainSearchInput.value);
});

// Android's system Back key can dismiss the soft keyboard without blurring the
// focused input. Close the compact search as soon as the visual viewport grows
// back to its keyboard-hidden height.
let searchViewportMaxHeight = Math.max(
  window.visualViewport?.height ?? 0,
  window.innerHeight,
);
let searchKeyboardWasVisible = false;

function handleSearchViewportResize(): void {
  const currentHeight = Math.min(
    window.visualViewport?.height ?? window.innerHeight,
    window.innerHeight,
  );
  const isSearchOpen = Boolean(messengerTopbar?.classList.contains("search-open"));

  if (!isSearchOpen) {
    searchKeyboardWasVisible = false;
    searchViewportMaxHeight = Math.max(searchViewportMaxHeight, currentHeight);
    return;
  }

  if (currentHeight < searchViewportMaxHeight * 0.78) {
    searchKeyboardWasVisible = true;
    return;
  }

  if (searchKeyboardWasVisible && currentHeight > searchViewportMaxHeight * 0.9) {
    searchKeyboardWasVisible = false;
    setMainSearchOpen(false);
    searchViewportMaxHeight = currentHeight;
  }
}

window.visualViewport?.addEventListener("resize", handleSearchViewportResize);
window.addEventListener("resize", handleSearchViewportResize);
window.addEventListener("orientationchange", () => {
  searchKeyboardWasVisible = false;
  searchViewportMaxHeight = Math.max(
    window.visualViewport?.height ?? 0,
    window.innerHeight,
  );
});
const conversationPreview = document.querySelector<HTMLElement>("#conversation-preview");
const conversationTitle = document.querySelector<HTMLElement>("#conversation-title");
const conversationSubtitle = document.querySelector<HTMLElement>("#conversation-subtitle");
const conversationAvatar = document.querySelector<HTMLButtonElement>("#conversation-avatar");
const conversationHeaderActions = document.querySelector<HTMLElement>(".conversation-header-actions");
const audioCallButton = document.querySelector<HTMLButtonElement>("#conversation-audio-call");
const videoCallButton = document.querySelector<HTMLButtonElement>("#conversation-video-call");
const callOpenChatsButton = document.querySelector<HTMLButtonElement>("#call-open-chats");
const callHistoryList = document.querySelector<HTMLElement>("#call-history-list");
const callController = new WebRtcCallController({
  dialog: callDialog,
  isConnected() {
    return Boolean(liveSocket && liveSocket.readyState === WebSocket.OPEN);
  },
  async getIceConfiguration() {
    const response = await fetch("/api/v1/calls/ice-servers", {
      method: "GET",
      credentials: "same-origin",
      headers: { Accept: "application/json" },
      cache: "no-store",
    });
    const body = await response.json() as {
      iceServers?: RTCIceServer[];
      relayAvailable?: boolean;
      expiresAt?: number;
      error?: string;
    };
    if (!response.ok || !Array.isArray(body.iceServers) || body.iceServers.length === 0) {
      throw new Error(body.error === "turn_relay_unavailable"
        ? "Сервер ретрансляции звонков пока не готов. Обнови страницу через минуту."
        : "Не удалось получить настройки защищённого звонка. Войди в SKY заново.");
    }
    return {
      iceServers: body.iceServers,
      relayAvailable: body.relayAvailable === true,
      expiresAt: typeof body.expiresAt === "number" ? body.expiresAt : 0,
    };
  },
  sendSignal(signal) {
    if (!liveSocket || liveSocket.readyState !== WebSocket.OPEN) return false;
    liveSocket.send(JSON.stringify(signal));
    return true;
  },
  onCallHistory(entry) {
    saveCallHistoryEntry(entry);
  },
  // Browser-to-browser keeps the default all-candidates policy. The native
  // Android APK temporarily tests TURN-only routing against its failed ICE path.
  iceTransportPolicy: isSkyNativeAndroidApp ? "relay" : "all",
});
function callHistoryStorageKey(): string | null {
  // The live signaling identity remains authoritative during a call even if
  // the account screen is transitioning or its local identity is being refreshed.
  const accountPublicId = activeAccountPublicId || liveAccountPublicId;
  return accountPublicId ? "sky.call-history.v1:" + accountPublicId : null;
}

function readCallHistoryEntries(): CallHistoryEntry[] {
  const key = callHistoryStorageKey();
  if (!key) return [];
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is CallHistoryEntry => {
      if (!entry || typeof entry !== "object") return false;
      const value = entry as Partial<CallHistoryEntry>;
      return typeof value.id === "string" && typeof value.peerName === "string" &&
        typeof value.conversationId === "string" &&
        (value.direction === "incoming" || value.direction === "outgoing") &&
        (value.media === "audio" || value.media === "video") &&
        ["completed", "missed", "no-answer", "declined", "cancelled", "failed"].includes(String(value.status)) &&
        typeof value.startedAt === "number" && Number.isFinite(value.startedAt) &&
        typeof value.finishedAt === "number" && Number.isFinite(value.finishedAt) &&
        typeof value.durationSeconds === "number" && Number.isFinite(value.durationSeconds);
    }).slice(0, 100);
  } catch {
    return [];
  }
}

function formatCallDuration(seconds: number): string {
  const value = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(value / 60);
  const remainder = value % 60;
  return String(minutes).padStart(2, "0") + ":" + String(remainder).padStart(2, "0");
}

function callHistoryOutcome(entry: CallHistoryEntry): string {
  switch (entry.status) {
    case "completed":
      return (entry.direction === "outgoing" ? "Исходящий" : "Входящий") + " · " + formatCallDuration(entry.durationSeconds);
    case "missed": return "Пропущенный вызов";
    case "no-answer": return "Нет ответа";
    case "declined": return "Отклонён";
    case "cancelled": return "Отменён";
    case "failed": return "Не состоялся";
  }
}

function renderCallHistory(): void {
  if (!callHistoryList) return;
  const entries = readCallHistoryEntries().sort((left, right) => right.startedAt - left.startedAt);
  callHistoryList.replaceChildren();
  if (!entries.length) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = "Здесь пока нет звонков. История появится после первого вызова.";
    callHistoryList.append(empty);
    return;
  }
  for (const entry of entries) {
    const row = document.createElement("article");
    const missed = entry.status === "missed" || entry.status === "no-answer";
    row.className = "call-history-item" + (missed ? " is-missed" : "");
    const icon = document.createElement("span");
    icon.className = "call-history-icon";
    icon.textContent = entry.direction === "outgoing" ? "↗" : "↙";
    icon.setAttribute("aria-hidden", "true");
    const details = document.createElement("div");
    details.className = "call-history-details";
    const name = document.createElement("strong");
    name.className = "call-history-name";
    name.textContent = entry.peerName || "Пользователь SKY";
    const outcome = document.createElement("span");
    outcome.className = "call-history-outcome";
    outcome.textContent = callHistoryOutcome(entry) + " · " + (entry.media === "video" ? "Видео" : "Аудио");
    const time = document.createElement("time");
    time.className = "call-history-time";
    time.dateTime = new Date(entry.startedAt).toISOString();
    time.textContent = new Date(entry.startedAt).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
    details.append(name, outcome);
    row.append(icon, details, time);
    callHistoryList.append(row);
  }
}

function saveCallHistoryEntry(entry: CallHistoryEntry): void {
  const key = callHistoryStorageKey();
  if (!key) {
    console.warn("[SKY calls] Call history was not saved: no active account identity.");
    return;
  }
  const entries = readCallHistoryEntries().filter((item) => item.id !== entry.id);
  entries.unshift(entry);
  try {
    localStorage.setItem(key, JSON.stringify(entries.slice(0, 100)));
  } catch (error) {
    // Keep storage failures visible during Android WebView diagnostics instead of silently dropping calls.
    console.warn("[SKY calls] Could not persist local call history:", error);
  }
  renderCallHistory();
}

function startConversationCall(media: "audio" | "video"): void {
  const conversation = activeConversation;
  if (!conversation || conversation.kind !== "direct") return;
  void callController.start(
    conversation.conversation_uuid,
    conversation.other_display_name || "Собеседник SKY",
    media,
  );
}
audioCallButton?.addEventListener("click", () => startConversationCall("audio"));
videoCallButton?.addEventListener("click", () => startConversationCall("video"));
callOpenChatsButton?.addEventListener("click", () => showMainView("chats"));
const conversationBackButton = document.querySelector<HTMLButtonElement>("#conversation-back-button");
const chatEmptyPanel = document.querySelector<HTMLElement>("#chat-empty-panel");
const groupInfoTrigger = document.querySelector<HTMLElement>("#group-info-trigger");
const messengerApp = document.querySelector<HTMLElement>(".messenger-app");
const messageHistory = document.querySelector<HTMLElement>("#message-history");
messageHistory?.addEventListener("click", (event) => {
  const target = event.target instanceof Element ? event.target : null;
  const profileButton = target?.closest<HTMLButtonElement>("[data-group-author-public-id]");
  const publicId = profileButton?.dataset.groupAuthorPublicId;
  if (!publicId || !/^(?:1|[0-9]{9})$/u.test(publicId) || publicId === activeAccountPublicId) return;
  void showContactProfile(publicId).catch((error) => {
    setMlsMessageStatus(publicError(error), "error");
  });
});
const mlsSetupStatus = document.querySelector<HTMLElement>("#mls-setup-status");
const mlsSetupPanel = document.querySelector<HTMLElement>("#mls-setup-panel");
const mlsKeyPackageList = document.querySelector<HTMLElement>("#mls-key-package-list");
const mlsSetupActions = document.querySelector<HTMLElement>(".mls-setup-actions");
const mlsPublishButton = document.querySelector<HTMLButtonElement>("#mls-publish-key-package");
const mlsRefreshPackagesButton = document.querySelector<HTMLButtonElement>("#mls-refresh-key-packages");
const mlsSyncButton = document.querySelector<HTMLButtonElement>("#mls-sync-inbox");
const mlsMessageForm = document.querySelector<HTMLFormElement>("#mls-message-form");
const mlsMessageInput = document.querySelector<HTMLTextAreaElement>("#mls-message-input");
const mlsMessageSend = document.querySelector<HTMLButtonElement>("#mls-message-send");
const mlsMessageStatus = document.querySelector<HTMLElement>("#mls-message-status");
const mlsVoiceRecordButton = document.querySelector<HTMLButtonElement>("#mls-voice-record");
const mlsVoiceStatus = document.querySelector<HTMLElement>("#mls-voice-status");
const mlsVoicePreview = document.querySelector<HTMLElement>("#mls-voice-preview");

function bindEnterToSubmit(
  input: HTMLTextAreaElement | null,
  form: HTMLFormElement | null,
): void {
  if (!input || !form) return;
  input.addEventListener("keydown", (event: KeyboardEvent) => {
    if (
      event.key !== "Enter" ||
      event.shiftKey ||
      event.isComposing ||
      event.keyCode === 229 ||
      event.repeat
    ) return;
    event.preventDefault();
    form.requestSubmit();
  });
}

bindEnterToSubmit(mlsMessageInput, mlsMessageForm);
bindEnterToSubmit(botMessageInput, botMessageForm);

function setMlsMessageStatus(
  message: string,
  tone: "info" | "error" = "info",
): void {
  if (!mlsMessageStatus) return;
  mlsMessageStatus.textContent = message;
  mlsMessageStatus.classList.toggle("is-error", tone === "error");
  mlsMessageStatus.classList.toggle("show-error", tone === "error");
  if (tone === "error") mlsMessageStatus.title = message;
  else mlsMessageStatus.removeAttribute("title");
}

let acceptedContactDirections = new Map<string, ContactEntry["direction"]>();

function clearRestoredHistoryMessages(): void {
  wipeMlsHistoryArchiveMap(restoredHistoryMessages);
  restoredHistoryMessages = new Map();
}

function replaceRestoredHistoryMessages(records: MlsHistoryArchiveRecord[]): number {
  const next = decodeMlsHistoryArchiveMessages(records);
  clearRestoredHistoryMessages();
  restoredHistoryMessages = next;
  let count = 0;
  for (const messages of next.values()) count += messages.length;
  return count;
}

function appendText(parent: HTMLElement, tag: string, text: string, className = ""): HTMLElement {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  parent.append(element);
  return element;
}

function updateHistoryBackupControls(): void {
  const ready = Boolean(accountMasterKey && activeDeviceSession) && !historyBackupBusy;
  if (historyBackupSaveButton) historyBackupSaveButton.disabled = !ready;
  if (historyBackupDownloadButton) historyBackupDownloadButton.disabled = !ready;
  if (historyBackupBusy || !historyBackupStatus) return;
  if (!accountMasterKey) {
    historyBackupStatus.textContent = "Войди в аккаунт, чтобы управлять резервной копией.";
  } else if (!activeDeviceSession) {
    historyBackupStatus.textContent = "Для резервной копии нужно подтверждённое криптографическое устройство.";
  }
}

historyBackupSaveButton?.addEventListener("click", async () => {
  const session = activeDeviceSession;
  const masterKey = accountMasterKey;
  if (!session || !masterKey || historyBackupBusy) return;

  historyBackupBusy = true;
  if (historyBackupStatus) historyBackupStatus.textContent = "Шифруем завершённую историю и загружаем зашифрованную копию…";
  updateHistoryBackupControls();

  try {
    const result = await mlsHistoryBackupApi.upload({
      session,
      vault: mlsStateVault,
      masterKey,
      archiveStore: historyBackupArchiveStore,
      pendingUploadStore: historyBackupArchiveStore,
    });
    if (historyBackupStatus) {
      historyBackupStatus.textContent = result.cachedLocally
        ? `Резервная копия сохранена. Ревизия ${result.revision}; локальный зашифрованный кэш обновлён.`
        : `Ревизия ${result.revision} сохранена на сервере. Локальный кэш не обновлён, но серверная копия доступна.`;
    }
  } catch (error) {
    if (historyBackupStatus) {
      historyBackupStatus.textContent = "Не удалось создать резервную копию: " + publicError(error);
    }
  } finally {
    historyBackupBusy = false;
    updateHistoryBackupControls();
  }
});

historyBackupDownloadButton?.addEventListener("click", async () => {
  const session = activeDeviceSession;
  const masterKey = accountMasterKey;
  if (!session || !masterKey || historyBackupBusy) return;

  historyBackupBusy = true;
  if (historyBackupStatus) historyBackupStatus.textContent =
    "Скачиваем архив, проверяем подпись, контрольные суммы и расшифровку…";
  updateHistoryBackupControls();

  let restoredRecords: MlsHistoryArchiveRecord[] = [];
  try {
    const result = await mlsHistoryBackupApi.download({
      accountPublicId: session.accountPublicId,
      masterKey,
      archiveStore: historyBackupArchiveStore,
    });
    if (!result) {
      if (historyBackupStatus) historyBackupStatus.textContent =
        "На сервере пока нет резервной копии этого аккаунта.";
      return;
    }
    restoredRecords = result.records;
    const messageCount = replaceRestoredHistoryMessages(restoredRecords);
    restoredRecords = [];

    if (historyBackupStatus) {
      historyBackupStatus.textContent = result.cachedLocally
        ? `Архив проверен: ревизия ${result.revision}. В переписки восстановлено сообщений: ${messageCount}; зашифрованная копия сохранена локально.`
        : `Архив проверен: ревизия ${result.revision}. В переписки восстановлено сообщений: ${messageCount}; локальный кэш не обновлён.`;
    }

    const conversationId = activeConversationId;
    if (conversationId) {
      const archived = restoredHistoryMessages.get(conversationId) ?? [];
      if (archived.length > 0) renderMlsMessages(mergeMlsConversationMessages([], archived));
      if (mlsGroupManager) void syncActiveMlsConversation();
    }
  } catch (error) {
    if (historyBackupStatus) {
      historyBackupStatus.textContent = "Не удалось скачать или восстановить архив: " + publicError(error);
    }
  } finally {
    for (const record of restoredRecords) record.payload.fill(0);
    historyBackupBusy = false;
    updateHistoryBackupControls();
  }
});

function updateGroupCreationControls(): void {
  restorePendingGroupCreationForActiveAccount();
  const pending = pendingGroupCreationAccountId === activeAccountPublicId
    ? pendingGroupCreation
    : null;
  if (groupCreateToggle) {
    groupCreateToggle.disabled =
      !groupConversationsAvailable || !activeDeviceSession || groupCreationBusy;
    const label = pending ? "Продолжить создание группы" : "Создать группу";
    groupCreateToggle.setAttribute("aria-label", label);
    groupCreateToggle.title = label;
  }
  if (!groupCreateMember || !groupCreateSubmit) return;

  const previousSelection = groupCreateMember.value;
  groupCreateMember.replaceChildren();
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = acceptedContacts.length
    ? "Выбери подтверждённый контакт"
    : "Нет подтверждённых контактов";
  groupCreateMember.append(placeholder);

  for (const contact of acceptedContacts) {
    const option = document.createElement("option");
    option.value = contact.other_public_id;
    option.textContent = (contact.other_display_name || "Пользователь SKY") +
      " · SKY ID " + contact.other_public_id;
    groupCreateMember.append(option);
  }
  const preferredSelection = pending?.memberPublicId ?? previousSelection;
  if (acceptedContacts.some((contact) => contact.other_public_id === preferredSelection)) {
    groupCreateMember.value = preferredSelection;
  }
  if (groupCreateName) {
    groupCreateName.readOnly = Boolean(pending);
    if (pending) groupCreateName.value = pending.groupName;
  }
  groupCreateMember.disabled = acceptedContacts.length === 0 || groupCreationBusy || Boolean(pending);
  const pendingContactAvailable = !pending ||
    acceptedContacts.some((contact) => contact.other_public_id === pending.memberPublicId);
  groupCreateSubmit.disabled =
    acceptedContacts.length === 0 || groupCreationBusy || !pendingContactAvailable;
  groupCreateSubmit.textContent = pending ? "Повторить создание" : "Создать группу";
  if (groupCreateHelp) {
    groupCreateHelp.textContent = pending
      ? "Предыдущий ответ сервера не получен. Повтори попытку с теми же данными: будет использован прежний ID, чтобы не создать дубликат."
      : acceptedContacts.length
        ? "Выбери первого участника. После создания чат откроется автоматически."
        : "Сначала добавь контакт в разделе «Контакты» и дождись подтверждения запроса.";
  }
  if (pending && groupCreateStatus && !groupCreateStatus.textContent) {
    groupCreateStatus.textContent =
      "Есть незавершённая попытка создания группы. Продолжи её с теми же данными.";
  }
}

let messengerRefreshSequence = 0;

async function openPendingGroupInvitesAutomatically(refreshSequence: number): Promise<void> {
  const accountPublicId = activeAccountPublicId;
  if (!accountPublicId || !mlsGroupManager ||
      document.visibilityState !== "visible" || !navigator.onLine) return;

  for (const conversation of loadedConversations) {
    if (conversation.kind !== "group" ||
        conversation.created_by_public_id === accountPublicId ||
        conversation.conversation_uuid === activeConversationId) continue;

    const lastChecked = pendingGroupInviteCheckedAt.get(conversation.conversation_uuid) ?? 0;
    if (Date.now() - lastChecked < 10_000) continue;
    pendingGroupInviteCheckedAt.set(conversation.conversation_uuid, Date.now());

    try {
      const roster = await messagingApi.groupMembers(conversation.conversation_uuid);
      if (refreshSequence !== messengerRefreshSequence ||
          activeAccountPublicId !== accountPublicId) return;
      if (roster.pendingInvite?.publicId !== accountPublicId) continue;

      showMainView("chats");
      setActiveChatCategory("groups");
      await openConversation(conversation);
      return;
    } catch {
      pendingGroupInviteCheckedAt.delete(conversation.conversation_uuid);
    }
  }

  if (pendingGroupInviteCheckedAt.size > 200) {
    const oldest = pendingGroupInviteCheckedAt.keys().next().value;
    if (oldest !== undefined) pendingGroupInviteCheckedAt.delete(oldest);
  }
}

async function refreshMessenger(): Promise<void> {
  if (!accountMasterKey || !contactList || !conversationList) return;
  const refreshSequence = ++messengerRefreshSequence;
  try {
    const [contacts, conversationResult] = await Promise.all([
      messagingApi.contacts(),
      messagingApi.conversations(),
    ]);
    if (refreshSequence !== messengerRefreshSequence || !accountMasterKey) return;
    loadedContacts = contacts;
    acceptedContacts = contacts.filter((contact) => contact.status === "accepted");
    acceptedContactDirections = new Map(
      acceptedContacts.map((contact) => [contact.other_public_id, contact.direction]),
    );
    groupConversationsAvailable = conversationResult.groupFeaturesAvailable;
    if (groupCategoryButton) {
      groupCategoryButton.disabled = !groupConversationsAvailable;
      groupCategoryButton.setAttribute(
        "aria-label",
        groupConversationsAvailable ? "Группы" : "Группы — ожидается настройка тестовой базы",
      );
    }
    if (groupRailButton) {
      groupRailButton.disabled = !groupConversationsAvailable;
      groupRailButton.title = groupConversationsAvailable
        ? "Открыть групповые чаты"
        : "Групповые чаты станут доступны после настройки сервера";
    }
    loadedConversations = conversationResult.conversations;
    updateGroupCreationControls();
    if (!groupConversationsAvailable && activeChatCategory === "groups") {
      setActiveChatCategory("all");
    }
    renderContacts(contacts);
    if (activeChatCategory === "bots") void refreshBotSection();
    else renderConversations(loadedConversations);
    await refreshUnreadConversationBadges();
    if (activeConversation?.kind === "group" && !conversationPreview?.hidden) {
      await refreshGroupMembers(activeConversation.conversation_uuid);
    }
    // Cloud group membership is account-scoped; no MLS invitation recovery runs here.
  } catch (error) {
    if (refreshSequence !== messengerRefreshSequence) return;
    if (contactList.childElementCount === 0) {
      appendText(contactList, "p", publicError(error), "empty-state");
    }
    if (conversationList.querySelectorAll("button.conversation-button").length === 0 &&
        !conversationList.querySelector(".empty-state")) {
      appendText(conversationList, "p", "Не удалось загрузить переписки.", "empty-state");
    }
    groupConversationsAvailable = false;
    updateGroupCreationControls();
  }
}


function contactLabelsStorageKey(): string {
  return "sky.contact-labels:" + (activeAccountPublicId ?? "guest");
}

function readContactLabels(): Record<string, string> {
  try {
    const raw = localStorage.getItem(contactLabelsStorageKey());
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(([id, name]) =>
        /^(1|[0-9]{9})$/.test(id) && typeof name === "string" && name.length <= 64,
      ),
    );
  } catch {
    return {};
  }
}

function getContactDisplayName(publicId: string | null, fallback: string): string {
  if (!publicId) return fallback;
  return readContactLabels()[publicId] || fallback;
}

function createVerifiedBadge(): HTMLSpanElement {
  const badge = document.createElement("span");
  badge.className = "verified-badge";
  badge.textContent = "✓";
  badge.title = "Подтверждённый аккаунт";
  badge.setAttribute("role", "img");
  badge.setAttribute("aria-label", "Подтверждённый аккаунт");
  return badge;
}

function renderContactProfile(profile: ContactProfile): void {
  if (!contactProfileName || !contactProfileId || !contactProfileQr ||
      !contactProfileAvatar || !contactProfileStatus) return;
  const alias = readContactLabels()[profile.publicId] ?? "";
  const displayName = alias || profile.displayName || "Пользователь SKY";
  contactProfileName.replaceChildren(document.createTextNode(displayName));
  if (profile.verified) contactProfileName.append(createVerifiedBadge());
  renderAvatarImage(contactProfileAvatar, profile.publicId, profile.avatarUpdatedAt, conversationInitials(displayName));
  contactProfileId.textContent = profile.publicId;
  if (contactProfileIdCopy) contactProfileIdCopy.textContent = profile.publicId;
  if (contactProfileVerified) contactProfileVerified.hidden = !profile.verified;
  if (contactProfileAliasNote) contactProfileAliasNote.hidden = !alias;
  const profileUrl = new URL(window.location.origin + "/");
  profileUrl.searchParams.set("sky", profile.publicId);
  contactProfileQr.innerHTML = renderQrCodeSvg(profileUrl.toString());
  contactProfileStatus.textContent = "";
  const blockAction = profileActionsMenu?.querySelector<HTMLButtonElement>('[data-profile-action="block"]');
  if (blockAction) {
    blockAction.textContent = profile.blockedByMe ? "Разблокировать" : "Заблокировать";
  }
  if (contactProfileAddButton) {
    const relationship = loadedContacts.find((contact) =>
      contact.other_public_id === profile.publicId);
    const accepted = profile.isContact || relationship?.status === "accepted";
    const pendingIncoming = relationship?.status === "pending" &&
      relationship.direction === "incoming";
    const pendingOutgoing = relationship?.status === "pending" &&
      relationship.direction === "outgoing";
    contactProfileAddButton.disabled = accepted || pendingOutgoing ||
      profile.blockedByMe || profile.blockedByThem ||
      activeAccountPublicId === profile.publicId;
    const actionLabel = accepted
      ? "В контактах"
      : pendingOutgoing
        ? "Запрос отправлен"
        : pendingIncoming
          ? "Принять запрос"
          : "Добавить в контакты";
    const actionText = contactProfileAddButton.querySelector("span");
    if (actionText) actionText.textContent = actionLabel;
  }
}

async function showContactProfile(publicId: string): Promise<void> {
  if (!/^(1|[0-9]{9})$/.test(publicId)) throw new Error("SKY ID должен содержать 9 цифр.");
  if (contactProfileStatus) contactProfileStatus.textContent = "Ищем пользователя…";
  const profile = await messagingApi.profile(publicId);
  activeContactProfile = profile;
  renderContactProfile(profile);
  if (!contactProfileDialog.open) contactProfileDialog.showModal();
  profileActionsMenu?.setAttribute("hidden", "");
  profileMenuTrigger?.setAttribute("aria-expanded", "false");
}

function openContactSearch(prefill = ""): void {
  if (!contactSearchDialog.open) contactSearchDialog.showModal();
  if (contactSearchInput) {
    contactSearchInput.value = prefill;
    contactSearchInput.focus();
    contactSearchInput.select();
  }
  if (contactSearchStatus) contactSearchStatus.textContent = "";
}

async function openSharedProfileLink(): Promise<void> {
  if (!accountMasterKey || adminPortalMode === "login" || sharedProfileLinkHandled) return;
  const publicId = new URLSearchParams(window.location.search).get("sky");
  if (!publicId || !/^(1|[0-9]{9})$/.test(publicId)) return;
  sharedProfileLinkHandled = true;
  try {
    const url = new URL(window.location.href);
    url.searchParams.delete("sky");
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    await showContactProfile(publicId);
  } catch (error) {
    openContactSearch(publicId);
    if (contactSearchStatus) contactSearchStatus.textContent = publicError(error);
  }
}

async function openDirectConversationWithProfile(): Promise<void> {
  const profile = activeContactProfile;
  if (!profile || busy) return;
  busy = true;
  if (contactProfileMessageButton) contactProfileMessageButton.disabled = true;
  if (contactProfileStatus) contactProfileStatus.textContent = "Открываем личную переписку…";
  try {
    const result = await messagingApi.openDirect(profile.publicId);
    await refreshMessenger();
    const conversation = loadedConversations.find(
      (item) => item.conversation_uuid === result.conversationId,
    );
    if (!conversation) throw new Error("Переписка создана, но пока не появилась в списке. Обнови список чатов.");
    contactProfileDialog.close();
    showMainView("chats");
    setActiveChatCategory("all");
    await openConversation(conversation);
  } catch (error) {
    if (contactProfileStatus) contactProfileStatus.textContent = publicError(error);
  } finally {
    busy = false;
    if (contactProfileMessageButton) contactProfileMessageButton.disabled = false;
  }
}

async function addContactFromProfile(): Promise<void> {
  const profile = activeContactProfile;
  const button = contactProfileAddButton;
  if (!profile || !button || busy || profile.blockedByMe || profile.blockedByThem ||
      activeAccountPublicId === profile.publicId) return;

  const relationship = loadedContacts.find((contact) =>
    contact.other_public_id === profile.publicId);
  if (profile.isContact || relationship?.status === "accepted" ||
      (relationship?.status === "pending" && relationship.direction === "outgoing")) return;

  const acceptingIncoming = relationship?.status === "pending" &&
    relationship.direction === "incoming";
  busy = true;
  button.disabled = true;
  if (contactProfileStatus) {
    contactProfileStatus.textContent = acceptingIncoming
      ? "Принимаем запрос на добавление…"
      : "Отправляем запрос на добавление…";
  }

  try {
    if (acceptingIncoming) {
      await messagingApi.acceptContact(profile.publicId);
    } else {
      await messagingApi.requestContact(profile.publicId);
    }
    await refreshMessenger();
    const refreshedProfile = await messagingApi.profile(profile.publicId);
    activeContactProfile = refreshedProfile;
    renderContactProfile(refreshedProfile);
    if (contactProfileStatus) {
      contactProfileStatus.textContent = acceptingIncoming
        ? "Контакт добавлен."
        : "Запрос отправлен.";
    }
  } catch (error) {
    if (contactProfileStatus) contactProfileStatus.textContent = publicError(error);
    button.disabled = false;
  } finally {
    busy = false;
  }
}

async function copyProfileText(value: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(value);
    if (contactProfileStatus) contactProfileStatus.textContent = "Скопировано.";
  } catch {
    if (contactProfileStatus) contactProfileStatus.textContent = value;
  }
}

contactAddOpenButton?.addEventListener("click", () => openContactSearch());
document.querySelector<HTMLButtonElement>("[data-close-search]")?.addEventListener("click", () => {
  contactSearchDialog.close();
});
document.querySelector<HTMLButtonElement>("[data-close-profile]")?.addEventListener("click", () => {
  contactProfileDialog.close();
});
contactSearchDialog.addEventListener("click", (event) => {
  if (event.target === contactSearchDialog) contactSearchDialog.close();
});
contactProfileDialog.addEventListener("click", (event) => {
  if (event.target === contactProfileDialog) contactProfileDialog.close();
});
contactSearchForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const publicId = contactSearchInput?.value.trim() ?? "";
  if (!/^(1|[0-9]{9})$/.test(publicId)) {
    if (contactSearchStatus) contactSearchStatus.textContent = "Введи SKY ID из 9 цифр.";
    return;
  }
  if (contactSearchSubmit) contactSearchSubmit.disabled = true;
  if (contactSearchStatus) contactSearchStatus.textContent = "Ищем пользователя…";
  try {
    await showContactProfile(publicId);
    contactSearchDialog.close();
  } catch (error) {
    if (contactSearchStatus) contactSearchStatus.textContent = publicError(error);
  } finally {
    if (contactSearchSubmit) contactSearchSubmit.disabled = false;
  }
});
contactProfileAddButton?.addEventListener("click", () => {
  void addContactFromProfile();
});
contactProfileMessageButton?.addEventListener("click", () => {
  void openDirectConversationWithProfile();
});
document.querySelector<HTMLButtonElement>("#contact-profile-copy-id")?.addEventListener("click", () => {
  if (activeContactProfile) void copyProfileText(activeContactProfile.publicId);
});

profileMenuTrigger?.addEventListener("click", () => {
  if (!profileActionsMenu) return;
  const hidden = profileActionsMenu.hidden;
  profileActionsMenu.hidden = !hidden;
  profileMenuTrigger?.setAttribute("aria-expanded", String(hidden));
});
document.addEventListener("click", (event) => {
  const target = event.target;
  if (!(target instanceof Element) || target.closest(".profile-menu-anchor")) return;
  if (profileActionsMenu) profileActionsMenu.hidden = true;
  profileMenuTrigger?.setAttribute("aria-expanded", "false");
});
profileActionsMenu?.addEventListener("click", async (event) => {
  const target = event.target;
  if (!(target instanceof Element) || !activeContactProfile) return;
  const action = target.closest<HTMLButtonElement>("[data-profile-action]")?.dataset.profileAction;
  if (!action) return;
  const profile = activeContactProfile;
  profileActionsMenu.hidden = true;
  profileMenuTrigger?.setAttribute("aria-expanded", "false");
  try {
    if (action === "share") {
      const url = new URL(window.location.origin + "/");
      url.searchParams.set("sky", profile.publicId);
      const text = "Добавь меня в SKY. Мой SKY ID: " + profile.publicId;
      if (navigator.share) {
        try {
          await navigator.share({ title: "Контакт SKY", text, url: url.toString() });
          if (contactProfileStatus) contactProfileStatus.textContent = "Контакт передан.";
        } catch (error) {
          if (!(error instanceof Error && error.name === "AbortError")) {
            await copyProfileText(text + "\n" + url.toString());
          }
        }
      } else {
        await copyProfileText(text + "\n" + url.toString());
      }
    } else if (action === "block") {
      if (profile.blockedByMe) {
        await messagingApi.unblockContact(profile.publicId);
      } else {
        if (!window.confirm("Заблокировать пользователя " + profile.publicId + "? Он не сможет отправлять тебе сообщения.")) return;
        await messagingApi.blockContact(profile.publicId);
      }
      activeContactProfile = await messagingApi.profile(profile.publicId);
      renderedContactsFingerprint = null;
      renderContactProfile(activeContactProfile);
      await refreshMessenger();
      if (contactProfileStatus) contactProfileStatus.textContent =
        activeContactProfile.blockedByMe ? "Пользователь заблокирован." : "Блокировка снята.";
    } else if (action === "edit") {
      const current = readContactLabels()[profile.publicId] ?? profile.displayName;
      const value = window.prompt("Имя этого контакта на твоём устройстве:", current);
      if (value === null) return;
      const alias = value.trim().slice(0, 64);
      const labels = readContactLabels();
      if (alias && alias !== profile.displayName) labels[profile.publicId] = alias;
      else delete labels[profile.publicId];
      try {
        localStorage.setItem(contactLabelsStorageKey(), JSON.stringify(labels));
      } catch {
        throw new Error("Браузер не разрешил сохранить имя контакта на этом устройстве.");
      }
      activeContactProfile = profile;
      renderedContactsFingerprint = null;
      renderContactProfile(profile);
      await refreshMessenger();
      if (contactProfileStatus) contactProfileStatus.textContent = alias
        ? "Имя контакта изменено только у тебя."
        : "Отображение имени восстановлено.";
    } else if (action === "delete") {
      if (!window.confirm("Удалить " + profile.publicId + " из контактов? Переписка и история сообщений останутся.")) return;
      await messagingApi.deleteContact(profile.publicId);
      const labels = readContactLabels();
      delete labels[profile.publicId];
      try { localStorage.setItem(contactLabelsStorageKey(), JSON.stringify(labels)); } catch { /* local alias cleanup is optional */ }
      activeContactProfile = await messagingApi.profile(profile.publicId);
      renderContactProfile(activeContactProfile);
      await refreshMessenger();
      if (contactProfileStatus) contactProfileStatus.textContent = "Контакт удалён. История переписки сохранена.";
    } else if (action === "report") {
      if (userReportSkyId) userReportSkyId.value = profile.publicId;
      if (userReportDetails) userReportDetails.value = "Прошу проверить профиль пользователя SKY ID " + profile.publicId + ".";
      if (userReportCategory) userReportCategory.value = "other";
      contactProfileDialog.close();
      showMainView("contacts");
      userReportForm?.scrollIntoView({ behavior: "smooth", block: "start" });
      userReportDetails?.focus();
    }
  } catch (error) {
    if (contactProfileStatus) contactProfileStatus.textContent = publicError(error);
  }
});

let renderedContactsFingerprint: string | null = null;

function renderContacts(contacts: ContactEntry[]): void {
  if (!contactList) return;
  const fingerprint = JSON.stringify(contacts.map((contact) => [
    contact.other_public_id,
    contact.other_display_name ?? "",
    contact.other_verified,
    contact.status,
    contact.direction,
  ]));
  if (fingerprint === renderedContactsFingerprint && contactList.childElementCount > 0) return;
  contactList.replaceChildren();
  renderedContactsFingerprint = fingerprint;
  if (!contacts.length) appendText(contactList, "p", "Пока нет контактов.", "empty-state");
  for (const contact of contacts) {
    const item = document.createElement("div");
    item.className = "messenger-item";
    const name = getContactDisplayName(contact.other_public_id, contact.other_display_name || "Пользователь SKY");
    const nameElement = appendText(item, "strong", name);
    if (Number(contact.other_verified) === 1) nameElement.append(createVerifiedBadge());
    appendText(item, "span", `SKY ID ${contact.other_public_id}`, "item-meta");
    const addAction = (
      label: string,
      action: () => Promise<unknown>,
      successMessage: string,
    ): void => {
      const button = appendText(item, "button", label, "small-action") as HTMLButtonElement;
      button.type = "button";
      button.addEventListener("click", async () => {
        button.disabled = true;
        try {
          await action();
          await refreshMessenger();
          if (contactMessage) contactMessage.textContent = successMessage;
        } catch (error) {
          button.disabled = false;
          if (contactMessage) contactMessage.textContent = publicError(error);
        }
      });
    };

    addAction("Открыть профиль", () => showContactProfile(contact.other_public_id), "Профиль открыт.");

    if (contact.status === "pending" && contact.direction === "incoming") {
      appendText(item, "span", "Входящий запрос", "item-meta");
      addAction("Принять", () => messagingApi.acceptContact(contact.other_public_id), "Контакт добавлен.");
      addAction("Отклонить", () => messagingApi.declineContactRequest(contact.other_public_id), "Запрос отклонён.");
    } else if (contact.status === "pending" && contact.direction === "outgoing") {
      appendText(item, "span", "Запрос отправлен", "item-meta");
      addAction("Отменить запрос", () => messagingApi.cancelContactRequest(contact.other_public_id), "Запрос отменён.");
    } else {
      appendText(item, "span", contact.status === "accepted" ? "В контактах" : "Недоступен", "item-meta");
    }
    contactList.append(item);
  }
}



function revealBotToken(token: string): void {
  lastRevealedBotToken = token;
  if (botTokenValue) botTokenValue.textContent = token;
  if (botTokenReveal) {
    botTokenReveal.hidden = false;
    botTokenReveal.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
  if (botOwnerStatus) botOwnerStatus.textContent = "Токен показан один раз. Сохрани его в менеджере секретов своей программы.";
}

function hideBotToken(): void {
  lastRevealedBotToken = null;
  if (botTokenValue) botTokenValue.textContent = "";
  if (botTokenReveal) botTokenReveal.hidden = true;
}

function renderOwnedBots(bots: OwnedBotEntry[]): void {
  if (!myBotsList) return;
  myBotsList.replaceChildren();
  if (bots.length === 0) {
    appendText(myBotsList, "p", "У тебя пока нет ботов. Создай первого выше.", "empty-state");
    return;
  }
  for (const bot of bots) {
    const card = document.createElement("article");
    card.className = "bot-owned-card";
    const heading = document.createElement("div");
    heading.className = "bot-owned-card-heading";
    const identity = document.createElement("div");
    appendText(identity, "strong", bot.name);
    appendText(identity, "span", "@" + bot.username, "item-meta");
    appendText(
      heading,
      "span",
      bot.status === "active" ? "Активен" : bot.status === "blocked" ? "Заблокирован" : "Выключен",
      "bot-owner-state" + (bot.status === "active" ? " is-active" : ""),
    );
    heading.prepend(identity);
    card.append(heading);
    appendText(card, "p", bot.description || "Без описания.", "bot-owned-description");
    appendText(card, "p", "ID: " + bot.botId + " · Лимит: " + bot.rateLimitPerMinute + " запросов/мин", "item-meta");
    appendText(card, "p", bot.visibility === "public"
      ? "Общедоступный · готов к публикации после проверки"
      : "Личный · доступен только тебе", "bot-visibility-state");
    if (bot.commands.length) appendText(card, "p", "Команды: " + bot.commands.map((command) => "/" + command).join(", "), "item-meta");

    const editDetails = document.createElement("details");
    editDetails.className = "bot-owned-edit-details";
    const editSummary = appendText(editDetails, "summary", "Изменить профиль и команды");
    editSummary.className = "bot-owned-edit-summary";
    const editForm = document.createElement("form");
    editForm.className = "bot-owned-edit-form";

    const addEditField = (labelText: string, value: string, fieldType: "input" | "textarea", maxLength: number) => {
      const label = document.createElement("label");
      label.textContent = labelText;
      const field = document.createElement(fieldType === "input" ? "input" : "textarea") as HTMLInputElement | HTMLTextAreaElement;
      if (fieldType === "input") (field as HTMLInputElement).type = "text";
      field.value = value;
      field.maxLength = maxLength;
      field.autocomplete = "off";
      label.append(field);
      editForm.append(label);
      return field;
    };

    const editName = addEditField("Имя бота", bot.name, "input", 64) as HTMLInputElement;
    editName.required = true;
    const editUsername = addEditField("Username", bot.username, "input", 32) as HTMLInputElement;
    editUsername.required = true;
    editUsername.pattern = "[a-z][a-z0-9_]{0,28}bot";
    const editDescription = addEditField("Описание", bot.description, "textarea", 500) as HTMLTextAreaElement;
    editDescription.rows = 3;
    const editCommands = addEditField("Команды через запятую", bot.commands.join(", "), "input", 1400) as HTMLInputElement;
    editCommands.placeholder = "start, help, settings";
    const visibilityLabel = document.createElement("label");
    visibilityLabel.textContent = "Доступ к боту";
    const editVisibility = document.createElement("select");
    editVisibility.add(new Option("Личный — только ты", "private"));
    editVisibility.add(new Option("Общедоступный — открыт другим пользователям", "public"));
    editVisibility.value = bot.visibility;
    visibilityLabel.append(editVisibility);
    editForm.append(visibilityLabel);
    const editHint = appendText(editForm, "p",
      "Личный бот доступен только тебе. Общедоступный можно предложить для публикации в каталоге; решение о публикации принимает администрация SKY.",
      "privacy-note");
    editHint.setAttribute("aria-live", "polite");
    const editSave = appendText(editForm, "button", "Сохранить изменения", "install-button") as HTMLButtonElement;
    editSave.type = "submit";
    editForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      const commands = editCommands.value.split(",")
        .map((command) => { const trimmed = command.trim(); return (trimmed.startsWith("/") ? trimmed.slice(1) : trimmed).toLowerCase(); })
        .filter(Boolean);
      if (commands.length > 40 || commands.some((command) => !/^[a-z0-9_]{1,32}$/u.test(command))) {
        editHint.textContent = "Проверь список команд: допустимо до 40 команд, каждая — латинские буквы, цифры и подчёркивание, до 32 символов.";
        return;
      }
      editSave.disabled = true;
      editHint.textContent = "Сохраняем изменения…";
      try {
        await botsApi.updateBot(bot.id, {
          name: editName.value.trim(),
          username: editUsername.value.trim().replace(/^@/u, "").toLowerCase(),
          description: editDescription.value.trim(),
          commands,
          visibility: editVisibility.value as "private" | "public",
        });
        if (botOwnerStatus) botOwnerStatus.textContent = "Профиль и команды бота обновлены.";
        await refreshBotSection();
      } catch (error) {
        editHint.textContent = publicError(error);
        editSave.disabled = false;
      }
    });
    editDetails.append(editForm);
    card.append(editDetails);

    const actions = document.createElement("div");
    actions.className = "bot-owned-actions";
    if (bot.status !== "blocked") {
      const toggle = appendText(
        actions,
        "button",
        bot.status === "active" ? "Выключить" : "Включить",
        "small-action",
      ) as HTMLButtonElement;
      toggle.type = "button";
      toggle.addEventListener("click", async () => {
        toggle.disabled = true;
        try {
          await botsApi.updateBot(bot.id, { status: bot.status === "active" ? "disabled" : "active" });
          await refreshBotSection();
          if (botOwnerStatus) botOwnerStatus.textContent = "Статус бота обновлён.";
        } catch (error) {
          toggle.disabled = false;
          if (botOwnerStatus) botOwnerStatus.textContent = publicError(error);
        }
      });
      const rotate = appendText(actions, "button", "Перевыпустить токен", "small-action") as HTMLButtonElement;
      rotate.type = "button";
      rotate.addEventListener("click", async () => {
        if (!window.confirm("Старый токен сразу перестанет работать. Перевыпустить токен бота?")) return;
        rotate.disabled = true;
        try {
          const token = await botsApi.rotateBotToken(bot.id);
          revealBotToken(token);
          if (botOwnerStatus) botOwnerStatus.textContent = "Старый токен отозван. Обнови секрет в программе бота.";
        } catch (error) {
          if (botOwnerStatus) botOwnerStatus.textContent = publicError(error);
        } finally {
          rotate.disabled = false;
        }
      });
    }
    card.append(actions);
    myBotsList.append(card);
  }
}

async function refreshBotSection(): Promise<void> {
  if (!conversationList || !accountMasterKey || activeChatCategory !== "bots") return;
  ensureConversationListClickHandler();
  const sequence = ++botDirectoryRefreshSequence;
  conversationList.replaceChildren();
  const botListStatus = document.querySelector<HTMLElement>("#bot-list-status");
  if (botListStatus) botListStatus.textContent = "";
  try {
    syncBotViewNavigation();
    const [bots, chats, ownedBots] = await Promise.all([
      botsApi.listBots(), botsApi.listChats(), botsApi.listMyBots(),
    ]);
    if (sequence !== botDirectoryRefreshSequence || activeChatCategory !== "bots") return;
    loadedBots = bots;
    loadedBotChats = chats;
    loadedOwnedBots = ownedBots;
    renderOwnedBots(loadedOwnedBots);
    if (activeBotView === "manage") {
      conversationList.hidden = true;
      if (botOwnerStudio) botOwnerStudio.hidden = false;
      return;
    }
    conversationList.hidden = false;
    if (botOwnerStudio) botOwnerStudio.hidden = true;
    if (activeBotView === "chats") {
      if (chats.length === 0) {
        appendText(conversationList, "p", "Здесь появятся диалоги с ботами. Открой каталог, чтобы найти бота.", "empty-state");
        return;
      }
      const botsById = new Map(bots.map((bot) => [bot.botId, bot]));
      for (const chat of chats) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "conversation-button bot-chat-button";
        button.dataset.botId = chat.bot_id;
        button.dataset.botChatId = chat.chat_uuid;
        const avatarWrap = document.createElement("span");
        avatarWrap.className = "conversation-avatar-wrap";
        const avatar = document.createElement("span");
        avatar.className = "conversation-list-avatar";
        avatar.setAttribute("aria-hidden", "true");
        avatar.textContent = "⌘";
        avatarWrap.append(avatar);
        const copy = document.createElement("span");
        copy.className = "conversation-copy";
        appendText(copy, "strong", chat.bot_name || "Бот SKY");
        appendText(copy, "span", "@" + (botsById.get(chat.bot_id)?.username || chat.bot_id) + " · открыть диалог", "item-meta");
        if (chat.bot_description) appendText(copy, "span", chat.bot_description, "item-meta");
        button.append(avatarWrap, copy);
        conversationList.append(button);
      }
      return;
    }
    const botFatherButton = document.createElement("button");
    botFatherButton.type = "button";
    botFatherButton.className = "conversation-button bot-chat-button botfather-catalog-entry";
    botFatherButton.dataset.botFatherShortcut = "true";
    const botFatherAvatarWrap = document.createElement("span");
    botFatherAvatarWrap.className = "conversation-avatar-wrap";
    const botFatherAvatar = document.createElement("span");
    botFatherAvatar.className = "conversation-list-avatar botfather-catalog-avatar";
    botFatherAvatar.setAttribute("aria-hidden", "true");
    botFatherAvatar.textContent = "✓";
    botFatherAvatarWrap.append(botFatherAvatar);
    const botFatherCopy = document.createElement("span");
    botFatherCopy.className = "conversation-copy";
    const botFatherTitle = document.createElement("strong");
    botFatherTitle.textContent = "BotFather";
    const botFatherVerified = document.createElement("span");
    botFatherVerified.className = "botfather-verified-badge";
    botFatherVerified.textContent = "✓";
    botFatherVerified.setAttribute("aria-label", "Официальный BotFather SKY");
    botFatherTitle.append(" ", botFatherVerified);
    appendText(botFatherCopy, "span", "Официальный помощник SKY · создать бота и получить токен", "item-meta");
    botFatherCopy.prepend(botFatherTitle);
    botFatherButton.append(botFatherAvatarWrap, botFatherCopy);
    conversationList.append(botFatherButton);

    if (bots.length === 0) {
      appendText(conversationList, "p", "Пока нет опубликованных общедоступных ботов. Создай своего в BotFather или загляни позже.", "empty-state");
      return;
    }
    const chatsByBot = new Map(chats.map((chat) => [chat.bot_id, chat]));
    for (const bot of bots) {
      const existingChat = chatsByBot.get(bot.botId);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "conversation-button bot-chat-button";
      button.dataset.botId = bot.botId;
      if (existingChat) button.dataset.botChatId = existingChat.chat_uuid;

      const avatarWrap = document.createElement("span");
      avatarWrap.className = "conversation-avatar-wrap";
      const avatar = document.createElement("span");
      avatar.className = "conversation-list-avatar";
      avatar.setAttribute("aria-hidden", "true");
      avatar.textContent = "⌘";
      avatarWrap.append(avatar);

      const copy = document.createElement("span");
      copy.className = "conversation-copy";
      const title = document.createElement("strong");
      title.textContent = bot.name;
      const subtitle = document.createElement("span");
      subtitle.className = "item-meta";
      subtitle.textContent = "@" + (bot.username || bot.botId) + (existingChat
        ? " · продолжить диалог"
        : " · начать общение");
      copy.append(title, subtitle);
      if (bot.description) {
        const description = document.createElement("span");
        description.className = "item-meta";
        description.textContent = bot.description;
        copy.append(description);
      }
      if (bot.commands.length) {
        const commandSummary = document.createElement("span");
        commandSummary.className = "item-meta bot-command-summary";
        commandSummary.textContent = bot.commands.slice(0, 4).map((command) => "/" + command).join("  ");
        copy.append(commandSummary);
      }
      button.append(avatarWrap, copy);
      conversationList.append(button);
    }
    filterMessengerLists(mainSearchInput?.value ?? "");
  } catch (error) {
    if (sequence !== botDirectoryRefreshSequence) return;
    if (botListStatus) botListStatus.textContent = publicError(error);
    else appendText(conversationList, "p", "Не удалось загрузить каталог ботов. " + publicError(error), "empty-state");
  }
}


botCreateForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!botCreateName || !botCreateUsername || !botCreateSubmit) return;
  const name = botCreateName.value.trim();
  const username = botCreateUsername.value.trim().replace(/^@/u, "");
  const description = botCreateDescription?.value.trim() ?? "";
  const visibility = botCreateVisibility?.value === "public" ? "public" : "private";
  const commands = (botCreateCommands?.value ?? "").split(",").map((command) => command.trim()).filter(Boolean);
  if (!name || !username) {
    if (botOwnerStatus) botOwnerStatus.textContent = "Укажи имя и username бота.";
    return;
  }
  botCreateSubmit.disabled = true;
  if (botOwnerStatus) botOwnerStatus.textContent = "Создаём бота…";
  try {
    const result = await botsApi.createBot({ name, username, description, commands, visibility });
    hideBotToken();
    revealBotToken(result.token);
    botCreateForm.reset();
    await refreshBotSection();
    if (botOwnerStatus) botOwnerStatus.textContent = visibility === "public"
      ? "Бот @" + result.bot.username + " создан как общедоступный. Для каталога потребуется публикация администрацией SKY."
      : "Личный бот @" + result.bot.username + " создан. Он доступен только тебе; токен выдан.";
  } catch (error) {
    if (botOwnerStatus) botOwnerStatus.textContent = publicError(error);
  } finally {
    botCreateSubmit.disabled = false;
  }
});

botTokenCopy?.addEventListener("click", async () => {
  if (!lastRevealedBotToken) return;
  try {
    await navigator.clipboard.writeText(lastRevealedBotToken);
    if (botOwnerStatus) botOwnerStatus.textContent = "Токен скопирован.";
  } catch {
    if (botOwnerStatus) botOwnerStatus.textContent = "Не удалось скопировать. Выдели токен и скопируй вручную.";
  }
});
botTokenHide?.addEventListener("click", hideBotToken);
myBotsRefreshButton?.addEventListener("click", () => void refreshBotSection());

function renderBotFatherMessages(): void {
  if (!botMessageHistory) return;
  const fragment = document.createDocumentFragment();
  for (const message of botFatherMessages) {
    const bubble = document.createElement("article");
    bubble.className = "bot-message" + (message.sender === "user" ? " is-mine" : "");
    const body = document.createElement("p");
    body.textContent = message.text;
    const meta = document.createElement("small");
    meta.textContent = (message.sender === "user" ? "Ты" : "BotFather") + " · " +
      new Date(message.date).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
    bubble.append(body, meta);
    if (typeof message.token === "string") {
      const tokenValue = message.token;
      const tokenCode = document.createElement("code");
      tokenCode.className = "botfather-token-code";
      tokenCode.textContent = tokenValue;
      const copyButton = document.createElement("button");
      copyButton.type = "button";
      copyButton.className = "small-action";
      copyButton.textContent = "Скопировать токен";
      copyButton.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(tokenValue);
          copyButton.textContent = "Токен скопирован";
          if (botChatStatus) botChatStatus.textContent = "Токен скопирован. Не отправляй его другим людям.";
        } catch {
          if (botChatStatus) botChatStatus.textContent = "Не удалось скопировать токен. Выдели его и скопируй вручную.";
        }
      });
      bubble.append(tokenCode, copyButton);
    }
    fragment.append(bubble);
  }
  botMessageHistory.replaceChildren(fragment);
  botMessageHistory.scrollTop = botMessageHistory.scrollHeight;
}

function appendBotFatherMessage(sender: "user" | "bot", text: string, token?: string): void {
  botFatherMessages.push({
    id: ++botFatherMessageSequence,
    sender,
    text,
    date: Date.now(),
    ...(token ? { token } : {}),
  });
  renderBotFatherMessages();
}

async function createBotFromBotFather(visibility: "private" | "public"): Promise<void> {
  const flow = botFatherFlow;
  if (flow.step !== "visibility") return;
  botFatherFlow = { step: "idle" };
  appendBotFatherMessage("bot", "Создаю бота и проверяю username…");
  try {
    const result = await botsApi.createBot({
      name: flow.name,
      username: flow.username,
      description: flow.description,
      commands: [],
      visibility,
    });
    appendBotFatherMessage(
      "bot",
      "Готово! Бот @" + result.bot.username + " создан. Доступ: " +
        (visibility === "private" ? "личный — только ты." : "общедоступный — его смогут запускать другие пользователи после публикации администрацией SKY.") +
        " Токен ниже показывается один раз. Сохрани его сейчас.",
      result.token,
    );
    try {
      loadedOwnedBots = await botsApi.listMyBots();
      renderOwnedBots(loadedOwnedBots);
    } catch { /* the created bot and one-time token are already confirmed */ }
    void refreshBotSection();
  } catch (error) {
    botFatherFlow = { step: "username", name: flow.name };
    appendBotFatherMessage("bot", publicError(error) + " Напиши другой username, который заканчивается на bot, или отправь /cancel.");
  }
}

async function handleBotFatherInput(rawText: string): Promise<void> {
  if (!activeBotFather) return;
  const text = rawText.trim();
  if (!text) return;
  appendBotFatherMessage("user", text);
  const command = text.toLowerCase().split(/\s+/u)[0] ?? "";

  if (command === "/start" || command === "/help") {
    appendBotFatherMessage("bot",
      "Я официальный BotFather SKY. Основные команды:\n/newbot — создать бота\n/mybots — список твоих ботов\n/cancel — отменить создание\n\nДля управления профилем, командами и токенами открой вкладку «Мои боты».");
    return;
  }
  if (command === "/cancel") {
    botFatherFlow = { step: "idle" };
    appendBotFatherMessage("bot", "Создание отменено. Когда будешь готов, отправь /newbot.");
    return;
  }
  if (command === "/newbot") {
    botFatherFlow = { step: "name" };
    appendBotFatherMessage("bot", "Создадим нового бота. Напиши его отображаемое имя (до 64 символов). Например: SKY Helper.");
    return;
  }
  if (command === "/mybots") {
    try {
      const bots = await botsApi.listMyBots();
      loadedOwnedBots = bots;
      renderOwnedBots(bots);
      if (bots.length === 0) {
        appendBotFatherMessage("bot", "У тебя пока нет ботов. Отправь /newbot, чтобы создать первого.");
      } else {
        const lines = bots.slice(0, 25).map((bot, index) =>
          (index + 1) + ". " + bot.name + " — @" + bot.username + " · " +
          (bot.visibility === "private" ? "личный" : "общедоступный") + " · " +
          (bot.status === "active" ? "активен" : bot.status === "disabled" ? "выключен" : "заблокирован"),
        );
        appendBotFatherMessage("bot", "Твои боты:\n" + lines.join("\n") +
          "\n\nПрофиль, команды, доступ и перевыпуск токена настраиваются во вкладке «Мои боты».");
      }
    } catch (error) {
      appendBotFatherMessage("bot", "Не удалось получить список ботов. " + publicError(error));
    }
    return;
  }

  if (botFatherFlow.step === "visibility") {
    const choice = text.toLowerCase();
    if (choice === "/private" || choice === "private" || choice === "личный" || choice === "1") {
      await createBotFromBotFather("private");
    } else if (choice === "/public" || choice === "public" || choice === "общедоступный" || choice === "2") {
      await createBotFromBotFather("public");
    } else {
      appendBotFatherMessage("bot", "Выбери доступ: отправь /private для личного бота или /public для общедоступного. По умолчанию рекомендуем личный.");
    }
    return;
  }

  if (text.startsWith("/") && botFatherFlow.step !== "idle" &&
      !(botFatherFlow.step === "description" && command === "/skip")) {
    appendBotFatherMessage("bot", "Сейчас заполняем данные бота. Напиши ответ на текущий вопрос или /cancel для отмены.");
    return;
  }

  if (botFatherFlow.step === "name") {
    if (text.length > 64) {
      appendBotFatherMessage("bot", "Имя слишком длинное. Укажи имя не длиннее 64 символов.");
      return;
    }
    botFatherFlow = { step: "username", name: text };
    appendBotFatherMessage("bot", "Теперь придумай уникальный username. Он должен начинаться с латинской буквы и заканчиваться на bot. Например: sky_helper_bot.");
    return;
  }

  if (botFatherFlow.step === "username") {
    const username = text.replace(/^@/u, "").toLowerCase();
    if (!/^[a-z][a-z0-9_]{1,28}bot$/u.test(username)) {
      appendBotFatherMessage("bot", "Username должен содержать 5–32 символа, начинаться с латинской буквы и заканчиваться на bot. Попробуй ещё раз.");
      return;
    }
    botFatherFlow = { step: "description", name: botFatherFlow.name, username };
    appendBotFatherMessage("bot", "Добавь краткое описание бота (до 500 символов) или отправь /skip, чтобы пропустить.");
    return;
  }

  if (botFatherFlow.step === "description") {
    const description = command === "/skip" ? "" : text;
    if (description.length > 500) {
      appendBotFatherMessage("bot", "Описание должно быть не длиннее 500 символов. Сократи его или отправь /skip.");
      return;
    }
    botFatherFlow = {
      step: "visibility",
      name: botFatherFlow.name,
      username: botFatherFlow.username,
      description,
    };
    appendBotFatherMessage("bot",
      "Какой доступ установить?\n/private — личный, бот доступен только тебе.\n/public — общедоступный, его смогут запускать другие пользователи после одобрения и публикации в каталоге SKY.");
    return;
  }

  appendBotFatherMessage("bot", "Я не понял команду. Отправь /help, чтобы увидеть список команд, или /newbot, чтобы создать бота.");
}

function openBotFatherConversation(): void {
  if (!accountMasterKey) {
    const status = document.querySelector<HTMLElement>("#bot-list-status");
    if (status) status.textContent = "Сначала войди в аккаунт SKY.";
    return;
  }
  if (!botConversationPreview || !botMessageHistory || !botConversationTitle) return;
  if (botMessagePollingTimer !== null) {
    window.clearInterval(botMessagePollingTimer);
    botMessagePollingTimer = null;
  }
  activeConversationId = null;
  activeConversation = null;
  activeBotChat = null;
  activeBotFather = true;
  if (conversationPreview) conversationPreview.hidden = true;
  delete botConversationPreview.dataset.chatId;
  botConversationPreview.dataset.botFather = "true";
  botConversationPreview.hidden = false;
  if (chatEmptyPanel) chatEmptyPanel.hidden = true;
  messengerApp?.classList.add("has-open-conversation");
  botConversationTitle.textContent = "BotFather";
  if (botConversationAvatar) {
    botConversationAvatar.textContent = "✓";
    botConversationAvatar.setAttribute("aria-label", "Официальный BotFather SKY");
  }
  const trustNote = botConversationPreview.querySelector<HTMLElement>(".bot-trust-note");
  if (trustNote) trustNote.textContent = BOT_FATHER_PRIVACY_NOTE;
  renderBotCommandShortcuts(["newbot", "mybots", "help"]);
  if (botMessageInput) {
    botMessageInput.value = "";
    botMessageInput.placeholder = "Напиши /newbot или /help…";
  }
  if (botChatStatus) botChatStatus.textContent = "";
  if (botFatherMessages.length === 0) {
    appendBotFatherMessage("bot",
      "Привет! Я BotFather — официальный помощник SKY. Здесь можно создать своего бота и получить токен.\n\nОтправь /newbot, чтобы начать, или /mybots, чтобы посмотреть своих ботов.");
  } else {
    renderBotFatherMessages();
  }
  botMessageInput?.focus();
}

async function startBotConversation(botId: string): Promise<void> {
  if (!accountMasterKey) {
    const status = document.querySelector<HTMLElement>("#bot-list-status");
    if (status) status.textContent = "Сначала войди в аккаунт SKY.";
    return;
  }
  if (botMessageBusy) return;
  if (botChatStatus) botChatStatus.textContent = "";
  try {
    const chat = await botsApi.startChat(botId);
    loadedBotChats = [chat, ...loadedBotChats.filter((item) => item.chat_uuid !== chat.chat_uuid)];
    await openBotConversation(chat);
    void refreshBotSection();
  } catch (error) {
    const botListStatus = document.querySelector<HTMLElement>("#bot-list-status");
    if (botListStatus) botListStatus.textContent = publicError(error);
    else if (botChatStatus) botChatStatus.textContent = publicError(error);
  }
}

function renderBotCommandShortcuts(commands: string[]): void {
  if (!botCommandShortcuts) return;
  botCommandShortcuts.replaceChildren();
  for (const rawCommand of commands.slice(0, 16)) {
    const command = rawCommand.trim().replace(/^\/+/, "");
    if (!/^[a-zA-Z0-9_]{1,32}$/u.test(command)) continue;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "bot-command-chip";
    button.textContent = "/" + command;
    button.addEventListener("click", () => {
      if (!botMessageInput) return;
      botMessageInput.value = "/" + command;
      botMessageInput.focus();
    });
    botCommandShortcuts.append(button);
  }
  botCommandShortcuts.hidden = botCommandShortcuts.childElementCount === 0;
}

async function openBotConversation(chat: BotChatSummary): Promise<void> {
  if (!botConversationPreview || !botMessageHistory || !botConversationTitle) return;
  activeBotFather = false;
  delete botConversationPreview.dataset.botFather;
  const trustNote = botConversationPreview.querySelector<HTMLElement>(".bot-trust-note");
  if (trustNote) trustNote.textContent = BOT_CHAT_PRIVACY_NOTE;
  if (botMessageInput) botMessageInput.placeholder = "Сообщение боту…";
  if (botMessagePollingTimer !== null) {
    window.clearInterval(botMessagePollingTimer);
    botMessagePollingTimer = null;
  }
  activeConversationId = null;
  activeConversation = null;
  activeBotChat = chat;
  if (conversationPreview) conversationPreview.hidden = true;
  botConversationPreview.dataset.chatId = chat.chat_uuid;
  botConversationPreview.hidden = false;
  if (chatEmptyPanel) chatEmptyPanel.hidden = true;
  messengerApp?.classList.add("has-open-conversation");
  botConversationTitle.textContent = chat.bot_name || "Бот SKY";
  const botProfile = loadedBots.find((item) => item.botId === chat.bot_id) ??
    loadedOwnedBots.find((item) => item.botId === chat.bot_id);
  renderBotCommandShortcuts(botProfile?.commands ?? []);
  if (botConversationAvatar) {
    botConversationAvatar.textContent = "⌘";
    botConversationAvatar.setAttribute("aria-label", "Автоматизированный бот");
  }
  if (botMessageInput) botMessageInput.value = "";
  if (botChatStatus) botChatStatus.textContent = "";
  await loadBotMessages();
  if (activeBotChat?.chat_uuid !== chat.chat_uuid) return;
  botMessagePollingTimer = window.setInterval(() => {
    if (document.visibilityState === "visible" && activeBotChat?.chat_uuid === chat.chat_uuid) {
      void loadBotMessages(true);
    }
  }, 4_000);
  botMessageInput?.focus();
}

function closeBotConversation(): void {
  if (botMessagePollingTimer !== null) {
    window.clearInterval(botMessagePollingTimer);
    botMessagePollingTimer = null;
  }
  activeBotChat = null;
  activeBotFather = false;
  if (botMessageInput) botMessageInput.placeholder = "Сообщение боту…";
  renderBotCommandShortcuts([]);
  if (botConversationPreview) {
    delete botConversationPreview.dataset.botFather;
    const trustNote = botConversationPreview.querySelector<HTMLElement>(".bot-trust-note");
    if (trustNote) trustNote.textContent = BOT_CHAT_PRIVACY_NOTE;
    botConversationPreview.hidden = true;
    delete botConversationPreview.dataset.chatId;
  }
  if (conversationPreview?.hidden) {
    messengerApp?.classList.remove("has-open-conversation");
    if (chatEmptyPanel) chatEmptyPanel.hidden = false;
  }
  if (botChatStatus) botChatStatus.textContent = "";
}

async function loadBotMessages(silent = false): Promise<void> {
  const chat = activeBotChat;
  if (!chat || !botMessageHistory) return;
  try {
    const messages = await botsApi.messages(chat.chat_uuid);
    if (activeBotChat?.chat_uuid !== chat.chat_uuid) return;
    const fragment = document.createDocumentFragment();
    if (messages.length === 0) {
      const empty = document.createElement("p");
      empty.className = "empty-state";
      empty.textContent = "Начни диалог с ботом — отправь первое сообщение.";
      fragment.append(empty);
    } else {
      for (const message of messages) {
        const bubble = document.createElement("article");
        bubble.className = "bot-message" + (message.sender === "user" ? " is-mine" : "");
        const body = document.createElement("p");
        body.textContent = message.text;
        const meta = document.createElement("small");
        const time = new Date(message.date).toLocaleTimeString("ru-RU", {
          hour: "2-digit",
          minute: "2-digit",
        });
        meta.textContent = (message.sender === "user" ? "Ты" : chat.bot_name) + " · " + time;
        bubble.append(body, meta);
        fragment.append(bubble);
      }
    }
    botMessageHistory.replaceChildren(fragment);
    botMessageHistory.scrollTop = botMessageHistory.scrollHeight;
  } catch (error) {
    if (!silent && botChatStatus) botChatStatus.textContent = publicError(error);
  }
}

botConversationBackButton?.addEventListener("click", () => {
  closeBotConversation();
  if (activeChatCategory === "bots") void refreshBotSection();
});

botMessageForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const chat = activeBotChat;
  const isBotFather = activeBotFather;
  const text = botMessageInput?.value.trim() ?? "";
  if ((!chat && !isBotFather) || !text || botMessageBusy || !botMessageSend) return;
  if (text.length > 4_000) {
    if (botChatStatus) botChatStatus.textContent = "Сообщение не должно превышать 4000 символов.";
    return;
  }
  botMessageBusy = true;
  botMessageSend.disabled = true;
  if (botChatStatus) botChatStatus.textContent = "";
  try {
    if (isBotFather) {
      await handleBotFatherInput(text);
      if (activeBotFather && botMessageInput) botMessageInput.value = "";
      return;
    }
    if (!chat) return;
    await botsApi.sendMessage(chat.chat_uuid, text);
    if (activeBotChat?.chat_uuid !== chat.chat_uuid) return;
    if (botMessageInput) botMessageInput.value = "";
    await loadBotMessages();
  } catch (error) {
    if (botChatStatus) botChatStatus.textContent = publicError(error);
  } finally {
    botMessageBusy = false;
    if (botMessageSend) botMessageSend.disabled = false;
  }
});

function setActiveChatCategory(category: "all" | "groups" | "bots"): void {
  if (category === "groups" && !groupConversationsAvailable) return;
  if (category === "bots" && conversationPreview && !conversationPreview.hidden) {
    closeConversation();
  } else if (category !== "bots") {
    closeBotConversation();
  }
  const previousCategory = activeChatCategory;
  activeChatCategory = category;
  if (category === "bots" && previousCategory !== "bots") activeBotView = "catalog";
  syncBotViewNavigation();
  for (const button of chatCategoryButtons) {
    const active = button.dataset.chatCategory === category;
    button.classList.toggle("is-active", active);
    if (active) button.setAttribute("aria-current", "true");
    else button.removeAttribute("aria-current");
  }
  groupRailButton?.classList.toggle("is-active", category === "groups");
  const botsActive = category === "bots" &&
    mainViewPanels.find((panel) => panel.dataset.mainView === "chats")?.hidden === false;
  botRailButton?.classList.toggle("is-active", botsActive);
  if (botsActive) botRailButton?.setAttribute("aria-current", "page");
  else botRailButton?.removeAttribute("aria-current");
  if (groupCreateToggle) groupCreateToggle.hidden = category !== "groups";
  if (category !== "groups" && groupCreateForm) {
    groupCreateForm.hidden = true;
    groupCreateToggle?.setAttribute("aria-expanded", "false");
  }
  syncBotViewNavigation();
  if (category === "bots") {
    void refreshBotSection();
  } else {
    renderConversations(loadedConversations);
  }
}

for (const button of chatCategoryButtons) {
  button.addEventListener("click", () => {
    const category = button.dataset.chatCategory;
    if (category === "all" || category === "groups" || category === "bots") setActiveChatCategory(category);
  });
}

groupRailButton?.addEventListener("click", () => {
  if (groupRailButton.disabled) return;
  showMainView("chats");
  setActiveChatCategory("groups");
});

botRailButton?.addEventListener("click", () => {
  showMainView("chats");
  setActiveChatCategory("bots");
});
groupCreateToggle?.addEventListener("click", () => {
  if (groupCreateToggle.disabled || !groupCreateForm) return;
  groupCreateForm.hidden = !groupCreateForm.hidden;
  groupCreateToggle.setAttribute("aria-expanded", String(!groupCreateForm.hidden));
  if (!groupCreateForm.hidden) groupCreateName?.focus();
});

groupCreateCancel?.addEventListener("click", () => {
  if (!pendingGroupCreation) groupCreateForm?.reset();
  else updateGroupCreationControls();
  if (groupCreateForm) groupCreateForm.hidden = true;
  groupCreateToggle?.setAttribute("aria-expanded", "false");
  if (groupCreateStatus && !pendingGroupCreation) groupCreateStatus.textContent = "";
});

groupCreateForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const session = activeDeviceSession;
  if (!groupConversationsAvailable || !session || groupCreationBusy ||
      !groupCreateName || !groupCreateMember || !groupCreateSubmit) return;

  const groupName = groupCreateName.value.trim();
  const memberPublicId = groupCreateMember.value;
  const accountPublicId = activeAccountPublicId;
  const groupNameLength = Array.from(groupName).length;
  if (groupNameLength < 1 || groupNameLength > 64) {
    if (groupCreateStatus) groupCreateStatus.textContent =
      "Название группы должно содержать от 1 до 64 символов.";
    return;
  }
  if (!accountPublicId) return;
  if (!acceptedContacts.some((contact) =>
    contact.status === "accepted" && contact.other_public_id === memberPublicId)) {
    if (groupCreateStatus) groupCreateStatus.textContent =
      "Выбери контакт, с которым уже подтверждена связь.";
    return;
  }

  if (pendingGroupCreation &&
      (pendingGroupCreationAccountId !== accountPublicId ||
       pendingGroupCreation.groupName !== groupName ||
       pendingGroupCreation.memberPublicId !== memberPublicId)) {
    if (groupCreateStatus) groupCreateStatus.textContent =
      "Предыдущая попытка ещё не подтверждена. Повтори её с тем же названием и участником.";
    return;
  }
  if (!pendingGroupCreation) {
    pendingGroupCreation = {
      conversationId: crypto.randomUUID(),
      groupName,
      memberPublicId,
    };
    pendingGroupCreationAccountId = accountPublicId;
    persistPendingGroupCreation(accountPublicId, pendingGroupCreation);
  }

  groupCreationBusy = true;
  groupCreateSubmit.textContent = "Создаём группу…";
  if (groupCreateStatus) groupCreateStatus.textContent =
    "Создаём группу и фиксируем приглашение для выбранного контакта…";
  updateGroupCreationControls();
  try {
    const attempt = pendingGroupCreation;
    if (!attempt) throw new Error("Не удалось восстановить ID попытки создания группы.");
    const created = await messagingApi.createGroup(
      attempt.conversationId,
      attempt.groupName,
      attempt.memberPublicId,
    );
    clearPendingGroupCreation(accountPublicId);
    groupCreateForm.reset();
    groupCreateForm.hidden = true;
    groupCreateToggle?.setAttribute("aria-expanded", "false");
    setActiveChatCategory("groups");
    await refreshMessenger();

    const conversation = loadedConversations.find((item) =>
      item.conversation_uuid === created.conversationId && item.kind === "group");
    if (conversation) {
      await openConversation(conversation);
      if (groupCreateStatus) {
        groupCreateStatus.textContent = created.duplicate
          ? "Эта группа уже была создана ранее. Чат открыт."
          : "Группа «" + created.groupName + "» создана. Чат открыт.";
      }
    } else if (groupCreateStatus) {
      groupCreateStatus.textContent = "Группа создана, но список пока не обновился. Обнови переписки.";
    }
  } catch (error) {
    if (groupCreateStatus) groupCreateStatus.textContent =
      "Нет подтверждения от сервера. Повтори отправку: сохранён прежний ID запроса, чтобы не создать дубликат. " +
      publicError(error);
  } finally {
    groupCreationBusy = false;
    updateGroupCreationControls();
  }
});

if (pendingGroupInviteToken && groupLinkJoinForm) {
  groupLinkJoinForm.hidden = false;
}

groupLinkJoinForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const token = pendingGroupInviteToken;
  if (!token || !groupLinkJoinSubmit || !groupLinkJoinStatus) return;
  if (!activeDeviceSession) {
    groupLinkJoinStatus.textContent = "Сначала войди в SKY и подтверди это устройство.";
    return;
  }
  groupLinkJoinSubmit.disabled = true;
  groupLinkJoinSubmit.textContent = "Отправляем запрос…";
  groupLinkJoinStatus.textContent = "Проверяем ссылку и отправляем запрос создателю группы…";
  try {
    const result = await messagingApi.redeemGroupInviteLink(token);
    pendingGroupInviteToken = null;
    history.replaceState(null, "", window.location.pathname + window.location.search);
    if (groupLinkJoinStatus) {
      groupLinkJoinStatus.textContent = result.duplicate
        ? "Ты уже отправлял запрос в группу «" + result.groupName + "». Дождись решения создателя."
        : "Запрос на вступление в группу «" + result.groupName +
          "» отправлен. Доступ появится после одобрения и принятия защищённого приглашения.";
    }
  } catch (error) {
    groupLinkJoinStatus.textContent = publicError(error);
  } finally {
    if (groupLinkJoinSubmit) {
      groupLinkJoinSubmit.disabled = !pendingGroupInviteToken;
      groupLinkJoinSubmit.textContent = pendingGroupInviteToken ? "Запросить вступление" : "Запрос отправлен";
    }
  }
});

groupInviteLinkCreate?.addEventListener("click", async () => {
  const conversation = activeConversation;
  const state = activeGroupMembersResult;
  if (!conversation || conversation.kind !== "group" || !state?.isCreatorDevice ||
      !activeDeviceSession || groupInviteLinkBusy || !groupInviteLinkExpiry) return;
  const expiry = Number(groupInviteLinkExpiry.value);
  if (expiry !== 24 && expiry !== 168 && expiry !== 720) {
    if (groupInviteLinkStatus) groupInviteLinkStatus.textContent = "Выбери срок действия ссылки.";
    return;
  }
  groupInviteLinkBusy = true;
  groupInviteLinkCreate.disabled = true;
  groupInviteLinkCreate.textContent = "Создаём…";
  if (groupInviteLinkStatus) groupInviteLinkStatus.textContent = "Создаём новую ссылку. Предыдущая активная ссылка будет отозвана.";
  try {
    const result = await messagingApi.createGroupInviteLink(
      conversation.conversation_uuid,
      expiry as 24 | 168 | 720,
    );
    activeGroupInviteLinkId = result.inviteLinkId;
    activeGroupInviteLinkConversationId = conversation.conversation_uuid;
    activeGroupInviteLinkUrl = result.inviteUrl;
    groupInviteLinkMemory.set(conversation.conversation_uuid, {
      inviteLinkId: result.inviteLinkId,
      inviteUrl: result.inviteUrl,
    });
    if (groupInviteLinkValue) {
      groupInviteLinkValue.value = result.inviteUrl;
      groupInviteLinkValue.hidden = false;
    }
    if (groupInviteLinkActions) groupInviteLinkActions.hidden = false;
    if (groupInviteLinkCopy) groupInviteLinkCopy.hidden = false;
    if (groupInviteLinkStatus) {
      groupInviteLinkStatus.textContent = "Ссылка действует до " +
        new Date(result.expiresAt).toLocaleString("ru-RU") +
        " и принимает не более " + result.maxUses + " запросов. Переход по ней сам по себе не добавляет участника.";
    }
  } catch (error) {
    if (groupInviteLinkStatus) groupInviteLinkStatus.textContent = publicError(error);
  } finally {
    groupInviteLinkBusy = false;
    groupInviteLinkCreate.disabled = false;
    groupInviteLinkCreate.textContent = "Создать новую ссылку";
  }
});

groupInviteLinkCopy?.addEventListener("click", async () => {
  const value = groupInviteLinkValue?.value;
  if (!value) return;
  try {
    await navigator.clipboard.writeText(value);
    if (groupInviteLinkStatus) groupInviteLinkStatus.textContent = "Ссылка скопирована.";
  } catch {
    groupInviteLinkValue?.focus();
    groupInviteLinkValue?.select();
    if (groupInviteLinkStatus) groupInviteLinkStatus.textContent =
      "Не удалось скопировать автоматически. Ссылка выделена — скопируй её вручную.";
  }
});

groupInviteLinkRevoke?.addEventListener("click", async () => {
  const conversation = activeConversation;
  const inviteLinkId = activeGroupInviteLinkId;
  if (!conversation || conversation.kind !== "group" || !inviteLinkId ||
      activeGroupInviteLinkConversationId !== conversation.conversation_uuid ||
      groupInviteLinkBusy) return;
  if (!window.confirm("Отозвать активную ссылку? Все новые запросы по ней будут отклоняться.")) return;
  groupInviteLinkBusy = true;
  groupInviteLinkRevoke.disabled = true;
  if (groupInviteLinkStatus) groupInviteLinkStatus.textContent = "Отзываем ссылку…";
  try {
    await messagingApi.revokeGroupInviteLink(conversation.conversation_uuid, inviteLinkId);
    activeGroupInviteLinkId = null;
    activeGroupInviteLinkConversationId = null;
    activeGroupInviteLinkUrl = null;
    groupInviteLinkMemory.delete(conversation.conversation_uuid);
    if (groupInviteLinkCopy) groupInviteLinkCopy.hidden = false;
    if (groupInviteLinkValue) {
      groupInviteLinkValue.value = "";
      groupInviteLinkValue.hidden = true;
    }
    if (groupInviteLinkActions) groupInviteLinkActions.hidden = true;
    if (groupInviteLinkStatus) groupInviteLinkStatus.textContent = "Ссылка отозвана. Создай новую, когда понадобится.";
  } catch (error) {
    if (groupInviteLinkStatus) groupInviteLinkStatus.textContent = publicError(error);
  } finally {
    groupInviteLinkBusy = false;
    groupInviteLinkRevoke.disabled = false;
  }
});

let conversationListClickHandlerAttached = false;

function ensureConversationListClickHandler(): void {
  if (!conversationList || conversationListClickHandlerAttached) return;
  conversationList.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const botButton = target.closest<HTMLButtonElement>("button.bot-chat-button");
    if (botButton) {
      if (botButton.dataset.botFatherShortcut === "true") {
        openBotFatherConversation();
        return;
      }
      const chatId = botButton.dataset.botChatId;
      if (chatId) {
        const chat = loadedBotChats.find((item) => item.chat_uuid === chatId);
        if (chat) void openBotConversation(chat);
      } else if (botButton.dataset.botId) {
        void startBotConversation(botButton.dataset.botId);
      }
      return;
    }
    const button = target.closest<HTMLButtonElement>("button.conversation-button");
    const conversationId = button?.dataset.conversationId;
    if (!conversationId) return;
    const conversation = loadedConversations.find(
      (item) => item.conversation_uuid === conversationId,
    );
    if (conversation) void openConversation(conversation);
  });
  conversationListClickHandlerAttached = true;
}

function renderConversations(conversations: ConversationEntry[]): void {
  if (!conversationList) return;
  ensureConversationListClickHandler();
  if (activeChatCategory === "bots") {
    void refreshBotSection();
    return;
  }

  const visible = activeChatCategory === "groups"
    ? conversations.filter((conversation) => conversation.kind === "group")
    : conversations;
  const existingButtons = Array.from(
    conversationList.querySelectorAll<HTMLButtonElement>("button.conversation-button"),
  );
  const existingById = new Map(
    existingButtons.map((button) => [button.dataset.conversationId ?? "", button]),
  );

  if (visible.length === 0) {
    for (const button of existingButtons) button.remove();
    const emptyText = activeChatCategory === "groups"
      ? "Групповых переписок пока нет."
      : "Переписок пока нет.";
    let empty = conversationList.querySelector<HTMLElement>(".empty-state");
    if (!empty) {
      conversationList.replaceChildren();
      empty = document.createElement("p");
      empty.className = "empty-state";
      conversationList.append(empty);
    }
    empty.textContent = emptyText;
    return;
  }

  conversationList.querySelector(".empty-state")?.remove();
  const retainedIds = new Set<string>();

  visible.forEach((conversation, index) => {
    const isGroup = conversation.kind === "group";
    const title = isGroup
      ? conversation.group_name || "Группа"
      : getContactDisplayName(conversation.other_public_id, conversation.other_display_name || `SKY ID ${conversation.other_public_id ?? "контакт"}`);
    const subtitle = isGroup
      ? `Группа · участников: ${Number.isSafeInteger(conversation.member_count) ? conversation.member_count : 0}`
      : conversation.other_public_id ? `SKY ID ${conversation.other_public_id}` : "Защищённая переписка";

    let button = existingById.get(conversation.conversation_uuid);
    if (!button) {
      button = document.createElement("button");
      button.type = "button";
      button.className = "conversation-button";
      const avatarWrap = document.createElement("span");
      avatarWrap.className = "conversation-avatar-wrap";
      const avatar = document.createElement("span");
      avatar.className = "conversation-list-avatar";
      avatar.setAttribute("aria-hidden", "true");
      avatarWrap.append(avatar);
      const copy = document.createElement("span");
      copy.className = "conversation-copy";
      const name = document.createElement("strong");
      const details = document.createElement("span");
      details.className = "item-meta";
      copy.append(name, details);
      button.append(avatarWrap, copy);
    }

    button.dataset.conversationId = conversation.conversation_uuid;
    button.dataset.conversationKind = conversation.kind;
    button.classList.toggle("is-active", activeConversationId === conversation.conversation_uuid);
    const avatarWrap = button.querySelector<HTMLElement>(".conversation-avatar-wrap");
    avatarWrap?.classList.toggle(
      "has-active-story",
      !isGroup && Boolean(conversation.other_public_id && activeStoryAuthorPublicIds.has(conversation.other_public_id)),
    );

    const avatar = button.querySelector<HTMLElement>(".conversation-list-avatar");
    if (avatar) {
      renderAvatarImage(
        avatar,
        isGroup ? null : conversation.other_public_id,
        isGroup ? null : conversation.other_avatar_updated_at,
        conversationInitials(title),
      );
      avatar.dataset.kind = conversation.kind;
    }
    const name = button.querySelector<HTMLElement>(".conversation-copy > strong");
    if (name) {
      name.replaceChildren(document.createTextNode(title));
      if (!isGroup && Number(conversation.other_verified) === 1) name.append(createVerifiedBadge());
    }
    const details = button.querySelector<HTMLElement>(".conversation-copy > .item-meta");
    if (details && details.textContent !== subtitle) details.textContent = subtitle;

    const currentAtIndex = conversationList.children.item(index);
    if (currentAtIndex !== button) {
      conversationList.insertBefore(button, currentAtIndex);
    }
    retainedIds.add(conversation.conversation_uuid);
  });

  for (const button of existingButtons) {
    const id = button.dataset.conversationId ?? "";
    if (!retainedIds.has(id)) button.remove();
  }
  filterMessengerLists(mainSearchInput?.value ?? "");
}


async function refreshUnreadConversationBadges(): Promise<void> {
  const accountAtStart = liveAccountPublicId;
  if (!accountAtStart || !conversationList || document.visibilityState !== "visible") return;
  try {
    const unread = await messagingApi.unreadConversationCounts();
    if (accountAtStart !== liveAccountPublicId || !conversationList) return;
    updateUnreadChatBadge(countUnreadMessages(unread));
    const counts = new Map(unread.map((item) => [item.conversationId, item.unreadCount]));
    for (const button of Array.from(
      conversationList.querySelectorAll<HTMLButtonElement>("button.conversation-button"),
    )) {
      const count = counts.get(button.dataset.conversationId ?? "") ?? 0;
      let avatarWrap = button.querySelector<HTMLElement>(".conversation-avatar-wrap");
      if (!avatarWrap) {
        const avatar = button.querySelector<HTMLElement>(".conversation-list-avatar");
        if (avatar) {
          avatarWrap = document.createElement("span");
          avatarWrap.className = "conversation-avatar-wrap";
          avatar.before(avatarWrap);
          avatarWrap.append(avatar);
        }
      }
      let badge = button.querySelector<HTMLElement>(".unread-count");
      if (count === 0) {
        badge?.remove();
        continue;
      }
      if (!badge) {
        badge = document.createElement("span");
        badge.className = "unread-count";
        (avatarWrap ?? button).append(badge);
      }
      badge.textContent = String(count);
      badge.setAttribute("aria-label", count + " непрочитанных сообщений");
    }
  } catch {
    // Unread metadata is supplementary; its failure must not block the conversation list.
  }
}

let activeConversationId: string | null = null;
let activeConversation: ConversationEntry | null = null;
let activeMlsRenderedFingerprint = "";
let activeMlsOutboundMessageIds: string[] = [];
const activeMlsReceiptSummaryCache = new Map<string, MlsMessageReceiptSummary>();
const backgroundMlsInboxCursors = new Map<string, string>();
const backgroundMlsSyncInFlight = new Set<string>();
const pendingBackgroundMlsSync = new Set<string>();
const mlsOutboxRetrySchedules = new Map<string, { attempt: number; retryAt: number }>();
const mlsOutboxRetryTimers = new Map<string, number>();
const mlsOutboxRetryInFlight = new Set<string>();

function clearMlsOutboxRetryTimer(conversationId: string): void {
  const timer = mlsOutboxRetryTimers.get(conversationId);
  if (timer !== undefined) window.clearTimeout(timer);
  mlsOutboxRetryTimers.delete(conversationId);
}

function clearAllMlsOutboxRetryTimers(): void {
  for (const timer of mlsOutboxRetryTimers.values()) window.clearTimeout(timer);
  mlsOutboxRetryTimers.clear();
}

let lastMlsOutboxRecoverySweepAt = 0;

async function retryLoadedMlsConversationOutboxes(force = false): Promise<void> {
  if (CLOUD_MESSAGE_MODE) return;
  const manager = mlsGroupManager;
  if (!manager || !activeDeviceSession || !navigator.onLine) return;
  const now = Date.now();
  if (!force && now - lastMlsOutboxRecoverySweepAt < 10_000) return;
  lastMlsOutboxRecoverySweepAt = now;

  // Outbox payloads are already encrypted and immutable. Sweep known
  // conversations after login and when connectivity returns so a page reload
  // cannot strand a durable message merely because its old timer was lost.
  for (const conversation of [...loadedConversations]) {
    if (manager !== mlsGroupManager || !navigator.onLine) return;
    await retryMlsConversationOutboxAutomatically(
      manager,
      conversation.conversation_uuid,
    );
  }
}

function retryDueMlsOutboxes(): void {
  if (CLOUD_MESSAGE_MODE) return;
  const manager = mlsGroupManager;
  if (!manager || !navigator.onLine) return;
  const now = Date.now();
  for (const [conversationId, schedule] of mlsOutboxRetrySchedules) {
    if (schedule.retryAt <= now) {
      void retryMlsConversationOutboxAutomatically(manager, conversationId);
    }
  }
  void retryLoadedMlsConversationOutboxes();
}

window.addEventListener("online", retryDueMlsOutboxes);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") retryDueMlsOutboxes();
});
function mlsMessagesFingerprint(messages: MlsConversationDisplayMessage[]): string {
  return messages.map((message) => [
    message.deliveryId,
    message.direction,
    String(message.createdAt),
    message.archived ? "archive" : "live",
    String(message.receiptSummary?.recipientCount ?? 0),
    String(message.receiptSummary?.deliveredCount ?? 0),
    String(message.receiptSummary?.readCount ?? 0),
  ].join(":")).join("|");
}
let activeInvitationRole: "initiator" | "recipient" | null = null;
let activeMlsInboxCursor: string | undefined;
let mlsSyncBusy = false;
const mlsSyncInFlight = new Set<string>();
const mlsSyncRetryTimers = new Map<string, number>();
const mlsSyncRetrySchedules = new Map<string, { attempt: number; retryAt: number }>();
let mlsPackageListBusy = false;
const mlsSendInFlight = new Set<string>();
const mlsInvitationInFlight = new Set<string>();
let pendingActiveMlsSyncConversationId: string | null = null;
let mlsKeyPackagePublishBusy = false;
let activeMlsJoined = false;
const publishedMlsKeyPackages = new Map<string, number>();
const pendingRejoinKeyPackagesPublished = new Set<string>();
const directMlsInvitationsStarted = new Set<string>();
let pendingMlsDraftSendConversationId: string | null = null;
let pendingMlsDraftWrite: Promise<void> = Promise.resolve();

function isActiveConversationViewVisible(): boolean {
  const chatsPanel = mainViewPanels.find((panel) => panel.dataset.mainView === "chats");
  return Boolean(
    document.visibilityState === "visible" &&
    chatsPanel && !chatsPanel.hidden &&
    conversationPreview && !conversationPreview.hidden,
  );
}

function canQueueDirectConversationMessage(): boolean {
  const hasReadOnlyArchivedHistory = Boolean(
    activeConversationId &&
    (restoredHistoryMessages.get(activeConversationId)?.length ?? 0) > 0,
  );
  const archiveAllowsDraft = !hasReadOnlyArchivedHistory || recoveryProofAllowsLocalDrafts;
  // A local draft is harmless even while the direct-chat device role is being
  // resolved. MLS encryption and delivery still require a joined ClientState.
  return Boolean(activeConversation?.kind === "direct" && archiveAllowsDraft);
}

function canQueuePendingGroupMessage(): boolean {
  return canQueuePendingMlsGroupMessage({
    conversationKind: activeConversation?.kind ?? null,
    invitationRole: activeInvitationRole,
    joined: activeMlsJoined,
    pendingInvitePublicId: activeGroupMembersResult?.pendingInvite?.publicId ?? null,
    activeAccountPublicId,
    joinedAccount: activeGroupMembersResult?.isJoinedAccount ?? false,
    archiveAllowsDraft: !(
      activeConversationId &&
      (restoredHistoryMessages.get(activeConversationId)?.length ?? 0) > 0
    ) || recoveryProofAllowsLocalDrafts,
  });
}

async function persistPendingMlsDraft(conversationId: string, text: string): Promise<void> {
  const write = pendingMlsDraftWrite.catch(() => undefined).then(async () => {
    const masterKey = accountMasterKey;
    const accountPublicId = activeAccountPublicId;
    if (!masterKey || !accountPublicId) {
      throw new Error("Аккаунт не разблокирован: нельзя безопасно сохранить черновик.");
    }
    const payload = new TextEncoder().encode(text);
    try {
      await mlsStateVault.savePendingMessageDraft(
        masterKey, accountPublicId, conversationId, payload,
      );
    } finally {
      payload.fill(0);
    }
  });
  pendingMlsDraftWrite = write;
  return write;
}

async function loadPendingMlsDraft(conversationId: string): Promise<string | null> {
  const masterKey = accountMasterKey;
  const accountPublicId = activeAccountPublicId;
  if (!masterKey || !accountPublicId) return null;
  const payload = await mlsStateVault.loadPendingMessageDraft(
    masterKey, accountPublicId, conversationId,
  );
  if (!payload) return null;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(payload);
    if (text.length > 12_000 || text.trim().length === 0) {
      throw new Error("Сохранённый черновик пуст или превышает допустимую длину.");
    }
    return text;
  } finally {
    payload.fill(0);
  }
}

async function removePendingMlsDraft(conversationId: string): Promise<void> {
  await pendingMlsDraftWrite.catch(() => undefined);
  const accountPublicId = activeAccountPublicId;
  if (!accountPublicId) return;
  await mlsStateVault.removePendingMessageDraft(accountPublicId, conversationId);
}

function pendingMlsDraftStatus(conversation: ConversationEntry): string {
  let waitingReason: string;
  if (conversation.kind === "group") {
    const code = getGroupMlsSendBlockCode({
      rosterVerified: activeGroupRosterVerified,
      pendingInvitePublicId: activeGroupMembersResult?.pendingInvite?.publicId ?? null,
      activeAccountPublicId,
      pendingRejoin: activeGroupPendingRejoin,
    });
    const reasonByCode: Record<typeof code, string> = {
      GROUP_ROSTER_NOT_VERIFIED: "сервер ещё не подтвердил состав участников группы",
      GROUP_INVITATION_IN_PROGRESS: "сейчас в группе завершается подключение другого участника",
      MLS_DEVICE_REJOIN_PENDING: "это устройство ждёт нового персонального Welcome от уже подключённого устройства аккаунта",
      MLS_WELCOME_PENDING: "персональное приглашение Welcome ещё не принято этим устройством",
      MLS_DEVICE_NOT_JOINED: "это устройство ещё не вступило в защищённую MLS-группу",
    };
    waitingReason = "ОЖИДАНИЕ " + code + ": " + reasonByCode[code];
  } else if (activeInvitationRole === "recipient") {
    waitingReason =
      "ОЖИДАНИЕ MLS_DIRECT_WELCOME: это устройство ожидает персональное защищённое приглашение Welcome от другого устройства аккаунта";
  } else if (activeInvitationRole === "initiator") {
    waitingReason =
      "ОЖИДАНИЕ MLS_DIRECT_PEER_JOIN: ждём завершения защищённого подключения собеседника";
  } else {
    waitingReason =
      "ОШИБКА MLS_DIRECT_ROLE_UNKNOWN: серверные данные не позволили определить роль устройств в этой личной переписке";
  }
  return "ЧЕРНОВИК ЗАШИФРОВАННО СОХРАНЁН НА ЭТОМ УСТРОЙСТВЕ. " +
    waitingReason + ". После завершения защищённого подключения SKY автоматически отправит сообщение.";
}

function formatMlsDiagnosticError(error: unknown): string {
  if (!(error instanceof Error)) return publicError(error);
  const diagnostic = error as Error & { code?: unknown; status?: unknown };
  const parts: string[] = [];
  if (typeof diagnostic.code === "string" && diagnostic.code.trim()) {
    parts.push("code=" + diagnostic.code);
  }
  if (typeof diagnostic.status === "number" && Number.isFinite(diagnostic.status)) {
    parts.push("HTTP=" + String(diagnostic.status));
  }
  parts.push((error.name && error.name !== "Error" ? error.name + ": " : "") + error.message);
  return parts.join(" | ");
}

function isMlsSendBusy(conversationId: string | null | undefined): boolean {
  return Boolean(conversationId && mlsSendInFlight.has(conversationId));
}

function isMlsInvitationBusy(conversationId: string | null | undefined): boolean {
  return Boolean(conversationId && mlsInvitationInFlight.has(conversationId));
}

function flushPendingActiveMlsSync(): void {
  if (CLOUD_MESSAGE_MODE) return;
  const pendingConversationId = pendingActiveMlsSyncConversationId;
  if (!pendingConversationId ||
      isMlsSendBusy(pendingConversationId) ||
      isMlsInvitationBusy(pendingConversationId) ||
      mlsSyncInFlight.has(pendingConversationId)) return;
  pendingActiveMlsSyncConversationId = null;
  if (activeConversationId !== pendingConversationId || !activeConversation) return;
  queueMicrotask(() => {
    if (activeConversationId === pendingConversationId &&
        !isMlsSendBusy(pendingConversationId) &&
        !isMlsInvitationBusy(pendingConversationId)) {
      void runAutomaticMlsConversationSetup(pendingConversationId);
    }
  });
}

function setMlsInvitationBusy(conversationId: string, busy: boolean): void {
  if (busy) {
    mlsInvitationInFlight.add(conversationId);
  } else {
    mlsInvitationInFlight.delete(conversationId);
    if (pendingBackgroundMlsSync.delete(conversationId)) {
      void syncBackgroundMlsConversation(conversationId);
    }
    flushPendingActiveMlsSync();
  }
  if (activeConversationId !== conversationId) return;
  if (mlsSyncButton) {
    mlsSyncButton.disabled = busy || mlsSyncBusy;
  }
  if (mlsRefreshPackagesButton) {
    mlsRefreshPackagesButton.disabled = busy || mlsPackageListBusy;
  }
  updateMlsComposerAvailability(activeMlsJoined);
}

async function waitForMlsGroupOperationIdle(
  conversationId: string,
  timeoutMs = 15_000,
  backgroundSyncOwnsIdleSlot = false,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  const getBusyState = () => ({
    syncInFlight: mlsSyncInFlight.has(conversationId),
    backgroundSyncInFlight: backgroundMlsSyncInFlight.has(conversationId),
    sendInFlight: isMlsSendBusy(conversationId),
    backgroundSyncOwnsIdleSlot,
  });
  while (shouldWaitForMlsGroupOperationIdle(getBusyState())) {
    if (Date.now() >= deadline) {
      const state = getBusyState();
      throw new Error(
        "MLS-операция этой группы не завершилась вовремя " +
        "(sync=" + String(state.syncInFlight) +
        ", backgroundSync=" + String(state.backgroundSyncInFlight) +
        ", send=" + String(state.sendInFlight) + "). " +
        "Повтори действие после обновления переписки.",
      );
    }
    await new Promise<void>((resolve) => window.setTimeout(resolve, 25));
  }
}

async function waitForMlsConversationSyncIdle(conversationId: string): Promise<void> {
  while (mlsSyncInFlight.has(conversationId) ||
      backgroundMlsSyncInFlight.has(conversationId)) {
    await new Promise<void>((resolve) => window.setTimeout(resolve, 25));
  }
}

async function refreshGroupInviteLinkInfo(conversationId: string): Promise<void> {
  if (!groupInviteLinkPanel || activeConversationId !== conversationId ||
      !activeGroupMembersResult?.isCreatorDevice) {
    if (groupInviteLinkPanel) groupInviteLinkPanel.hidden = true;
    return;
  }
  groupInviteLinkPanel.hidden = false;
  try {
    const result = await messagingApi.groupInviteLink(conversationId);
    if (activeConversationId !== conversationId || activeConversation?.kind !== "group") return;
    if (!result.link) {
      activeGroupInviteLinkId = null;
      activeGroupInviteLinkConversationId = conversationId;
      activeGroupInviteLinkUrl = null;
      groupInviteLinkMemory.delete(conversationId);
      if (groupInviteLinkValue) {
        groupInviteLinkValue.value = "";
        groupInviteLinkValue.hidden = true;
      }
      if (groupInviteLinkActions) groupInviteLinkActions.hidden = true;
      if (groupInviteLinkStatus) groupInviteLinkStatus.textContent = "Активной ссылки пока нет. Создай новую, когда понадобится.";
      return;
    }

    const cachedLink = groupInviteLinkMemory.get(conversationId);
    const sameLocalLink = Boolean(
      cachedLink && cachedLink.inviteLinkId === result.link.invite_link_uuid,
    );
    if (!sameLocalLink) groupInviteLinkMemory.delete(conversationId);
    activeGroupInviteLinkId = result.link.invite_link_uuid;
    activeGroupInviteLinkConversationId = conversationId;
    activeGroupInviteLinkUrl = sameLocalLink && cachedLink ? cachedLink.inviteUrl : null;
    if (groupInviteLinkActions) groupInviteLinkActions.hidden = false;
    if (groupInviteLinkCopy) groupInviteLinkCopy.hidden = !sameLocalLink;
    if (groupInviteLinkValue) {
      groupInviteLinkValue.hidden = !sameLocalLink;
      groupInviteLinkValue.value = activeGroupInviteLinkUrl ?? "";
    }
    if (groupInviteLinkStatus) {
      groupInviteLinkStatus.textContent = "Активная ссылка действует до " +
        new Date(result.link.expires_at).toLocaleString("ru-RU") +
        ". Запросов: " + result.link.uses_count + " из " + result.link.max_uses + "." +
        (sameLocalLink
          ? " Полная ссылка доступна на этом устройстве."
          : " Полный URL не хранится на сервере. Для повторной отправки создай новую ссылку.");
    }
  } catch {
    if (groupInviteLinkStatus) {
      groupInviteLinkStatus.textContent =
        "Управление ссылками появится после применения миграции приглашений на сервере.";
    }
  }
}

async function refreshGroupJoinRequests(conversationId: string): Promise<void> {
  if (!groupJoinRequestsPanel || !groupJoinRequestsList || !groupJoinRequestsStatus ||
      activeConversationId !== conversationId || !activeGroupMembersResult?.isCreatorDevice) {
    if (groupJoinRequestsPanel) groupJoinRequestsPanel.hidden = true;
    return;
  }
  groupJoinRequestsPanel.hidden = false;
  groupJoinRequestsStatus.textContent = "Проверяем запросы на вступление…";
  try {
    const result = await messagingApi.groupJoinRequests(conversationId);
    if (activeConversationId !== conversationId || activeConversation?.kind !== "group") return;
    groupJoinRequestsList.replaceChildren();
    if (result.requests.length === 0) {
      groupJoinRequestsStatus.textContent = "Запросов на вступление пока нет.";
      return;
    }
    groupJoinRequestsStatus.textContent = "Запросы ожидают решения создателя группы.";
    for (const joinRequest of result.requests) {
      const item = document.createElement("div");
      item.className = "messenger-item group-join-request-item";
      appendText(item, "strong", joinRequest.display_name || "Пользователь SKY");
      appendText(item, "span", "SKY ID " + joinRequest.public_id, "item-meta");
      const actions = document.createElement("div");
      actions.className = "group-create-actions";
      const approve = document.createElement("button");
      approve.type = "button";
      approve.className = "install-button";
      approve.textContent = "Одобрить";
      const decline = document.createElement("button");
      decline.type = "button";
      decline.className = "small-action";
      decline.textContent = "Отклонить";
      const decide = async (decision: "approve" | "decline") => {
        if (groupMemberAddBusy || activeConversationId !== conversationId) return;
        const prompt = decision === "approve"
          ? "Одобрить запрос? Пользователь попадёт в список ожидающих, а MLS Welcome всё равно потребуется отдельно."
          : "Отклонить запрос на вступление?";
        if (!window.confirm(prompt)) return;
        groupMemberAddBusy = true;
        approve.disabled = true;
        decline.disabled = true;
        groupJoinRequestsStatus.textContent = decision === "approve"
          ? "Готовим адресованное защищённое приглашение…"
          : "Отклоняем запрос…";
        try {
          await messagingApi.decideGroupJoinRequest(conversationId, joinRequest.request_uuid, decision);
          await refreshGroupMembers(conversationId);
          await refreshMessenger();
          if (groupJoinRequestsStatus && activeConversationId === conversationId) {
            groupJoinRequestsStatus.textContent = decision === "approve"
              ? "Запрос одобрен. Участник добавлен в ожидающие и должен принять адресованный ему MLS Welcome."
              : "Запрос отклонён.";
          }
        } catch (error) {
          groupJoinRequestsStatus.textContent = publicError(error);
          approve.disabled = false;
          decline.disabled = false;
        } finally {
          groupMemberAddBusy = false;
          if (groupMemberAddSubmit) updateGroupMemberAddSubmitState();
        }
      };
      approve.addEventListener("click", () => void decide("approve"));
      decline.addEventListener("click", () => void decide("decline"));
      actions.append(approve, decline);
      item.append(actions);
      groupJoinRequestsList.append(item);
    }
  } catch {
    groupJoinRequestsList.replaceChildren();
    groupJoinRequestsStatus.textContent =
      "Запросы по ссылке пока недоступны на этом сервере. Обновление схемы приглашений ещё не применено.";
  }
}

async function refreshGroupMembers(conversationId: string): Promise<void> {
  if (!groupMembersPanel || !groupMembersList || !groupMembersStatus ||
      activeConversationId !== conversationId || activeConversation?.kind !== "group") return;

  const requestId = ++groupMembersRequestSequence;
  groupMembersPanel.hidden = !groupDetailsExpanded;
  if (groupMembersRefresh) groupMembersRefresh.disabled = true;
  groupMembersStatus.textContent = "Обновляем список участников…";
  try {
    // A re-invited account may open its stale group-list entry a moment
    // before the creator's pending-invite transaction becomes visible.
    // Retry that exact transient 404 instead of leaving MLS composer locked.
    const result = await retryGroupRosterLookup(
      () => messagingApi.groupMembers(conversationId),
    );
    if (requestId !== groupMembersRequestSequence ||
        activeConversationId !== conversationId || activeConversation?.kind !== "group") return;

    activeGroupMembersResult = result;
    const knownDisplayNames = groupMemberDisplayNames.get(conversationId) ?? new Map<string, string>();
    const knownAvatarVersions = groupMemberAvatarVersions.get(conversationId) ?? new Map<string, number | null>();
    const knownVerification = groupMemberVerified.get(conversationId) ?? new Map<string, boolean>();
    for (const member of result.members) {
      const displayName = member.display_name.trim();
      const avatarVersionValue = member.avatar_updated_at === null || member.avatar_updated_at === undefined
        ? null : Number(member.avatar_updated_at);
      const avatarVersion = avatarVersionValue !== null && Number.isSafeInteger(avatarVersionValue) && avatarVersionValue > 0
        ? avatarVersionValue : null;
      const verified = Number(member.is_verified) === 1;
      if (displayName) {
        if (member.public_id) {
          knownDisplayNames.set(member.public_id, displayName);
          knownAvatarVersions.set(member.public_id, avatarVersion);
          knownVerification.set(member.public_id, verified);
        }
        for (const identityPublicId of member.identity_public_ids ?? []) {
          knownDisplayNames.set(identityPublicId, displayName);
          knownAvatarVersions.set(identityPublicId, avatarVersion);
          knownVerification.set(identityPublicId, verified);
        }
      }
    }
    groupMemberDisplayNames.set(conversationId, knownDisplayNames);
    groupMemberAvatarVersions.set(conversationId, knownAvatarVersions);
    groupMemberVerified.set(conversationId, knownVerification);
    activeGroupRosterVerified = true;
    activeGroupPendingRejoin = false;
    activeInvitationRole = null;
    updateMlsComposerAvailability(true);
    if (activeConversation) activeConversation.group_name = result.groupName;
    if (conversationTitle) conversationTitle.textContent = result.groupName;
    if (conversationSubtitle) {
      conversationSubtitle.textContent = `${result.members.length} участников`;
    }
    if (conversationAvatar) conversationAvatar.textContent = conversationInitials(result.groupName);
    const listedGroup = loadedConversations.find((item) => item.conversation_uuid === conversationId);
    if (listedGroup && listedGroup.group_name !== result.groupName) {
      listedGroup.group_name = result.groupName;
      renderConversations(loadedConversations);
    }
    if (groupRenameForm) groupRenameForm.hidden = !result.canEditDetails;
    if (groupRenameInput && !groupRenameDirty && !groupRenameBusy) {
      groupRenameInput.value = result.groupName;
    }
    if (groupRenameSubmit) {
      groupRenameSubmit.disabled = groupRenameBusy;
      groupRenameSubmit.textContent = groupRenameBusy ? "Сохраняем…" : "Сохранить название";
    }
    if (groupDescriptionText) {
      groupDescriptionText.textContent = result.description || "Описание не добавлено.";
    }
    if (groupDescriptionForm) {
      groupDescriptionForm.hidden = !result.canEditDetails;
    }
    if (groupDescriptionInput && !groupDescriptionDirty && !groupDescriptionBusy) {
      groupDescriptionInput.value = result.description;
    }
    if (groupDescriptionSubmit) {
      groupDescriptionSubmit.disabled = groupDescriptionBusy;
      groupDescriptionSubmit.textContent = groupDescriptionBusy ? "Сохраняем…" : "Сохранить описание";
    }
    groupMembersList.replaceChildren();
    const memberIds = new Set(result.members.map((item) => item.public_id));
    for (const member of result.members) {
      const item = document.createElement("div");
      item.className = "messenger-item group-member-item";
      const memberName = appendText(item, "strong", member.display_name || "Пользователь SKY");
      if (Number(member.is_verified) === 1) memberName.append(createVerifiedBadge());
      appendText(item, "span", "SKY ID " + member.public_id, "item-meta");
      const roleText = member.role === "owner"
        ? "Создатель группы"
        : member.role === "admin" ? "Администратор" : "Участник";
      appendText(item, "span", roleText, "item-meta");
      if (member.status === "joined" && member.public_id !== activeAccountPublicId &&
          result.canManageAdmins) {
        const roleButton = document.createElement("button");
        roleButton.type = "button";
        roleButton.className = "small-action group-admin-role-button";
        roleButton.textContent = member.role === "admin"
          ? "Снять права администратора"
          : "Назначить администратором";
        roleButton.disabled = groupMemberAddBusy;
        roleButton.addEventListener("click", async () => {
          if (groupMemberAddBusy || activeConversationId !== conversationId) return;
          const nextRole = member.role === "admin" ? "member" : "admin";
          const actionText = nextRole === "admin" ? "назначить администратором" : "снять права администратора у";
          if (!window.confirm(actionText + " пользователя " +
              (member.display_name || member.public_id) + "?")) return;
          groupMemberAddBusy = true;
          roleButton.disabled = true;
          if (groupMemberAddSubmit) groupMemberAddSubmit.disabled = true;
          groupMembersStatus.textContent = "Сохраняем права участника…";
          let roleUpdateMessage: string;
          try {
            await messagingApi.setGroupAdmin(conversationId, member.public_id, nextRole);
            roleUpdateMessage = nextRole === "admin"
              ? "Права администратора назначены. Он сможет менять название и описание группы."
              : "Права администратора сняты.";
          } catch (error) {
            roleUpdateMessage = publicError(error);
          } finally {
            groupMemberAddBusy = false;
            if (groupMemberAddSubmit) updateGroupMemberAddSubmitState();
            if (activeConversationId === conversationId) await refreshGroupMembers(conversationId);
          }
          if (activeConversationId === conversationId && groupMembersStatus) {
            groupMembersStatus.textContent = roleUpdateMessage;
          }
        });
        item.append(roleButton);
      }
      const statusText = member.status === "joined"
        ? "В группе"
        : member.status === "pending"
          ? "Подключается"
          : "Не подключён";
      appendText(item, "span", statusText, "item-meta");
      const canCancelBeforeKeyPackage =
        result.isCreatorDevice &&
        result.pendingInvite?.publicId === member.public_id &&
        result.pendingInvite.stage === "waiting_for_key_package" &&
        Boolean(mlsGroupManager && activeDeviceSession);
      if (member.status === "pending" && canCancelBeforeKeyPackage) {
        const cancelButton = document.createElement("button");
        cancelButton.type = "button";
        cancelButton.className = "small-action group-member-cancel-button";
        cancelButton.textContent = "Отменить приглашение";
        cancelButton.disabled = groupMemberAddBusy;
        cancelButton.addEventListener("click", async () => {
          if (groupMemberAddBusy || !window.confirm(
            "Отменить приглашение? Это возможно, пока создатель ещё не отправил MLS Commit и Welcome.",
          )) return;
          groupMemberAddBusy = true;
          cancelButton.disabled = true;
          if (groupMemberAddSubmit) groupMemberAddSubmit.disabled = true;
          if (groupMembersStatus) {
            groupMembersStatus.textContent = "Проверяем, что MLS-приглашение ещё не началось…";
          }
          try {
            await messagingApi.cancelGroupMemberInvite(conversationId, member.public_id);
            if (groupMembersStatus) {
              groupMembersStatus.textContent =
                "Приглашение отменено до криптографического подключения. Контакт удалён из ожидающих участников.";
            }
          } catch (error) {
            if (groupMembersStatus) {
              groupMembersStatus.textContent = publicError(error);
            }
          } finally {
            groupMemberAddBusy = false;
            await refreshGroupMembers(conversationId);
            await refreshMessenger();
          }
        });
        item.append(cancelButton);
      }
      if (member.status === "joined" && member.public_id !== activeAccountPublicId &&
          result.isCreatorDevice) {
        const removeButton = document.createElement("button");
        removeButton.type = "button";
        removeButton.className = "small-action group-member-remove-button";
        removeButton.textContent = "Удалить из группы";
        removeButton.disabled = groupMemberAddBusy;
        removeButton.addEventListener("click", async () => {
          if (groupMemberAddBusy || !window.confirm(
            "Удалить " + (member.display_name || "этого участника") +
            " из группы? Он потеряет доступ к этой группе, но аккаунт и остальные чаты останутся без изменений.",
          )) return;
          groupMemberAddBusy = true;
          removeButton.disabled = true;
          if (groupMemberAddSubmit) groupMemberAddSubmit.disabled = true;
          groupMembersStatus.textContent = "Удаляем участника из группы…";
          let removalError: string | null = null;
          try {
            await messagingApi.cancelGroupMemberInvite(conversationId, member.public_id);
          } catch (error) {
            removalError = publicError(error);
          } finally {
            groupMemberAddBusy = false;
            await refreshGroupMembers(conversationId);
            await refreshMessenger();
            groupMembersStatus.textContent = removalError
              ? "Не удалось удалить участника: " + removalError
              : "Участник удалён из группы. История сообщений остальных участников сохранена.";
          }
        });
        item.append(removeButton);
      }
      groupMembersList.append(item);
    }

    if (activeGroupInviteLinkConversationId !== conversationId) {
      activeGroupInviteLinkId = null;
      activeGroupInviteLinkConversationId = null;
      activeGroupInviteLinkUrl = null;
      if (groupInviteLinkValue) { groupInviteLinkValue.value = ""; groupInviteLinkValue.hidden = true; }
      if (groupInviteLinkCopy) groupInviteLinkCopy.hidden = false;
      if (groupInviteLinkActions) groupInviteLinkActions.hidden = true;
      if (groupInviteLinkStatus) groupInviteLinkStatus.textContent = "";
    }
    if (groupInviteLinkPanel) groupInviteLinkPanel.hidden = !result.isCreatorDevice;
    await refreshGroupInviteLinkInfo(conversationId);
    await refreshGroupJoinRequests(conversationId);

    const canInvite = result.canInvite && result.isCreatorDevice;
    if (groupMemberAddForm) groupMemberAddForm.hidden = !canInvite;
    if (groupMemberAddSelect) {
      // Preserve a selection made just before this event-driven roster refresh
      // completed so it cannot reset the required select before submit.
      const selectedMemberPublicId =
        groupMemberSelections.get(conversationId) || groupMemberAddSelect.value;
      groupMemberAddSelect.replaceChildren();
      const placeholder = document.createElement("option");
      placeholder.value = "";
      placeholder.textContent = "Выбери подтверждённый контакт";
      groupMemberAddSelect.append(placeholder);
      const availableContacts = acceptedContacts.filter((contact) =>
        !memberIds.has(contact.other_public_id));
      for (const contact of availableContacts) {
        const option = document.createElement("option");
        option.value = contact.other_public_id;
        option.textContent = (contact.other_display_name || "Пользователь SKY") +
          " · SKY ID " + contact.other_public_id;
        groupMemberAddSelect.append(option);
      }
      if (availableContacts.some((contact) =>
        contact.other_public_id === selectedMemberPublicId)) {
        groupMemberAddSelect.value = selectedMemberPublicId;
        groupMemberSelections.set(conversationId, selectedMemberPublicId);
      } else {
        groupMemberSelections.delete(conversationId);
      }
      groupMemberAddSelect.disabled = !canInvite || availableContacts.length === 0 || groupMemberAddBusy;
      updateGroupMemberAddSubmitState();
    }

    if (result.pendingInvite) {
      groupMembersStatus.textContent =
        "Подключаем " + result.pendingInvite.displayName + " к группе…";
    } else if (canInvite) {
      const availableCount = acceptedContacts.filter((contact) =>
        !memberIds.has(contact.other_public_id)).length;
      groupMembersStatus.textContent = availableCount > 0
        ? "Можно добавить ещё одного участника."
        : "Других контактов для добавления пока нет.";
    } else if (result.isCreatorDevice) {
      groupMembersStatus.textContent = "Управление участниками доступно создателю группы.";
    } else {
      groupMembersStatus.textContent = "Управление участниками недоступно на этом устройстве.";
    }
  } catch (error) {
    if (requestId === groupMembersRequestSequence &&
        activeConversationId === conversationId) {
      activeGroupMembersResult = null;
      activeGroupRosterVerified = false;
      // Preserve a previously confirmed rejoin requirement across a transient
      // roster error. Do not clear the security gate until a fresh roster or a
      // targeted Welcome confirms that this device has rejoined.
      groupMembersList.replaceChildren();
      if (groupMemberAddForm) groupMemberAddForm.hidden = true;
      const detail = publicError(error);
      groupMembersStatus.textContent = "Не удалось обновить список участников: " + detail;
      // Cloud message delivery is independent of the legacy MLS roster.
      updateMlsComposerAvailability(true);
      if (mlsMessageStatus) {
        mlsMessageStatus.textContent = "Не удалось обновить список участников: " + detail;
      }
    }
  } finally {
    if (requestId === groupMembersRequestSequence && groupMembersRefresh) {
      groupMembersRefresh.disabled = false;
    }
  }
}

groupMembersRefresh?.addEventListener("click", () => {
  if (activeConversation?.kind === "group") {
    void refreshGroupMembers(activeConversation.conversation_uuid);
  }
});

groupRenameInput?.addEventListener("input", () => {
  groupRenameDirty = true;
  if (groupRenameStatus) groupRenameStatus.textContent = "";
});

groupRenameForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const conversation = activeConversation;
  const state = activeGroupMembersResult;
  if (!conversation || conversation.kind !== "group" || !state?.canEditDetails ||
      !groupRenameInput || groupRenameBusy) return;

  const groupName = groupRenameInput.value.trim();
  const groupNameLength = Array.from(groupName).length;
  if (groupNameLength < 1 || groupNameLength > 64) {
    if (groupRenameStatus) {
      groupRenameStatus.textContent = "Название группы должно содержать от 1 до 64 символов.";
    }
    return;
  }
  if (groupName === state.groupName) {
    groupRenameDirty = false;
    groupRenameInput.value = state.groupName;
    if (groupRenameStatus) groupRenameStatus.textContent = "Название уже установлено.";
    return;
  }

  groupRenameBusy = true;
  groupRenameInput.disabled = true;
  if (groupRenameSubmit) {
    groupRenameSubmit.disabled = true;
    groupRenameSubmit.textContent = "Сохраняем…";
  }
  if (groupRenameStatus) groupRenameStatus.textContent = "Сохраняем новое название…";
  try {
    const updated = await messagingApi.renameGroup(conversation.conversation_uuid, groupName);
    groupRenameDirty = false;
    conversation.group_name = updated.groupName;
    if (conversationTitle) conversationTitle.textContent = updated.groupName;
    if (conversationAvatar) conversationAvatar.textContent = conversationInitials(updated.groupName);
    const listedGroup = loadedConversations.find(
      (item) => item.conversation_uuid === conversation.conversation_uuid,
    );
    if (listedGroup) listedGroup.group_name = updated.groupName;
    renderConversations(loadedConversations);
    await refreshMessenger();
    if (groupRenameStatus) groupRenameStatus.textContent = "Название группы сохранено.";
  } catch (error) {
    if (groupRenameStatus) groupRenameStatus.textContent = publicError(error);
  } finally {
    groupRenameBusy = false;
    groupRenameInput.disabled = false;
    if (groupRenameSubmit) {
      groupRenameSubmit.disabled = false;
      groupRenameSubmit.textContent = "Сохранить название";
    }
  }
});

groupDescriptionInput?.addEventListener("input", () => {
  groupDescriptionDirty = true;
  if (groupDescriptionStatus) groupDescriptionStatus.textContent = "";
});

groupDescriptionForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const conversation = activeConversation;
  const state = activeGroupMembersResult;
  if (!conversation || conversation.kind !== "group" || !state?.canEditDetails ||
      !groupDescriptionInput || groupDescriptionBusy) return;

  const description = groupDescriptionInput.value.trim();
  if (Array.from(description).length > 280) {
    if (groupDescriptionStatus) {
      groupDescriptionStatus.textContent = "Описание группы не должно превышать 280 символов.";
    }
    return;
  }
  if (description === state.description) {
    groupDescriptionDirty = false;
    groupDescriptionInput.value = state.description;
    if (groupDescriptionStatus) groupDescriptionStatus.textContent = "Описание уже установлено.";
    return;
  }

  groupDescriptionBusy = true;
  groupDescriptionInput.disabled = true;
  if (groupDescriptionSubmit) {
    groupDescriptionSubmit.disabled = true;
    groupDescriptionSubmit.textContent = "Сохраняем…";
  }
  if (groupDescriptionStatus) groupDescriptionStatus.textContent = "Сохраняем описание группы…";
  try {
    const updated = await messagingApi.updateGroupDescription(
      conversation.conversation_uuid,
      description,
    );
    groupDescriptionDirty = false;
    if (activeGroupMembersResult?.conversationId === conversation.conversation_uuid) {
      activeGroupMembersResult = { ...activeGroupMembersResult, description: updated.description };
    }
    if (groupDescriptionText) {
      groupDescriptionText.textContent = updated.description || "Описание не добавлено.";
    }
    await refreshMessenger();
    if (groupDescriptionStatus) groupDescriptionStatus.textContent = "Описание группы сохранено.";
  } catch (error) {
    if (groupDescriptionStatus) groupDescriptionStatus.textContent = publicError(error);
  } finally {
    groupDescriptionBusy = false;
    groupDescriptionInput.disabled = false;
    if (groupDescriptionSubmit) {
      groupDescriptionSubmit.disabled = false;
      groupDescriptionSubmit.textContent = "Сохранить описание";
    }
  }
});

groupMemberAddForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const conversation = activeConversation;
  const state = activeGroupMembersResult;
  if (!conversation || conversation.kind !== "group" || !state?.canInvite ||
      !state.isCreatorDevice || !groupMemberAddSelect || groupMemberAddBusy) return;

  const memberPublicId = groupMemberAddSelect.value;
  if (!acceptedContacts.some((contact) =>
    contact.status === "accepted" && contact.other_public_id === memberPublicId)) {
    if (groupMembersStatus) {
      groupMembersStatus.textContent = "Выбери контакт, с которым уже подтверждена связь.";
    }
    return;
  }

  groupMemberAddBusy = true;
  if (groupMemberAddSubmit) {
    groupMemberAddSubmit.disabled = true;
    groupMemberAddSubmit.textContent = "Добавляем…";
  }
  if (groupMembersStatus) groupMembersStatus.textContent =
    "Добавляем участника в группу…";
  try {
    const result = await messagingApi.addGroupMember(
      conversation.conversation_uuid,
      memberPublicId,
    );
    groupMemberSelections.delete(conversation.conversation_uuid);
    if (groupMemberAddSelect) groupMemberAddSelect.value = "";
    if (groupMembersStatus) {
      groupMembersStatus.textContent = result.duplicate
        ? "Этот человек уже состоит в группе."
        : "Участник добавлен в группу.";
    }
    await refreshMessenger();
    if (activeConversationId === conversation.conversation_uuid) {
      await refreshGroupMembers(conversation.conversation_uuid);
    }
  } catch (error) {
    if (groupMembersStatus) groupMembersStatus.textContent = publicError(error);
  } finally {
    groupMemberAddBusy = false;
    if (groupMemberAddSubmit) groupMemberAddSubmit.textContent = "Добавить участника";
    if (activeConversation?.kind === "group") {
      await refreshGroupMembers(activeConversation.conversation_uuid);
    }
  }
});

async function inviteMlsKeyPackage(
  available: Awaited<ReturnType<MlsGroupManager["listKeyPackages"]>>[number],
  requestedConversationId?: string,
  backgroundSyncOwnsIdleSlot = false,
): Promise<boolean> {
  if (CLOUD_MESSAGE_MODE) return false;
  const currentManager = mlsGroupManager;
  const requireActiveContext = requestedConversationId === undefined;
  const conversationId = requestedConversationId ?? activeConversation?.conversation_uuid;
  if (!currentManager || !conversationId || isMlsInvitationBusy(conversationId)) return false;
  const isTargetActive = () =>
    activeConversationId === conversationId &&
    activeConversation?.conversation_uuid === conversationId;
  const targetConversation = isTargetActive()
    ? activeConversation
    : loadedConversations.find((item) => item.conversation_uuid === conversationId);
  const targetKind = targetConversation?.kind ?? "group";
  const setTargetStatus = (message: string) => {
    if (isTargetActive() && mlsSetupStatus) mlsSetupStatus.textContent = message;
  };

  setMlsInvitationBusy(conversationId, true);
  let invitationFlushed = false;
  try {
    // Reserve only this conversation. The manager's Web Lock remains exclusive
    // per MLS group, while unrelated groups can prepare their invitations concurrently.
    setTargetStatus("Ожидаем завершения фоновой синхронизации…");
    await waitForMlsGroupOperationIdle(conversationId, 15_000, backgroundSyncOwnsIdleSlot);
    if (requireActiveContext && !isTargetActive()) {
      throw new Error("Открой эту переписку заново, чтобы безопасно продолжить подключение.");
    }
    setTargetStatus("Создаём защищённые Commit и Welcome…");
    await prepareMlsConversationInvitation(
      currentManager,
      conversationId,
      available.ownerPublicId,
      available.packageId,
      crypto.randomUUID(),
      (stage) => {
        if (!isTargetActive() || !mlsSetupStatus) return;
        const progressMessages = {
          "loading-operation": "Проверяем сохранённое приглашение…",
          "saving-operation": "Сохраняем защищённую запись приглашения…",
          "claiming-key-package": "Подтверждаем одноразовый ключ устройства участника…",
          "opening-group": "Открываем защищённое состояние группы…",
          "creating-commit-welcome": "Формируем MLS Commit и Welcome…",
          "validating-key-package": "Проверяем криптографическую подпись KeyPackage…",
          "creating-commit": "Создаём MLS Commit и адресованный Welcome…",
          "persisting-state": "Надёжно сохраняем новую эпоху MLS…",
          "state-persisted": "Защищённое приглашение подготовлено…",
          "closing-group": "Сохраняем новое состояние группы…",
        } satisfies Record<typeof stage, string>;
        mlsSetupStatus.textContent = progressMessages[stage];
      },
    );
    setTargetStatus("Передаём зашифрованные Commit и Welcome серверу…");
    const delivered = await flushMlsConversationOutbox(currentManager, conversationId);
    if (isTargetActive()) {
      setTargetStatus(targetKind === "group"
        ? "Защищённое приглашение отправлено. Ожидаем принятия участником."
        : "Защищённое подключение отправлено. Завершаем настройку переписки…");
      if (delivered === 0) {
        setTargetStatus("Проверяем сохранённое приглашение и завершаем подключение…");
      }
    }
    setTargetStatus("Сохраняем состояние приглашения…");
    invitationFlushed = true;
  } catch (error) {
    const detail = publicError(error);
    console.warn("[SKY] Background MLS invitation failed:", detail);
    if (isTargetActive()) {
      setMlsMessageStatus("ОШИБКА MLS_INVITATION_FAILED: " + detail, "error");
      if (isRetryableMlsOutboxError(error)) {
        scheduleMlsConversationSyncRetry(conversationId);
      }
    }
  } finally {
    setMlsInvitationBusy(conversationId, false);
    // Reconcile all pending groups; each conversation now owns an independent
    // invitation task and MLS state lock.
    queueAllBackgroundGroupInvitations();
  }

  if (invitationFlushed && isTargetActive()) {
    // Group administrators still choose each participant explicitly. A direct
    // chat has exactly one peer, so its MLS handshake is completely automatic.
    if (targetKind === "group") await refreshAvailableMlsKeyPackages();
    await syncActiveMlsConversation();
  }
  return invitationFlushed;
}

function scheduleBackgroundGroupInvitationRetry(conversationId: string, delayMs = 10_000): void {
  const existing = backgroundGroupInvitationRetryTimers.get(conversationId);
  if (existing !== undefined) window.clearTimeout(existing);
  const timer = window.setTimeout(() => {
    backgroundGroupInvitationRetryTimers.delete(conversationId);
    void syncBackgroundMlsConversation(conversationId);
  }, delayMs);
  backgroundGroupInvitationRetryTimers.set(conversationId, timer);
}

function queueBackgroundGroupInvitation(
  conversationId: string,
  backgroundSyncOwnsIdleSlot = false,
): Promise<void> {
  if (CLOUD_MESSAGE_MODE) return Promise.resolve();
  const existingTask = backgroundGroupInvitationTasks.get(conversationId);
  if (existingTask) return existingTask;

  const operation = (async () => {
    const conversation = loadedConversations.find((item) =>
      item.conversation_uuid === conversationId && item.kind === "group");
    const manager = mlsGroupManager;
    if (!conversation || !manager || !activeDeviceSession ||
        !navigator.onLine || document.visibilityState !== "visible" ||
        activeConversationId === conversationId || isMlsInvitationBusy(conversationId)) return;

    try {
      const roster = await messagingApi.groupMembers(conversationId);
      const isSelfDeviceJoin = Boolean(
        roster.pendingInvite &&
        roster.pendingInvite.publicId === activeAccountPublicId &&
        roster.isJoinedDevice,
      );
      if ((!roster.isCreatorDevice && !isSelfDeviceJoin) || !roster.pendingInvite ||
          roster.pendingInvite.stage !== "waiting_for_key_package") {
        return;
      }

      const packages = await manager.listKeyPackages(conversationId, 20);
      const inviteePackage = packages.find((item) =>
        item.ownerPublicId === roster.pendingInvite!.publicId);
      if (!inviteePackage) {
        scheduleBackgroundGroupInvitationRetry(conversationId, 30_000);
        return;
      }

      const attemptKey = conversationId + ":" +
        roster.pendingInvite.publicId + ":" + inviteePackage.packageId;
      if (automaticGroupInvitationInFlight.has(attemptKey)) return;
      const retryAt = automaticGroupInvitationRetryAt.get(attemptKey) ?? 0;
      if (Date.now() < retryAt) {
        scheduleBackgroundGroupInvitationRetry(conversationId, retryAt - Date.now());
        return;
      }

      automaticGroupInvitationInFlight.add(attemptKey);
      try {
        const invited = await inviteMlsKeyPackage(inviteePackage, conversationId, backgroundSyncOwnsIdleSlot);
        if (invited) {
          automaticGroupInvitationRetryAt.delete(attemptKey);
          const timer = backgroundGroupInvitationRetryTimers.get(conversationId);
          if (timer !== undefined) window.clearTimeout(timer);
          backgroundGroupInvitationRetryTimers.delete(conversationId);
        } else {
          automaticGroupInvitationRetryAt.set(attemptKey, Date.now() + 10_000);
          scheduleBackgroundGroupInvitationRetry(conversationId, 10_000);
        }
      } finally {
        automaticGroupInvitationInFlight.delete(attemptKey);
      }
    } catch (error) {
      console.warn("[SKY] Background group invitation reconciliation failed:", publicError(error));
      scheduleBackgroundGroupInvitationRetry(conversationId, 15_000);
    }
  })();

  backgroundGroupInvitationTasks.set(conversationId, operation);
  void operation.then(
    () => {
      if (backgroundGroupInvitationTasks.get(conversationId) === operation) {
        backgroundGroupInvitationTasks.delete(conversationId);
      }
    },
    () => {
      if (backgroundGroupInvitationTasks.get(conversationId) === operation) {
        backgroundGroupInvitationTasks.delete(conversationId);
      }
    },
  );
  return operation;
}
function queueBackgroundDirectDeviceInvitation(
  conversationId: string,
  backgroundSyncOwnsIdleSlot = false,
): Promise<void> {
  if (CLOUD_MESSAGE_MODE) return Promise.resolve();
  const existingTask = backgroundDirectDeviceInvitationTasks.get(conversationId);
  if (existingTask) return existingTask;

  const operation = (async () => {
    const conversation = loadedConversations.find((item) =>
      item.conversation_uuid === conversationId && item.kind === "direct");
    const manager = mlsGroupManager;
    const session = activeDeviceSession;
    const accountPublicId = activeAccountPublicId;
    if (!conversation || !manager || !session || !accountPublicId ||
        !navigator.onLine || document.visibilityState !== "visible" ||
        activeConversationId === conversationId || isMlsInvitationBusy(conversationId)) return;

    try {
      const siblingPackage = await findPendingDirectDeviceKeyPackage(
        manager,
        conversationId,
        accountPublicId,
        session.deviceId,
      );
      if (!siblingPackage) return;

      // A direct rejoin targets another device of this account only. The
      // invitation ledger, MLS lock and durable outbox remain the same as the
      // foreground path; no second epoch is created.
      const invitationKey = conversationId + ":device:" + siblingPackage.packageId;
      if (directMlsInvitationsStarted.has(invitationKey)) return;
      directMlsInvitationsStarted.add(invitationKey);

      const invited = await inviteMlsKeyPackage(
        siblingPackage,
        conversationId,
        backgroundSyncOwnsIdleSlot,
      );
      if (invited) {
        const timer = backgroundGroupInvitationRetryTimers.get(conversationId);
        if (timer !== undefined) window.clearTimeout(timer);
        backgroundGroupInvitationRetryTimers.delete(conversationId);
      } else {
        directMlsInvitationsStarted.delete(invitationKey);
        scheduleBackgroundGroupInvitationRetry(conversationId, 10_000);
      }
    } catch (error) {
      console.warn("[SKY] Background direct-device rejoin failed:", publicError(error));
      if (isRetryableMlsOutboxError(error)) {
        scheduleBackgroundGroupInvitationRetry(conversationId, 15_000);
      }
    }
  })();

  backgroundDirectDeviceInvitationTasks.set(conversationId, operation);
  void operation.then(
    () => {
      if (backgroundDirectDeviceInvitationTasks.get(conversationId) === operation) {
        backgroundDirectDeviceInvitationTasks.delete(conversationId);
      }
    },
    () => {
      if (backgroundDirectDeviceInvitationTasks.get(conversationId) === operation) {
        backgroundDirectDeviceInvitationTasks.delete(conversationId);
      }
    },
  );
  return operation;
}

function queueAllBackgroundDirectDeviceInvitations(): void {
  for (const conversation of loadedConversations) {
    if (conversation.kind === "direct" &&
        conversation.conversation_uuid !== activeConversationId) {
      void queueBackgroundDirectDeviceInvitation(conversation.conversation_uuid);
    }
  }
}

function queueAllBackgroundGroupInvitations(): void {
  for (const conversation of loadedConversations) {
    if (conversation.kind === "group" &&
        conversation.conversation_uuid !== activeConversationId) {
      void queueBackgroundGroupInvitation(conversation.conversation_uuid);
    }
  }
}

let accountWideMlsGroupReconciliationRunning = false;
let accountWideMlsGroupReconciliationPending = false;

/**
 * A newly published device KeyPackage invalidates the account-wide MLS view.
 * Reconcile every pending group, including the currently open group, so an
 * already-joined sibling device creates the targeted Commit + Welcome.
 */
function scheduleAccountWideMlsGroupReconciliation(): void {
  accountWideMlsGroupReconciliationPending = true;
  if (accountWideMlsGroupReconciliationRunning) return;

  accountWideMlsGroupReconciliationRunning = true;
  void (async () => {
    try {
      while (accountWideMlsGroupReconciliationPending) {
        accountWideMlsGroupReconciliationPending = false;
        try {
          await refreshMessenger();
        } catch (error) {
          console.warn("[SKY] Account-wide conversation refresh failed:", publicError(error));
        }

        // Background groups are coordinated by their already-joined device;
        // the currently open group needs an explicit roster refresh instead.
        queueAllBackgroundGroupInvitations();
        queueAllBackgroundDirectDeviceInvitations();
        const activeGroupId = activeConversation?.kind === "group"
          ? activeConversationId
          : null;
        if (activeGroupId) {
          await refreshGroupMembers(activeGroupId);
          if (activeConversationId === activeGroupId) {
            await runAutomaticMlsConversationSetup(activeGroupId);
          }
        }
        const activeDirectId = activeConversation?.kind === "direct" && activeMlsJoined
          ? activeConversationId
          : null;
        if (activeDirectId && activeConversationId === activeDirectId) {
          await refreshAvailableMlsKeyPackages();
        }
      }
    } finally {
      accountWideMlsGroupReconciliationRunning = false;
      if (accountWideMlsGroupReconciliationPending) {
        scheduleAccountWideMlsGroupReconciliation();
      }
    }
  })();
}

async function refreshAvailableMlsKeyPackages(): Promise<void> {
  if (CLOUD_MESSAGE_MODE) return;
  const manager = mlsGroupManager;
  const conversation = activeConversation;
  const canCoordinateDirectDeviceJoin =
    conversation?.kind === "direct" && activeMlsJoined;
  if (!manager || !conversation ||
      (activeInvitationRole !== "initiator" && !canCoordinateDirectDeviceJoin) ||
      !mlsKeyPackageList || !mlsSetupStatus || mlsPackageListBusy ||
      isMlsInvitationBusy(conversation.conversation_uuid)) return;
  mlsPackageListBusy = true;
  if (mlsRefreshPackagesButton) mlsRefreshPackagesButton.disabled = true;
  mlsKeyPackageList.replaceChildren();
  if (conversation.kind === "group") {
    mlsSetupStatus.textContent = "Обновляем список устройств приглашённых участников…";
  } else {
    mlsSetupStatus.textContent = "Автоматически подключаем защищённую переписку…";
  }
  try {
    const packages = await manager.listKeyPackages(conversation.conversation_uuid, 20);
    if (activeConversationId !== conversation.conversation_uuid) return;

    if (conversation.kind !== "group") {
      // A pending KeyPackage owned by this same account belongs to a new
      // sibling device. The already-joined device adds it to the current epoch
      // and sends a device-addressed Welcome; it never creates a second group.
      const siblingDevicePackage = packages.find((item) =>
        item.ownerPublicId === activeAccountPublicId &&
        item.deviceId !== activeDeviceSession?.deviceId);
      if (siblingDevicePackage) {
        const invitationKey = conversation.conversation_uuid + ":device:" +
          siblingDevicePackage.packageId;
        if (directMlsInvitationsStarted.has(invitationKey)) return;
        directMlsInvitationsStarted.add(invitationKey);
        const invited = await inviteMlsKeyPackage(siblingDevicePackage);
        if (!invited) directMlsInvitationsStarted.delete(invitationKey);
        return;
      }

      // Existing direct-chat setup is still used when this is the first device
      // for this account in the conversation.
      if (activeMlsJoined || activeInvitationRole !== "initiator") return;
      const peerPackage = packages.find((item) =>
        item.ownerPublicId === conversation.other_public_id);
      if (!peerPackage) {
        mlsSetupStatus.textContent = "Ожидаем собеседника. Защищённое подключение завершится автоматически, когда он откроет чат.";
        return;
      }
      const invitationKey = conversation.conversation_uuid + ":peer:" + peerPackage.packageId;
      if (directMlsInvitationsStarted.has(invitationKey)) return;
      directMlsInvitationsStarted.add(invitationKey);
      const invited = await inviteMlsKeyPackage(peerPackage);
      if (!invited) directMlsInvitationsStarted.delete(invitationKey);
      return;
    }

    const pendingInvite = activeGroupMembersResult?.pendingInvite;
    if (!pendingInvite || pendingInvite.stage !== "waiting_for_key_package") {
      clearMlsConversationSyncRetry(conversation.conversation_uuid);
      return;
    }

    // The server exposes one serialized pending member. Invite only a package
    // belonging to that exact SKY ID; never offer an arbitrary device picker.
    const inviteePackage = packages.find((item) =>
      item.ownerPublicId === pendingInvite.publicId);
    if (!inviteePackage) {
      // The first lookup can race the invitee's startup KeyPackage publication.
      // Keep reconciling with bounded backoff instead of waiting forever for
      // the one live invalidation event to arrive.
      if (shouldRetryMlsGroupKeyPackageDiscovery(
        conversation.kind,
        activeInvitationRole,
        pendingInvite.stage,
        false,
      )) {
        scheduleMlsConversationSyncRetry(conversation.conversation_uuid);
      }
      return;
    }

    const attemptKey = conversation.conversation_uuid + ":" +
      pendingInvite.publicId + ":" + inviteePackage.packageId;
    if (automaticGroupInvitationInFlight.has(attemptKey)) return;
    const retryAt = automaticGroupInvitationRetryAt.get(attemptKey) ?? 0;
    if (Date.now() < retryAt) {
      // A different group's invitation may have briefly owned the global MLS
      // invitation lock. Never let that transient busy result strand this
      // active group's pending invite without another attempt.
      scheduleMlsConversationSyncRetry(conversation.conversation_uuid);
      return;
    }

    automaticGroupInvitationInFlight.add(attemptKey);
    try {
      const invited = await inviteMlsKeyPackage(inviteePackage, conversation.conversation_uuid);
      if (invited) {
        automaticGroupInvitationRetryAt.delete(attemptKey);
      } else {
        automaticGroupInvitationRetryAt.set(attemptKey, Date.now() + 10_000);
        scheduleMlsConversationSyncRetry(conversation.conversation_uuid);
      }
    } finally {
      automaticGroupInvitationInFlight.delete(attemptKey);
    }
  } catch (error) {
    console.warn("[SKY] Background MLS KeyPackage lookup failed:", publicError(error));
    if (activeConversationId === conversation.conversation_uuid) {
      setMlsMessageStatus(
        "ОШИБКА MLS_KEY_PACKAGE_LOOKUP: " + formatMlsDiagnosticError(error),
        "error",
      );
      if (isRetryableMlsOutboxError(error)) {
        scheduleMlsConversationSyncRetry(conversation.conversation_uuid);
      }
    }
  } finally {
    mlsPackageListBusy = false;
    if (mlsRefreshPackagesButton) mlsRefreshPackagesButton.disabled = false;
  }
}

async function publishActiveMlsKeyPackage(): Promise<void> {
  if (CLOUD_MESSAGE_MODE) return;
  const manager = mlsGroupManager;
  const conversation = activeConversation;
  if (!manager || !conversation || activeInvitationRole !== "recipient" ||
      !mlsSetupStatus || mlsKeyPackagePublishBusy || activeMlsJoined) return;
  const conversationId = conversation.conversation_uuid;
  const isPendingRejoin = activeGroupPendingRejoin;
  const publishedUntil = publishedMlsKeyPackages.get(conversationId) ?? 0;
  // A re-invited device's previous KeyPackage was consumed by its first
  // Welcome. Ignore that old cache once, but remember the fresh package so
  // repeated live events cannot publish duplicate packages.
  const rejoinPackageAlreadyPublished = pendingRejoinKeyPackagesPublished.has(conversationId);
  if (publishedUntil > Date.now() &&
      (!isPendingRejoin || rejoinPackageAlreadyPublished)) return;

  mlsKeyPackagePublishBusy = true;
  if (mlsPublishButton) mlsPublishButton.disabled = true;
  mlsSetupStatus.textContent = "Автоматически подготавливаем защищённую переписку…";
  try {
    const packageId = crypto.randomUUID();
    const published = await manager.publishKeyPackage(packageId);
    publishedMlsKeyPackages.set(conversationId, published.expiresAt);
    if (isPendingRejoin) pendingRejoinKeyPackagesPublished.add(conversationId);
    if (activeConversationId === conversationId) {
      mlsSetupStatus.textContent = "Устройство подготовлено. Ожидаем защищённое подключение собеседника…";
    }
  } catch (error) {
    console.warn("[SKY] Background MLS KeyPackage publication failed:", publicError(error));
    if (activeConversationId === conversationId) {
      setMlsMessageStatus(
        "ОШИБКА MLS_KEY_PACKAGE_PUBLISH: " + formatMlsDiagnosticError(error),
        "error",
      );
      if (isRetryableMlsOutboxError(error)) scheduleMlsConversationSyncRetry(conversationId);
    }
  } finally {
    mlsKeyPackagePublishBusy = false;
    if (mlsPublishButton) mlsPublishButton.disabled = false;
  }
}


function updateMlsComposerAvailability(joined: boolean): void {
  // Retained under the legacy name while old archive/device tools are phased
  // out. Cloud chats are account-scoped and do not wait for MLS membership.
  activeMlsJoined = joined;
  const canCompose = Boolean(activeConversation);
  if (mlsMessageForm) mlsMessageForm.hidden = !canCompose;
  if (mlsMessageInput) {
    mlsMessageInput.disabled = !canCompose;
    mlsMessageInput.placeholder = "Напиши сообщение…";
  }
  if (mlsMessageSend) mlsMessageSend.disabled = !canCompose || cloudMessageActionInFlight;
  if (mlsVoiceRecordButton) {
    mlsVoiceRecordButton.disabled = !canCompose || cloudMessageActionInFlight;
  }
  renderVoicePreviewUi();
}

function groupAuthorFingerprint(authorsByDeliveryId?: ReadonlyMap<string, MlsMessageAuthor>): string {
  if (!authorsByDeliveryId?.size) return "";
  return [...authorsByDeliveryId.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([deliveryId, author]) => deliveryId + ":" + author.displayName + ":" + (author.publicId ?? "") + ":" + String(author.avatarUpdatedAt ?? "") + ":" + String(author.verified === true))
    .join("|");
}

function renderMlsMessages(
  messages: MlsConversationDisplayMessage[],
  authorsByDeliveryId?: ReadonlyMap<string, MlsMessageAuthor>,
): void {
  if (!messageHistory) return;
  renderMlsConversationMessages(messageHistory, messages, {
    // Sender labels add no value in a one-to-one conversation: bubble side
    // already communicates who wrote each message.
    showAuthorLabels: activeConversation?.kind === "group",
    ...(authorsByDeliveryId ? { authorsByDeliveryId } : {}),
  });
  activeMlsRenderedFingerprint =
    mlsMessagesFingerprint(messages) + "::authors:" + groupAuthorFingerprint(authorsByDeliveryId);
}

async function resolveGroupMessageAuthors(
  conversationId: string,
  messages: MlsConversationDisplayMessage[],
): Promise<Map<string, MlsMessageAuthor>> {
  const authors = new Map<string, MlsMessageAuthor>();
  if (activeConversation?.kind !== "group" ||
      activeConversationId !== conversationId ||
      !messages.length) return authors;

  const displayNames = groupMemberDisplayNames.get(conversationId) ?? new Map<string, string>();
  const avatarVersions = groupMemberAvatarVersions.get(conversationId) ?? new Map<string, number | null>();
  const verifiedByPublicId = groupMemberVerified.get(conversationId) ?? new Map<string, boolean>();
  const senderAccountByLeaf = new Map<number, string | null>();
  const manager = mlsGroupManager;
  let groupSession: Awaited<ReturnType<typeof loadMlsConversationGroup>> = null;

  try {
    for (const message of messages) {
      let senderPublicId = message.direction === "outbound" ? activeAccountPublicId : null;
      if (!senderPublicId && message.senderLeafIndex !== undefined && manager) {
        const leafIndex = message.senderLeafIndex;
        if (senderAccountByLeaf.has(leafIndex)) {
          senderPublicId = senderAccountByLeaf.get(leafIndex) ?? null;
        } else {
          groupSession ??= await loadMlsConversationGroup(manager, conversationId);
          const resolved = groupSession
            ? await groupSession.resolveSenderAccountPublicId(leafIndex)
            : null;
          senderAccountByLeaf.set(leafIndex, resolved);
          senderPublicId = resolved;
        }
      }

      if (!senderPublicId) continue;
      const displayName = displayNames.get(senderPublicId);
      if (displayName) authors.set(message.deliveryId, {
        displayName,
        publicId: senderPublicId,
        avatarUpdatedAt: avatarVersions.get(senderPublicId) ?? null,
        verified: verifiedByPublicId.get(senderPublicId) === true,
        isSelf: message.direction === "outbound"
      });
    }
  } catch {
    // Author decoration is best-effort; it must never hide verified message text.
  } finally {
    try {
      await groupSession?.close();
    } catch {
      // The MLS state remains authoritative; a display lookup must not interrupt chat.
    }
  }

  return authors;
}

async function refreshActiveMlsMessageReceipts(): Promise<void> {
  const transport = activeMlsReceiptTransport;
  const conversationId = activeConversationId;
  const container = messageHistory;
  const ids = activeMlsOutboundMessageIds;
  if (!transport || !conversationId || !container || !ids.length ||
      document.visibilityState !== "visible") return;

  try {
    const summaries = await transport.getMessageReceiptSummaries(conversationId, ids);
    if (transport !== activeMlsReceiptTransport || conversationId !== activeConversationId) return;

    for (const summary of summaries) {
      activeMlsReceiptSummaryCache.set(
        conversationId + ":" + summary.clientMessageId,
        summary,
      );
      const item = Array.from(container.querySelectorAll<HTMLElement>(".message-bubble"))
        .find((candidate) => candidate.dataset.deliveryId === summary.clientMessageId);
      const receipt = item?.querySelector<HTMLElement>(".message-receipt");
      if (!receipt) continue;

      const allRead = summary.recipientCount > 0 &&
        summary.readCount >= summary.recipientCount;
      const delivered = summary.deliveredCount > 0;
      receipt.classList.remove("is-sent", "is-delivered", "is-read");
      if (allRead) {
        receipt.textContent = "✓✓";
        receipt.classList.add("is-read");
        receipt.title = "Прочитано";
      } else if (delivered) {
        receipt.textContent = "✓✓";
        receipt.classList.add("is-delivered");
        receipt.title = summary.readCount > 0
          ? "Прочитано " + summary.readCount + " из " + summary.recipientCount
          : "Доставлено";
      } else {
        receipt.textContent = "✓";
        receipt.classList.add("is-sent");
        receipt.title = "Отправлено";
      }
      receipt.setAttribute("aria-label", receipt.title);
    }
  } catch {
    // The durable receipt stays on the server and is read on the next chat sync.
  }
}

const mlsSyncRunner = createCoalescedAsyncRunner();

function isRetryableMlsOutboxError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : "";
  const match = message.match(/^mls_http_([0-9]{3})_/u);
  if (!match) return true;
  const status = Number(match[1]);
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

function scheduleMlsOutboxRetry(conversationId: string): void {
  clearMlsOutboxRetryTimer(conversationId);
  const previous = mlsOutboxRetrySchedules.get(conversationId);
  const attempt = (previous?.attempt ?? 0) + 1;
  const delay = Math.min(1_000 * (2 ** Math.min(attempt - 1, 5)), 30_000);
  mlsOutboxRetrySchedules.set(conversationId, {
    attempt,
    retryAt: Date.now() + delay,
  });

  // Retry only the already-encrypted outbox packet that failed. This is a
  // one-shot timer, not a periodic inbox or D1 polling loop.
  const timer = window.setTimeout(() => {
    mlsOutboxRetryTimers.delete(conversationId);
    const manager = mlsGroupManager;
    if (!manager || !navigator.onLine) return;
    void retryMlsConversationOutboxAutomatically(manager, conversationId);
  }, delay);
  mlsOutboxRetryTimers.set(conversationId, timer);
}

async function retryMlsConversationOutboxAutomatically(
  manager: MlsGroupManager,
  conversationId: string,
): Promise<void> {
  if (CLOUD_MESSAGE_MODE || !navigator.onLine || mlsOutboxRetryInFlight.has(conversationId)) return;
  const scheduled = mlsOutboxRetrySchedules.get(conversationId);
  if (scheduled && Date.now() < scheduled.retryAt) return;

  mlsOutboxRetryInFlight.add(conversationId);
  try {
    const delivered = await flushMlsConversationOutbox(manager, conversationId);
    mlsOutboxRetrySchedules.delete(conversationId);
    clearMlsOutboxRetryTimer(conversationId);
    if (activeConversationId === conversationId && mlsMessageStatus &&
        shouldMarkMlsOutboxDeliveryRecovered(mlsMessageStatus.textContent, delivered)) {
      mlsMessageStatus.textContent = "Сообщение отправлено. Ждём подтверждения собеседника.";
      mlsMessageStatus.removeAttribute("title");
    }
  } catch (error) {
    if (isRetryableMlsOutboxError(error)) {
      scheduleMlsOutboxRetry(conversationId);
      if (activeConversationId === conversationId && mlsMessageStatus) {
        mlsMessageStatus.textContent =
          "Сообщение сохранено на устройстве в зашифрованном виде. SKY повторяет отправку автоматически.";
        mlsMessageStatus.title = publicError(error);
      }
    } else {
      mlsOutboxRetrySchedules.delete(conversationId);
      clearMlsOutboxRetryTimer(conversationId);
      if (activeConversationId === conversationId && mlsMessageStatus) {
        mlsMessageStatus.textContent =
          "Сообщение сохранено на устройстве, но сервер отклонил отправку. Код: " + publicError(error);
        mlsMessageStatus.title = publicError(error);
      }
    }
  } finally {
    mlsOutboxRetryInFlight.delete(conversationId);
  }
}

async function syncBackgroundMlsConversation(conversationId: string): Promise<void> {
  if (CLOUD_MESSAGE_MODE) return;
  const manager = mlsGroupManager;
  if (!manager || !activeDeviceSession || document.visibilityState !== "visible" ||
      !navigator.onLine) return;
  if (backgroundMlsSyncInFlight.has(conversationId)) {
    // Do not lose a newer group/member event just because an older sync is
    // still draining this conversation. Replay one fresh pass when it unlocks.
    pendingBackgroundMlsSync.add(conversationId);
    return;
  }
  if (isMlsSendBusy(conversationId) || isMlsInvitationBusy(conversationId)) {
    pendingBackgroundMlsSync.add(conversationId);
    return;
  }
  if (activeConversationId === conversationId && activeConversation &&
      isActiveConversationViewVisible()) {
    void syncActiveMlsConversation();
    return;
  }

  backgroundMlsSyncInFlight.add(conversationId);
  let acknowledgedAny = false;
  try {
    await retryMlsConversationOutboxAutomatically(manager, conversationId);
    let cursor = backgroundMlsInboxCursors.get(conversationId);
    // Drain in small pages so a burst of messages cannot leave older packets stranded.
    for (let page = 0; page < 4; page += 1) {
      const result = await syncMlsConversationInbox(manager, conversationId, {
        ...(cursor === undefined ? {} : { after: cursor }),
        deliveryLimit: 25,
      });
      acknowledgedAny ||= result.acknowledged > 0;
      if (result.nextCursor !== null) {
        cursor = result.nextCursor;
        backgroundMlsInboxCursors.set(conversationId, cursor);
      }
      if (result.acknowledged < 25 || result.nextCursor === null) break;
    }
    const backgroundConversation = loadedConversations.find((item) =>
      item.conversation_uuid === conversationId);
    if (backgroundConversation?.kind === "group") {
      await queueBackgroundGroupInvitation(conversationId, true);
    } else if (backgroundConversation?.kind === "direct") {
      await queueBackgroundDirectDeviceInvitation(conversationId, true);
    }
  } catch {
    // Background delivery is best-effort; retain the cursor and retry on the next pass.
  } finally {
    backgroundMlsSyncInFlight.delete(conversationId);
    if (acknowledgedAny) void refreshUnreadConversationBadges();
    if (pendingBackgroundMlsSync.delete(conversationId)) {
      queueMicrotask(() => void syncBackgroundMlsConversation(conversationId));
    }
  }
}

function syncBackgroundMlsConversations(): void {
  if (!mlsGroupManager || document.visibilityState !== "visible" || !navigator.onLine) return;
  for (const conversation of loadedConversations) {
    if (conversation.conversation_uuid !== activeConversationId ||
        !isActiveConversationViewVisible()) {
      void syncBackgroundMlsConversation(conversation.conversation_uuid);
    }
  }
}

async function syncActiveMlsConversation(): Promise<void> {
  if (CLOUD_MESSAGE_MODE) return;
  await mlsSyncRunner.run(async () => {
    const manager = mlsGroupManager;
    const conversation = activeConversation;
    if (!conversation || !activeConversationId ||
        document.visibilityState !== "visible") return;
    if (!manager || !mlsSetupStatus) return;
    if (mlsSyncBusy) {
      pendingActiveMlsSyncConversationId = conversation.conversation_uuid;
      return;
    }
    if (isMlsSendBusy(conversation.conversation_uuid) ||
        isMlsInvitationBusy(conversation.conversation_uuid)) {
      // The event has been received; retry once this conversation's own
      // send/invitation transaction releases its MLS state lock.
      pendingActiveMlsSyncConversationId = conversation.conversation_uuid;
      return;
    }
    mlsSyncBusy = true;
    mlsSyncInFlight.add(conversation.conversation_uuid);
    if (mlsSyncButton) mlsSyncButton.disabled = true;
    let synced: Awaited<ReturnType<typeof syncMlsConversation>> | null = null;
    try {
      await retryMlsConversationOutboxAutomatically(manager, conversation.conversation_uuid);
      synced = await syncMlsConversation(manager, conversation.conversation_uuid, {
        ...(activeMlsInboxCursor === undefined ? {} : { after: activeMlsInboxCursor }),
        // A pending Welcome for a sibling device must not interrupt this
        // device's composer. Require a fresh Welcome only for a server-confirmed
        // rejoin of the current account after group removal.
        // Direct chats retain the original strict Welcome behavior; only a
        // roster-verified group can safely skip a Welcome for a sibling device.
        ...(conversation.kind === "group"
          ? { requireFreshWelcome: activeGroupPendingRejoin }
          : {}),
      });
      if (activeConversationId !== conversation.conversation_uuid) return;
      if (synced.nextCursor !== null) {
        activeMlsInboxCursor = synced.nextCursor;
        backgroundMlsInboxCursors.set(conversation.conversation_uuid, synced.nextCursor);
      }
      if (synced.acceptedWelcomes.length > 0) {
        activeGroupPendingRejoin = false;
        activeGroupRosterVerified = true;
        pendingRejoinKeyPackagesPublished.delete(conversation.conversation_uuid);
      }
      // The server roster is authoritative when this same device has been
      // removed and is now waiting for a fresh targeted Welcome. Its old local
      // ClientState remains useful for history but must not unlock the composer.
      const joined = canUseLocalMlsGroupState({
        conversationKind: conversation.kind,
        localMlsJoined: synced.joined,
        groupPendingRejoin: activeGroupPendingRejoin,
      });
      updateMlsComposerAvailability(joined);
      if (!joined && pendingMlsDraftSendConversationId === conversation.conversation_uuid) {
        setMlsMessageStatus(pendingMlsDraftStatus(conversation));
      }
  
      const outboundMessageIds = synced.messages
        .filter((message) => message.direction === "outbound")
        .slice(-100)
        .map((message) => message.deliveryId);
      activeMlsOutboundMessageIds = outboundMessageIds;
      let receiptSummaries: MlsMessageReceiptSummary[] = [];
      if (outboundMessageIds.length > 0 && activeMlsReceiptTransport) {
        try {
          receiptSummaries = await activeMlsReceiptTransport.getMessageReceiptSummaries(
            conversation.conversation_uuid,
            outboundMessageIds,
          );
        } catch {
          // Receipt metadata is supplementary; its outage must not hide message history.
        }
      }
      if (activeConversationId !== conversation.conversation_uuid) return;
      for (const summary of receiptSummaries) {
        activeMlsReceiptSummaryCache.set(
          conversation.conversation_uuid + ":" + summary.clientMessageId,
          summary,
        );
      }
      while (activeMlsReceiptSummaryCache.size > 500) {
        const oldestKey = activeMlsReceiptSummaryCache.keys().next().value;
        if (oldestKey === undefined) break;
        activeMlsReceiptSummaryCache.delete(oldestKey);
      }
      const receiptSummaryById = new Map<string, MlsMessageReceiptSummary>(
        receiptSummaries.map((summary) => [summary.clientMessageId, summary]),
      );
      const archivedMessages = restoredHistoryMessages.get(conversation.conversation_uuid) ?? [];
      const displayMessages = mergeMlsConversationMessages(synced.messages, archivedMessages);
      for (const message of displayMessages) {
        if (!message.archived && message.direction === "outbound") {
          const cacheKey = conversation.conversation_uuid + ":" + message.deliveryId;
          const receiptSummary = receiptSummaryById.get(message.deliveryId) ??
            activeMlsReceiptSummaryCache.get(cacheKey);
          if (receiptSummary) message.receiptSummary = receiptSummary;
        }
      }
      if (displayMessages.length > 0 || joined) {
        const authorsByDeliveryId = conversation.kind === "group"
          ? await resolveGroupMessageAuthors(conversation.conversation_uuid, displayMessages)
          : undefined;
        if (activeConversationId !== conversation.conversation_uuid) return;
        const fingerprint = mlsMessagesFingerprint(displayMessages) +
          "::authors:" + groupAuthorFingerprint(authorsByDeliveryId);
        if (fingerprint !== activeMlsRenderedFingerprint || !messageHistory?.hasChildNodes()) {
          renderMlsMessages(displayMessages, authorsByDeliveryId);
        }
      } else if (messageHistory && activeMlsRenderedFingerprint !== "__not-joined__") {
        // Keep the conversation visually empty while the internal MLS handshake
        // is completing; protocol state is never rendered as chat content.
        messageHistory.replaceChildren();
        activeMlsRenderedFingerprint = "__not-joined__";
      }
      const inboundReadFingerprint = synced.messages.filter((message) => message.direction === "inbound")
        .slice(-100).map((message) => message.deliveryId).join(",");
      if (inboundReadFingerprint && inboundReadFingerprint !== activeMlsReadReceiptFingerprint && activeMlsReceiptTransport) {
        try {
          await activeMlsReceiptTransport.markConversationRead(conversation.conversation_uuid);
          activeMlsReadReceiptFingerprint = inboundReadFingerprint;
          void refreshUnreadConversationBadges();
        } catch {
          // Retry on a later visible sync while this conversation remains open.
        }
      }
      if (activeConversationId !== conversation.conversation_uuid) return;
      if (synced.acceptedWelcomes.length > 0 && synced.skippedWelcomes.length > 0) {
        mlsSetupStatus.textContent = "Принято приглашений на этом устройстве: " + synced.acceptedWelcomes.length +
          ". Ещё " + synced.skippedWelcomes.length + " Welcome оставлены без ACK для других устройств аккаунта.";
      } else if (synced.acceptedWelcomes.length > 0) {
        mlsSetupStatus.textContent = "Защищённое подключение принято. Устройство вступило в MLS-группу.";
      } else if (!joined && conversation.kind === "group" &&
          activeInvitationRole === "recipient" && activeGroupPendingRejoin) {
        mlsSetupStatus.textContent =
          (publishedMlsKeyPackages.get(conversation.conversation_uuid) ?? 0) > Date.now()
            ? "Устройство подготовлено. Ожидаем новое защищённое приглашение…"
            : "Подготавливаем новое защищённое подключение к группе…";
      } else if (synced.skippedWelcomes.length > 0) {
        mlsSetupStatus.textContent = "Получены Welcome для других устройств аккаунта (" +
          synced.skippedWelcomes.length + "). Доставка оставлена без ACK до получения целевым устройством.";
      } else if (!joined && conversation.kind === "group" && activeInvitationRole === "initiator") {
        mlsSetupStatus.textContent = "Выбери участника группы. Его устройство подключится автоматически, когда он откроет приглашение.";
      } else if (!joined && conversation.kind === "group" && activeInvitationRole === "recipient") {
        mlsSetupStatus.textContent = "Подключаем тебя к группе автоматически…";
      } else if (!joined && conversation.kind === "group" && activeInvitationRole === null) {
        mlsSetupStatus.textContent = "Это другое устройство создателя группы. Оно не получает старое MLS-состояние автоматически; используй устройство, на котором группа была создана.";
      } else if (!joined && activeInvitationRole === "initiator") {
        mlsSetupStatus.textContent = "Ожидаем собеседника. Защищённое подключение завершится автоматически, когда он откроет чат.";
      } else if (!joined && activeInvitationRole === "recipient" &&
          (publishedMlsKeyPackages.get(conversation.conversation_uuid) ?? 0) > Date.now()) {
        mlsSetupStatus.textContent = "Устройство подготовлено. Ожидаем защищённое подключение собеседника…";
      } else if (!joined && activeInvitationRole === "recipient") {
        mlsSetupStatus.textContent = "Автоматически подготавливаем защищённую переписку…";
      } else if (!joined) {
        mlsSetupStatus.textContent = "Защищённое подключение пока недоступно для этого устройства.";
      } else if (synced.processed > 0 || synced.acknowledged > 0) {
        mlsSetupStatus.textContent = "Защищённая синхронизация выполнена. Обработано: " +
          synced.processed + ", подтверждено: " + synced.acknowledged + ".";
      } else {
        mlsSetupStatus.textContent = "Защищённая переписка синхронизирована.";
      }
    } catch (error) {
      if (activeConversationId === conversation.conversation_uuid) {
        const detail = formatMlsDiagnosticError(error);
        console.warn("[SKY] Background MLS synchronization failed:", detail);
        const syncCode = conversation.kind === "group"
          ? "MLS_GROUP_SYNC_FAILED"
          : "MLS_DIRECT_SYNC_FAILED";
        setMlsMessageStatus("ОШИБКА " + syncCode + ": " + detail, "error");
        if (mlsSetupStatus) {
          mlsSetupStatus.textContent = "Защищённая синхронизация остановилась: " + detail;
        }
        if (isRetryableMlsOutboxError(error)) {
          scheduleMlsConversationSyncRetry(conversation.conversation_uuid);
        }
      }
    } finally {
      for (const message of synced?.messages ?? []) {
        message.message.fill(0);
        message.authenticatedData.fill(0);
      }
      mlsSyncInFlight.delete(conversation.conversation_uuid);
      mlsSyncBusy = mlsSyncInFlight.size > 0;
      if (mlsSyncButton) {
        mlsSyncButton.disabled = isMlsInvitationBusy(activeConversationId) || mlsSyncBusy;
      }
      updateMlsComposerAvailability(activeMlsJoined);
      if (activeMlsJoined &&
          pendingMlsDraftSendConversationId === activeConversationId &&
          mlsMessageInput?.value.trim()) {
        pendingMlsDraftSendConversationId = null;
        queueMicrotask(() => mlsMessageForm?.requestSubmit());
      }
    }
  
  });
}

function clearMlsConversationSyncRetry(conversationId: string): void {
  const timer = mlsSyncRetryTimers.get(conversationId);
  if (timer !== undefined) window.clearTimeout(timer);
  mlsSyncRetryTimers.delete(conversationId);
  mlsSyncRetrySchedules.delete(conversationId);
}

function clearAllMlsConversationSyncRetries(): void {
  for (const timer of mlsSyncRetryTimers.values()) window.clearTimeout(timer);
  mlsSyncRetryTimers.clear();
  mlsSyncRetrySchedules.clear();
}

function scheduleMlsConversationSyncRetry(conversationId: string): void {
  const oldTimer = mlsSyncRetryTimers.get(conversationId);
  if (oldTimer !== undefined) window.clearTimeout(oldTimer);
  mlsSyncRetryTimers.delete(conversationId);
  const previous = mlsSyncRetrySchedules.get(conversationId);
  const attempt = (previous?.attempt ?? 0) + 1;
  const delay = Math.min(1_500 * (2 ** Math.min(attempt - 1, 5)), 30_000);
  mlsSyncRetrySchedules.set(conversationId, { attempt, retryAt: Date.now() + delay });
  const timer = window.setTimeout(() => {
    mlsSyncRetryTimers.delete(conversationId);
    if (!navigator.onLine || document.visibilityState !== "visible" ||
        activeConversationId !== conversationId || !activeConversation) return;
    void (async () => {
      // Refresh the server roster before retrying so a completed Welcome ACK
      // clears this invite's retry instead of using a stale waiting stage.
      if (activeConversation?.kind === "group") {
        await refreshGroupMembers(conversationId);
      }
      if (activeConversationId !== conversationId || !activeConversation) return;
      await runAutomaticMlsConversationSetup(conversationId);
    })();
  }, delay);
  mlsSyncRetryTimers.set(conversationId, timer);
}

function retryDueMlsConversationSyncs(): void {
  if (!navigator.onLine || document.visibilityState !== "visible" || !activeConversation) return;
  const now = Date.now();
  for (const [conversationId, schedule] of mlsSyncRetrySchedules) {
    if (schedule.retryAt > now || activeConversationId !== conversationId) continue;
    const timer = mlsSyncRetryTimers.get(conversationId);
    if (timer !== undefined) window.clearTimeout(timer);
    mlsSyncRetryTimers.delete(conversationId);
    void (async () => {
      if (activeConversation?.kind === "group") {
        await refreshGroupMembers(conversationId);
      }
      if (activeConversationId !== conversationId || !activeConversation) return;
      await runAutomaticMlsConversationSetup(conversationId);
    })();
  }
}

/** Runs the direct-chat MLS handshake and recovery entirely in the background. */
async function runAutomaticMlsConversationSetup(conversationId: string): Promise<void> {
  if (CLOUD_MESSAGE_MODE) return;
  const conversation = activeConversation;
  const manager = mlsGroupManager;
  if (!manager || !conversation || activeConversationId !== conversationId ||
      !isActiveConversationViewVisible()) return;

  let directConversationSynced = false;
  if (conversation.kind === "direct") {
    // Restore this device's own local ClientState before asking the server
    // whether it needs a sibling-device Welcome. A server membership record
    // alone does not mean local MLS state was lost.
    await syncActiveMlsConversation();
    directConversationSynced = true;
    if (activeConversationId !== conversationId || activeConversation !== conversation) return;
  }

  if (conversation.kind === "direct" && !activeMlsJoined &&
      !directDeviceJoinInFlight.has(conversationId)) {
    directDeviceJoinInFlight.add(conversationId);
    let sameAccountJoinPending = false;
    let existingDeviceStateMissing = false;
    let joinCheckFailed = false;
    try {
      const join = await manager.requestDirectDeviceJoin(conversationId);
      if (activeConversationId !== conversationId || activeConversation !== conversation) return;
      if (join.status === "pending") {
        activeInvitationRole = "recipient";
        sameAccountJoinPending = true;
        await publishActiveMlsKeyPackage();
        scheduleMlsConversationSyncRetry(conversationId);
      } else if (join.status === "joined") {
        // Server membership without a local ClientState means this device lost
        // its MLS epoch. Never create a competing direct-chat group silently.
        existingDeviceStateMissing = true;
        const detail =
          "сервер считает устройство подключённым, но локальный MLS ClientState на нём отсутствует";
        if (mlsSetupStatus) {
          mlsSetupStatus.textContent =
            "ОШИБКА MLS_DIRECT_LOCAL_STATE_MISSING: " + detail + ". Нужен персональный Welcome с другого сохранённого устройства аккаунта.";
        }
        setMlsMessageStatus(
          "ОШИБКА MLS_DIRECT_LOCAL_STATE_MISSING: " + detail +
          ". Отправка закрыта для безопасности; новая MLS-группа автоматически создаваться не будет.",
          "error",
        );
      }
      // source_required means this is the first device for this account in
      // this direct conversation; continue the normal peer Welcome flow.
    } catch (error) {
      const message = publicError(error);
      if (/direct_device_invitation_pending/u.test(message)) {
        activeInvitationRole = "recipient";
        sameAccountJoinPending = true;
        setMlsMessageStatus(
          "ОЖИДАНИЕ MLS_DIRECT_DEVICE_SLOT: другое устройство этого аккаунта уже подключается к этой личной переписке. Не создаём второе приглашение; после подтверждения первого устройство подключится автоматически. Подробность сервера: " +
          formatMlsDiagnosticError(error),
        );
        scheduleMlsConversationSyncRetry(conversationId);
      } else {
        joinCheckFailed = true;
        console.warn("[SKY] Direct-chat device join request failed:", message);
        setMlsMessageStatus(
          "ОШИБКА MLS_DIRECT_DEVICE_JOIN: " + formatMlsDiagnosticError(error),
          "error",
        );
        scheduleMlsConversationSyncRetry(conversationId);
        if (mlsSetupStatus) mlsSetupStatus.textContent =
          "Не удалось безопасно проверить подключение этого устройства: " +
          formatMlsDiagnosticError(error);
      }
    } finally {
      directDeviceJoinInFlight.delete(conversationId);
    }
    if (sameAccountJoinPending || existingDeviceStateMissing || joinCheckFailed) return;
  }

  if (conversation.kind === "group" && activeGroupRosterVerified && activeGroupMembersResult) {
    const roster = activeGroupMembersResult;
    if (roster.isJoinedAccount && !roster.isJoinedDevice) {
      activeGroupPendingRejoin = true;
      if (roster.pendingInvite && roster.pendingInvite.publicId !== activeAccountPublicId) {
        // Keep this device idle while a different member uses the single
        // serialized Commit/Welcome slot. Retry with bounded backoff even if
        // its completion event is missed while this browser is suspended.
        activeInvitationRole = null;
        scheduleMlsConversationSyncRetry(conversationId);
      } else {
        activeInvitationRole = "recipient";
        if (!roster.pendingInvite && !groupDeviceJoinInFlight.has(conversationId)) {
          groupDeviceJoinInFlight.add(conversationId);
          try {
            await manager.requestGroupDeviceJoin(conversationId);
            if (activeConversationId === conversationId) {
              await refreshGroupMembers(conversationId);
            }
          } catch (error) {
            const message = publicError(error);
            // Another serialized member invitation may be finishing. Its ACK or
            // structural event will retry this device join; do not spin or weaken MLS.
            if (/group_invitation_pending/u.test(message)) {
              // The serialized invite may have appeared after the roster read.
              // Retry after its ACK rather than stranding this same-account join.
              setMlsMessageStatus(
                "ОЖИДАНИЕ MLS_GROUP_INVITATION_SLOT: группа сейчас подключает другого участника; после его Welcome повторим подключение этого устройства.",
              );
              scheduleMlsConversationSyncRetry(conversationId);
            } else {
              console.warn("[SKY] Background group device join request failed:", message);
              setMlsMessageStatus(
                "ОШИБКА MLS_GROUP_DEVICE_JOIN: " + formatMlsDiagnosticError(error),
                "error",
              );
              if (isRetryableMlsOutboxError(error)) scheduleMlsConversationSyncRetry(conversationId);
            }
          } finally {
            groupDeviceJoinInFlight.delete(conversationId);
          }
        }
      }
    } else if (roster.pendingInvite?.publicId === activeAccountPublicId &&
        roster.isJoinedDevice) {
      activeInvitationRole = "initiator";
      activeGroupPendingRejoin = false;
    }
  }

  if (!directConversationSynced) await syncActiveMlsConversation();
  if (activeConversationId !== conversationId || activeConversation !== conversation ||
      mlsSyncInFlight.has(conversationId) || isMlsSendBusy(conversationId) ||
      isMlsInvitationBusy(conversationId) || mlsPackageListBusy ||
      mlsKeyPackagePublishBusy) return;

  // The original creator device owns the initial MLS epoch. Create that
  // creator-only state immediately, instead of waiting for an invitee to open
  // SKY and publish a KeyPackage. Otherwise an offline invitee leaves the
  // freshly created group with no local group state and a permanently disabled
  // composer. The exact server roster and creator-device check keep sibling
  // devices from independently creating a competing MLS group.
  const creatorGroupNeedsInitialState = conversation.kind === "group" &&
    activeInvitationRole === "initiator" &&
    activeGroupRosterVerified &&
    !activeMlsJoined;
  if (creatorGroupNeedsInitialState) {
    const canInitialize = Boolean(
      activeGroupMembersResult &&
      canInitializeCreatorOnlyMlsGroup({
        isCreatorDevice: activeGroupMembersResult.isCreatorDevice,
        activeAccountPublicId,
        pendingInviteStage: activeGroupMembersResult.pendingInvite?.stage ?? null,
        members: activeGroupMembersResult.members,
      }),
    );
    if (!canInitialize) {
      // Do not let the later invitation helper create a fresh, incompatible
      // MLS epoch when this creator has lost state for an already-advanced
      // group. Only the exact creator-only, still-unadvanced group may recover.
      if (mlsSetupStatus) {
        mlsSetupStatus.textContent =
          "Исходное защищённое состояние группы недоступно. Для безопасности отправка временно отключена.";
      }
      if (mlsMessageStatus) {
        mlsMessageStatus.textContent =
          "Не удалось безопасно восстановить MLS-ключи этой группы на данном устройстве.";
      }
      return;
    }

    if (automaticMlsGroupInitializationInFlight.has(conversationId)) return;
    automaticMlsGroupInitializationInFlight.add(conversationId);
    try {
      await ensureMlsConversationGroup(manager, conversationId);
    } catch (error) {
      console.warn("[SKY] Background MLS group initialization failed:", publicError(error));
      if (activeConversationId === conversationId && isRetryableMlsOutboxError(error)) {
        scheduleMlsConversationSyncRetry(conversationId);
      }
      return;
    } finally {
      automaticMlsGroupInitializationInFlight.delete(conversationId);
    }
    if (activeConversationId !== conversationId || activeConversation !== conversation) return;
    await syncActiveMlsConversation();
    if (activeConversationId !== conversationId || activeConversation !== conversation ||
        !activeMlsJoined || mlsSyncInFlight.has(conversationId) ||
        isMlsSendBusy(conversationId) || isMlsInvitationBusy(conversationId)) return;
  }

  const pendingGroupKeyPackage = shouldRetryMlsGroupKeyPackageDiscovery(
    conversation.kind,
    activeInvitationRole,
    activeGroupMembersResult?.pendingInvite?.stage ?? null,
    false,
  );
  if (activeMlsJoined && !pendingGroupKeyPackage) {
    clearMlsConversationSyncRetry(conversationId);
  }
  if (conversation.kind === "direct" && activeMlsJoined) {
    await refreshAvailableMlsKeyPackages();
  } else if (activeInvitationRole === "recipient") {
    if (!activeMlsJoined) await publishActiveMlsKeyPackage();
  } else if (shouldDiscoverMlsKeyPackages(
    conversation.kind,
    activeInvitationRole,
    activeMlsJoined,
    activeGroupMembersResult?.pendingInvite?.stage ?? null,
  )) {
    // The creator looks for a package only while the exact serialized invite
    // is waiting for one. Stop polling as soon as Commit/Welcome advances it.
    await refreshAvailableMlsKeyPackages();
  }
}

function conversationInitials(value: string): string {
  const parts = value.trim().split(/\s+/u).filter(Boolean);
  const initials = parts.slice(0, 2).map((part) => Array.from(part)[0] ?? "").join("");
  return initials.toLocaleUpperCase() || "K";
}

function renderAvatarImage(
  element: HTMLElement | null,
  publicId: string | null,
  updatedAt: number | string | null | undefined,
  initials: string,
): void {
  if (!element) return;
  element.querySelector(".sky-avatar-image")?.remove();
  element.textContent = initials;
  const version = Number(updatedAt);
  if (!publicId || !Number.isSafeInteger(version) || version <= 0) return;
  const image = document.createElement("img");
  image.className = "sky-avatar-image";
  image.alt = "";
  image.setAttribute("aria-hidden", "true");
  image.loading = "lazy";
  image.decoding = "async";
  image.addEventListener("error", () => image.remove(), { once: true });
  image.src = "/api/v1/contacts/avatar?publicId=" +
    encodeURIComponent(publicId) + "&v=" + String(version);
  element.append(image);
}

async function refreshOwnAvatarDisplay(): Promise<void> {
  const publicId = activeAccountPublicId;
  if (!publicId || activeAccountRole !== "user") return;
  try {
    const profile = await messagingApi.myProfile();
    if (activeAccountPublicId !== publicId) return;
    const name = topAccountName?.textContent?.trim() || "SKY";
    renderAvatarImage(profileAvatarPreview, publicId, profile.avatarUpdatedAt, conversationInitials(name));
    renderAvatarImage(ownAccountAvatar, publicId, profile.avatarUpdatedAt, conversationInitials(name));
    if (profileAvatarRemove) profileAvatarRemove.hidden = profile.avatarUpdatedAt === null;
  } catch {
    // The avatar is decorative; profile settings remain usable when metadata is unavailable.
  }
}

async function fileToProfileAvatarBase64(file: File): Promise<string> {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    throw new Error("Выбери фотографию в формате JPEG, PNG или WebP.");
  }
  if (file.size < 1 || file.size > 10 * 1024 * 1024) {
    throw new Error("Размер исходной фотографии не должен превышать 10 МБ.");
  }
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(file); }
  catch { throw new Error("Не удалось открыть выбранное изображение."); }
  try {
    const side = Math.min(bitmap.width, bitmap.height);
    if (!side) throw new Error("Не удалось прочитать изображение.");
    const canvas = document.createElement("canvas");
    canvas.width = 512;
    canvas.height = 512;
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("Браузер не поддерживает обработку изображения.");
    context.drawImage(
      bitmap,
      (bitmap.width - side) / 2,
      (bitmap.height - side) / 2,
      side,
      side,
      0,
      0,
      512,
      512,
    );
    let blob: Blob | null = null;
    for (const quality of [0.82, 0.72, 0.62, 0.52]) {
      blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", quality));
      if (blob && blob.size <= 256 * 1024) break;
    }
    if (!blob || blob.size > 256 * 1024) {
      throw new Error("Фото получилось слишком большим. Выбери другое изображение.");
    }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 8192) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    }
    return btoa(binary);
  } finally {
    bitmap.close();
  }
}

function closeConversation(): void {
  cancelVoiceRecording();
  closeBotConversation();
  if (conversationPreview) {
    conversationPreview.hidden = true;
    delete conversationPreview.dataset.conversationId;
  }
  if (chatEmptyPanel) chatEmptyPanel.hidden = false;
  messengerApp?.classList.remove("has-open-conversation");
  if (conversationBackButton) conversationBackButton.blur();
  if (groupInfoTrigger) {
    groupInfoTrigger.removeAttribute("role");
    groupInfoTrigger.tabIndex = -1;
    groupInfoTrigger.removeAttribute("aria-label");
    groupInfoTrigger.setAttribute("aria-expanded", "false");
    groupInfoTrigger.classList.remove("is-interactive");
  }
  groupDetailsExpanded = false;
  if (groupMembersPanel) groupMembersPanel.hidden = true;
  groupMembersRequestSequence += 1;
  activeConversationId = null;
  resetCloudMessageHistory(null);
  activeConversation = null;
  pendingActiveMlsSyncConversationId = null;
  activeInvitationRole = null;
  activeMlsInboxCursor = undefined;
  activeGroupMembersResult = null;
  activeGroupPendingRejoin = false;
  activeGroupRosterVerified = false;
  pendingMlsDraftSendConversationId = null;
  updateMlsComposerAvailability(false);
  if (messageHistory) messageHistory.replaceChildren();
  if (mlsMessageInput) mlsMessageInput.value = "";
  if (mlsMessageStatus) mlsMessageStatus.textContent = "";
  for (const button of conversationList?.querySelectorAll<HTMLButtonElement>(".conversation-button") ?? []) {
    button.classList.remove("is-active");
  }
}

conversationBackButton?.addEventListener("click", closeConversation);

function toggleGroupDetails(): void {
  if (!groupInfoTrigger || !groupMembersPanel || activeConversation?.kind !== "group") return;
  groupDetailsExpanded = !groupDetailsExpanded;
  groupMembersPanel.hidden = !groupDetailsExpanded;
  groupInfoTrigger.setAttribute("aria-expanded", String(groupDetailsExpanded));
}

function openActiveConversationProfile(): void {
  const conversation = activeConversation;
  if (conversation?.kind !== "direct" || !conversation.other_public_id) return;
  void showContactProfile(conversation.other_public_id).catch((error) => {
    if (contactProfileStatus) contactProfileStatus.textContent = publicError(error);
  });
}

groupInfoTrigger?.addEventListener("click", () => {
  if (activeConversation?.kind === "group") toggleGroupDetails();
  else openActiveConversationProfile();
});
groupInfoTrigger?.addEventListener("keydown", (event) => {
  if (event.key !== "Enter" && event.key !== " ") return;
  if (groupInfoTrigger.getAttribute("role") !== "button") return;
  event.preventDefault();
  if (activeConversation?.kind === "group") toggleGroupDetails();
  else openActiveConversationProfile();
});
conversationAvatar?.addEventListener("click", openActiveConversationProfile);

profileAvatarChoose?.addEventListener("click", () => profileAvatarFile?.click());
document.querySelectorAll<HTMLButtonElement>(".settings-photo-trigger").forEach((button) => {
  button.addEventListener("click", () => profileAvatarFile?.click());
});
profileAvatarFile?.addEventListener("change", async () => {
  const file = profileAvatarFile.files?.[0];
  const publicId = activeAccountPublicId;
  if (!file || !publicId || activeAccountRole !== "user") return;
  if (profileAvatarChoose) profileAvatarChoose.disabled = true;
  if (profileAvatarRemove) profileAvatarRemove.disabled = true;
  if (profileAvatarStatus) profileAvatarStatus.textContent = "Подготавливаем фото…";
  try {
    const imageBase64 = await fileToProfileAvatarBase64(file);
    const result = await messagingApi.uploadAvatar(imageBase64);
    if (activeAccountPublicId !== publicId) return;
    const displayName = topAccountName?.textContent?.trim() || "SKY";
    renderAvatarImage(profileAvatarPreview, publicId, result.avatarUpdatedAt, conversationInitials(displayName));
    renderAvatarImage(ownAccountAvatar, publicId, result.avatarUpdatedAt, conversationInitials(displayName));
    if (profileAvatarRemove) profileAvatarRemove.hidden = false;
    if (profileAvatarStatus) profileAvatarStatus.textContent = "Аватар загружен и сохранён в профиле SKY.";
    await refreshMessenger();
  } catch (error) {
    if (profileAvatarStatus) profileAvatarStatus.textContent = publicError(error);
  } finally {
    profileAvatarFile.value = "";
    if (profileAvatarChoose) profileAvatarChoose.disabled = false;
    if (profileAvatarRemove) profileAvatarRemove.disabled = false;
  }
});
profileAvatarRemove?.addEventListener("click", async () => {
  const publicId = activeAccountPublicId;
  if (!publicId || activeAccountRole !== "user") return;
  profileAvatarRemove.disabled = true;
  if (profileAvatarChoose) profileAvatarChoose.disabled = true;
  if (profileAvatarStatus) profileAvatarStatus.textContent = "Удаляем аватар…";
  try {
    await messagingApi.deleteAvatar();
    const displayName = topAccountName?.textContent?.trim() || "SKY";
    renderAvatarImage(profileAvatarPreview, null, null, conversationInitials(displayName));
    renderAvatarImage(ownAccountAvatar, null, null, conversationInitials(displayName));
    profileAvatarRemove.hidden = true;
    if (profileAvatarStatus) profileAvatarStatus.textContent = "Аватар удалён.";
    await refreshMessenger();
  } catch (error) {
    if (profileAvatarStatus) profileAvatarStatus.textContent = publicError(error);
  } finally {
    profileAvatarRemove.disabled = false;
    if (profileAvatarChoose) profileAvatarChoose.disabled = false;
  }
});

mlsPublishButton?.addEventListener("click", () => void publishActiveMlsKeyPackage());
mlsRefreshPackagesButton?.addEventListener("click", () => void refreshAvailableMlsKeyPackages());
mlsSyncButton?.addEventListener("click", () => void syncActiveMlsConversation());

mlsMessageInput?.addEventListener("input", () => {
  const conversationId = activeConversationId;
  if (!conversationId || pendingMlsDraftSendConversationId !== conversationId) return;
  const text = mlsMessageInput.value;
  if (text.trim().length === 0) {
    pendingMlsDraftSendConversationId = null;
    void removePendingMlsDraft(conversationId).catch((error) => {
      console.warn("[SKY] Could not remove cleared pending message draft:", publicError(error));
    });
    if (mlsMessageStatus) mlsMessageStatus.textContent = "";
    updateMlsComposerAvailability(activeMlsJoined);
    return;
  }
  void persistPendingMlsDraft(conversationId, text).catch((error) => {
    if (activeConversationId === conversationId) {
      setMlsMessageStatus(
        "ОШИБКА MLS_DRAFT_SAVE_FAILED: изменение черновика не удалось сохранить. " +
        formatMlsDiagnosticError(error),
        "error",
      );
    }
  });
});

let cloudMessageCryptoConfig: CloudMessageCryptoConfig | null = null;
let cloudMessageActionInFlight = false;
let cloudMessageHistoryConversationId: string | null = null;
let cloudMessageHistoryRows: StoredMessage[] = [];
let cloudMessageHistoryHasMore = false;
let cloudMessageHistoryLoadInFlight = false;
let cloudMessageHistoryRequestSequence = 0;
let oldestCloudMessageCreatedAt: number | null = null;

function resetCloudMessageHistory(conversationId: string | null): void {
  cloudMessageHistoryRequestSequence += 1;
  cloudMessageHistoryConversationId = conversationId;
  cloudMessageHistoryRows = [];
  cloudMessageHistoryHasMore = false;
  cloudMessageHistoryLoadInFlight = false;
  oldestCloudMessageCreatedAt = null;
  messageHistory?.setAttribute("aria-busy", "false");
}

function triggerMlsMessageSend(event: Event): void {
  event.preventDefault();
  if (cloudMessageActionInFlight) return;
  if (pendingVoicePreview && pendingVoicePreview.conversationId === activeConversationId) {
    const preview = pendingVoicePreview;
    void sendCloudVoiceMessage(preview.blob, preview.durationMs, preview.conversationId)
      .catch((error) => setMlsMessageStatus("Не удалось отправить голосовое: " + publicError(error), "error"));
    return;
  }
  cloudMessageActionInFlight = true;
  if (mlsMessageSend) mlsMessageSend.disabled = true;
  setMlsMessageStatus("Отправляем сообщение…");
  void sendCloudMessageFromComposer()
    .catch((error) => {
      setMlsMessageStatus("Не удалось отправить сообщение: " + publicError(error), "error");
    })
    .finally(() => {
      cloudMessageActionInFlight = false;
      if (mlsMessageSend) mlsMessageSend.disabled = false;
    });
}

mlsMessageSend?.addEventListener("click", triggerMlsMessageSend);
mlsMessageForm?.addEventListener("submit", triggerMlsMessageSend);

let activeVoiceRecorder: MediaRecorder | null = null;
let activeVoiceStream: MediaStream | null = null;
let activeVoiceChunks: Blob[] = [];
let voiceRecordingStartedAt = 0;
let voiceRecordingConversationId: string | null = null;
let voiceRecordingCancelled = false;
let voiceRecordingLimitTimer: number | null = null;
let voiceRecordingUiFrame: number | null = null;
let voiceRecordingRequestId = 0;
let voiceRecordingStarting = false;
let voiceMeterContext: AudioContext | null = null;
let voiceMeterSource: MediaStreamAudioSourceNode | null = null;
let voiceMeterAnalyser: AnalyserNode | null = null;
let voiceMeterLastSampleAt = 0;
let voiceRecordingSamples: number[] = [];
type VoiceRecordingPreview = {
  blob: Blob;
  objectUrl: string;
  durationMs: number;
  conversationId: string;
  samples: number[];
};
let pendingVoicePreview: VoiceRecordingPreview | null = null;

function clearVoiceRecordingTimer(): void {
  if (voiceRecordingLimitTimer !== null) window.clearTimeout(voiceRecordingLimitTimer);
  voiceRecordingLimitTimer = null;
}

function stopVoiceMeter(): void {
  if (voiceRecordingUiFrame !== null) window.cancelAnimationFrame(voiceRecordingUiFrame);
  voiceRecordingUiFrame = null;
  try { voiceMeterSource?.disconnect(); } catch { /* already disconnected */ }
  voiceMeterSource = null;
  voiceMeterAnalyser = null;
  const context = voiceMeterContext;
  voiceMeterContext = null;
  if (context && context.state !== "closed") void context.close().catch(() => undefined);
}

function formatVoiceRecordingClock(elapsedMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
  return String(Math.floor(totalSeconds / 60)).padStart(2, "0") + ":" +
    String(totalSeconds % 60).padStart(2, "0");
}

function renderVoicePreviewUi(): void {
  const preview = pendingVoicePreview?.conversationId === activeConversationId
    ? pendingVoicePreview : null;
  const hasPreview = Boolean(preview);
  if (mlsMessageForm) mlsMessageForm.classList.toggle("has-voice-preview", hasPreview);
  if (mlsMessageInput) mlsMessageInput.hidden = hasPreview;
  if (mlsVoicePreview) mlsVoicePreview.hidden = !hasPreview;
  if (mlsVoiceRecordButton) {
    mlsVoiceRecordButton.classList.toggle("is-preview", hasPreview);
    if (hasPreview) {
      mlsVoiceRecordButton.setAttribute("aria-pressed", "false");
      mlsVoiceRecordButton.setAttribute("aria-label", "Удалить записанное голосовое сообщение");
      mlsVoiceRecordButton.title = "Удалить запись";
      mlsVoiceRecordButton.style.setProperty("--voice-ring-scale", "1");
      mlsVoiceRecordButton.style.setProperty("--voice-ring-opacity", "0");
    } else {
      mlsVoiceRecordButton.setAttribute("aria-label", "Записать голосовое сообщение");
      mlsVoiceRecordButton.title = "Нажми, чтобы начать запись";
    }
    mlsVoiceRecordButton.disabled = !activeConversation || cloudMessageActionInFlight;
  }
  if (mlsVoiceStatus) {
    mlsVoiceStatus.hidden = true;
    if (hasPreview) mlsVoiceStatus.textContent = "";
  }
  if (mlsMessageSend) {
    mlsMessageSend.disabled = !activeConversation || cloudMessageActionInFlight;
    mlsMessageSend.setAttribute(
      "aria-label",
      hasPreview ? "Отправить голосовое сообщение" : "Отправить сообщение",
    );
  }
  if (mlsVoicePreview) {
    mlsVoicePreview.replaceChildren();
    if (preview) {
      mlsVoicePreview.append(createVoiceAudioPlayer({
        source: preview.objectUrl,
        durationMs: preview.durationMs,
        samples: preview.samples,
      }));
    }
  }
}

function clearPendingVoicePreview(): void {
  const preview = pendingVoicePreview;
  pendingVoicePreview = null;
  if (preview?.objectUrl) URL.revokeObjectURL(preview.objectUrl);
}

function discardVoicePreview(): void {
  clearPendingVoicePreview();
  voiceRecordingSamples = [];
  renderVoicePreviewUi();
  setMlsMessageStatus("Запись удалена.");
}

function updateVoiceRecordingUi(): void {
  const recorder = activeVoiceRecorder;
  if (!recorder || recorder.state === "inactive") {
    voiceRecordingUiFrame = null;
    return;
  }
  const elapsedLabel = formatVoiceRecordingClock(Date.now() - voiceRecordingStartedAt);
  if (mlsVoiceRecordButton) {
    mlsVoiceRecordButton.disabled = !activeConversation || cloudMessageActionInFlight;
    mlsVoiceRecordButton.classList.add("is-recording");
    mlsVoiceRecordButton.setAttribute("aria-pressed", "true");
    mlsVoiceRecordButton.setAttribute("aria-label", "Остановить запись голосового сообщения");
    mlsVoiceRecordButton.title = "Нажми ещё раз, чтобы остановить";
  }
  if (mlsVoiceStatus) {
    mlsVoiceStatus.hidden = false;
    mlsVoiceStatus.textContent = elapsedLabel + " · Нажми ещё раз, чтобы остановить";
  }
  let level = 0;
  if (voiceMeterAnalyser) {
    const samples = new Uint8Array(voiceMeterAnalyser.fftSize);
    voiceMeterAnalyser.getByteTimeDomainData(samples);
    let sum = 0;
    for (const sample of samples) {
      const normalized = (sample - 128) / 128;
      sum += normalized * normalized;
    }
    const rms = Math.sqrt(sum / samples.length);
    level = Math.max(0, Math.min(1, (rms - 0.003) / 0.085));
  }
  if (mlsVoiceRecordButton) {
    mlsVoiceRecordButton.style.setProperty("--voice-ring-scale", (1 + level * 0.62).toFixed(3));
    mlsVoiceRecordButton.style.setProperty("--voice-ring-opacity", (0.28 + level * 0.72).toFixed(3));
  }
  const sampleTime = performance.now();
  if (sampleTime - voiceMeterLastSampleAt >= 90) {
    voiceRecordingSamples.push(Math.round(level * 100));
    if (voiceRecordingSamples.length > 1_200) voiceRecordingSamples.shift();
    voiceMeterLastSampleAt = sampleTime;
  }
  voiceRecordingUiFrame = window.requestAnimationFrame(updateVoiceRecordingUi);
}

function resetVoiceRecordingUi(): void {
  stopVoiceMeter();
  if (mlsVoiceRecordButton) {
    mlsVoiceRecordButton.classList.remove("is-recording");
    mlsVoiceRecordButton.setAttribute("aria-pressed", "false");
    mlsVoiceRecordButton.setAttribute("aria-label", "Записать голосовое сообщение");
    mlsVoiceRecordButton.title = "Нажми, чтобы начать запись";
    mlsVoiceRecordButton.style.setProperty("--voice-ring-scale", "1");
    mlsVoiceRecordButton.style.setProperty("--voice-ring-opacity", "0");
    mlsVoiceRecordButton.disabled = !activeConversation || cloudMessageActionInFlight;
  }
  if (mlsVoiceStatus) {
    mlsVoiceStatus.hidden = true;
    mlsVoiceStatus.textContent = "";
  }
  renderVoicePreviewUi();
}

function cancelVoiceRecording(): void {
  clearPendingVoicePreview();
  voiceRecordingSamples = [];
  voiceRecordingRequestId += 1;
  voiceRecordingStarting = false;
  voiceRecordingCancelled = true;
  clearVoiceRecordingTimer();
  const recorder = activeVoiceRecorder;
  if (recorder && recorder.state !== "inactive") {
    recorder.stop();
    return;
  }
  stopVoiceMeter();
  activeVoiceStream?.getTracks().forEach((track) => track.stop());
  activeVoiceStream = null;
  activeVoiceRecorder = null;
  activeVoiceChunks = [];
  voiceRecordingConversationId = null;
  resetVoiceRecordingUi();
}

async function sendCloudVoiceMessage(blob: Blob, durationMs: number, conversationId: string): Promise<void> {
  const senderPublicId = activeAccountPublicId;
  if (!senderPublicId || activeConversationId !== conversationId || cloudMessageActionInFlight) return;
  if (blob.size < 1 || blob.size > 6 * 1024 * 1024) {
    throw new Error("Голосовое сообщение должно быть не больше 6 МБ.");
  }
  const contentType = blob.type.split(";")[0]?.toLowerCase() ?? "";
  if (!["audio/webm", "audio/ogg", "audio/mp4", "audio/mpeg"].includes(contentType)) {
    throw new Error("Браузер создал неподдерживаемый формат аудио. Попробуй Chrome или Safari.");
  }
  cloudMessageActionInFlight = true;
  if (mlsMessageSend) mlsMessageSend.disabled = true;
  if (mlsVoiceRecordButton) mlsVoiceRecordButton.disabled = true;
  setMlsMessageStatus("Шифруем голосовое сообщение…");
  try {
    const config = cloudMessageCryptoConfig ?? await messagingApi.messageEncryptionConfig();
    if (config.version !== 1 || config.algorithm !== "RSA-OAEP-256+A256GCM") {
      throw new Error("Сервер использует неподдерживаемый формат шифрования.");
    }
    cloudMessageCryptoConfig = config;
    const mediaId = crypto.randomUUID();
    const audioBytes = new Uint8Array(await blob.arrayBuffer());
    const sizeBytes = audioBytes.byteLength;
    let mediaEnvelope;
    try {
      mediaEnvelope = await encryptCloudMedia(
        config.publicKey,
        config.keyId,
        { storyId: mediaId, authorPublicId: senderPublicId, assetKind: "content" },
        audioBytes,
      );
    } finally {
      audioBytes.fill(0);
    }
    const boundedDuration = Math.max(1_000, Math.min(120_000, Math.floor(durationMs)));
    const voiceType = contentType as "audio/webm" | "audio/ogg" | "audio/mp4" | "audio/mpeg";
    const marker = createVoiceMessageMarker({
      version: 1, mediaId, contentType: voiceType,
      durationMs: boundedDuration, sizeBytes,
    });
    const clientMessageId = crypto.randomUUID().replace(/-/gu, "");
    const envelope = await encryptCloudMessage(
      config.publicKey,
      config.keyId,
      { conversationId, clientMessageId, senderPublicId },
      marker,
    );
    await messagingApi.sendEncryptedMessage(conversationId, clientMessageId, envelope, {
      mediaId, contentType: voiceType, durationMs: boundedDuration, sizeBytes,
      envelope: mediaEnvelope,
    });
    if (pendingVoicePreview?.blob === blob) {
      clearPendingVoicePreview();
      voiceRecordingSamples = [];
      renderVoicePreviewUi();
    }
    if (activeConversationId === conversationId) {
      await refreshCloudMessages(conversationId);
      setMlsMessageStatus("Голосовое сообщение отправлено.");
    }
    const conversation = loadedConversations.find((item) =>
      item.conversation_uuid === conversationId,
    );
    if (conversation) {
      conversation.latest_message_at = Date.now();
      loadedConversations.sort((left, right) =>
        (right.latest_message_at ?? right.created_at) -
        (left.latest_message_at ?? left.created_at),
      );
      renderConversations(loadedConversations);
    }
  } finally {
    cloudMessageActionInFlight = false;
    if (mlsMessageSend) mlsMessageSend.disabled = !activeConversation;
    if (mlsVoiceRecordButton) mlsVoiceRecordButton.disabled = !activeConversation;
    renderVoicePreviewUi();
  }
}

async function startVoiceRecording(): Promise<void> {
  if (!activeConversationId || cloudMessageActionInFlight ||
      activeVoiceRecorder || voiceRecordingStarting) return;
  const requestedConversationId = activeConversationId;
  const requestId = ++voiceRecordingRequestId;
  voiceRecordingStarting = true;
  if (mlsVoiceRecordButton) mlsVoiceRecordButton.disabled = true;
  if (mlsVoiceStatus) {
    mlsVoiceStatus.hidden = false;
    mlsVoiceStatus.textContent = "Подключаем микрофон…";
  }
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined") {
    voiceRecordingStarting = false;
    resetVoiceRecordingUi();
    setMlsMessageStatus("Запись голосовых доступна только в поддерживаемом браузере по HTTPS.", "error");
    return;
  }
  let stream: MediaStream | null = null;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    if (requestId !== voiceRecordingRequestId || activeConversationId !== requestedConversationId) {
      stream.getTracks().forEach((track) => track.stop());
      voiceRecordingStarting = false;
      resetVoiceRecordingUi();
      return;
    }
    voiceRecordingStarting = false;
    const supportedTypes = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4"];
    const mimeType = supportedTypes.find((type) => MediaRecorder.isTypeSupported(type));
    const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    activeVoiceStream = stream;
    activeVoiceRecorder = recorder;
    activeVoiceChunks = [];
    voiceRecordingSamples = [];
    voiceMeterLastSampleAt = 0;
    voiceRecordingStartedAt = Date.now();
    voiceRecordingConversationId = requestedConversationId;
    voiceRecordingCancelled = false;

    try {
      const context = new AudioContext();
      const source = context.createMediaStreamSource(stream);
      const analyser = context.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.72;
      source.connect(analyser);
      voiceMeterContext = context;
      voiceMeterSource = source;
      voiceMeterAnalyser = analyser;
      if (context.state === "suspended") void context.resume().catch(() => undefined);
    } catch {
      // Audio capture and recording remain available if the live meter is unsupported.
      stopVoiceMeter();
    }

    recorder.addEventListener("dataavailable", (event) => {
      if (event.data.size > 0) activeVoiceChunks.push(event.data);
    });
    recorder.addEventListener("stop", () => {
      void (async () => {
        clearVoiceRecordingTimer();
        const chunks = activeVoiceChunks;
        const conversationId = voiceRecordingConversationId;
        const cancelled = voiceRecordingCancelled;
        const duration = Math.max(0, Date.now() - voiceRecordingStartedAt);
        const rawBlob = new Blob(chunks);
        activeVoiceChunks = [];
        stopVoiceMeter();
        activeVoiceStream?.getTracks().forEach((track) => track.stop());
        activeVoiceStream = null;
        activeVoiceRecorder = null;
        voiceRecordingConversationId = null;
        resetVoiceRecordingUi();
        if (cancelled) {
          voiceRecordingSamples = [];
          return;
        }
        if (!conversationId || conversationId !== activeConversationId) {
          voiceRecordingSamples = [];
          setMlsMessageStatus("Запись отменена: переписка уже изменилась.", "error");
          return;
        }
        if (duration < 1_000 || rawBlob.size < 256 || rawBlob.size > 6 * 1024 * 1024) {
          voiceRecordingSamples = [];
          setMlsMessageStatus("Запись слишком короткая или превышает допустимый размер.", "error");
          return;
        }
        let audioHeader: Uint8Array;
        try {
          audioHeader = new Uint8Array(await rawBlob.slice(0, 32).arrayBuffer());
        } catch {
          voiceRecordingSamples = [];
          setMlsMessageStatus("Не удалось прочитать подготовленную запись. Повтори запись голосового.", "error");
          return;
        }
        const contentType = resolveVoiceAudioContentType(
          recorder.mimeType,
          chunks.map((chunk) => chunk.type),
          audioHeader,
        );
        audioHeader.fill(0);
        if (!contentType) {
          voiceRecordingSamples = [];
          setMlsMessageStatus("Браузер создал неподдерживаемый аудиоформат. Обнови браузер и повтори запись.", "error");
          return;
        }
        const blob = new Blob(chunks, { type: contentType });
        pendingVoicePreview = {
          blob,
          objectUrl: URL.createObjectURL(blob),
          durationMs: Math.max(1_000, Math.min(120_000, duration)),
          conversationId,
          samples: voiceRecordingSamples.slice(),
        };
        voiceRecordingSamples = [];
        renderVoicePreviewUi();
        setMlsMessageStatus("Голосовое готово. Нажми кнопку отправки.");

      })();
    }, { once: true });
    recorder.addEventListener("error", () => {
      voiceRecordingCancelled = true;
      if (recorder.state !== "inactive") recorder.stop();
      setMlsMessageStatus("Не удалось записать голосовое сообщение.", "error");
    }, { once: true });
    recorder.start(250);
    updateVoiceRecordingUi();
    voiceRecordingLimitTimer = window.setTimeout(() => {
      if (activeVoiceRecorder === recorder && recorder.state !== "inactive") recorder.stop();
    }, 120_000);
  } catch (error) {
    voiceRecordingStarting = false;
    stream?.getTracks().forEach((track) => track.stop());
    activeVoiceStream = null;
    activeVoiceRecorder = null;
    resetVoiceRecordingUi();
    setMlsMessageStatus("Нет доступа к микрофону: " + publicError(error), "error");
  }
}

mlsVoiceRecordButton?.addEventListener("click", () => {
  if (pendingVoicePreview) {
    discardVoicePreview();
    return;
  }
  const recorder = activeVoiceRecorder;
  if (recorder && recorder.state !== "inactive") recorder.stop();
  else void startVoiceRecording();
});

function cloudMessageDisplayRows(rows: StoredMessage[], conversationId: string): {
  messages: MlsConversationDisplayMessage[];
  authors: Map<string, MlsMessageAuthor>;
} {
  const archived = restoredHistoryMessages.get(conversationId) ?? [];
  const archivedIds = new Set(archived.map((message) => message.deliveryId));
  const messages: MlsConversationDisplayMessage[] = [];
  const authors = new Map<string, MlsMessageAuthor>();
  const encoder = new TextEncoder();
  for (const row of rows) {
    if (row.legacy_encrypted && archivedIds.has(row.client_message_id)) continue;
    const isLegacy = row.legacy_encrypted || row.text === null;
    const body = isLegacy
      ? "Сообщение сохранено в старом формате. Оно не удалено; для просмотра нужна прежняя архивная копия."
      : (row.text ?? "");
    const voiceDisplay = !isLegacy ? resolveVoiceMessageDisplayState(body, row) : null;
    messages.push({
      deliveryId: row.client_message_id,
      direction: Number(row.sender_is_self) === 1 ? "outbound" : "inbound",
      createdAt: Number(row.created_at),
      // Voice marker JSON is protocol metadata, never a user-visible text message.
      message: encoder.encode(voiceDisplay ? "" : body),
      authenticatedData: new Uint8Array(0),
      senderLeafIndex: 0,
      archived: isLegacy,
      ...(voiceDisplay?.mediaAvailable ? {
        voiceMediaUrl: `/api/v1/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(row.client_message_id)}/media`,
        voiceDurationMs: voiceDisplay.metadata.durationMs,
        voiceContentType: voiceDisplay.metadata.contentType,
      } : {}),
      ...(voiceDisplay && !voiceDisplay.mediaAvailable ? {
        voiceUnavailable: true,
        voiceDurationMs: voiceDisplay.metadata.durationMs,
        voiceContentType: voiceDisplay.metadata.contentType,
      } : {}),
      ...(!isLegacy ? {
        receiptSummary: {
          clientMessageId: row.client_message_id,
          recipientCount: Math.max(1, Number(activeConversation?.member_count ?? 2) - 1),
          deliveredCount: Number(row.delivered_count),
          readCount: Number(row.read_count),
        },
      } : {}),
    });
    if (activeConversation?.kind === "group") {
      const sender = activeGroupMembersResult?.members.find(
        (member) => member.public_id === row.sender_public_id,
      );
      if (sender) {
        authors.set(row.client_message_id, {
          displayName: sender.display_name,
          publicId: row.sender_public_id,
          avatarUpdatedAt: sender.avatar_updated_at === null || sender.avatar_updated_at === undefined
            ? null : Number(sender.avatar_updated_at),
          verified: Number(sender.is_verified) === 1,
          isSelf: Number(row.sender_is_self) === 1,
        });
      }
    }
  }
  return { messages, authors };
}

function renderCloudMessageHistory(conversationId: string): void {
  const { messages, authors } = cloudMessageDisplayRows(cloudMessageHistoryRows, conversationId);
  const archived = restoredHistoryMessages.get(conversationId) ?? [];
  const display = mergeMlsConversationMessages(messages, archived);
  try {
    renderMlsMessages(display, authors);
  } finally {
    // The renderer has copied text into DOM nodes. Wipe transient message buffers.
    for (const message of messages) {
      message.message.fill(0);
      message.authenticatedData.fill(0);
    }
  }
}

async function refreshCloudMessages(conversationId: string): Promise<void> {
  const rows = await messagingApi.messages(
    conversationId,
    undefined,
    CONVERSATION_HISTORY_PAGE_SIZE,
  );
  if (activeConversationId !== conversationId || !activeConversation) return;
  if (cloudMessageHistoryConversationId !== conversationId) {
    resetCloudMessageHistory(conversationId);
  }
  const firstCloudPage = cloudMessageHistoryRows.length === 0;
  cloudMessageHistoryRows = mergeConversationMessagePages(cloudMessageHistoryRows, rows);
  if (firstCloudPage) {
    cloudMessageHistoryHasMore = rows.length >= CONVERSATION_HISTORY_PAGE_SIZE;
  }
  oldestCloudMessageCreatedAt = cloudMessageHistoryRows[0]?.created_at ?? null;
  renderCloudMessageHistory(conversationId);
  try {
    await messagingApi.markRead(conversationId);
  } catch {
    // Message history remains visible when receipt updates are temporarily unavailable.
  }
  void refreshUnreadConversationBadges();
}

async function loadOlderCloudMessages(): Promise<void> {
  const conversationId = activeConversationId;
  const history = messageHistory;
  const cursor = oldestCloudMessageCreatedAt;
  const requestSequence = cloudMessageHistoryRequestSequence;
  if (
    !conversationId ||
    !history ||
    history.clientHeight <= 0 ||
    history.scrollHeight <= history.clientHeight + 1 ||
    cloudMessageHistoryConversationId !== conversationId ||
    cursor === null ||
    !shouldLoadOlderConversationMessages(
      history.scrollTop,
      cloudMessageHistoryHasMore,
      cloudMessageHistoryLoadInFlight,
    )
  ) {
    return;
  }

  cloudMessageHistoryLoadInFlight = true;
  history.setAttribute("aria-busy", "true");

  try {
    const olderRows = await messagingApi.messages(
      conversationId,
      cursor,
      CONVERSATION_HISTORY_PAGE_SIZE,
    );
    if (
      activeConversationId !== conversationId ||
      cloudMessageHistoryConversationId !== conversationId ||
      cloudMessageHistoryRequestSequence !== requestSequence
    ) {
      return;
    }

    const previousScrollTop = history.scrollTop;
    const previousScrollHeight = history.scrollHeight;
    const previousCount = cloudMessageHistoryRows.length;
    cloudMessageHistoryRows = mergeConversationMessagePages(cloudMessageHistoryRows, olderRows);
    const addedCount = cloudMessageHistoryRows.length - previousCount;
    if (olderRows.length < CONVERSATION_HISTORY_PAGE_SIZE || addedCount <= 0) {
      cloudMessageHistoryHasMore = false;
    }
    oldestCloudMessageCreatedAt = cloudMessageHistoryRows[0]?.created_at ?? null;

    renderCloudMessageHistory(conversationId);
    history.scrollTop = restoreMessageScrollTopAfterPrepend(
      previousScrollTop,
      previousScrollHeight,
      history.scrollHeight,
    );
  } catch (error) {
    if (
      activeConversationId === conversationId &&
      cloudMessageHistoryRequestSequence === requestSequence
    ) {
      setMlsMessageStatus(
        "Не удалось загрузить предыдущие сообщения: " + publicError(error),
        "error",
      );
    }
  } finally {
    if (cloudMessageHistoryRequestSequence === requestSequence) {
      cloudMessageHistoryLoadInFlight = false;
      history.setAttribute("aria-busy", "false");
    }
  }
}

messageHistory?.addEventListener("scroll", () => {
  const history = messageHistory;
  if (!history || history.clientHeight <= 0 ||
      history.scrollHeight <= history.clientHeight + 1) return;
  if (shouldLoadOlderConversationMessages(
    history.scrollTop,
    cloudMessageHistoryHasMore,
    cloudMessageHistoryLoadInFlight,
  )) {
    void loadOlderCloudMessages();
  }
}, { passive: true });

async function sendCloudMessageFromComposer(): Promise<void> {
  const conversationId = activeConversationId;
  const senderPublicId = activeAccountPublicId;
  const input = mlsMessageInput;
  if (!conversationId || !senderPublicId || !input) return;
  const submittedText = input.value;
  if (!submittedText.trim()) {
    setMlsMessageStatus("Введи текст сообщения и нажми отправку.");
    input.focus();
    return;
  }
  if (submittedText.length > 12_000) {
    setMlsMessageStatus("Сообщение слишком длинное. Максимум — 12 000 символов.", "error");
    return;
  }
  const clientMessageId = crypto.randomUUID().replace(/-/gu, "");
  const config = cloudMessageCryptoConfig ?? await messagingApi.messageEncryptionConfig();
  if (config.version !== 1 || config.algorithm !== "RSA-OAEP-256+A256GCM") {
    throw new Error("Сервер использует неподдерживаемый формат шифрования.");
  }
  cloudMessageCryptoConfig = config;
  const envelope = await encryptCloudMessage(
    config.publicKey,
    config.keyId,
    { conversationId, clientMessageId, senderPublicId },
    submittedText,
  );
  await messagingApi.sendEncryptedMessage(conversationId, clientMessageId, envelope);
  // The composer may have been replaced during an async refresh. Resolve the
  // current field from the document, and only clear it while this chat is active.
  // Never clear a draft belonging to another conversation.
  if (activeConversationId === conversationId) {
    const currentInput = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      "#mls-message-input",
    );
    if (currentInput?.value === submittedText) currentInput.value = "";
  }
  if (activeConversationId !== conversationId || !activeConversation) return;
  setMlsMessageStatus("Сообщение отправлено. Доставляем собеседнику.");
  await refreshCloudMessages(conversationId);
  const conversation = loadedConversations.find((item) =>
    item.conversation_uuid === conversationId);
  if (conversation) {
    conversation.latest_message_at = Date.now();
    loadedConversations.sort((left, right) =>
      (right.latest_message_at ?? right.created_at) -
      (left.latest_message_at ?? left.created_at),
    );
    renderConversations(loadedConversations);
  }
  setMlsMessageStatus("Сообщение отправлено.");
}

async function openConversation(conversation: ConversationEntry): Promise<void> {
  if (activeConversationId !== conversation.conversation_uuid) cancelVoiceRecording();
  setMainSearchOpen(false);
  if (!conversationPreview || !messageHistory || !conversationTitle) return;
  if (activeConversationId !== conversation.conversation_uuid) {
    resetCloudMessageHistory(conversation.conversation_uuid);
    pendingActiveMlsSyncConversationId = null;
    if (mlsMessageInput) mlsMessageInput.value = "";
    setMlsMessageStatus("");
  }
  closeBotConversation();
  activeConversationId = conversation.conversation_uuid;
  conversationPreview.dataset.conversationId = conversation.conversation_uuid;
  pendingMlsDraftSendConversationId = null;
  activeMlsReadReceiptFingerprint = "";
  activeMlsRenderedFingerprint = "__loading__";
  activeMlsOutboundMessageIds = [];
  activeConversation = conversation;
  activeGroupMembersResult = null;
  activeGroupPendingRejoin = false;
  activeGroupRosterVerified = conversation.kind !== "group";
  groupDetailsExpanded = false;
  groupMembersRequestSequence += 1;
  if (groupMembersPanel) groupMembersPanel.hidden = true;
  // Group conversations stay focused on messaging; membership and MLS
  // maintenance controls are not exposed in the conversation header.
  // Group conversations stay visually focused on messages. The group name
  // itself opens ordinary member/details information; no separate toolbar
  // button or cryptographic action is exposed to members.
  if (groupInfoTrigger) {
    const isGroup = conversation.kind === "group";
    groupInfoTrigger.setAttribute("role", "button");
    groupInfoTrigger.tabIndex = 0;
    groupInfoTrigger.setAttribute(
      "aria-label",
      isGroup ? "Открыть участников и информацию о группе" : "Открыть профиль собеседника",
    );
    groupInfoTrigger.classList.add("is-interactive");
    groupInfoTrigger.setAttribute("aria-expanded", "false");
  }
  if (groupMembersPanel) groupMembersPanel.hidden = true;
  activeMlsInboxCursor = backgroundMlsInboxCursors.get(conversation.conversation_uuid);
  const direction = conversation.other_public_id
    ? acceptedContactDirections.get(conversation.other_public_id) : undefined;
  if (conversation.kind === "group") {
    const currentDeviceId = activeDeviceSession?.deviceId;
    // The exact initial-epoch device remains the group coordinator. All other
    // group roles are resolved from the device-specific roster immediately
    // after opening, before any KeyPackage is published.
    activeInvitationRole = conversation.created_by_device_uuid === currentDeviceId
      ? "initiator"
      : null;
  } else {
    // The account that accepted the contact request created the direct conversation.
    // Use this durable conversation owner as the shared initiator decision so both
    // browsers agree even if the cached contact list has not finished loading.
    activeInvitationRole = conversation.created_by_public_id && activeAccountPublicId
      ? conversation.created_by_public_id === activeAccountPublicId ? "initiator" : "recipient"
      : direction === "incoming" ? "initiator"
        : direction === "outgoing" ? "recipient" : null;
  }
  // Group chats stay focused on the conversation: call/video placeholders are not shown there.
  if (conversationHeaderActions) conversationHeaderActions.hidden = conversation.kind === "group";
  // MLS KeyPackage publication is an internal device task, never a user action.
  if (mlsSetupPanel) mlsSetupPanel.hidden = true;
  if (mlsPublishButton) mlsPublishButton.hidden = true;
  if (mlsRefreshPackagesButton) mlsRefreshPackagesButton.hidden = true;
  if (mlsSyncButton) mlsSyncButton.hidden = true;
  if (mlsKeyPackageList) mlsKeyPackageList.hidden = true;
  if (mlsSetupActions) mlsSetupActions.hidden = true;
  setMainSearchOpen(false);
  conversationPreview.hidden = false;
  if (chatEmptyPanel) chatEmptyPanel.hidden = true;
  messengerApp?.classList.add("has-open-conversation");
  const title = conversation.kind === "group"
    ? conversation.group_name || "Группа"
    : conversation.other_display_name || "Переписка";
  conversationTitle.replaceChildren(document.createTextNode(title));
  if (conversation.kind === "direct" && Number(conversation.other_verified) === 1) {
    conversationTitle.append(createVerifiedBadge());
  }
  if (conversationAvatar) {
    renderAvatarImage(
      conversationAvatar,
      conversation.kind === "direct" ? conversation.other_public_id : null,
      conversation.kind === "direct" ? conversation.other_avatar_updated_at : null,
      conversationInitials(title),
    );
    conversationAvatar.dataset.kind = conversation.kind;
    conversationAvatar.disabled = conversation.kind !== "direct" || !conversation.other_public_id;
    conversationAvatar.setAttribute(
      "aria-label",
      conversation.kind === "direct" ? "Открыть профиль собеседника" : "Аватар группы",
    );
  }
  if (conversationSubtitle) {
    conversationSubtitle.textContent = conversation.kind === "group"
      ? `${Number.isSafeInteger(conversation.member_count) ? conversation.member_count : 0} участников`
      : conversation.other_public_id
        ? `SKY ID ${conversation.other_public_id}`
        : "";
  }
  for (const button of conversationList?.querySelectorAll<HTMLButtonElement>(".conversation-button") ?? []) {
    button.classList.toggle("is-active", button.dataset.conversationId === conversation.conversation_uuid);
  }
  messageHistory.replaceChildren();
  if (mlsMessageForm) mlsMessageForm.hidden = false;
  if (mlsMessageInput) {
    mlsMessageInput.disabled = false;
    mlsMessageInput.placeholder = "Напиши сообщение…";
  }
  if (mlsMessageSend) mlsMessageSend.disabled = cloudMessageActionInFlight;
  // Re-enable voice recording whenever a regular conversation is opened.
  // closeConversation() disables this control, so it must be restored here too.
  if (mlsVoiceRecordButton) mlsVoiceRecordButton.disabled = cloudMessageActionInFlight;
  if (mlsSetupPanel) mlsSetupPanel.hidden = true;
  if (mlsMessageStatus) mlsMessageStatus.textContent = "";
  if (!mlsGroupManager) {
    if (mlsSetupStatus) mlsSetupStatus.textContent =
      "Подтверди криптографическое устройство повторным входом, чтобы включить MLS.";
  } else if (conversation.kind === "group" && activeInvitationRole === "initiator") {
    if (mlsSetupStatus) mlsSetupStatus.textContent =
      "Это исходное устройство создателя группы. Найди ключ приглашённого участника, чтобы создать MLS-группу и отправить адресованные ему Commit и Welcome.";
  } else if (conversation.kind === "group" && activeInvitationRole === "recipient") {
    if (mlsSetupStatus) mlsSetupStatus.textContent =
      "Подключаем это устройство к группе автоматически…";
  } else if (conversation.kind === "group") {
    if (mlsSetupStatus) mlsSetupStatus.textContent =
      "Группа создана на другом устройстве этого аккаунта. Текущее устройство не получает MLS-доступ автоматически.";
  } else if (activeInvitationRole === "initiator") {
    if (mlsSetupStatus) mlsSetupStatus.textContent =
      "Автоматически подключаем защищённую переписку. Собеседнику достаточно открыть этот чат.";
  } else if (activeInvitationRole === "recipient") {
    if (mlsSetupStatus) mlsSetupStatus.textContent =
      "Подготавливаем защищённую переписку автоматически…";
  } else {
    if (mlsSetupStatus) mlsSetupStatus.textContent =
      "Не удалось определить роль участников. Защищённое подключение остановлено, чтобы не создать конфликтующие MLS-группы.";
  }
  if (mlsKeyPackageList) mlsKeyPackageList.replaceChildren();
  const archivedMessages = restoredHistoryMessages.get(conversation.conversation_uuid) ?? [];
  if (archivedMessages.length > 0) {
    renderMlsMessages(mergeMlsConversationMessages([], archivedMessages));
  }
  await Promise.all([
    conversation.kind === "group" ? refreshGroupMembers(conversation.conversation_uuid) : Promise.resolve(),
  ]);
  if (activeConversationId !== conversation.conversation_uuid) return;
  await refreshCloudMessages(conversation.conversation_uuid);
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  void refreshSessionLease();
  if (liveSocket?.readyState === WebSocket.OPEN) {
    // A one-time resume reconciliation covers messages missed while the OS
    // suspended the page, without adding a periodic D1 poll.
    void refreshMessenger().then(() => {
      if (activeConversationId) void refreshCloudMessages(activeConversationId);
    });
  } else {
    openLiveEventsSocket();
  }
});

window.addEventListener("pageshow", () => {
  void refreshSessionLease();
  openLiveEventsSocket();
});

window.addEventListener("offline", () => {
  pauseLiveEvents();
});

window.addEventListener("online", () => {
  // The WebSocket open handler performs one cloud-chat catch-up after reconnect.
  openLiveEventsSocket();
});

window.addEventListener("pagehide", () => {
  pauseLiveEvents();
});

contactForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!accountMasterKey || !contactInput) return;
  const publicId = contactInput.value.trim();
  if (!/^(1|[0-9]{9})$/.test(publicId)) {
    if (contactMessage) contactMessage.textContent = "SKY ID должен содержать 9 цифр.";
    return;
  }
  try {
    await showContactProfile(publicId);
    if (contactMessage) contactMessage.textContent = "";
  } catch (error) {
    if (contactMessage) contactMessage.textContent = publicError(error);
  }
});

userReportForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!userReportSkyId || !userReportCategory || !userReportDetails || !userReportStatus || busy) return;
  const targetSkyId = userReportSkyId.value.trim();
  const details = userReportDetails.value.trim();
  const category = userReportCategory.value as
    "spam" | "harassment" | "impersonation" | "scam" | "inappropriate" | "other";
  if (!/^[0-9]{9}$/u.test(targetSkyId) || details.length < 10 || details.length > 2000) {
    userReportStatus.textContent = "Проверь SKY ID и описание жалобы (10–2000 символов).";
    return;
  }
  busy = true;
  userReportStatus.textContent = "Отправляем жалобу…";
  try {
    const result = await submitUserReport({ targetSkyId, category, details });
    userReportStatus.textContent = result.message;
    userReportForm.reset();
  } catch (error) {
    userReportStatus.textContent = publicError(error);
  } finally {
    busy = false;
  }
});

recoveryForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!canLogin || busy) return;

  const login = (recoveryLoginInput?.value ?? "").trim();
  let recoveryPhrase = recoveryPhraseInput?.value ?? "";
  if (!login || !recoveryPhrase) {
    showFormError(recoveryMessage, "Введи логин и полную 12-словную recovery phrase.");
    return;
  }

  busy = true;
  setAvailability(canRegister, canLogin);
  showFormError(recoveryMessage, "Проверяем фразу локально и подтверждаем recovery challenge…");

  try {
    const recovered = await authFlow.recover({ login, recoveryPhrase });
    // The full recovery phrase has just been verified locally and used to sign
    // the server challenge. It allows a fresh device to prepare a local draft;
    // actual MLS sending remains blocked until this device accepts its Welcome.
    recoveryProofAllowsLocalDrafts = true;
    recoveryPhrase = "";
    if (recoveryPhraseInput) recoveryPhraseInput.value = "";
    const rememberMessage = await persistAccountKeyForDevice(recovered.account.id, recovered.masterKey);
    accountMasterKey = recovered.masterKey;
    activeAccountPublicId = recovered.account.id;
    showAccount(recovered.account.name, recovered.account.id, "Доступ восстановлен", recovered.account.role, recovered.account.verified);
    try {
      await ensureActiveDevice(recovered.account.id, recovered.masterKey);
      setStatus(
        "Master key восстановлен. Новое криптографическое устройство создано и подтверждено. " + rememberMessage,
        "online",
      );
    } catch (deviceError) {
      setStatus(
        "Ключ аккаунта восстановлен, но новое устройство не подтверждено: " + publicError(deviceError) + " " + rememberMessage,
        "offline",
      );
    }
    await refreshMessenger();
  } catch (error) {
    showFormError(recoveryMessage, publicError(error));
  } finally {
    recoveryPhrase = "";
    if (recoveryPhraseInput) recoveryPhraseInput.value = "";
    busy = false;
    setAvailability(canRegister, canLogin);
  }
});

loginForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!canLogin || busy) return;

  const login = (document.querySelector<HTMLInputElement>("#login-identifier")?.value ?? "").trim();
  const passwordInput = document.querySelector<HTMLInputElement>("#login-password");
  const password = passwordInput?.value ?? "";
  if (!login || !password) return;

  busy = true;
  setAvailability(canRegister, canLogin);
  showFormError(loginMessage, "Выполняем защищённый вход…");

  try {
    if (adminPortalMode === "login") {
      const admin = await adminAuthFlow.login({ login, password });
      if (passwordInput) passwordInput.value = "";
      showAdminAccount(admin.displayName, admin.role);
      setStatus("Вход в административную систему выполнен. Пользовательская сессия и её ключи не затронуты.", "online");
      return;
    }
    recoveryProofAllowsLocalDrafts = false;
    const result = await authFlow.login({ login, password });
    const rememberMessage = await persistAccountKeyForDevice(result.account.id, result.masterKey);
    accountMasterKey = result.masterKey;
    activeAccountPublicId = result.account.id;
    if (passwordInput) passwordInput.value = "";
    showAccount(result.account.name, result.account.id, "Вход выполнен", result.account.role, result.account.verified);
    try {
      await ensureActiveDevice(result.account.id, result.masterKey);
      setStatus("Аккаунт разблокирован, криптографическое устройство подтверждено. " + rememberMessage, "online");
    } catch (deviceError) {
      // Keep login available, but MLS operations remain unavailable until this device is verified.
      setStatus(`Вход выполнен, но устройство не подтверждено: ${publicError(deviceError)}. ${rememberMessage}`, "offline");
    }
    await refreshMessenger();
    if (!result.recoveryConfigured) {
      mountRecoveryEnrollment(
        result.account.name,
        result.account.id,
        result.masterKey,
        result.recoveryKeyEnvelope,
        result.account.role,
        result.account.verified,
      );
    }
  } catch (error) {
    showFormError(loginMessage, publicError(error));
  } finally {
    busy = false;
    setAvailability(canRegister, canLogin);
  }
});

registerForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!canRegister || busy) return;

  const nameInput = document.querySelector<HTMLInputElement>("#register-name");
  const loginInput = document.querySelector<HTMLInputElement>("#register-login");
  const phoneInput = document.querySelector<HTMLInputElement>("#register-phone");
  const passwordInput = document.querySelector<HTMLInputElement>("#register-password");

  const displayName = (nameInput?.value ?? "").trim();
  const login = (loginInput?.value ?? "").trim();
  const phoneNumber = (phoneInput?.value ?? "").trim();
  const password = passwordInput?.value ?? "";

  if (!displayName || !login || !phoneNumber || !password) {
    showFormError(registerMessage, "Заполни имя, логин, номер телефона и пароль.");
    return;
  }

  busy = true;
  setAvailability(canRegister, canLogin);
  showFormError(registerMessage, "Начинаем защищённую регистрацию…");

  try {
    const pending = await authFlow.beginRegistration({
      login,
      displayName,
      password,
      phoneSource: "manual",
      privateProfile: { phoneNumber },
    });

    if (passwordInput) passwordInput.value = "";
    if (phoneInput) phoneInput.value = "";
    if (nameInput) nameInput.value = "";
    if (loginInput) loginInput.value = "";

    for (const panel of Object.values(panels)) if (panel) panel.hidden = true;
    if (accountPanel) accountPanel.hidden = true;
    if (recoveryRoot) recoveryRoot.hidden = false;

    if (!recoveryRoot) {
      pending.dispose();
      throw new Error("Не удалось открыть мастер восстановления.");
    }

    if (tabList) tabList.hidden = true;
    activeRecoveryDispose?.();
    disposePendingRegistration = () => pending.dispose();
    activeRecoveryDispose = mountRecoverySetup({
      container: recoveryRoot,
      onComplete: async (phrase) => {
        const completed = await pending.complete(phrase);
        const rememberMessage = await persistAccountKeyForDevice(completed.account.id, completed.masterKey);
        accountMasterKey = completed.masterKey;
        activeAccountPublicId = completed.account.id;
        disposePendingRegistration = null;
        activeRecoveryDispose = null;
        showAccount(completed.account.name, completed.account.id, "Аккаунт создан", completed.account.role, completed.account.verified);
        try {
          await ensureActiveDevice(completed.account.id, completed.masterKey);
          setStatus("Регистрация завершена, устройство подтверждено. " + rememberMessage, "online");
        } catch (deviceError) {
          // The account is already created; a later login can retry device registration.
          setStatus(`Аккаунт создан, но устройство не подтверждено. Войди снова для повтора: ${publicError(deviceError)}. ${rememberMessage}`, "offline");
        }
        await refreshMessenger();
      },
      onCancel: () => {
        pending.dispose();
        disposePendingRegistration = null;
        activeRecoveryDispose = null;
        showFormError(registerMessage, "");
        showTab("register");
      },
    });
  } catch (error) {
    showFormError(registerMessage, publicError(error));
    if (recoveryRoot) recoveryRoot.hidden = true;
    pendingCleanup();
  } finally {
    busy = false;
    setAvailability(canRegister, canLogin);
  }
});

adminSetupForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!adminSetupAvailable || busy) return;

  const displayName = (adminSetupNameInput?.value ?? "").trim();
  const login = (adminSetupLoginInput?.value ?? "").trim();
  const password = adminSetupPasswordInput?.value ?? "";
  const ownerBootstrapToken = adminBootstrapTokenInput?.value ?? "";
  const invitationRegistration = adminPortalMode === "register";
  const registrationToken = invitationRegistration ? adminInvitationToken : ownerBootstrapToken;

  if (!displayName || !login || !password || !registrationToken) {
    showFormError(adminSetupMessage, "Заполни имя, логин и пароль. Проверь одноразовую ссылку.");
    return;
  }

  busy = true;
  if (adminSetupSubmit) adminSetupSubmit.disabled = true;
  showFormError(
    adminSetupMessage,
    invitationRegistration ? "Создаём отдельную административную учётную запись…" :
      "Создаём отдельную административную личность владельца…",
  );

  try {
    const admin = invitationRegistration
      ? await adminAuthFlow.registerInvitedAdmin({
          token: registrationToken,
          login,
          password,
        })
      : await adminAuthFlow.registerOwner({
          login,
          displayName,
          password,
          ownerBootstrapToken,
        });

    if (adminSetupPasswordInput) adminSetupPasswordInput.value = "";
    if (adminSetupNameInput) adminSetupNameInput.value = "";
    if (adminSetupLoginInput) adminSetupLoginInput.value = "";
    if (adminBootstrapTokenInput) adminBootstrapTokenInput.value = "";
    adminInvitationToken = "";
    adminSetupAvailable = false;
    adminPortalMode = "login";
    window.history.replaceState(null, "", "/admin");
    showAdminAccount(admin.displayName, admin.role);
    setStatus(
      invitationRegistration
        ? "Приглашение принято. Отдельная административная учётная запись создана; пользовательский аккаунт, SKY ID, устройства и переписки не создавались."
        : "Первичная настройка завершена. Отдельная административная система готова; пользовательский аккаунт, ключи и переписки не создавались.",
      "online",
    );
    void refreshAdminPanel();
  } catch (error) {
    showFormError(adminSetupMessage, publicError(error));
    if (adminSetupPanel) adminSetupPanel.hidden = false;
  } finally {
    busy = false;
    if (adminSetupSubmit) adminSetupSubmit.disabled = !adminSetupAvailable;
    setAvailability(canRegister, canLogin);
  }
});

function pendingCleanup(): void {
  activeRecoveryDispose?.();
  activeRecoveryDispose = null;
  disposePendingRegistration?.();
  disposePendingRegistration = null;
  if (recoveryRoot) recoveryRoot.hidden = true;
}

async function logoutFromAdminPortal(): Promise<void> {
  if (busy) return;
  busy = true;
  if (adminLogoutButton) adminLogoutButton.disabled = true;
  try {
    await adminAuthFlow.logout();
  } catch (error) {
    busy = false;
    if (adminLogoutButton) adminLogoutButton.disabled = false;
    setStatus("Не удалось завершить административную сессию: " + publicError(error), "offline");
    return;
  }
  activeAccountRole = "user";
  if (accountPanel) accountPanel.hidden = true;
  if (adminLogoutButton) adminLogoutButton.disabled = false;
  busy = false;
  showTab("login");
  showFormError(loginMessage, "");
  setStatus("Административная сессия завершена. Пользовательский вход не затронут.", "locked");
  setAvailability(canRegister, canLogin);
}

async function logoutFromCurrentAccount(): Promise<void> {
  if (busy || historyBackupBusy) return;
  busy = true;
  if (logoutButton) logoutButton.disabled = true;
  if (adminLogoutButton) adminLogoutButton.disabled = true;

  let rememberedKeyRemoved = false;
  const accountToForget = activeAccountPublicId ?? activeDeviceSession?.accountPublicId ?? null;

  // A logout is only complete after the server has revoked the cookie-backed session.
  // On network failure, keep the current account and its local key intact so the user
  // can retry rather than silently leaving a still-valid server session behind.
  try {
    await authApi.logout();
  } catch (error) {
    busy = false;
    if (logoutButton) logoutButton.disabled = false;
    if (adminLogoutButton) adminLogoutButton.disabled = false;
    setStatus(
      "Не удалось связаться с сервером. Сессия не завершена — проверь соединение и нажми «Выйти» ещё раз. " + publicError(error),
      "offline",
    );
    return;
  }

  if (accountToForget) {
    try {
      await accountKeyStore.remove(accountToForget);
      rememberedKeyRemoved = true;
    } catch {
      // The server cookie and session are already revoked; report local cleanup separately.
    }
  }

  stopLiveEvents();
  activeMlsReceiptTransport = null;
  activeMlsReadReceiptFingerprint = "";
  updateUnreadChatBadge(0);
  activeDeviceSession?.dispose();
  activeDeviceSession = null;
  mlsGroupManager = null;
  accountMasterKey = null;
  activeAccountPublicId = null;
  storiesUI.setAccount(null);
  activeAccountRole = "user";
  if (adminNavButton) adminNavButton.hidden = true;
  recoveryProofAllowsLocalDrafts = false;
  activeConversationId = null;
  resetCloudMessageHistory(null);
  activeConversation = null;
  activeMlsRenderedFingerprint = "";
  activeMlsOutboundMessageIds = [];
  activeMlsReceiptSummaryCache.clear();
  backgroundMlsInboxCursors.clear();
  backgroundMlsSyncInFlight.clear();
  pendingBackgroundMlsSync.clear();

  mlsOutboxRetrySchedules.clear();
  clearAllMlsOutboxRetryTimers();
  clearAllMlsConversationSyncRetries();
  clearMlsKeyPackagePoolRetry();
  mlsOutboxRetryInFlight.clear();
  pendingRejoinKeyPackagesPublished.clear();
  publishedMlsKeyPackages.clear();
  automaticGroupInvitationInFlight.clear();
  automaticGroupInvitationRetryAt.clear();
  pendingGroupInviteCheckedAt.clear();
  activeInvitationRole = null;
  activeMlsInboxCursor = undefined;
  updateMlsComposerAvailability(false);
  closeBotConversation();
  if (conversationPreview) conversationPreview.hidden = true;
  if (chatEmptyPanel) chatEmptyPanel.hidden = false;
  messengerApp?.classList.remove("has-open-conversation");
  if (contactList) contactList.replaceChildren();
  if (conversationList) conversationList.replaceChildren();
  if (mlsKeyPackageList) mlsKeyPackageList.replaceChildren();
  if (deviceManagementList) deviceManagementList.replaceChildren();
  if (deviceManagementStatus) deviceManagementStatus.textContent = "";
  if (deviceManagementRefreshButton) deviceManagementRefreshButton.disabled = true;
  clearRestoredHistoryMessages();
  if (historyBackupStatus) historyBackupStatus.textContent = "";
  updateHistoryBackupControls();
  busy = false;
  showTab("login");
  setStatus(
    rememberedKeyRemoved
      ? "Сервер подтвердил выход. Сохранённый ключ удалён из этого браузера."
      : "Серверная сессия завершена. Локальный ключ не удалось гарантированно удалить — очисти данные сайта в настройках браузера.",
    rememberedKeyRemoved ? "locked" : "offline",
  );
  setAvailability(canRegister, canLogin);
}

logoutButton?.addEventListener("click", () => { void logoutFromCurrentAccount(); });
adminLogoutButton?.addEventListener("click", () => {
  if (adminPortalMode === "login") void logoutFromAdminPortal();
  else void logoutFromCurrentAccount();
});

window.addEventListener("pagehide", () => {
  pendingCleanup();
  mlsOutboxRetrySchedules.clear();
  clearAllMlsOutboxRetryTimers();
  clearAllMlsConversationSyncRetries();
  clearMlsKeyPackagePoolRetry();
  activeConversationId = null;
  activeConversation = null;
  pendingActiveMlsSyncConversationId = null;
  activeInvitationRole = null;
  activeMlsInboxCursor = undefined;
  updateMlsComposerAvailability(false);
  activeMlsReceiptTransport = null;
  activeMlsReadReceiptFingerprint = "";
  activeDeviceSession?.dispose();
  activeDeviceSession = null;
  mlsGroupManager = null;
  clearRestoredHistoryMessages();
  if (historyBackupStatus) historyBackupStatus.textContent = "";
});

const storiesUI = mountStoriesUI(storiesPanel, {
  onAuthorsChange: (publicIds) => {
    activeStoryAuthorPublicIds = new Set(publicIds);
    if (loadedConversations.length > 0) renderConversations(loadedConversations);
  },
  onReply: async (publicId, text) => {
    const opened = await messagingApi.openDirect(publicId);
    await refreshMessenger();
    const conversation = loadedConversations.find((entry) =>
      entry.kind === "direct" &&
      entry.conversation_uuid === opened.conversationId,
    );
    if (!conversation) throw new Error("Не удалось открыть личный чат для ответа на историю.");
    await openConversation(conversation);
    if (text && mlsMessageInput) {
      mlsMessageInput.value = text;
      mlsMessageInput.focus();
      mlsMessageForm?.requestSubmit();
    }
  },
});

function openNotifiedConversation(conversationId: unknown): void {
  if (typeof conversationId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(conversationId)) return;
  void (async () => {
    await refreshMessenger();
    const conversation = loadedConversations.find((item) =>
      item.conversation_uuid === conversationId,
    );
    if (conversation) await openConversation(conversation);
  })().catch((error) => {
    console.warn("[SKY] Could not open notified conversation:", publicError(error));
  });
}

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.addEventListener("message", (event) => {
    const value = event.data;
    if (!value || value.type !== "sky-open-conversation") return;
    openNotifiedConversation(value.conversationId);
  });
}

if (androidNativePushPlugin) {
  void androidNativePushPlugin.addListener("tokenReceived", ({ token }) => {
    if (typeof token !== "string") return;
    void syncAndroidPushToken(token).catch((error) => {
      console.warn("[SKY] Refreshed FCM token was not registered:", publicError(error));
    });
  });
  void androidNativePushPlugin.addListener("notificationOpened", ({ conversationId }) => {
    openNotifiedConversation(conversationId);
  });
}

void bootstrapApplication().then(async () => {
  if (!androidNativePushPlugin) return;
  try {
    const launch = await androidNativePushPlugin.getLaunchNotification();
    if (launch.conversationId) openNotifiedConversation(launch.conversationId);
  } catch (error) {
    console.warn("[SKY] Could not read notification launch data:", publicError(error));
  }
});

if (!isSkyNativeAndroidApp && "serviceWorker" in navigator && window.isSecureContext) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js", {
      scope: "/",
      updateViaCache: "none",
    }).then((registration) => registration.update()).catch(() => {
      // Installation is optional; the application remains usable without offline caching.
    });
  });
}
