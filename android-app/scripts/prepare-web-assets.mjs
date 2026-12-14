import {
  access,
  cp,
  mkdir,
  readFile,
  readdir,
  writeFile,
} from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const androidAppDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(androidAppDir, "..");
const distDir = resolve(repoRoot, "dist");
const publicDir = resolve(androidAppDir, "app/src/main/assets/public");
const configPath = resolve(androidAppDir, "app/src/main/assets/capacitor.config.json");
const nativeUiCssPath = resolve(androidAppDir, "native-ui.css");

async function requirePath(path, label) {
  try {
    await access(path);
  } catch {
    throw new Error("Missing " + label + ": " + path);
  }
}

await requirePath(resolve(distDir, "index.html"), "Vite production build");
await requirePath(configPath, "Capacitor app configuration");
await requirePath(nativeUiCssPath, "Android-only premium UI stylesheet");

const config = JSON.parse(await readFile(configPath, "utf8"));
if (
  config.appId !== "com.sky.messenger.app" ||
  config.server?.hostname !== "msg.cobaltinc.ru" ||
  config.server?.androidScheme !== "https" ||
  config.server?.html5mode !== false ||
  Object.hasOwn(config.server ?? {}, "url")
) {
  throw new Error(
    "Android must serve bundled UI assets on the HTTPS SKY origin and must not use a remote server.url."
  );
}

await mkdir(publicDir, { recursive: true });
await cp(distDir, publicDir, { recursive: true });

const indexPath = resolve(publicDir, "index.html");
let html = await readFile(indexPath, "utf8");
if (!html.includes('type="module"')) {
  throw new Error("The bundled SKY frontend module is missing from dist/index.html.");
}
if (/<(?:script|link)[^>]+(?:src|href)=["']https?:\/\//iu.test(html)) {
  throw new Error("The APK must not load JavaScript or stylesheet assets from a remote host.");
}

if (!html.includes("</head>")) {
  throw new Error("The bundled SKY HTML document has no closing head tag.");
}
if (html.includes("/android-native.css")) {
  throw new Error("The Android-only stylesheet must not be duplicated in the APK HTML.");
}
const nativeUiCss = await readFile(nativeUiCssPath, "utf8");
if (nativeUiCss.trim().length === 0) {
  throw new Error("The Android-only premium UI stylesheet is empty.");
}
await writeFile(resolve(publicDir, "android-native.css"), nativeUiCss, "utf8");
html = html.replace(
  "</head>",
  '  <link rel="stylesheet" href="/android-native.css" data-sky-native-ui="true" />\\n</head>',
);
await writeFile(indexPath, html, "utf8");

const assetFiles = await readdir(resolve(publicDir, "assets"));
const jsFiles = assetFiles.filter((name) => name.endsWith(".js"));
if (jsFiles.length === 0) {
  throw new Error("The production JavaScript bundle was not copied into the Android APK.");
}
const javascript = await Promise.all(
  jsFiles.map((name) => readFile(resolve(publicDir, "assets", name), "utf8"))
);
const appBundle = javascript.join("\n");
const pinnedOpaqueServerKey = process.env.VITE_OPAQUE_SERVER_PUBLIC_KEY?.trim();
if (!pinnedOpaqueServerKey) {
  throw new Error("The Android build is missing the VDS OPAQUE server public-key pin.");
}
if (!appBundle.includes(pinnedOpaqueServerKey)) {
  throw new Error("The production client bundle does not contain the exact VDS OPAQUE server public-key pin.");
}
console.log("OPAQUE_SERVER_PUBLIC_KEY_PINNED=true");

for (const pluginName of ["SkyNativeMlsKey", "SkyAudioRoute"]) {
  if (!appBundle.includes(pluginName)) {
    throw new Error("The Android client bundle is missing the " + pluginName + " native bridge.");
  }
}

console.log("ANDROID_LOCAL_ASSETS_READY");
console.log("Bundled client files: " + assetFiles.length);
console.log("Android package identity: " + config.appId);
console.log("API and WebSocket origin: https://msg.cobaltinc.ru");
