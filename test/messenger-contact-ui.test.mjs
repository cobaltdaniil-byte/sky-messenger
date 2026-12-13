import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const main = readFileSync(new URL("../src/client/main.ts", import.meta.url), "utf8");
const styles = readFileSync(new URL("../src/client/styles.css", import.meta.url), "utf8");

test("profile photo preview opens the existing avatar picker by pointer and keyboard", () => {
  assert.match(main, /id="profile-avatar-preview"[\s\S]{0,180}role="button" tabindex="0"/);
  assert.match(main, /profileAvatarPreview\?\.addEventListener\("click", \(\) => profileAvatarFile\?\.click\(\)\)/);
  assert.match(main, /profileAvatarPreview\?\.addEventListener\("keydown"/);
  assert.match(styles, /\.settings-profile-avatar\s*\{[^}]*cursor:\s*pointer/s);
});

test("contact row opens its profile without a separate open-profile action", () => {
  const start = main.indexOf("function renderContacts(contacts: ContactEntry[]): void {");
  const end = main.indexOf("\nfunction setActiveChatCategory", start);
  assert.ok(start >= 0 && end > start);
  const render = main.slice(start, end);
  assert.match(render, /className = "contact-profile-open"/);
  assert.match(render, /showContactProfile\(contact\.other_public_id\)/);
  assert.doesNotMatch(render, /appendText\(item,\s*"button",\s*"Открыть профиль"/);
  assert.match(render, /aria-label"[\s\S]{0,80}"Открыть профиль "/);
  assert.match(render, /"Контакт"/);
});

test("settings open as a profile home with separate Telegram-style section buttons", () => {
  assert.match(main, /class="settings-home" id="settings-home"/);
  assert.match(main, /id="settings-section-header" hidden/);
  assert.match(main, /id="settings-back-button"/);
  assert.match(main, /settingsBackButton\?\.addEventListener\("click", \(\) => showSettingsTab\("home"\)\)/);
  assert.match(main, /showSettingsTab\("home"\)/);
  for (const section of ["account", "chats", "privacy", "notifications", "device", "language"]) {
    assert.match(main, new RegExp('data-settings-tab="' + section + '"'));
    assert.match(main, new RegExp('data-settings-panel="' + section + '"'));
  }
  assert.match(styles, /\.settings-tabs\s*\{[^}]*flex-direction:\s*column;/s);
  assert.match(styles, /\.settings-tabs \[role="tab"\]\s*\{[^}]*grid-template-columns:/s);
});

test("new chat plus has no button frame or fill", () => {
  const start = styles.indexOf(".add-contact-button {");
  const end = styles.indexOf("\n}", start);
  assert.ok(start >= 0 && end > start);
  const rule = styles.slice(start, end);
  assert.match(rule, /border:\s*0;/);
  assert.match(rule, /background:\s*transparent;/);
  assert.match(rule, /box-shadow:\s*none;/);
  assert.doesNotMatch(rule, /border:\s*1px|background:\s*#[0-9a-f]{3,8}/i);
});
