import "./styles.css";

const app = document.querySelector<HTMLElement>("#app");

if (!app) {
  throw new Error("SKY application root is missing");
}

app.innerHTML = `
  <main class="page-shell">
    <section class="auth-card" aria-labelledby="brand-title">
      <header class="brand-header">
        <div class="brand-mark" aria-hidden="true">
          <svg viewBox="0 0 48 48" role="presentation">
            <path d="M12 31.5h23.2a7.3 7.3 0 0 0 .4-14.6 12 12 0 0 0-22.8 2.2A6.3 6.3 0 0 0 12 31.5Z" fill="currentColor"/>
            <path d="M17 25h14" stroke="white" stroke-width="2.4" stroke-linecap="round"/>
          </svg>
        </div>
        <p class="eyebrow">ЛИЧНОЕ ПРОСТРАНСТВО</p>
        <h1 id="brand-title">SKY</h1>
        <p class="brand-subtitle">Общение, которое принадлежит тебе.</p>
      </header>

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
          <button class="primary-button" type="submit" disabled>Вход временно отключён</button>
        </form>
        <button class="text-button" type="button" data-tab="recovery">Восстановить доступ</button>
      </section>

      <section id="panel-register" class="form-panel" role="tabpanel" aria-labelledby="tab-register" hidden>
        <h2>Создай свой SKY</h2>
        <p class="section-copy">Для начала подготовь логин и надёжный пароль.</p>
        <form id="register-form" autocomplete="on">
          <label for="register-name">Имя</label>
          <input id="register-name" name="name" type="text" autocomplete="name" maxlength="48" placeholder="Как тебя будут видеть" required />
          <label for="register-login">Логин</label>
          <input id="register-login" name="username" type="text" autocomplete="username" autocapitalize="none" spellcheck="false" minlength="3" maxlength="32" placeholder="От 3 до 32 символов" required />
          <label for="register-password">Пароль</label>
          <input id="register-password" name="new-password" type="password" autocomplete="new-password" placeholder="Придумай пароль" required />
          <button class="primary-button" type="submit" disabled>Регистрация временно отключена</button>
        </form>
        <p class="privacy-note">Пароль не должен передаваться серверу в открытом виде. Клиентская криптографическая проверка ещё не завершена.</p>
      </section>

      <section id="panel-recovery" class="form-panel" role="tabpanel" aria-labelledby="tab-login" hidden>
        <h2>Восстановление доступа</h2>
        <p class="section-copy">Восстановление будет работать локально на устройстве. Фраза из 12 слов не должна отправляться на сервер.</p>
        <p class="privacy-note">Экран восстановления появится после реализации и тестирования BIP-39 и шифрования резервной копии.</p>
        <button class="text-button" type="button" data-tab="login">Вернуться ко входу</button>
      </section>

      <div class="server-status" id="server-status" role="status" aria-live="polite">
        <span class="status-indicator" aria-hidden="true"></span>
        Проверяем доступность сервера…
      </div>
      <footer class="security-footer">
        <span>SKY · защищённое пространство</span>
        <span>Регистрация пока закрыта</span>
      </footer>
    </section>
  </main>
`;

const tabButtons = [...document.querySelectorAll<HTMLButtonElement>("[data-tab]")];
const panels = {
  login: document.querySelector<HTMLElement>("#panel-login"),
  register: document.querySelector<HTMLElement>("#panel-register"),
  recovery: document.querySelector<HTMLElement>("#panel-recovery"),
};

function showTab(name: string): void {
  for (const [panelName, panel] of Object.entries(panels)) {
    if (panel) panel.hidden = panelName !== name;
  }

  for (const button of tabButtons) {
    const active = button.dataset.tab === name;
    if (button.classList.contains("tab-button")) {
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-selected", String(active));
    }
  }
}

for (const button of tabButtons) {
  button.addEventListener("click", () => {
    const tab = button.dataset.tab;
    if (tab && tab in panels) showTab(tab);
  });
}

for (const form of document.querySelectorAll<HTMLFormElement>("form")) {
  form.addEventListener("submit", (event) => event.preventDefault());
}

async function checkServer(): Promise<void> {
  const status = document.querySelector<HTMLElement>("#server-status");
  if (!status) return;

  try {
    const response = await fetch("/api/v1/status", {
      method: "GET",
      cache: "no-store",
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    });

    if (!response.ok) throw new Error("Server status unavailable");

    const body: unknown = await response.json();
    if (!body || typeof body !== "object") throw new Error("Invalid status response");

    status.dataset.state = "online";
    status.textContent = "Сервер SKY отвечает. Авторизация пока закрыта до завершения настройки.";
  } catch {
    status.dataset.state = "offline";
    status.textContent = "Сервер пока недоступен. Интерфейс работает в режиме предварительного просмотра.";
  }
}

void checkServer();

if ("serviceWorker" in navigator && window.isSecureContext) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js").catch(() => {
      // Installation is optional; the application remains usable without offline caching.
    });
  });
}
