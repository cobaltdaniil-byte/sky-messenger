import test from "node:test";
import assert from "node:assert/strict";
import {
  generateRecoveryPhrase,
  validateRecoveryPhrase,
  verifyInitialRecoveryCheck,
} from "../.test-build/src/client/recovery.js";

const validPhrase = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

test("recovery phrase generator creates a valid 12-word BIP-39 phrase", () => {
  const phrase = generateRecoveryPhrase();
  assert.equal(phrase.split(" ").length, 12);
  assert.equal(validateRecoveryPhrase(phrase), true);
});

test("recovery validation checks the full phrase and checksum", () => {
  assert.equal(validateRecoveryPhrase(validPhrase), true);
  assert.equal(validateRecoveryPhrase("abandon abandon abandon"), false);
  assert.equal(
    validateRecoveryPhrase("abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon"),
    false,
  );
  assert.equal(validateRecoveryPhrase(""), false);
});

test("initial setup requires exactly words 3, 5 and 11", () => {
  assert.equal(
    verifyInitialRecoveryCheck(validPhrase, [
      { position: 3, word: "abandon" },
      { position: 5, word: "abandon" },
      { position: 11, word: "abandon" },
    ]),
    true,
  );

  assert.equal(
    verifyInitialRecoveryCheck(validPhrase, [
      { position: 3, word: "wrong" },
      { position: 5, word: "abandon" },
      { position: 11, word: "abandon" },
    ]),
    false,
  );

  assert.equal(
    verifyInitialRecoveryCheck(validPhrase, [
      { position: 3, word: "abandon" },
      { position: 5, word: "abandon" },
    ]),
    false,
  );

  assert.equal(
    verifyInitialRecoveryCheck(validPhrase, [
      { position: 3, word: "abandon" },
      { position: 3, word: "abandon" },
      { position: 11, word: "abandon" },
    ]),
    false,
  );
});

test("a valid 12-word phrase cannot bypass the full phrase check by answering only selected positions", () => {
  const altered = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon";
  assert.equal(
    verifyInitialRecoveryCheck(altered, [
      { position: 3, word: "abandon" },
      { position: 5, word: "abandon" },
      { position: 11, word: "abandon" },
    ]),
    false,
  );
});
