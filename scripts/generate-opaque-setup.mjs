import { randomBytes } from "node:crypto";
import * as opaque from "@serenity-kit/opaque";

await opaque.ready;

const serverSetup = opaque.server.createSetup();
const publicKey = opaque.server.getPublicKey(serverSetup);

// A random dummy OPAQUE registration record keeps the first login response
// structurally similar for unknown and known account identifiers.
const dummyPassword = randomBytes(32).toString("base64url");
const dummyUserIdentifier = "sky-opaque-dummy-login-v1";
const dummyRegistration = opaque.client.startRegistration({ password: dummyPassword });
const dummyRegistrationResponse = opaque.server.createRegistrationResponse({
  serverSetup,
  userIdentifier: dummyUserIdentifier,
  registrationRequest: dummyRegistration.registrationRequest,
});
const dummyRegistrationResult = opaque.client.finishRegistration({
  clientRegistrationState: dummyRegistration.clientRegistrationState,
  registrationResponse: dummyRegistrationResponse.registrationResponse,
  password: dummyPassword,
});
if (typeof dummyRegistrationResult.registrationRecord !== "string") {
  throw new TypeError("OPAQUE returned an unexpected registration-record format");
}
const dummyRecord = dummyRegistrationResult.registrationRecord;

process.stdout.write(
  [
    "Сгенерированы параметры OPAQUE для SKY.",
    "Выполни команды по отдельности в Cloudflare Worker Secrets.",
    "OPAQUE_SERVER_SETUP — долгосрочный секрет. Его потеря/замена лишит существующие аккаунты возможности входить.",
    "OPAQUE_DUMMY_REGISTRATION_RECORD — служебная фиктивная запись для защиты от перечисления логинов.",
    "AUTH_INDEX_SECRET — отдельный секрет для HMAC-индекса логинов и rate-limit; не используй OPAQUE_SERVER_SETUP повторно.",
    "",
    `OPAQUE_SERVER_SETUP=${serverSetup}`,
    `OPAQUE_DUMMY_REGISTRATION_RECORD=${dummyRecord}`,
    `AUTH_INDEX_SECRET=${randomBytes(32).toString("base64url")}`,
    "",
    "Публичный ключ не является секретом, но должен быть закреплён в клиентском приложении:",
    `OPAQUE_SERVER_PUBLIC_KEY=${publicKey}`,
    "",
  ].join("\n"),
);
