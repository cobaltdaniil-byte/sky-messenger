import { generateRecoveryPhrase, verifyInitialRecoveryCheck } from "./recovery.js";
import {
  INITIAL_RECOVERY_CHECK_POSITIONS,
  type RecoveryCheckAnswer,
} from "./recovery.js";

export interface RecoverySetupSession {
  getWords(): string[];
  verify(answers: readonly RecoveryCheckAnswer[]): boolean;
  complete(callback: (phrase: string) => Promise<void>): Promise<void>;
  dispose(): void;
}

/**
 * Keeps a newly generated phrase in a short-lived closure.
 * The phrase is exposed only to the local UI and the completion callback.
 */
export function createRecoverySetupSession(
  initialPhrase = generateRecoveryPhrase(),
): RecoverySetupSession {
  const phraseWords = initialPhrase.normalize("NFKD").trim().split(/\s+/u);
  if (phraseWords.length !== 12) {
    throw new Error("Recovery setup requires a valid 12-word phrase");
  }

  let phrase: string | null = phraseWords.join(" ");

  function dispose(): void {
    phrase = null;
    phraseWords.fill("");
  }

  return {
    getWords(): string[] {
      return phrase ? [...phraseWords] : [];
    },

    verify(answers: readonly RecoveryCheckAnswer[]): boolean {
      return phrase !== null && verifyInitialRecoveryCheck(phrase, answers);
    },

    async complete(callback: (phrase: string) => Promise<void>): Promise<void> {
      if (!phrase) throw new Error("Recovery setup session is no longer active");
      await callback(phrase);
      dispose();
    },

    dispose,
  };
}

export interface RecoverySetupOptions {
  container: HTMLElement;
  onComplete: (phrase: string) => Promise<void>;
  onCancel?: () => void;
}

function createElement<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * Mounts the local recovery phrase onboarding:
 * 1. Display the twelve words.
 * 2. Hide them and ask for words 3, 5 and 11.
 * 3. Pass the phrase only to the local onComplete callback.
 *
 * The caller must not log, store, or send the callback argument.
 */
export function mountRecoverySetup(options: RecoverySetupOptions): () => void {
  const { container, onComplete, onCancel } = options;
  const session = createRecoverySetupSession();
  let active = true;
  let busy = false;

  container.setAttribute("aria-live", "polite");

  function dispose(): void {
    if (!active) return;
    active = false;
    session.dispose();
    container.replaceChildren();
  }

  function renderPhrase(): void {
    container.replaceChildren();
    const section = createElement("section", "recovery-setup");
    section.append(createElement("h2", undefined, "Сохрани код восстановления"));
    section.append(createElement(
      "p",
      "recovery-intro",
      "Это единственный показ всех 12 слов. Запиши их по порядку офлайн и храни отдельно от телефона.",
    ));

    const grid = createElement("div", "recovery-word-grid");
    const words = session.getWords();
    words.forEach((word, index) => {
      const item = createElement("div", "recovery-word");
      item.append(createElement("span", "recovery-word-index", String(index + 1).padStart(2, "0")));
      item.append(createElement("strong", undefined, word));
      grid.append(item);
    });
    words.fill("");
    section.append(grid);

    section.append(createElement(
      "p",
      "recovery-warning",
      "Никому не сообщай эту фразу. Не отправляй её в чат, не делай скриншот и не сохраняй в облачные заметки. SKY не отправляет эти слова на сервер.",
    ));

    const actions = createElement("div");
    const savedButton = createElement("button", "primary-button", "Я записал слова");
    savedButton.type = "button";
    savedButton.addEventListener("click", renderConfirmation);
    actions.append(savedButton);

    const cancelButton = createElement("button", "text-button", "Отмена");
    cancelButton.type = "button";
    cancelButton.addEventListener("click", () => {
      dispose();
      onCancel?.();
    });
    actions.append(cancelButton);
    section.append(actions);
    container.append(section);
  }

  function renderConfirmation(): void {
    if (!active) return;
    container.replaceChildren();
    const section = createElement("section", "recovery-setup");
    section.append(createElement("h2", undefined, "Проверь, что записал фразу"));
    section.append(createElement(
      "p",
      "recovery-intro",
      "Введи три слова с указанными номерами. Полная фраза нужна для восстановления аккаунта на новом устройстве.",
    ));

    const form = createElement("form", "recovery-check-form");
    form.noValidate = true;
    const inputs = new Map<number, HTMLInputElement>();

    for (const position of INITIAL_RECOVERY_CHECK_POSITIONS) {
      const field = createElement("div", "recovery-check-field");
      const label = createElement("label", undefined, `Слово №${position}`);
      const input = createElement("input");
      input.type = "text";
      input.name = `recovery-word-${position}`;
      input.autocomplete = "off";
      input.autocapitalize = "none";
      input.spellcheck = false;
      input.required = true;
      input.maxLength = 16;
      input.placeholder = "Введи слово";
      label.htmlFor = input.name;
      field.append(label, input);
      form.append(field);
      inputs.set(position, input);
    }

    const error = createElement("p", "recovery-error");
    error.setAttribute("role", "alert");
    error.setAttribute("aria-live", "assertive");
    form.append(error);

    const confirmButton = createElement("button", "primary-button", "Подтвердить");
    confirmButton.type = "submit";
    form.append(confirmButton);

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!active || busy) return;

      const answers: RecoveryCheckAnswer[] = INITIAL_RECOVERY_CHECK_POSITIONS.map((position) => ({
        position,
        word: inputs.get(position)?.value ?? "",
      }));

      if (!session.verify(answers)) {
        error.textContent = "Слова не совпали. Проверь номера и порядок записи.";
        return;
      }

      busy = true;
      confirmButton.disabled = true;
      error.textContent = "";

      try {
        await session.complete(onComplete);
        active = false;
        container.replaceChildren();
        const done = createElement("section", "recovery-setup");
        done.append(createElement("h2", undefined, "Код восстановления сохранён"));
        done.append(createElement(
          "p",
          "recovery-success",
          "Три контрольных слова проверены. Полная фраза останется только у тебя.",
        ));
        container.append(done);
      } catch {
        error.textContent = "Не удалось подготовить защищённые данные. Попробуй ещё раз.";
        confirmButton.disabled = false;
        busy = false;
      } finally {
        for (const input of inputs.values()) input.value = "";
      }
    });

    const cancelButton = createElement("button", "text-button", "Отмена");
    cancelButton.type = "button";
    cancelButton.addEventListener("click", () => {
      dispose();
      onCancel?.();
    });

    section.append(form, cancelButton);
    container.append(section);
    inputs.get(INITIAL_RECOVERY_CHECK_POSITIONS[0])?.focus();
  }

  renderPhrase();
  return dispose;
}

export interface RecoveryEnrollmentPromptOptions {
  container: HTMLElement;
  onComplete: (phrase: string) => Promise<void>;
  onCancel?: () => void;
}

/**
 * Asks a legacy account holder to enter the original phrase that opens the
 * already-stored recovery envelope. It never generates or displays a new phrase.
 */
export function mountRecoveryEnrollmentPrompt(
  options: RecoveryEnrollmentPromptOptions,
): () => void {
  const { container, onComplete, onCancel } = options;
  let active = true;
  let busy = false;
  let phraseInput: HTMLTextAreaElement | null = null;

  function dispose(): void {
    if (!active) return;
    active = false;
    if (phraseInput) phraseInput.value = "";
    phraseInput = null;
    container.replaceChildren();
  }

  container.setAttribute("aria-live", "polite");
  container.replaceChildren();

  const section = createElement("section", "recovery-setup");
  section.append(createElement("h2", undefined, "Подтверди прежний код восстановления"));
  section.append(createElement(
    "p",
    "recovery-intro",
    "Введи те же 12 слов, которые сохранил при создании аккаунта. Новую фразу создавать нельзя: существующий зашифрованный ключ уже связан с прежней. Слова проверяются только на этом устройстве.",
  ));
  const warning = createElement(
    "p",
    "recovery-warning",
    "Не отправляй эти слова никому и не вставляй их в чаты. SKY не передаёт фразу серверу.",
  );
  section.append(warning);

  const form = createElement("form", "recovery-check-form");
  form.noValidate = true;
  const label = createElement("label", undefined, "Прежняя recovery phrase — 12 слов по порядку");
  const input = createElement("textarea", "recovery-phrase-input");
  input.name = "existing-recovery-phrase";
  input.rows = 4;
  input.maxLength = 240;
  input.autocomplete = "off";
  input.autocapitalize = "none";
  input.spellcheck = false;
  input.required = true;
  input.placeholder = "Введи свои прежние 12 слов через пробел";
  label.htmlFor = input.name;
  phraseInput = input;
  form.append(label, input);

  const error = createElement("p", "recovery-error");
  error.setAttribute("role", "alert");
  error.setAttribute("aria-live", "assertive");
  form.append(error);

  const submit = createElement("button", "primary-button", "Подтвердить прежнюю фразу");
  submit.type = "submit";
  form.append(submit);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!active || busy) return;

    let phrase = input.value.normalize("NFKD").trim().split(/\s+/u).join(" ");
    if (phrase.split(" ").length !== 12) {
      error.textContent = "Нужно ввести все прежние 12 слов по порядку.";
      return;
    }

    busy = true;
    submit.disabled = true;
    error.textContent = "Проверяем существующий зашифрованный ключ…";
    try {
      await onComplete(phrase);
      input.value = "";
      active = false;
      phraseInput = null;
      container.replaceChildren();
    } catch (cause) {
      error.textContent = cause instanceof Error && cause.name === "AuthFlowError"
        ? cause.message
        : "Не удалось подключить восстановление. Проверь прежние слова и повтори попытку.";
      input.value = "";
      busy = false;
      submit.disabled = false;
    } finally {
      phrase = "";
    }
  });

  const cancel = createElement("button", "text-button", "Не сейчас");
  cancel.type = "button";
  cancel.addEventListener("click", () => {
    dispose();
    onCancel?.();
  });

  section.append(form, cancel);
  container.append(section);
  input.focus();

  return dispose;
}
