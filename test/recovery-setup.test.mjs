import test from "node:test";
import assert from "node:assert/strict";
import { createRecoverySetupSession } from "../.test-build/src/client/recovery-setup.js";

const validPhrase = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

const correctAnswers = [
  { position: 3, word: "abandon" },
  { position: 5, word: "abandon" },
  { position: 11, word: "abandon" },
];

test("recovery setup session provides exactly 12 words and verifies positions 3, 5 and 11", () => {
  const session = createRecoverySetupSession(validPhrase);
  assert.equal(session.getWords().length, 12);
  assert.equal(session.verify(correctAnswers), true);
  assert.equal(
    session.verify([
      { position: 3, word: "abandon" },
      { position: 5, word: "wrong" },
      { position: 11, word: "abandon" },
    ]),
    false,
  );
});

test("recovery setup session passes the phrase only to the local completion callback then clears it", async () => {
  const session = createRecoverySetupSession(validPhrase);
  let callbackValue = "";

  await session.complete(async (phrase) => {
    callbackValue = phrase;
  });

  assert.equal(callbackValue, validPhrase);
  assert.deepEqual(session.getWords(), []);
  assert.equal(session.verify(correctAnswers), false);
  await assert.rejects(() => session.complete(async () => {}), /no longer active/u);
});

test("recovery setup session remains available after local preparation fails so it can be retried", async () => {
  const session = createRecoverySetupSession(validPhrase);

  await assert.rejects(
    () => session.complete(async () => { throw new Error("local envelope preparation failed"); }),
    /local envelope preparation failed/u,
  );

  assert.equal(session.getWords().length, 12);
  assert.equal(session.verify(correctAnswers), true);
});

test("recovery setup session can be disposed before completion", async () => {
  const session = createRecoverySetupSession(validPhrase);
  session.dispose();
  assert.deepEqual(session.getWords(), []);
  assert.equal(session.verify(correctAnswers), false);
});
