let csrfToken = "";
let toastTimer = null;

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => Array.from(document.querySelectorAll(selector));

function toast(message, error = false) {
  const box = $("#toast");
  box.textContent = message;
  box.className = "toast show" + (error ? " error" : "");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.className = "toast", 3600);
}

async function api(url, options = {}) {
  const headers = new Headers(options.headers || {});
  if (options.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  if (csrfToken && options.method && options.method !== "GET") headers.set("X-CSRF-Token", csrfToken);
  const response = await fetch(url, { ...options, headers, credentials: "same-origin" });
  let data = {};
  try { data = await response.json(); } catch (_) {}
  if (response.status === 401) {
    showAuth(false, "Сессия истекла. Войди снова.");
    throw new Error(data.detail || "Требуется вход");
  }
  if (!response.ok) throw new Error(data.detail || ("Ошибка " + response.status));
  return data;
}

function showAuth(setup, message = "") {
  $("#auth-screen").classList.remove("hidden");
  $("#app-shell").classList.add("hidden");
  $("#setup-form").classList.toggle("hidden", !setup);
  $("#login-form").classList.toggle("hidden", setup);
  $("#auth-title").textContent = setup ? "Первичная настройка" : "Вход в панель";
  $("#auth-description").textContent = setup
    ? "Создай свой логин и пароль администратора. Готовых паролей здесь нет."
    : "Введи учётные данные администратора для продолжения.";
  $("#auth-error").textContent = message;
  $("#auth-error").classList.toggle("hidden", !message);
}

async function boot() {
  try {
    const state = await api("/api/state");
    if (state.authenticated) {
      csrfToken = state.csrf || "";
      showApp(state.username);
    } else if (!state.admin_exists && state.setup_open) {
      showAuth(true);
    } else {
      showAuth(false, !state.admin_exists ? "Окно первичной настройки закрыто. Обратись к администратору сервера." : "");
    }
  } catch (error) {
    showAuth(false, error.message);
  }
}

async function submitSetup(event) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const payload = {
    username: form.get("username"),
    password: form.get("password"),
    confirm: form.get("confirm")
  };
  if (payload.password !== payload.confirm) {
    showAuth(true, "Пароли не совпадают.");
    return;
  }
  try {
    const result = await api("/api/setup", { method: "POST", body: JSON.stringify(payload) });
    csrfToken = result.csrf;
    showApp(result.username);
    toast("Учётная запись администратора создана.");
  } catch (error) {
    $("#auth-error").textContent = error.message;
    $("#auth-error").classList.remove("hidden");
  }
}

async function submitLogin(event) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  try {
    const result = await api("/api/login", {
      method: "POST",
      body: JSON.stringify({ username: form.get("username"), password: form.get("password") })
    });
    csrfToken = result.csrf;
    showApp(result.username);
    toast("Вход выполнен.");
  } catch (error) {
    $("#auth-error").textContent = error.message;
    $("#auth-error").classList.remove("hidden");
  }
}

function showApp(username) {
  $("#auth-screen").classList.add("hidden");
  $("#app-shell").classList.remove("hidden");
  $("#account-name").textContent = username;
  openSection("overview");
  refreshAll();
  clearInterval(window.avitoRefreshTimer);
  window.avitoRefreshTimer = setInterval(refreshStatus, 7000);
}

function openSection(name) {
  $$(".page-section").forEach(section => section.classList.add("hidden"));
  const target = $("#section-" + name);
  if (target) target.classList.remove("hidden");
  $$(".nav-link").forEach(link => link.classList.toggle("active", link.dataset.section === name));
  const titles = { overview: "Обзор", settings: "Поиски и фильтры", results: "Результаты", logs: "Журнал работы" };
  $("#page-title").textContent = titles[name] || "Обзор";
  if (name === "settings") loadConfig();
  if (name === "results") loadResults();
  if (name === "logs") loadLogs();
}

async function refreshStatus() {
  try {
    const data = await api("/api/status");
    const state = data.worker;
    const value = state === "active" ? "Работает" :
      state === "activating" ? "Запускается" :
      state === "failed" ? "Ошибка" : "Остановлен";
    $("#worker-state").textContent = value;
    $("#worker-caption").textContent = state === "active" ? "Фоновый сбор выполняется" :
      state === "failed" ? "Открой журнал для подробностей" : "Сбор не запущен";
    $("#worker-state").style.color = state === "active" ? "#15966c" : state === "failed" ? "#cf4752" : "#172033";
    $("#tracked-ads").textContent = Number(data.tracked_ads || 0).toLocaleString("ru-RU");
    $("#result-count").textContent = Number(data.result_count || 0).toLocaleString("ru-RU");
    $("#latest-result").textContent = data.latest_result ? data.latest_result.name : "Пока нет";
    $("#latest-result-time").textContent = data.latest_result
      ? new Date(data.latest_result.modified * 1000).toLocaleString("ru-RU")
      : "После первого сбора появится здесь";
    $("#start-btn").disabled = state === "active" || state === "activating";
    $("#stop-btn").disabled = state !== "active" && state !== "activating";
  } catch (_) {}
}

async function loadConfig() {
  try {
    const data = await api("/api/config");
    const form = $("#config-form");
    for (const [key, value] of Object.entries(data)) {
      const field = form.elements.namedItem(key);
      if (!field) continue;
      if (field.type === "checkbox") field.checked = Boolean(value);
      else if (key !== "telegram_configured") field.value = value ?? "";
    }
    $("#telegram-status").textContent = data.telegram_configured
      ? "Telegram подключён. Пустые поля сохраняют текущий токен."
      : "Telegram не настроен.";
  } catch (error) { toast(error.message, true); }
}

async function saveConfig(event) {
  event.preventDefault();
  const form = $("#config-form");
  const payload = {};
  for (const field of Array.from(form.elements)) {
    if (!field.name) continue;
    payload[field.name] = field.type === "checkbox" ? field.checked :
      field.type === "number" ? Number(field.value || 0) : field.value;
  }
  const saveButton = $("#save-config-btn");
  saveButton.disabled = true;
  try {
    const result = await api("/api/config", { method: "POST", body: JSON.stringify(payload) });
    toast(result.restarted ? "Настройки сохранены. Парсер перезапущен с новыми параметрами." : "Настройки сохранены.");
    await refreshAll();
    await loadConfig();
  } catch (error) {
    toast(error.message, true);
  } finally {
    saveButton.disabled = false;
  }
}

async function startWorker() {
  const button = $("#start-btn");
  button.disabled = true;
  try {
    await api("/api/worker/start", { method: "POST", body: "{}" });
    toast("Команда запуска отправлена.");
    await refreshStatus();
    await loadLogs();
  } catch (error) { toast(error.message, true); }
  finally { await refreshStatus(); }
}

async function stopWorker() {
  $("#stop-btn").disabled = true;
  try {
    await api("/api/worker/stop", { method: "POST", body: "{}" });
    toast("Парсер остановлен.");
  } catch (error) { toast(error.message, true); }
  finally { await refreshStatus(); }
}

function formatSize(bytes) {
  if (bytes < 1024) return bytes + " Б";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " КБ";
  return (bytes / 1024 / 1024).toFixed(1) + " МБ";
}

async function loadResults() {
  try {
    const data = await api("/api/results");
    const body = $("#results-body");
    if (!data.items.length) {
      body.innerHTML = '<tr><td colspan="4" class="empty-cell">Файлов пока нет. Запусти сбор объявлений.</td></tr>';
      return;
    }
    body.replaceChildren(...data.items.map(item => {
      const tr = document.createElement("tr");
      const name = document.createElement("td");
      name.textContent = item.name;
      const size = document.createElement("td");
      size.textContent = formatSize(item.size);
      const date = document.createElement("td");
      date.textContent = new Date(item.modified * 1000).toLocaleString("ru-RU");
      const action = document.createElement("td");
      const link = document.createElement("a");
      link.className = "download-link";
      link.href = "/api/results/" + encodeURIComponent(item.name);
      link.textContent = "Скачать Excel";
      action.append(link);
      tr.append(name, size, date, action);
      return tr;
    }));
  } catch (error) { toast(error.message, true); }
}

async function loadLogs() {
  try {
    const data = await api("/api/logs");
    $("#log-output").textContent = data.text || "Журнал пуст.";
    const output = $("#log-output");
    output.scrollTop = output.scrollHeight;
  } catch (error) { toast(error.message, true); }
}

async function refreshAll() {
  await refreshStatus();
  await loadResults();
}

async function logout() {
  try {
    await api("/api/logout", { method: "POST", body: "{}" });
  } catch (_) {}
  csrfToken = "";
  clearInterval(window.avitoRefreshTimer);
  showAuth(false);
}

function toggleCustomRealtyRegion() {
  const custom = $("#realty-region").value === "__custom__";
  $("#realty-custom-region-wrap").classList.toggle("hidden", !custom);
  if (custom) $("#realty-custom-region").focus();
}

function addRealtySearch() {
  const regionSelect = $("#realty-region");
  const region = regionSelect.value === "__custom__"
    ? $("#realty-custom-region").value.trim().toLowerCase()
    : regionSelect.value;
  const category = $("#realty-category").value;
  const deal = $("#realty-deal").value;

  if (!region || !/^[a-z0-9_-]{2,80}$/.test(region)) {
    toast("Укажи регион. Для другого региона введи его код из адреса Avito латиницей.", true);
    $("#realty-custom-region").focus();
    return;
  }

  const urlsField = $("#config-form").elements.namedItem("urls");
  const urls = urlsField.value.split(/\\r?\\n/).map(value => value.trim()).filter(Boolean);
  const searchUrl = "https://www.avito.ru/" + region + "/" + category + "/" + deal;

  if (urls.includes(searchUrl)) {
    toast("Такой поиск уже есть в списке.", true);
    return;
  }
  if (urls.length >= 100) {
    toast("Достигнут лимит: не более 100 поисковых ссылок.", true);
    return;
  }

  urls.push(searchUrl);
  urlsField.value = urls.join("\\n");
  urlsField.dispatchEvent(new Event("input", { bubbles: true }));
  urlsField.focus();
  toast("Поиск добавлен: " + searchUrl);
}

document.addEventListener("DOMContentLoaded", () => {
  $("#realty-region").addEventListener("change", toggleCustomRealtyRegion);
  $("#add-realty-search-btn").addEventListener("click", addRealtySearch);
  toggleCustomRealtyRegion();
  $("#setup-form").addEventListener("submit", submitSetup);
  $("#login-form").addEventListener("submit", submitLogin);
  $("#config-form").addEventListener("submit", saveConfig);
  $("#save-config-btn").addEventListener("click", event => {
    event.preventDefault();
    $("#config-form").requestSubmit();
  });
  $("#start-btn").addEventListener("click", startWorker);
  $("#stop-btn").addEventListener("click", stopWorker);
  $("#logout-btn").addEventListener("click", logout);
  $("#refresh-btn").addEventListener("click", refreshAll);
  $("#results-refresh-btn").addEventListener("click", loadResults);
  $("#logs-refresh-btn").addEventListener("click", loadLogs);
  $$(".nav-link").forEach(link => link.addEventListener("click", () => openSection(link.dataset.section)));
  $$("[data-go]").forEach(link => link.addEventListener("click", () => openSection(link.dataset.go)));
  boot();
});
