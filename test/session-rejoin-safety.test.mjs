import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const authPath = new URL("../src/auth/handlers.ts", import.meta.url);
const transportPath = new URL("../src/mls/transport.ts", import.meta.url);
const sessionsMigrationPath = new URL("../migrations/0012_device_bound_sessions.sql", import.meta.url);

async function sections() {
  const [auth, transport, sessionsMigration] = await Promise.all([
    readFile(authPath, "utf8"),
    readFile(transportPath, "utf8"),
    readFile(sessionsMigrationPath, "utf8"),
  ]);
  const extract = (source, start, end) => {
    const a = source.indexOf(start), b = source.indexOf(end, a + start.length);
    assert.ok(a >= 0 && b > a, "missing source section " + start);
    return source.slice(a, b);
  };
  return {
    login: extract(auth, "async function finishLogin", "async function getCurrentAccount"),
    recovery: extract(auth, "async function finishRecovery", "async function resolveRecentRecoveryEnrollmentSession"),
    deviceBinding: extract(auth, "export async function bindAuthenticatedSessionToDevice", "function sessionCookie"),
    sessionsMigration,
    groupCleanup: extract(transport, "async function clearSupersededGroupDeviceInvite", "async function clearSupersededDirectDeviceInvite"),
    directCleanup: extract(transport, "async function clearSupersededDirectDeviceInvite", "async function requestGroupDeviceJoin"),
    groupJoin: extract(transport, "async function requestGroupDeviceJoin", "async function requestDirectDeviceJoin"),
    directJoin: extract(transport, "async function requestDirectDeviceJoin", "async function listKeyPackages"),
  };
}

test("a new login creates its own session without signing out other installations", async () => {
  const { login } = await sections();
  assert.match(login, /UPDATE accounts\\s+SET account_uuid = account_uuid/u);
  assert.match(login, /UPDATE login_challenges[\\s\\S]*SET expires_at = 0/u);
  assert.match(login, /INSERT INTO sessions/u);
  assert.match(login, /WHERE login_id_hash = \\? AND expires_at = 0/u);
  assert.match(login, /if \\(results\\[2\\]\\?\\.meta\\.changes !== 1\\)/u);
  assert.doesNotMatch(login, /DELETE FROM sessions/u);
  assert.doesNotMatch(login, /UPDATE account_devices\\s+SET revoked_at/u);
  assert.doesNotMatch(login, /DELETE FROM account_devices/u);
});

test("recovery creates a fresh session and preserves other authorized installations", async () => {
  const { recovery } = await sections();
  assert.match(recovery, /UPDATE accounts\\s+SET account_uuid = account_uuid/u);
  assert.match(recovery, /consumed_at = \\?/u);
  assert.match(recovery, /INSERT INTO sessions/u);
  assert.doesNotMatch(recovery, /DELETE FROM sessions/u);
  assert.doesNotMatch(recovery, /UPDATE account_devices\\s+SET revoked_at/u);
});

test("each installation binds its own cookie session and revoking one device removes only its sessions", async () => {
  const { deviceBinding, sessionsMigration } = await sections();
  assert.match(deviceBinding, /UPDATE sessions\\s+SET device_uuid = \\?/u);
  assert.match(deviceBinding, /WHERE token_hash = \\?/u);
  assert.match(deviceBinding, /AND account_uuid = \\?/u);
  assert.match(sessionsMigration, /CREATE TRIGGER IF NOT EXISTS sessions_require_active_device_on_insert/u);
  assert.match(sessionsMigration, /CREATE TRIGGER IF NOT EXISTS account_devices_revoke_bound_sessions/u);
  assert.match(sessionsMigration, /DELETE FROM sessions WHERE device_uuid = NEW\\.device_uuid/u);
});

test("group stale-invite cleanup never clears an account-level KeyPackage wait or committed epoch", async () => {
  const { groupCleanup, groupJoin } = await sections();
  assert.match(groupCleanup, /device_uuid IS NOT NULL/u);
  assert.match(groupCleanup, /device_uuid <> \\?/u);
  assert.match(groupCleanup, /NOT EXISTS\\s*\\(\\s*SELECT 1 FROM sessions/u);
  assert.match(groupCleanup, /NOT EXISTS\\s*\\(\\s*SELECT 1 FROM conversation_group_devices joined/u);
  assert.match(groupCleanup, /DELETE FROM mls_device_delivery_receipts/u);
  assert.doesNotMatch(groupCleanup, /DELETE FROM mls_deliveries/u);
  assert.match(groupJoin, /clearSupersededGroupDeviceInvite\\(/u);
  assert.match(groupJoin, /active_session\\.device_uuid = joined\\.device_uuid/u);
});

test("direct stale-invite cleanup preserves admitted MLS devices and only removes abandoned Welcome", async () => {
  const { directCleanup, directJoin } = await sections();
  assert.match(directCleanup, /device_uuid <> \\?/u);
  assert.match(directCleanup, /NOT EXISTS\\s*\\(\\s*SELECT 1 FROM sessions/u);
  assert.match(directCleanup, /NOT EXISTS\\s*\\(\\s*SELECT 1 FROM mls_direct_device_memberships joined/u);
  assert.match(directJoin, /clearSupersededDirectDeviceInvite\\(/u);
  assert.match(directJoin, /active_session\\.device_uuid = membership\\.device_uuid/u);
});
