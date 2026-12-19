import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";

const assetsDir = join(process.cwd(), "dist", "assets");
const cssFiles = readdirSync(assetsDir).filter((file) => file.endsWith(".css"));
assert.equal(cssFiles.length, 1, "expected exactly one built application stylesheet");
const css = readFileSync(join(assetsDir, cssFiles[0]), "utf8");
const stylesSource = readFileSync(join(process.cwd(), "src/client/styles.css"), "utf8");
const appSource = readFileSync(join(process.cwd(), "src/client/main.ts"), "utf8");
const serviceWorkerSource = readFileSync(join(process.cwd(), "public/sw.js"), "utf8");
const indexSource = readFileSync(join(process.cwd(), "index.html"), "utf8");
const manifestSource = readFileSync(join(process.cwd(), "public/manifest.webmanifest"), "utf8");
const faviconSource = readFileSync(join(process.cwd(), "public/favicon.svg"), "utf8");
const brandMarkSource = readFileSync(join(process.cwd(), "public/sky-brand-mark.svg"), "utf8");
const storiesSource = readFileSync(join(process.cwd(), "src/client/stories-ui.ts"), "utf8");
const serverSource = readFileSync(join(process.cwd(), "server/index.ts"), "utf8");
assert.match(appSource, /SKY_THEME_STORAGE_KEY/, "theme preference must be persisted locally");
assert.ok(appSource.includes('<h1 id="brand-title">SKY</h1>') && appSource.includes('<strong>SKY</strong>'), "visible product name must be SKY");
assert.ok(indexSource.includes("<title>SKY — мессенджер</title>") && indexSource.includes('content="SKY"') && manifestSource.includes('"short_name": "SKY"') && manifestSource.includes("SKY — защищённый мессенджер"), "browser and PWA names must use SKY");
assert.ok(faviconSource.includes("sky-bg") && faviconSource.includes("#5630d7"), "favicon must use the selected SKY blue-purple mark");
assert.ok(brandMarkSource.includes('aria-label="Голубь SKY"'), "the shared brand mark must use the official SKY dove");
assert.ok(['chats','groups','calls','bots','contacts','settings'].every((name)=>appSource.includes('data-nav-icon="'+name+'"')), "all six navigation items must use the premium icon family");
assert.match(appSource,
  /if \(view === "chats"\) \{\s*closeConversation\(\);\s*setActiveChatCategory\("all"\);\s*showMainView\("chats"\);/u,
  "Chats navigation must return to the shared All conversations list");

assert.ok(stylesSource.includes(".bottom-nav-icon[data-nav-icon]") && stylesSource.includes("fill:none !important;") && stylesSource.includes("border-radius:14px;"), "premium navigation icons must use outlined SVGs inside tactile tiles");
assert.ok(stylesSource.includes(".messenger-account-chip > .messenger-account-avatar") && stylesSource.includes("flex:0 0 40px;"), "mobile account avatar must fill the complete header avatar area");

assert.match(appSource, /data-theme-choice="light"/, "light theme must be available");
assert.match(appSource, /data-theme-choice="dark"/, "dark theme must be available");
assert.ok(
  appSource.includes("function bindEnterToSubmit") &&
  appSource.includes("bindEnterToSubmit(mlsMessageInput, mlsMessageForm)") &&
  appSource.includes("bindEnterToSubmit(botMessageInput, botMessageForm)"),
  "Enter sends ordinary chat and bot messages; Shift+Enter remains a newline",
);
assert.match(
  appSource,
  /src="\/sky-send-dove-v17\.svg(?:\?[^"]*)?"/u,
  "official dove send icon must be used; optional revision query is allowed for cache busting",
);
assert.ok(appSource.includes('id="main-search-toggle"') &&
  appSource.includes('setMainSearchOpen(!messengerTopbar?.classList.contains("search-open"))'),
  "chat search must open and close from the magnifier beside the SKY logo");
assert.ok(stylesSource.includes(".messenger-topbar:not(.search-open) > .messenger-search") &&
  stylesSource.includes(".messenger-topbar.search-open > .messenger-search"),
  "chat search field must stay hidden until the magnifier is pressed");
assert.ok(storiesSource.includes('class="stories-refresh"') && storiesSource.includes('"story-create-plus"'),
  "Stories must retain the simple refresh control and the plus-only creation affordance");
assert.doesNotMatch(storiesSource, /обновить\s+фон/iu, "there must be no separate update-wallpaper control");
assert.ok(appSource.includes('updateViaCache: "none"'), "PWA must bypass HTTP cache when updating the service worker");
assert.ok(appSource.includes("registration.update()"), "PWA must check for service-worker updates on app start");
assert.ok(serviceWorkerSource.includes("sky-static-v22"), "PWA cache generation must be bumped");
assert.ok(serviceWorkerSource.includes('cache: "no-cache"'), "service-worker network fetches must revalidate HTTP assets");
assert.ok(serverSource.includes('relative.startsWith("assets/")') && serverSource.includes("no-cache, must-revalidate"),
  "stable public assets must be revalidated while hashed build assets may remain immutable");
assert.ok(serverSource.includes('".svg": "image/svg+xml"'),
  "VDS must serve the vector dove with the correct SVG MIME type");
assert.ok(stylesSource.includes(":root .mls-message-form .mls-send-button.install-button {") &&
  stylesSource.includes("width: 44px;") && stylesSource.includes("height: 44px;"),
  "ordinary chat and BotFather must share the same 44px circular send control");
assert.ok(stylesSource.includes(':root[data-theme="dark"] .mls-message-form .mls-send-button.install-button'),
  "dark theme must give both send controls the same glass-blue treatment");
assert.ok(stylesSource.includes(".bot-message-history {\n  display: flex;\n  flex: 1 1 auto;\n  flex-direction: column;\n  gap: 8px;"),
  "incoming and outgoing bot messages must use one fixed vertical gap");
assert.ok(appSource.includes('avatarWrap.className = "conversation-avatar-wrap"') &&
  appSource.includes('(avatarWrap ?? button).append(badge)'),
  "unread count must be attached to the avatar, not appended after the SKY ID");
assert.ok(stylesSource.includes(".conversation-button .conversation-avatar-wrap > .unread-count"),
  "unread count must overlay the avatar without affecting the identity row");
const settingsStart = appSource.indexOf('<button class="bottom-nav-item settings-nav-bottom" type="button" data-main-nav="profile"');
const settingsEnd = appSource.indexOf("</button>", settingsStart);
const settingsNav = settingsStart >= 0 && settingsEnd >= 0
  ? appSource.slice(settingsStart, settingsEnd + "</button>".length)
  : "";
assert.ok(settingsNav.includes('data-nav-icon="settings"') &&
  settingsNav.includes('viewBox="0 0 32 32"') &&
  settingsNav.includes('<circle cx="16" cy="13.8" r="3.3"') &&
  settingsNav.includes('class="nav-icon-accent"'),
  "settings must use the premium outlined gear glyph with its gold accent");
assert.ok(stylesSource.includes(".messenger-app:has(#main-view-calls:not([hidden])) .messenger-search") &&
  stylesSource.includes(".messenger-app:has(#main-view-profile:not([hidden])) .messenger-search") &&
  stylesSource.includes(".messenger-app:has(#main-view-contacts:not([hidden])) .messenger-search"),
  "global search must be hidden in calls, settings and contacts");
assert.ok(stylesSource.includes("min-height: 24px;") &&
  stylesSource.includes("padding-top: 2px !important;") &&
  stylesSource.includes("padding-bottom: 2px !important;"),
  "category tabs must be reduced vertically without changing their font-size");
assert.match(appSource, /meta\[name="theme-color"\]/, "browser status bar color must follow the selected theme");
assert.match(appSource, /meta\[name="color-scheme"\]/, "browser chrome color scheme must follow the selected theme");
assert.match(appSource, /apple-mobile-web-app-status-bar-style/, "iOS PWA status bar must follow the selected theme");
assert.ok(stylesSource.includes("#mls-message-form #mls-message-input {") &&
  stylesSource.includes("resize: none !important;"),
  "message composer must not expose the native textarea resize grip");
const doveSvg = readFileSync(join(process.cwd(), "public", "sky-send-dove-v17.svg"), "utf8");
assert.match(doveSvg, /<path[^>]+d="/, "the SKY dove must be drawn as scalable SVG vector paths");
assert.doesNotMatch(doveSvg, /<image|data:image\/|base64,/, "the SKY dove must not contain a small embedded bitmap");
assert.match(doveSvg, /viewBox="0 0 100 100"/, "the vector dove must have a scalable viewBox");
assert.ok(readFileSync(join(process.cwd(), "dist", "sky-send-dove-v17.svg"), "utf8").includes("<path"),
  "Vite must copy the complete vector dove to the production build");
for (const asset of ["chat-bg-light.svg", "chat-bg-dark.svg", "sky-send-dove-v17.svg"]) {
  assert.ok(readFileSync(join(process.cwd(), "public", asset), "utf8").includes("<svg"),
    `missing theme asset: ${asset}`);
}

const fixture = `<!doctype html>
<html lang="ru">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><base href="https://sky.local/"></head>
<body>
<div id="app">
  <main class="page-shell">
    <article class="auth-card">
      <section id="account-panel">
        <div class="messenger-app">
          <header class="messenger-topbar">
            <div class="messenger-brand"><span class="messenger-brand-mark"><img src="/sky-brand-mark.svg" alt="" /></span><span class="messenger-brand-copy"><strong>SKY</strong><span>Messenger</span></span><button id="main-search-toggle" class="messenger-search-toggle" type="button" aria-label="Открыть поиск" aria-expanded="false"><svg viewBox="0 0 24 24"><circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 5 5"/></svg></button></div>
            <label class="messenger-search" id="main-search-field"><span class="visually-hidden">Поиск</span><input id="main-search" type="search" placeholder="Поиск"></label>
            <div class="messenger-account-chip"><span class="messenger-account-avatar">K</span><span class="messenger-account-meta"><strong>Тест</strong><span>SKY ID</span></span></div>
          </header>
          <div class="messenger-main-area">
            <section class="main-view" id="main-view-chats" data-main-view="chats">
              <div class="chat-workspace">
                <aside class="chat-sidebar" id="chat-sidebar">
                  <section class="stories-panel" id="stories-panel"><div class="stories-heading"><div><h2>Истории</h2></div><button class="stories-refresh" type="button" aria-label="Обновить истории"><svg class="stories-refresh-icon" viewBox="0 0 24 24"><path d="M20 7v5h-5M4 17v-5h5"/></svg></button></div><div class="stories-rail"><button class="story-create" type="button"><span class="story-create-circle"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg></span><span>Моя история</span></button></div></section>
                  <nav class="chat-category-tabs" id="chat-category-tabs"><button class="chat-category is-active">Общие</button><button class="chat-category">Группы</button><button class="chat-category">Боты</button></nav>
                  <nav class="bot-platform-tabs"><button class="bot-platform-tab is-active" type="button">Каталог</button><button class="bot-platform-tab" type="button">Мои диалоги</button><button class="bot-platform-tab" type="button">BotFather</button></nav>
                  <div class="main-view-heading"><div><h2>Чаты</h2></div><button class="add-contact-button" type="button" aria-label="Добавить контакт"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg></button><button class="small-action group-create-toggle" type="button" aria-label="Создать группу"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg></button></div>
                  <div class="conversation-list"><button class="conversation-button"><span class="conversation-avatar-wrap"><span class="conversation-list-avatar">A</span><span class="unread-count" aria-label="1 непрочитанное сообщение">1</span></span><span class="conversation-copy"><strong>Контакт</strong><span class="item-meta">SKY ID 123456789</span></span></button></div>
                </aside>
                <section class="chat-empty-panel" id="chat-empty-panel"><div class="chat-empty-content"><span class="chat-empty-icon"><svg viewBox="0 0 48 48"><path d="M8 11.5A5.5 5.5 0 0 1 13.5 6h21A5.5 5.5 0 0 1 40 11.5v15a5.5 5.5 0 0 1-5.5 5.5H22l-9 7v-7.5a5.5 5.5 0 0 1-5-5.5Z"/></span><h3>Выбери переписку</h3><p>Открой чат слева, чтобы продолжить общение.</p></div></section>
                <section class="conversation-preview" id="conversation-preview" hidden>
                  <header class="conversation-header">
                    <button class="chat-back-button" type="button">Назад</button>
                    <button class="conversation-avatar" type="button">A</button>
                    <div class="conversation-heading-copy">
                      <h3 id="conversation-title">Контакт</h3>
                      <p id="conversation-subtitle">SKY ID 123456789</p>
                    </div>
                    <div class="conversation-header-actions"><button class="chat-header-action" type="button">⋯</button></div>
                  </header>
                  <main id="message-history"></main>
                  <section id="group-members-panel" class="group-members-panel" hidden><div class="group-members-heading"><h4>Участники группы</h4></div><div class="group-member-item"><strong>Участник</strong></div><form class="group-member-add-form"><label>Добавить участника</label></form></section>
                  <section id="mls-setup-panel" hidden></section>
                  <form class="mls-message-form" id="mls-message-form">
                    <textarea id="mls-message-input" aria-label="Сообщение"></textarea>
                    <div class="mls-message-actions"><button id="mls-message-send" class="install-button mls-send-button" type="button"><img class="mls-send-dove" src="/sky-send-dove-v17.svg" alt=""></button></div>
                    <p id="mls-message-status"></p>
                  </form>
                </section>
              </div>
            </section>
            <section class="main-view" id="main-view-contacts" data-main-view="contacts" hidden>
              <div class="main-view-heading"><div><h2>Контакты</h2><p>Находи людей</p></div></div>
              <form class="contact-add-form">
                <label>Добавить контакт по SKY ID</label>
                <div class="contact-add-row"><input id="contact-sky-id"><button class="install-button" type="button">Найти</button></div>
              </form>
              <div id="contact-list" class="messenger-list contact-list"><p>Список контактов</p></div>
              <section class="user-report-panel"><h3>Пожаловаться на пользователя</h3><p>Тестовый блок</p><form class="user-report-form"><label>Причина</label><input><textarea></textarea></form></section>
            </section>
            <section class="main-view" id="main-view-calls" data-main-view="calls" hidden>
              <div class="feature-placeholder"><h2>Звонки и конференции</h2><p>Тестовый блок</p></div>
              <section class="calls-history-panel"><div class="call-history-item"><span class="call-history-icon">☎</span><div class="call-history-details"><strong class="call-history-name">Контакт</strong><span class="call-history-outcome">Входящий звонок</span><span class="call-history-time">12:30</span></div></div></section>
            </section>
            <section class="main-view" id="main-view-profile" data-main-view="profile" hidden>
              <div class="profile-heading"><h2>Настройки</h2></div>
              <section class="settings-identity-panel"><h3>Мой аккаунт</h3></section>
              <section class="settings-privacy-panel"><h3>Конфиденциальность</h3></section>
              <section class="settings-session-panel"><h3>Сеанс на этом устройстве</h3></section>
            </section>
            <section class="conversation-preview bot-conversation-preview" id="bot-conversation-preview" hidden>
              <header class="conversation-header"><div class="conversation-heading-copy"><h3>BotFather</h3><p>Официальный помощник</p></div></header>
              <p class="bot-trust-note">Этот чат не использует сквозное шифрование.</p>
              <div class="bot-command-shortcuts"></div>
              <div class="bot-message-history"><article class="bot-message"><p>Привет</p><small>BotFather</small></article><article class="bot-message is-mine"><p>Тест</p><small>Ты</small></article></div>
              <form class="mls-message-form bot-message-form"><button class="install-button mls-send-button" id="bot-message-send" type="button" aria-label="Отправить сообщение боту"><img class="mls-send-dove" src="/sky-send-dove-v17.svg" alt="" aria-hidden="true"></button></form>
            </section>
            <section class="sky-dialog-card" hidden><header class="sky-dialog-header"><h2>Профиль</h2></header><p class="sky-dialog-copy">Детали профиля</p></section>
            <section class="profile-dialog-card" hidden><header class="profile-dialog-header"><h2>Профиль</h2></header></section>
            <div class="profile-actions-menu" hidden><button type="button" class="profile-report-action">Пожаловаться</button></div>
          </div>
          <nav class="messenger-bottom-nav">
            <div class="rail-brand"><img src="/sky-brand-mark.svg" alt="" /><strong>SKY</strong></div>
            <button class="bottom-nav-item is-active" data-main-nav="chats"><span class="bottom-nav-icon" data-nav-icon="chats"><svg viewBox="0 0 32 32"><path d="M7 7h18v16H15l-6 4v-4H7Z"/></svg></span><span>Чаты</span></button>
            <button class="bottom-nav-item rail-groups-button" data-rail-groups><span class="bottom-nav-icon" data-nav-icon="groups"><svg viewBox="0 0 32 32"><circle cx="16" cy="10" r="4"/></svg></span><span>Группы</span></button>
            <button class="bottom-nav-item" data-main-nav="calls"><span class="bottom-nav-icon" data-nav-icon="calls"><svg viewBox="0 0 32 32"><path d="M9 5 14 11"/></svg></span><span>Звонки</span></button>
            <button class="bottom-nav-item rail-bots-button" data-rail-bots><span class="bottom-nav-icon" data-nav-icon="bots"><svg viewBox="0 0 32 32"><rect x="5" y="9" width="22" height="18" rx="5"/></svg></span><span>Боты</span></button>
            <button class="bottom-nav-item" data-main-nav="contacts"><span class="bottom-nav-icon" data-nav-icon="contacts"><svg viewBox="0 0 32 32"><rect x="5" y="6" width="22" height="20" rx="4"/></svg></span><span>Контакты</span></button>
            <button class="bottom-nav-item settings-nav-bottom" data-main-nav="profile"><span class="bottom-nav-icon" data-nav-icon="settings"><svg viewBox="0 0 32 32"><circle cx="16" cy="16" r="10"/></svg></span><span>Настройки</span></button>
          </nav>
        </div>
      </section>
    </article>
  </main>
</div>
</body></html>`;

const widths = [320, 360, 375, 390, 412, 430, 760];
const modes = ["chats", "open-chat", "contacts", "calls", "profile"];
const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });

try {
  for (const width of widths) {
    const context = await browser.newContext({
      viewport: { width, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
    });
    const page = await context.newPage();
    const doveAsset = readFileSync(join(process.cwd(), "public", "sky-send-dove-v17.svg"), "utf8");
    const brandAsset = readFileSync(join(process.cwd(), "public", "sky-brand-mark.svg"), "utf8");
    await page.route("https://sky.local/sky-brand-mark.svg", (route) =>
      route.fulfill({ status: 200, contentType: "image/svg+xml", body: brandAsset }),
    );
    await page.route("https://sky.local/sky-send-dove-v17.svg", (route) =>
      route.fulfill({ status: 200, contentType: "image/svg+xml", body: doveAsset }),
    );
    await page.setContent(fixture, { waitUntil: "domcontentloaded" });
    await page.locator(".mls-send-dove").evaluateAll(async (images) => {
      for (const image of images) {
        await image.decode();
        if (!(image instanceof HTMLImageElement) || image.naturalWidth <= 0 || image.naturalHeight <= 0) {
          throw new Error("The official SKY dove did not decode as a complete image.");
        }
      }
    });
    await page.addStyleTag({ content: css });

    for (const mode of modes) {
      await page.evaluate((activeMode) => {
        const app = document.querySelector(".messenger-app");
        const topbar = document.querySelector(".messenger-topbar");
        const chatSidebar = document.querySelector("#chat-sidebar");
        const preview = document.querySelector("#conversation-preview");
        const panels = [...document.querySelectorAll("[data-main-view]")];
        const pageName = activeMode === "open-chat" ? "chats" : activeMode;
        const activePanel = panels.find((panel) => panel.dataset.mainView === pageName);
        for (const panel of panels) panel.hidden = panel !== activePanel;
        if (pageName === "chats") chatSidebar.prepend(topbar);
        else activePanel.prepend(topbar);
        app.classList.toggle("has-open-conversation", activeMode === "open-chat");
        preview.hidden = activeMode !== "open-chat";
      }, mode);

      if (mode === "open-chat") {
        const scrollReport = await page.evaluate(() => {
          const history = document.querySelector("#message-history");
          if (!(history instanceof HTMLElement)) throw new Error("Message history container is missing.");
          history.replaceChildren();
          for (let index = 0; index < 64; index += 1) {
            const item = document.createElement("div");
            item.textContent = "Проверка прокрутки истории " + (index + 1);
            item.style.height = "52px";
            item.style.minHeight = "52px";
            item.style.boxSizing = "border-box";
            history.append(item);
          }
          const overflowY = getComputedStyle(history).overflowY;
          const clientHeight = history.clientHeight;
          const scrollHeight = history.scrollHeight;
          history.scrollTop = 0;
          history.scrollTop = 160;
          return { overflowY, clientHeight, scrollHeight, scrollTop: history.scrollTop };
        });
        assert.equal(scrollReport.overflowY, "auto",
          `message history must be a vertical scroll region at ${width}px: ${JSON.stringify(scrollReport)}`);
        assert.ok(scrollReport.clientHeight > 0 && scrollReport.scrollHeight > scrollReport.clientHeight,
          `message history must have a bounded height and overflow content at ${width}px: ${JSON.stringify(scrollReport)}`);
        assert.ok(scrollReport.scrollTop >= 120,
          `message history must respond to vertical scrolling at ${width}px: ${JSON.stringify(scrollReport)}`);
      }

      const report = await page.evaluate((activeMode) => {
        const width = window.innerWidth;
        const name = activeMode === "open-chat" ? "chats" : activeMode;
        const active = document.querySelector("#main-view-" + name);
        const measured = (element) => {
          if (!element) return null;
          const rect = element.getBoundingClientRect();
          return { left: Math.round(rect.left * 10) / 10, right: Math.round(rect.right * 10) / 10, width: Math.round(rect.width * 10) / 10, height: Math.round(rect.height * 10) / 10 };
        };
        const selectors = [
          "#app", ".page-shell", ".auth-card", "#account-panel", ".messenger-app",
          ".messenger-main-area", "#main-view-" + name,
        ];
        if (activeMode === "chats") selectors.push(".chat-workspace", ".chat-sidebar", ".messenger-bottom-nav", ".conversation-list-avatar", ".conversation-copy");
        if (activeMode === "open-chat") selectors.push("#conversation-preview", "#message-history", "#mls-message-form", ".conversation-avatar", ".conversation-heading-copy", "#conversation-title", "#conversation-subtitle");
        if (activeMode === "contacts") selectors.push(".contact-add-form", "#contact-list", ".user-report-panel");
        if (activeMode === "calls") selectors.push(".feature-placeholder");
        if (activeMode === "profile") selectors.push(".settings-identity-panel", ".settings-privacy-panel", ".settings-session-panel");
        const boxes = Object.fromEntries(selectors.map((selector) => [selector, measured(document.querySelector(selector))]));
        const styleSnapshot = (element) => {
          if (!element) return null;
          const style = getComputedStyle(element);
          return {
            display: style.display,
            position: style.position,
            width: style.width,
            maxWidth: style.maxWidth,
            minWidth: style.minWidth,
            flex: style.flex,
            flexBasis: style.flexBasis,
            flexDirection: style.flexDirection,
            gridTemplateColumns: style.gridTemplateColumns,
            gridColumn: style.gridColumn,
            order: style.order,
            boxSizing: style.boxSizing,
          };
        };
        const mainAreaChildren = [...document.querySelector(".messenger-main-area").children];
        const hiddenPanelLeaks = mainAreaChildren
          .filter((element) => element.hidden)
          .filter((element) => getComputedStyle(element).display !== "none" || measured(element)?.width !== 0)
          .map((element) => ({ id: element.id, box: measured(element), style: styleSnapshot(element) }));
        const layoutDebug = {
          app: styleSnapshot(document.querySelector(".messenger-app")),
          mainArea: styleSnapshot(document.querySelector(".messenger-main-area")),
          mainAreaChildren: mainAreaChildren.map((element) => ({
            id: element.id,
            hidden: element.hidden,
            box: measured(element),
            style: styleSnapshot(element),
          })),
          mainView: styleSnapshot(active),
          chatWorkspace: styleSnapshot(document.querySelector(".chat-workspace")),
        };
        const offenders = [...active.querySelectorAll("*")].filter((element) => {
          if (element.hidden) return false;
          const rect = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          if (style.display === "none" || style.visibility === "hidden" || rect.width === 0 || rect.height === 0) return false;
          return rect.left < -1 || rect.right > width + 1;
        }).slice(0, 10).map((element) => ({
          selector: element.id ? "#" + element.id : element.className || element.tagName.toLowerCase(),
          box: measured(element),
        }));
        return {
          viewport: width,
          documentWidth: document.documentElement.scrollWidth,
          appWidth: measured(document.querySelector(".messenger-app")),
          activeWidth: measured(active),
          overlay: activeMode === "open-chat" ? measured(document.querySelector("#conversation-preview")) : null,
          composerResize: getComputedStyle(document.querySelector("#mls-message-input")).resize,
          listAvatarDisplay: getComputedStyle(document.querySelector(".conversation-list-avatar")).display,
          listAvatarWidth: measured(document.querySelector(".conversation-list-avatar"))?.width ?? 0,
          headerAvatarDisplay: getComputedStyle(document.querySelector(".conversation-avatar")).display,
          accountChipBox: measured(document.querySelector(".messenger-account-chip")),
          accountAvatarBox: measured(document.querySelector(".messenger-account-avatar")),
          navContainerDisplay: getComputedStyle(document.querySelector(".messenger-bottom-nav")).display,
          navContainerBox: measured(document.querySelector(".messenger-bottom-nav")),
          navIconBoxes: [...document.querySelectorAll(".bottom-nav-icon[data-nav-icon]")].map((element) => ({
            name: element.dataset.navIcon,
            box: measured(element),
            itemDisplay: getComputedStyle(element.closest(".bottom-nav-item")).display,
            svgCount: element.querySelectorAll("svg").length,
            pathCount: element.querySelectorAll("svg path, svg circle, svg rect").length,
          })),
          headerSubtitleAlign: getComputedStyle(document.querySelector("#conversation-subtitle")).textAlign,
          listCopyDisplay: getComputedStyle(document.querySelector(".conversation-copy")).display,
          listNameFontSize: getComputedStyle(document.querySelector(".conversation-copy > strong")).fontSize,
          listMetaAlign: getComputedStyle(document.querySelector(".conversation-copy > .item-meta")).textAlign,
          searchDisplay: getComputedStyle(document.querySelector(".messenger-search")).display,
          searchToggleDisplay: getComputedStyle(document.querySelector("#main-search-toggle")).display,
          topbarDisplay: getComputedStyle(document.querySelector(".messenger-topbar")).display,
          categoryTabsHeight: measured(document.querySelector(".chat-category-tabs"))?.height ?? 0,
          categoryButtonFontSize: getComputedStyle(document.querySelector(".chat-category")).fontSize,
          unreadBadgePlacement: (() => {
            const avatar = document.querySelector(".conversation-list-avatar");
            const badge = document.querySelector(".conversation-avatar-wrap > .unread-count");
            if (!avatar || !badge) return null;
            const avatarRect = avatar.getBoundingClientRect();
            const badgeRect = badge.getBoundingClientRect();
            return {
              right: Math.round((badgeRect.right - avatarRect.right) * 10) / 10,
              bottom: Math.round((badgeRect.bottom - avatarRect.bottom) * 10) / 10,
            };
          })(),
          headerTitleWidth: measured(document.querySelector("#conversation-title"))?.width ?? 0,
          headerCopyWidth: measured(document.querySelector(".conversation-heading-copy"))?.width ?? 0,
          boxes,
          layoutDebug,
          hiddenPanelLeaks,
          offenders,
        };
      }, mode);

      assert.equal(report.viewport, width, "browser viewport must match the phone width");
      assert.ok(report.documentWidth <= width + 1, `horizontal document overflow in ${mode} at ${width}px: ${JSON.stringify(report)}`);
      assert.ok(report.appWidth && Math.abs(report.appWidth.width - width) <= 1, `app shell does not fill the phone in ${mode} at ${width}px: ${JSON.stringify(report)}`);
      assert.ok(report.activeWidth && Math.abs(report.activeWidth.width - width) <= 1, `active view does not fill the phone in ${mode} at ${width}px: ${JSON.stringify(report)}`);
      assert.equal(report.hiddenPanelLeaks.length, 0,
        `a hidden section still occupies mobile layout space in ${mode} at ${width}px: ${JSON.stringify(report.hiddenPanelLeaks)}`);
      assert.ok(report.accountChipBox && report.accountAvatarBox &&
        Math.abs(report.accountChipBox.width - report.accountAvatarBox.width) <= 1 &&
        Math.abs(report.accountChipBox.height - report.accountAvatarBox.height) <= 1,
        `profile avatar must fully fill its header area at ${width}px: ${JSON.stringify({ chip: report.accountChipBox, avatar: report.accountAvatarBox })}`);
      assert.equal(report.navIconBoxes.length, 6, `all six premium navigation SVGs must exist at ${width}px`);
      for (const navIcon of report.navIconBoxes) {
        assert.ok(navIcon.svgCount === 1 && navIcon.pathCount >= 1,
          `navigation icon ${navIcon.name} must contain a vector glyph at ${width}px`);
        if (report.navContainerDisplay !== "none" && report.navContainerBox?.width > 0 &&
            navIcon.itemDisplay !== "none") {
          assert.ok(navIcon.box && navIcon.box.width >= 36 && navIcon.box.height >= 36,
            `visible navigation tile ${navIcon.name} must remain touch-sized at ${width}px: ${JSON.stringify(navIcon)}`);
        }
      }
      if (mode === "chats") {
        assert.notEqual(report.listAvatarDisplay, "none",
          `chat list avatar is hidden at ${width}px`);
        assert.ok(report.listAvatarWidth >= 40,
          `chat list avatar is too small at ${width}px: ${report.listAvatarWidth}`);
        assert.equal(report.listCopyDisplay, "flex",
          `chat list identity row must use a horizontal flex layout at ${width}px`);
        assert.ok(Number.parseFloat(report.listNameFontSize) >= 16,
          `chat list display name must be enlarged at ${width}px: ${report.listNameFontSize}`);
        assert.equal(report.listMetaAlign, "right",
          `chat list SKY ID must be aligned right at ${width}px`);
        assert.ok(report.unreadBadgePlacement &&
          Math.abs(report.unreadBadgePlacement.right) <= 8 &&
          Math.abs(report.unreadBadgePlacement.bottom) <= 8,
          `unread badge must overlay the avatar at ${width}px: ${JSON.stringify(report.unreadBadgePlacement)}`);
        assert.ok(report.categoryTabsHeight > 0 && report.categoryTabsHeight <= 29,
          `category bar must be compact at ${width}px: ${report.categoryTabsHeight}`);
        assert.ok(Number.parseFloat(report.categoryButtonFontSize) >= 12,
          `category text must remain readable and keep its existing size at ${width}px: ${report.categoryButtonFontSize}`);
        assert.equal(report.searchDisplay, "none",
          `chat search field must stay visually collapsed until the magnifier is tapped at ${width}px`);
        assert.notEqual(report.searchToggleDisplay, "none",
          `chat search magnifier must stay visible beside the SKY logo at ${width}px`);
        const expandedSearch = await page.evaluate(() => {
          const topbar = document.querySelector(".messenger-topbar");
          topbar?.classList.add("search-open");
          const result = getComputedStyle(document.querySelector(".messenger-search")).display;
          topbar?.classList.remove("search-open");
          return result;
        });
        assert.equal(expandedSearch, "flex",
          `search field must appear after the magnifier is pressed at ${width}px`);
      }
      if (["contacts", "calls", "profile", "open-chat"].includes(mode)) {
        assert.equal(report.searchDisplay, "none",
          `global chat/contact search must be hidden in ${mode} at ${width}px`);
      }
      if (["contacts", "calls", "profile"].includes(mode)) {
        assert.equal(report.searchToggleDisplay, "none",
          `the chat-only magnifier must be hidden in ${mode} at ${width}px`);
      }
      if (mode === "open-chat") {
        assert.equal(report.topbarDisplay, "none",
          `the entire topbar, including the magnifier, must be hidden while a conversation is open at ${width}px`);
      }
      if (mode === "open-chat") {
        assert.ok(report.overlay && report.overlay.left >= -1 && Math.abs(report.overlay.width - width) <= 1,
          `opened conversation is not full-width at ${width}px: ${JSON.stringify(report)}`);
        assert.equal(report.composerResize, "none",
          `message composer still exposes a resize handle at ${width}px: ${report.composerResize}`);
        assert.notEqual(report.headerAvatarDisplay, "none",
          `conversation header avatar is hidden at ${width}px`);
        assert.equal(report.headerSubtitleAlign, "left",
          `personal-chat SKY ID should stay under the name on the left at ${width}px`);
        assert.ok(report.headerTitleWidth >= report.headerCopyWidth - 1,
          `contact name should span the heading width at ${width}px: ${JSON.stringify(report)}`);
      }
      assert.equal(report.offenders.length, 0,
        `content escapes the phone viewport in ${mode} at ${width}px: ${JSON.stringify(report.offenders)}`);
      for (const theme of ["light", "dark", "graphite"]) {
        const themeReport = await page.evaluate((selectedTheme) => {
          document.documentElement.dataset.theme = selectedTheme;
          const history = document.querySelector("#message-history");
          const send = document.querySelector("#mls-message-send");
          const botSend = document.querySelector("#bot-message-send");
          const background = (selector) => getComputedStyle(document.querySelector(selector)).backgroundColor;
          const color = (selector) => getComputedStyle(document.querySelector(selector)).color;
          return {
            background: getComputedStyle(history).backgroundImage,
            sendBackground: getComputedStyle(send).backgroundImage,
            dove: send.querySelector("img")?.getAttribute("src"),
            sendSize: Math.round(send.getBoundingClientRect().width),
            botSendBackground: getComputedStyle(botSend).backgroundImage,
            botSendDove: botSend.querySelector("img")?.getAttribute("src"),
            botSendSize: Math.round(Number.parseFloat(getComputedStyle(botSend).width)),
            botMessageGap: getComputedStyle(document.querySelector(".bot-message-history")).rowGap,
            botIncomingAlign: getComputedStyle(document.querySelector(".bot-message-history .bot-message:not(.is-mine)")).alignSelf,
            botOutgoingAlign: getComputedStyle(document.querySelector(".bot-message-history .bot-message.is-mine")).alignSelf,
            plusControls: {
              addContactBackground: background(".add-contact-button"),
              addContactBorder: getComputedStyle(document.querySelector(".add-contact-button")).borderTopWidth,
              addContactShadow: getComputedStyle(document.querySelector(".add-contact-button")).boxShadow,
              groupCreateBackground: background(".group-create-toggle"),
              groupCreateBorder: getComputedStyle(document.querySelector(".group-create-toggle")).borderTopWidth,
              storyPlusBackground: background(".story-create-circle"),
              storyPlusBorder: getComputedStyle(document.querySelector(".story-create-circle")).borderTopWidth,
              storyRefreshBackground: background(".stories-refresh"),
              storyRefreshBorder: getComputedStyle(document.querySelector(".stories-refresh")).borderTopWidth,
              storyRefreshShadow: getComputedStyle(document.querySelector(".stories-refresh")).boxShadow,
              storyRefreshAnimation: (() => {
                const button = document.querySelector(".stories-refresh");
                button.classList.add("is-refreshing");
                return getComputedStyle(button.querySelector(".stories-refresh-icon")).animationName;
              })(),
            },
            surfaces: {
              botConversation: background(".bot-conversation-preview"),
              chatEmptyPanel: background(".chat-empty-panel"),
              chatEmptyIcon: background(".chat-empty-icon"),
              botPrivacy: background(".bot-trust-note"),
              botTabs: background(".bot-platform-tabs"),
              botActiveTab: background(".bot-platform-tab.is-active"),
              botMessage: background(".bot-message"),
              botOwnMessage: background(".bot-message.is-mine"),
              botComposer: background(".bot-message-form"),
              conversationHeader: background(".conversation-header"),
              groupMembers: background(".group-members-panel"),
              groupMember: background(".group-member-item"),
              calls: background(".calls-history-panel"),
              callItem: background(".call-history-item"),
              userReport: background(".user-report-panel"),
              profileDialog: background(".profile-dialog-card"),
              profileMenu: background(".profile-actions-menu"),
            },
            text: {
              botPrivacy: color(".bot-trust-note"),
              chatEmptyTitle: color(".chat-empty-content h3"),
              chatEmptyDescription: color(".chat-empty-content p"),
              groupTitle: color(".group-members-heading h4"),
              reportTitle: color(".user-report-panel h3"),
              botTab: color(".bot-platform-tab.is-active"),
            },
          };
        }, theme);
        if (theme === "light") {
          assert.ok(themeReport.background.includes("chat-bg-light.svg"),
            `light chat wallpaper is not applied at ${width}px: ${JSON.stringify(themeReport)}`);
        } else {
          assert.equal(themeReport.background, "none",
            `${theme} chat history must use the solid selected palette instead of an unrelated wallpaper at ${width}px`);
          for (const [surface, color] of Object.entries(themeReport.surfaces)) {
            assert.notEqual(color, "rgb(255, 255, 255)",
              `${theme} ${surface} surface is still white at ${width}px: ${JSON.stringify(themeReport)}`);
          }
          for (const [element, color] of Object.entries(themeReport.text)) {
            assert.notEqual(color, "rgb(0, 0, 0)",
              `${theme} ${element} text lost its theme contrast at ${width}px: ${JSON.stringify(themeReport)}`);
          }
        }
        for (const control of ["addContact", "groupCreate", "storyPlus", "storyRefresh"]) {
          assert.equal(themeReport.plusControls[control + "Background"], "rgba(0, 0, 0, 0)",
            `${theme} ${control} must have a transparent background at ${width}px`);
          assert.equal(themeReport.plusControls[control + "Border"], "0px",
            `${theme} ${control} must not have a border at ${width}px`);
        }
        assert.equal(themeReport.plusControls.addContactShadow, "none",
          "the add-contact plus must not have a shadow");
        assert.equal(themeReport.plusControls.storyRefreshShadow, "none",
          "the Stories refresh control must not have a shadow");
        assert.equal(themeReport.plusControls.storyRefreshAnimation, "stories-refresh-spin",
          "Stories refresh must animate while refreshing");
        assert.ok(themeReport.sendBackground.includes("gradient"),
          `${theme} official send button has no themed surface at ${width}px`);
        assert.equal(themeReport.dove, "/sky-send-dove-v17.svg", "send button must retain the official dove");
        assert.ok(themeReport.botSendBackground.includes("gradient"),
          `${theme} BotFather send button must retain the shared blue treatment at ${width}px`);
        assert.equal(themeReport.botSendBackground, themeReport.sendBackground,
          `${theme} BotFather and ordinary chat send buttons must have identical surfaces at ${width}px`);
        assert.equal(themeReport.botSendDove, themeReport.dove,
          "BotFather must use the same official dove icon as ordinary chats");
        assert.equal(themeReport.botSendSize, themeReport.sendSize || 44,
          "BotFather send button must use the same 44px dimensions");
        assert.equal(themeReport.botMessageGap, "8px",
          "incoming and outgoing BotFather messages must have the same 8px vertical gap");
        assert.equal(themeReport.botIncomingAlign, "flow-start",
          "BotFather replies must align consistently to the left in the layout flow");
        assert.equal(themeReport.botOutgoingAlign, "flow-end",
          "user messages must align consistently to the right in the layout flow");
        if (mode === "open-chat") {
          assert.ok(themeReport.sendSize >= 44,
            `send button must remain touch-sized at ${width}px: ${JSON.stringify(themeReport)}`);
        }
      }
      console.log(`PASS mobile ${mode} layout and both themes at ${width}px`);
    }
    await context.close();
  }
} finally {
  await browser.close();
}
