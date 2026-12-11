(function installSkyPocDiagnostics() {
  "use strict";

  var BUILD_ID = "SKY-ANDROID-POC-54";
  var state = {
    buildId: BUILD_ID,
    stage: "HTML bootstrap",
    events: [],
    lastFailure: null,
    nativeInfo: null,
    nativePlugin: null
  };

  function safeString(value) {
    try {
      if (typeof value === "string") return value;
      if (value === undefined) return "(undefined)";
      if (value === null) return "(null)";
      return String(value);
    } catch (_) {
      return "(unprintable value)";
    }
  }

  function safeRead(object, key) {
    try {
      return object == null ? undefined : object[key];
    } catch (error) {
      return "[read failed: " + safeString(error) + "]";
    }
  }

  function describeError(error, depth) {
    depth = depth || 0;
    if (depth > 3) return "Cause depth limit reached";
    if (error === null || error === undefined) return safeString(error);

    var lines = [];
    var name = safeRead(error, "name");
    var message = safeRead(error, "message");
    var stack = safeRead(error, "stack");
    var code = safeRead(error, "code");
    var plugin = safeRead(error, "plugin");
    var data = safeRead(error, "data");

    if (name !== undefined || message !== undefined) {
      lines.push("Type: " + safeString(name || "Error"));
      lines.push("Message: " + safeString(message));
    } else {
      lines.push("Thrown value type: " + typeof error);
      lines.push("Thrown value: " + safeString(error));
    }

    if (code !== undefined) lines.push("Code: " + safeString(code));
    if (plugin !== undefined) lines.push("Plugin: " + safeString(plugin));
    if (data !== undefined) {
      try {
        lines.push("Plugin data: " + JSON.stringify(data, null, 2));
      } catch (_) {
        lines.push("Plugin data: " + safeString(data));
      }
    }
    if (stack) lines.push("Full stack:\n" + safeString(stack));

    var keys = [];
    try {
      keys = Object.keys(error);
    } catch (_) {}
    if (keys.length) {
      lines.push("Enumerable error fields: " + keys.join(", "));
      for (var i = 0; i < keys.length; i += 1) {
        var key = keys[i];
        if (key === "stack" || key === "message" || key === "name" || key === "cause") continue;
        var field = safeRead(error, key);
        try {
          lines.push("  " + key + ": " + JSON.stringify(field));
        } catch (_) {
          lines.push("  " + key + ": " + safeString(field));
        }
      }
    }

    var cause = safeRead(error, "cause");
    if (cause !== undefined && cause !== null) {
      lines.push("Nested cause:\n" + describeError(cause, depth + 1));
    }
    var errors = safeRead(error, "errors");
    if (errors && typeof errors.length === "number") {
      lines.push("Aggregate errors:");
      for (var j = 0; j < Math.min(errors.length, 5); j += 1) {
        lines.push("  [" + j + "] " + describeError(errors[j], depth + 1));
      }
    }
    if (!stack && !keys.length && name === undefined && message === undefined) {
      try {
        lines.push("JSON value: " + JSON.stringify(error, null, 2));
      } catch (_) {}
    }
    return lines.join("\n");
  }

  function addEvent(label) {
    state.events.push({
      time: new Date().toISOString(),
      stage: state.stage,
      label: safeString(label)
    });
    if (state.events.length > 24) state.events.shift();
  }

  function setStatus(label, isError) {
    var status = document.getElementById("status");
    if (!status) return;
    status.textContent = isError ? "FAILED" : "DIAGNOSTIC";
    status.dataset.state = isError ? "error" : "busy";
  }

  function renderFailure(label, error, meta) {
    state.lastFailure = {
      label: safeString(label),
      details: describeError(error, 0),
      meta: meta || null,
      time: new Date().toISOString(),
      stage: state.stage
    };
    var output = document.getElementById("output");
    if (output) output.textContent = buildReport();
    setStatus("FAILED", true);
  }

  function probeRegExpFlags() {
    try {
      new RegExp("^[A-Za-z0-9_-]+$", "gu");
      return "supported";
    } catch (error) {
      return "FAILED: " + describeError(error, 0);
    }
  }

  function probeLocalStorage() {
    try {
      var key = "__sky_poc_54_probe__";
      window.localStorage.setItem(key, "1");
      window.localStorage.removeItem(key);
      return "available";
    } catch (error) {
      return "FAILED: " + describeError(error, 0);
    }
  }

  function getCapacitorInfo() {
    var capacitor = safeRead(window, "Capacitor");
    if (!capacitor) return { global: "not present on window" };
    var result = { global: "present" };
    try {
      result.platform = typeof capacitor.getPlatform === "function"
        ? capacitor.getPlatform()
        : "(getPlatform unavailable)";
    } catch (error) {
      result.platform = "FAILED: " + safeString(error);
    }
    try {
      result.isNativePlatform = typeof capacitor.isNativePlatform === "function"
        ? capacitor.isNativePlatform()
        : "(isNativePlatform unavailable)";
    } catch (error) {
      result.isNativePlatform = "FAILED: " + safeString(error);
    }
    try {
      result.skyNativeMlsKeyAvailable = typeof capacitor.isPluginAvailable === "function"
        ? capacitor.isPluginAvailable("SkyNativeMlsKey")
        : "(isPluginAvailable unavailable)";
    } catch (error) {
      result.skyNativeMlsKeyAvailable = "FAILED: " + safeString(error);
    }
    return result;
  }

  function getNativePluginInfo() {
    var plugin = state.nativePlugin;
    if (!plugin) return { registeredInModule: false };
    var names = ["getDiagnostics", "generateKeyPair", "sign", "inspect", "delete"];
    var methods = {};
    for (var i = 0; i < names.length; i += 1) {
      try {
        methods[names[i]] = typeof plugin[names[i]];
      } catch (error) {
        methods[names[i]] = "read failed: " + safeString(error);
      }
    }
    return { registeredInModule: true, methods: methods };
  }

  function getRuntimeInfo() {
    var nav = safeRead(window, "navigator") || {};
    var cryptoObject = safeRead(window, "crypto");
    var subtle = cryptoObject && safeRead(cryptoObject, "subtle");
    var features = {
      promise: typeof window.Promise,
      textEncoder: typeof window.TextEncoder,
      url: typeof window.URL,
      bigInt: typeof window.BigInt,
      btoa: typeof window.btoa,
      atob: typeof window.atob,
      crypto: typeof cryptoObject,
      cryptoGetRandomValues: !!(cryptoObject && typeof cryptoObject.getRandomValues === "function"),
      cryptoSubtle: !!(subtle && typeof subtle.importKey === "function" && typeof subtle.verify === "function"),
      localStorage: probeLocalStorage(),
      regexFlagsGU: probeRegExpFlags(),
      indexedDB: typeof window.indexedDB
    };
    return {
      userAgent: safeString(safeRead(nav, "userAgent")),
      platform: safeString(safeRead(nav, "platform")),
      vendor: safeString(safeRead(nav, "vendor")),
      language: safeString(safeRead(nav, "language")),
      online: safeString(safeRead(nav, "onLine")),
      isSecureContext: safeString(safeRead(window, "isSecureContext")),
      features: features
    };
  }

  function jsonBlock(value) {
    try {
      return JSON.stringify(value, null, 2);
    } catch (error) {
      return safeString(value) + " (JSON serialization failed: " + safeString(error) + ")";
    }
  }

  function buildReport() {
    var lines = [
      "SKY MESSENGER — ANDROID KEYSTORE POC",
      "Build ID: " + BUILD_ID,
      "Failure stage: " + state.stage,
      "Captured at: " + new Date().toISOString(),
      "",
      "WEBVIEW / JAVASCRIPT RUNTIME",
      jsonBlock(getRuntimeInfo()),
      "",
      "CAPACITOR RUNTIME",
      jsonBlock(getCapacitorInfo()),
      "",
      "REGISTERED NATIVE PLUGIN PROXY",
      jsonBlock(getNativePluginInfo()),
      "",
      "ANDROID NATIVE DIAGNOSTICS",
      state.nativeInfo ? jsonBlock(state.nativeInfo) : "(not received; see failure and event log)",
      "",
      "FAILURE DETAILS",
      state.lastFailure
        ? "Where: " + state.lastFailure.label + "\nAt stage: " + state.lastFailure.stage +
          "\nTime: " + state.lastFailure.time + "\n" + state.lastFailure.details +
          (state.lastFailure.meta ? "\nEvent metadata:\n" + jsonBlock(state.lastFailure.meta) : "")
        : "(no captured failure)",
      "",
      "RECENT EXECUTION TRACE"
    ];

    for (var i = 0; i < state.events.length; i += 1) {
      var event = state.events[i];
      lines.push(event.time + " | " + event.stage + " | " + event.label);
    }

    lines.push("");
    lines.push("Security: no software-key fallback is implemented or attempted.");
    lines.push("Private-key bytes, key aliases, signatures and account/device identifiers are not included in this report.");
    return lines.join("\n");
  }

  function setStage(stage) {
    state.stage = safeString(stage);
    addEvent("stage entered");
  }

  function record(label, value) {
    addEvent(label);
    if (value !== undefined) {
      state.events.push({
        time: new Date().toISOString(),
        stage: state.stage,
        label: safeString(value)
      });
    }
  }

  window.__skyPocDiagnostics = {
    buildId: BUILD_ID,
    setStage: setStage,
    record: record,
    attachNativePlugin: function (plugin) {
      state.nativePlugin = plugin;
      addEvent("native plugin proxy attached");
    },
    setNativeInfo: function (info) {
      state.nativeInfo = info;
      addEvent("native Android diagnostics received");
    },
    captureFailure: renderFailure,
    report: buildReport,
    getRuntimeInfo: getRuntimeInfo
  };

  window.addEventListener("error", function (event) {
    var error = event && event.error ? event.error : (event && event.message ? event.message : "Unknown window error");
    renderFailure("Uncaught JavaScript/window error", error, {
      filename: event && event.filename ? event.filename : "",
      line: event && event.lineno ? event.lineno : "",
      column: event && event.colno ? event.colno : "",
      message: event && event.message ? event.message : ""
    });
  }, true);

  window.addEventListener("unhandledrejection", function (event) {
    renderFailure("Unhandled Promise rejection", event ? event.reason : "No rejection reason supplied", {
      eventType: "unhandledrejection"
    });
  });

  addEvent("diagnostic bootstrap loaded");
})();