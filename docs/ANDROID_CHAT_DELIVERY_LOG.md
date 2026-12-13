# Android chat delivery repair log

Date: 2026-12-13

## User requirement
The installable Android APK must reliably send and receive both direct (one-to-one) and group messages. Do not treat a diagnostic APK or a successful package build as proof that messaging works. Do not change main/production or merge PRs without explicit approval.

## Checkpoint after three investigation checks
- Current Android diagnostic PR: #19, branch `fix/android-message-diagnostics-2026-12-13`, source HEAD `dc7080dc747cb0e02e2b2ad6f58562cf2e117cfb`.
- Existing APK workflow run #142 succeeded, but PR #19 describes the artifact as a diagnostic APK; group-message delivery was not declared fixed.
- The latest group/MLS validation run #641 failed at the three-user browser E2E stage. An earlier failing log showed that server-side group creation returned HTTP 200 and created a group with both initial members joined, while the test timed out waiting for the browser response. This is a test/harness failure symptom, not proof that Android group messaging works.
- A separate Android MLS background-queue branch contains a 29-line change in `src/client/main.ts` (commit `7ce94a058c02f2fecfa15a55946bc9f9b2bff0b4`) intended to prevent an invitation/background-sync deadlock. It is not yet incorporated into the Android APK branch.
- The Android APK's diagnostic logging records send stages and persists across WebView restarts. The next step is to integrate the queue fix into the Android work branch, then separately verify direct send, group send, and Welcome-driven queued-send recovery.

## Work rules
- Count checks explicitly; after every third check, write a real GitHub checkpoint commit on this repair branch and verify its resulting SHA.
- Keep Android APK packaging as a validation/distribution step only after both direct and group messaging pass.
- Do not merge to `main`, deploy production, or claim success without evidence.


## Checkpoint: Android background MLS queue fix ported
- Applied the existing, narrowly scoped MLS queue change from commit `7ce94a058c02f2fecfa15a55946bc9f9b2bff0b4` to this Android repair branch.
- New repair commit: `855929344beced02ba02005b67827ddafc42b1c0`.
- Exact changed file: `src/client/main.ts` (23 additions, 6 deletions).
- The change now resumes a pending background MLS sync after group/direct-device invitation tasks settle, and prevents a new background sync from racing those invitation tasks.
- Commit SHA was verified against the branch head.
- Not yet proven: end-to-end direct message send, group message send, and Android WebView delivery after Welcome. Continue with targeted tests; do not call this finished.


## Checkpoint: test coverage and delivery pipeline review
- The Android message sender already has separate paths for device-not-joined draft queuing, MLS encryption/outbox, and server delivery; draft auto-resume is intended to run after Welcome.
- Existing unit coverage includes native/browser MLS two-device bidirectional messaging, group-message crypto transport, encrypted local draft rules, and Android WebView send-handler wiring.
- The latest recorded VDS validation run (#641) still failed in the three-user browser E2E around the first group-create response; the preceding log showed a server-created group with both initial members joined but a Playwright response wait timed out. This is not a successful user-visible group message test.
- The isolated background-queue fix has now been ported into the Android repair branch. Existing tests do not yet explicitly assert that both group and direct invitation task finalizers replay a pending background sync; add a targeted regression assertion and rerun the exact relevant suites.
- Run #642 on the VDS Welcome PR was still in progress at the time of this checkpoint. It is not the Android repair branch and is not evidence that the Android APK works.


## Checkpoint: backend integration dependency identified
- The Android repair branch is based on the Android diagnostic work, but the latest VDS Welcome repair PR (#20) has diverged from that branch and adds 10 commits over `feature/vds-node-migration`.
- PR #20 changes the VDS MLS transport/handler behavior for device-targeted Welcome recovery and also changes client MLS locking/transport coordination. These changes are potentially required for reliable multi-device direct and group conversations; they must not be silently omitted from the Android release path.
- PR #20 CI run #642 was still running when checked. Earlier run #641 failed at a broken Playwright response matcher (`$ is not defined`), not at encryption or transport assertions.
- Next: wait for #642's concrete result; if its source changes are green, integrate the VDS Welcome/transport fix into this Android repair branch and rerun Android/client checks. Do not merge either PR to the shared base or deploy production as part of this step.


## Checkpoint: background queue regression test added
- Added `test/android-mls-background-queue.test.mjs`.
- It verifies that both group-invitation and direct-device-invitation task success/failure finalizers release their task marker and replay a pending background sync.
- It also verifies that background inbox sync defers while either invitation task owns that conversation.
- Test file commit: `9d4c98d90965874ba90ca6f22a4867c8ec1775f7` (branch head verified).
- PR #20 / VDS CI #642 was still in progress at the last status check. Do not copy its additional VDS transport changes until their current validation result is known.


## Checkpoint: Draft validation PR opened
- Opened Draft PR #21: https://github.com/cobaltdaniil-byte/sky-messenger/pull/21
- Target is `feature/vds-node-migration`; no merge, deployment, or APK distribution performed.
- Acceptance criteria explicitly cover direct send/receive, second-device Welcome + queued send, group send/receive, reconnect after app restart, and duplicate-safe delivery.
- PR #21's initial Actions query returned no runs yet; validation is not claimed. Check PR-specific workflow runs next.
- Current repair branch head before this log update: `626c8d44a0ad08d20c7d629b927190bb77e1af21`.


## Checkpoint: CI gating state
- Draft PR #21 is open against `feature/vds-node-migration`; it remains unmerged and un-deployed.
- At the latest check, PR #21 had zero check runs and no commit statuses. No validation result is claimed.
- The CI workflow listens for PR opened/reopened/ready/synchronize events on `main` and `feature/vds-node-migration`. Its verify job runs the test/check suite; other jobs can deploy an isolated Preview Worker, so do not trigger `workflow_dispatch` blindly because that path also enables Preview migration/deployment work.
- Next: inspect the completed PR #20 run #642 and run PR #21 CI using a safe PR event once the VDS dependency is understood.


## Checkpoint: latest three-user E2E failure isolated
- VDS validation run #642 is red at `first group create submission / simulated lost response`.
- The script deliberately fetches the group-creation request on the server and then fulfills the browser request with synthetic HTTP 503. It subsequently waits for a browser response event, which is exactly the event the scenario simulates losing; that wait times out.
- The server-side test snapshot shows the group was created with the first two members joined. The same run records a successful MLS group-invitation finalize (HTTP 201), application delivery posts (HTTP 201), and delivery acknowledgements (HTTP 200). The test aborts before third-member addition and full three-user group-send assertions.
- Therefore #642 does not establish a product failure at that step, but it also does not validate three-user group messaging. Fix the test to await completion of the route interception rather than the deliberately lost response, then rerun.


## Checkpoint: test harness divergence reviewed
- The Android repair branch still carries the earlier group-create test that waits for the UI's persisted retry status; PR #20 replaced it with a browser response wait and that newer matcher times out under the intentionally simulated response-loss path.
- The VDS Welcome PR's product changes are in a small set of client/transport files, including MLS group locking, device Welcome recovery, and `src/mls/transport.ts`. They are not yet integrated into this Android repair branch.
- Local network access from the build sandbox is unavailable, so integration and test execution are being done through the GitHub repository APIs and Actions rather than an external clone.


## Checkpoint: VDS Welcome/transport files already match Android repair base
- Compared exact Git blob/content for six core MLS files between `fix/android-chat-delivery-2026-12-13` and `fix/vds-mls-welcome-2026-12-13`.
- The files are identical in both branches:
  - `src/client/mls-group-lock.ts`
  - `src/client/mls-group-manager.ts`
  - `src/client/mls-transport-api.ts`
  - `src/client/coalesced-async-runner.ts`
  - `src/mls/transport.ts`
  - `src/client/mls-conversation-service.ts`
- The shared versions already contain the queued group lock, Welcome-only polling independent of ordinary delivery cursor, packet-type filtering, direct-device retarget/wakeup logic, KeyPackage join markers, and outbox retry gating.
- Therefore do not blindly cherry-pick or overwrite these files from PR #20; they are already byte-for-byte identical in the Android repair branch.
- Remaining focus is the Android app send/sync lifecycle and the E2E harness, not duplicating existing server protocol code.


## Checkpoint: Android send/resume path reviewed
- Confirmed `updateMlsComposerAvailability(joined)` updates the active-device MLS membership flag used by the sender.
- Direct chats can persist an encrypted local send intent while device membership is pending; groups permit the narrowly authorized draft cases. The sender does not create MLS ciphertext until the exact device is joined.
- On opening a conversation, the client restores its encrypted pending draft from the local MLS vault and reattaches the pending-send marker.
- After an active MLS sync completes, it releases the sync lock, retries the encrypted outbox, and schedules pending-draft auto-resume when the active conversation is joined. The send action also rechecks resume after its own in-flight lock clears.
- Existing test coverage asserts direct-device Welcome retries, draft restore/auto-resume conditions, per-conversation action locks, and protection against clearing a different conversation's composer.
- These source-level checks are not yet a real Android send/receive test. Need run full test/CI and then add an Android-WebView integration case that opens direct and group chats, joins/accepts Welcome, sends, reconnects, and verifies peer decryption without a manual retry.


## Checkpoint: Android repair PR scope corrected
- PR #21 was initially aimed at `feature/vds-node-migration`, but the Android base branch and VDS branch have diverged (220+ unique commits and 8 commits behind). That would have made the PR include unrelated work and conflicts.
- Retargeted PR #21 to its actual Android parent branch `fix/android-message-diagnostics-2026-12-13`.
- After retargeting, PR #21 is scoped to exactly 3 changed files: `docs/ANDROID_CHAT_DELIVERY_LOG.md`, `src/client/main.ts`, and `test/android-mls-background-queue.test.mjs`, with 13 commits ahead and no unrelated VDS changes.
- PR #21 remains Draft and unmerged. PR #19 remains separately Draft against VDS. No deployment or production operation was run.
- Next: trigger validation from the Android branch path without changing or merging the VDS/production branch; the APK workflow must be checked separately before any distribution build.


## Checkpoint: dedicated validation workflow started
- Added `.github/workflows/android-chat-delivery-validation.yml`, a branch-specific, no-deploy workflow that runs typecheck, unit tests, migration checks, Worker dry-run and local Chromium/Worker messaging E2E.
- First workflow attempt #643 (`49106384358`) stopped before install/tests because `actions/setup-node` npm caching expected a lockfile; this repository intentionally has no `package-lock.json`.
- Removed npm cache configuration in commit `f5c6c6b534a779c4101399a9899845fa4bd7d1e2` and verified branch head.
- Corrected workflow rerun `49106423720` started on the updated repair commit. Waiting for the actual test output; no product validation is claimed yet.
- This workflow does not use production secrets, does not deploy, and does not build/distribute an APK.


## Checkpoint: validation retry advanced past workflow setup
- Rerun #644 (`49106423720`) is using repaired workflow commit `f5c6c6b534a779c4101399a9899845fa4bd7d1e2`.
- Node 22 setup and dependency installation completed; Chromium installation was in progress at the last status check.
- The previous log-download request returned 404 because the job's live log artifact was not yet available; this is a tooling limitation, not a workflow/test result.
- Await the final run conclusion and inspect exact failing step/log before modifying product code.


## Checkpoint: full validation suite is running
- The repaired workflow rerun `49106423720` successfully completed Node setup, dependency installation, Chromium installation, and isolated local Worker/D1 preparation.
- The workflow is now executing `npm run check`: typecheck, unit tests, migration checks, Worker dry-run, local MLS E2E and local three-user PWA messaging E2E.
- No conclusion is available yet. Do not treat the currently running job as a pass; inspect its final step and log before any further product changes.


## Checkpoint: installable Android package identity verified
- Inspected `android-app/app/build.gradle.kts` on the repair branch.
- The application ID is the normal `com.sky.messenger.app`; version name is generated as `0.2.<build number>`. It is not the diagnostic POC package ID `com.sky.messenger.app.icetest5`.
- Once the complete messaging validation workflow passes, the Android APK workflow can be enabled for this repair branch and run as the final packaging step. Do not package before the messaging tests finish.


## Checkpoint: test job remains in progress
- Workflow rerun `49106423720` has completed setup, dependency install, Chromium install, and local Worker/D1 preparation.
- Its single `npm run check` step is still running. No failed step has been reported.
- GitHub Actions does not provide the live job log while this step is active (the log endpoint returns 404 until it is available); do not infer a failure from the missing live log.
- Avoid duplicate runs. Inspect this same run's final conclusion and log when it completes.


## Checkpoint: same full validation step still active
- Follow-up checks on run `49106423720` continue to show the same `npm run check` step in progress and no reported failed steps.
- The run's `updated_at` field has not advanced while the shell step runs; the job endpoint still reports it as active.
- Continue following this exact run. Do not start another run or alter the application while the browser E2E is in progress.


## Checkpoint: first full suite result and exact failure
- Validation run `49106423720` completed failure in `check:local-auth-e2e`, inside `runPwaBrowserE2E`, at `scripts/test-local-worker-auth-e2e.mjs:490`: assertion `A trusted browser reload must restore the same account`.
- All preceding checks in `npm run check` passed: TypeScript, unit suite (including the new queue regression tests and 2-device MLS interoperability), migration checks, Wrangler Worker dry-run and `check:local-e2e`.
- Local Worker + persistent D1 MLS E2E explicitly passed publish/claim, Commit/Welcome, two-way encrypted message exchange, history restore and post-restart send. Cross-device MLS revocation and fresh-device rejoin E2Es also passed.
- The auth E2E checks for `#account-copy` immediately after `#account-panel` becomes visible, before waiting for `#server-status` to confirm automatic session restoration. In `restoreRememberedSession`, account identity is set as part of successful restoration; adjust the test to wait for the identity/status condition rather than reading it immediately.
- The failing run stopped before the three-user group messaging scenario, so group browser send/receive remains unverified by this full suite. Do not mark the APK ready yet.


## Checkpoint: incorrect browser assertion corrected; full suite rerun
- Fixed `scripts/test-local-worker-auth-e2e.mjs`: after a trusted reload the test was incorrectly looking for the SKY ID in `#account-copy`, which is only descriptive copy. It now waits for `#settings-account-id` to equal the original account ID and for automatic session restoration to complete, then asserts the actual identity field.
- Code commit: `fd9ed3c5fcee705c52cafeae1c5e9fa061f92b0b`; branch SHA verified.
- New end-to-end validation run: `49106853856` on that commit. It has started and dependency installation is in progress.
- Previous run `49106423720` confirms all earlier tests passed through local MLS E2E; it stopped only on the wrong selector above. The three-user PWA group-send scenario has not yet been reached.


## Checkpoint: group acceptance scenario inspected
- The repaired three-user PWA scenario will:
  1. Create a real group through the authenticated UI.
  2. Simulate losing the successful first group-create response and require an idempotent retry with the same conversation ID.
  3. Deliver and accept the first invitee's device-targeted Welcome.
  4. Verify roster membership and send/receive a real MLS-encrypted group message between the two participants.
  5. Continue into the third-member flow and later group messaging assertions.
- This is the required browser-level group send/receive validation; it is not the final physical Android APK test.
- Current validation run `49106853856` is active. The first job checks (Node setup, dependency install) are proceeding; Chromium installation was active at the last status query.
- Account reload test fix is committed as `fd9ed3c5fcee705c52cafeae1c5e9fa061f92b0b`; this checkpoint is on top of it.


## Checkpoint: group bidirectional delivery and device isolation assertions reviewed
- The browser group scenario sends in both directions after targeted Welcome:
  - creator -> invitee: `PWA group message B to A after targeted Welcome`
  - invitee -> creator: `PWA group reply A to B after targeted Welcome`
- It verifies the authenticated MLS sender identity/name and group avatar in message history for both directions.
- It verifies a second creator-account device cannot read group deliveries before receiving its own Welcome and cannot inherit the original device's invite/rename authority.
- It continues through serialized third-member invitation handling; the invitee is intentionally taken offline to test pending-slot cancellation/retry behavior.
- Validation run `49106853856` remains the active full-suite run; no final result yet.


## Checkpoint: third participant Welcome/rejoin path inspected
- The third member is deliberately offline while the creator reserves the pending invite slot.
- The server must return HTTP 201 for the first invite, HTTP 200 + `duplicate: true` for the same pending target, and HTTP 409 for a concurrent second target.
- After the invitee reconnects, its own device must receive and accept its targeted Welcome; the test waits for roster `joined` and composer availability on creator + both invitees.
- All three clients then check the roster and creator/owner role invariants. Non-creator invitees cannot add/remove members or rename the group.
- The test also dispatches a foreground visibility reconciliation on the third client and waits for all three composers to become ready.
- Current run `49106853856` has passed setup, dependency install, Chromium install and local D1 preparation; its full `npm run check` step is active with no failed step reported yet.


## Checkpoint: three-party group and direct-chat isolation checks reviewed
- After the third member accepts its targeted Welcome, the E2E sends:
  - creator -> third member;
  - third member -> first invitee.
  Both peers must display the decrypted message.
- It then removes the third member through the creator device, verifies the removed account gets HTTP 404 for the group, and verifies a message from that removed account is rejected/not visible to the remaining members.
- The two remaining group members must still exchange new-epoch ciphertext after removal.
- A separate direct conversation between the removed user and the creator must still send and receive; group removal must not break that private chat.
- The same account is then re-invited to the same group; its old consumed KeyPackage is not reused, and a fresh device Welcome/rejoin is required.
- These assertions are now part of the one full local Chromium + Worker + D1 validation scenario.


## Checkpoint: final validation run still executing
- Run `49106853856` is still on the combined `npm run check` step; the job reports no failed steps so far.
- The GitHub Actions job-log endpoint still returns 404 while the step is running; logs will be inspected after completion.
- The run was started against code commit `fd9ed3c5fcee705c52cafeae1c5e9fa061f92b0b`; later documentation-only commits do not change the checked-out code for this run.
- Do not launch an overlapping run. Once it completes, inspect whether the three-user group send/receive, group removal/rejoin, and direct chat after group removal all passed.



## Checkpoint: group-create lost-response E2E now waits on the server interception

- Corrected the three-user browser test so it no longer depends on the browser receiving a response that the test intentionally simulates losing.
- The route handler now resolves an explicit promise only after the server has returned HTTP 201 and the browser-side response has been replaced with the synthetic HTTP 503. The test asserts that exactly one creation request occurred, then separately waits for the UI's retry state.
- Code commit: `97be020912a23f78fab5ee46dc7e4d97b67e0e28`; only `scripts/test-local-worker-auth-e2e.mjs` changed. The resulting blob SHA was re-read from GitHub.
- Dedicated no-deploy validation workflow run #4 (`49107129026`) checked out that exact commit. Node setup and dependency installation passed; Chromium installation was active at the latest status query. The full `npm run check` and three-user group messaging assertions have not yet produced a result.
- This is a test-harness correction, not proof of working group or Android delivery. PR #21 remains Draft and unmerged; no VDS/production deployment or APK distribution was performed.


## Checkpoint: lost-response group-create test hardened; replacement run active
- Commit `97be020912a23f78fab5ee46dc7e4d97b67e0e28` changes the group-create E2E to await a promise resolved by the Playwright route after it fulfills the deliberately lost response with synthetic HTTP 503.
- It explicitly verifies that the server-created group response was intercepted, that the first response was 503, and that exactly one create request occurred before the UI retry path.
- Previous run `49106853856` was cancelled when this newer code commit was pushed; it is not a product test failure.
- Replacement run `49107129026` is active on commit `97be020912a23f78fab5ee46dc7e4d97b67e0e28`.
- Replacement run has completed Node setup, dependency installation and Chromium installation; isolated local Worker/D1 preparation was active at the latest status check.
- No three-user send/receive result is available yet.


## Checkpoint: replacement validation active; PR remains isolated
- Current run `49107129026` remains in the combined `npm run check` step; no failed step has been reported at this status check.
- It runs on test-harness fix commit `97be020912a23f78fab5ee46dc7e4d97b67e0e28`.
- PR #21 is still open and Draft; its head matches repair branch head `6a5cc2233cfe1d97bfde54849c18ea639ad63027`; base is the Android diagnostic branch `fix/android-message-diagnostics-2026-12-13`.
- PR #21 is not merged. No main/VDS/production changes, deployment or APK build have been made.


## Checkpoint: replacement full check reached the E2E stage
- Replacement run `49107129026` successfully completed Node setup, dependency installation, Chromium installation and isolated local Worker/D1 preparation.
- Its main `npm run check` step is active. No test failure has been reported at the latest status query.
- Await its terminal result before changing application code or triggering APK packaging.



## Checkpoint: auth E2E now follows the implemented Settings navigation

- Validation run #4 (`49107129026`) completed after all 413/413 unit tests, migration checks, Wrangler Worker dry-run and local Worker + persistent D1 MLS E2E passed. The local MLS E2E confirmed Publish/Claim, Commit/Welcome, two-way ciphertext exchange, history restore and post-restart send.
- The browser auth E2E then failed only because it opened the Settings home and immediately waited for `#logout-button`. In the current UI that button is inside the Settings section header, which intentionally stays hidden on the home screen.
- Corrected only `scripts/test-local-worker-auth-e2e.mjs`: after opening Settings, the test now opens the Account tab before waiting for the header logout action. No application/UI source or settings behavior changed.
- Test correction commit: `5ff69690b4c1c5b39a6d0bfae811e47425dd2a90`; resulting file blob SHA `eac34ef2a8d4ff8bd3455b77a40bac1d4fa59fb8`, verified by fetching it again.
- Dedicated no-deploy workflow run #5 (`49107492470`) started for this exact commit. No result is claimed yet. The three-user browser group send/receive scenario remains unverified until the auth E2E advances to it.
- PR #21 remains Draft and unmerged. No VDS/production deployment, production database mutation, or APK packaging/distribution was performed.


## Checkpoint: auth reload assertion passed; logout test selector repaired
- Replacement run `49107129026` passed the 413 unit tests, migration checks, Worker dry-run and local Worker/D1 MLS E2E (including bidirectional two-device MLS messaging and post-restart delivery).
- It then stopped in the PWA auth test because `#logout-button` remained hidden in the Settings home view; the test attempted to wait for it without opening its Account section.
- Commit `5ff69690b4c1c5b39a6d0bfae811e47425dd2a90` fixes the test path by opening the Settings Account tab before waiting for the logout control. This is a test-selector correction, not an application UI change.
- Documentation checkpoint `8958d182450543e270101e224abb468d8fee3877` records that test fix.
- New validation run `49107492470` started on the corrected test commit `5ff69690b4c1c5b39a6d0bfae811e47425dd2a90`. It must reach and pass the three-user group E2E before APK packaging.


## Checkpoint: corrected logout selector included in current run
- Reviewed commit `5ff69690b4c1c5b39a6d0bfae811e47425dd2a90`: it adds a click on `#settings-tab-account` after opening Profile, before waiting for the logout control. Only the E2E test file changes; product source is untouched.
- Current run `49107492470` checks out that exact commit and is executing the full `npm run check` step.
- No failed steps have been reported so far. The group messaging phase remains pending until the PWA auth test completes.


## Checkpoint: latest full validation job still active
- Run `49107492470` has completed all setup steps: checkout, Node 22, dependency install, Chromium install and isolated local Worker/D1 preparation.
- Its single `npm run check` step is still active; no failed step has been reported at the latest status query.
- Do not infer success from the long-running step; inspect the terminal outcome and logs once available.


## Checkpoint: Settings logout selector fixed at the actual DOM location
- Validation run `49107492470` passed all 413 unit tests, migrations, Worker dry-run and local Worker/D1 MLS E2E, then stopped at the PWA logout test.
- The previous attempted fix clicked the Settings Account tab, but the logout button is not in that panel. It is in `.settings-more-menu` inside the Settings home hero, nested in a closed native `<details>`.
- Corrected the test: open Profile, wait for `.settings-more-menu > summary`, click it, assert the parent `HTMLDetailsElement.open === true`, then wait for `#logout-button`.
- Test-only commit: `3d991edee88c92e05a3514ced3db00ddc191fcae`; branch SHA verified.
- New full validation run `49107927791` started on that test fix commit. No product UI or messaging source changed in this commit.


## Checkpoint: full validation restarted after native details-menu test fix
- New validation run `49107927791` uses test fix commit `3d991edee88c92e05a3514ced3db00ddc191fcae`.
- Node 22, dependency installation, Chromium installation and isolated local Worker/D1 preparation completed successfully.
- The combined `npm run check` step is now active; no failed step has been reported at this checkpoint.
- Wait for terminal result. The test should now pass the Settings logout-menu interaction and proceed to the group/direct PWA messaging E2E.


## Checkpoint: latest E2E run active without a reported failure
- Run `49107927791` remains in its combined `npm run check` step.
- The GitHub Actions job currently reports no failed steps. Its live log endpoint still returns 404 while the step is running.
- No application code changes have been made during this run. Inspect the terminal log when it becomes available, especially whether the PWA logout test passed and the three-user group messaging scenario started.


## Checkpoint: logout flow passed; repeated password-login assertion failed
- Validation run `49107927791` passed all 413 unit tests, migration checks, Worker dry-run and local Worker/D1 MLS E2E (including bidirectional two-device encrypted messaging and post-restart delivery).
- The Settings logout menu interaction now passed; the PWA auth E2E progressed beyond the previous hidden-button timeout.
- The next assertion failed at `scripts/test-local-worker-auth-e2e.mjs:580`: `Password login must restore the same SKY account`.
- Group three-user E2E still did not run because `runPwaBrowserE2E` stopped at this account-ID assertion.
- Investigate the exact login response/selector used by this assertion before changing product auth code; this may still be a stale DOM assertion rather than a password authentication failure.


## Checkpoint: password-login profile identity mismatch requires diagnosis
- Latest run `49107927791` passed the 413 unit tests, migration checks, Worker dry-run and local Worker/D1 MLS E2E; it also passed the Settings three-dot logout menu interaction.
- It failed at `scripts/test-local-worker-auth-e2e.mjs:580`: after correct password login and confirmation of the original recovery phrase, the test expects `#settings-profile-id` to contain the same nine-digit ID originally read from `#settings-account-id`.
- `showAccount(name, id, ...)` sets `#settings-account-id` to `id` and `#settings-profile-id` to `SKY ID · ${id}` synchronously. The observed assertion may be premature if a different UI transition exposed `#account-panel` before the correct account was installed, or it may reveal a genuine wrong-account/profile restore bug.
- Do not weaken the assertion. Inspect the password-login + legacy recovery enrollment path and capture the actual displayed ID/status before deciding whether the product code or test wait is wrong.
- The run stopped before the three-user group messaging scenario; group PWA send/receive remains unverified by CI.

## Checkpoint: password-login account ID mismatch still unresolved
- Validation run 49107927791 passed all 413 unit tests, migration checks, Wrangler Worker dry-run and local Worker/D1 MLS E2E, including two-way encrypted message exchange and post-restart delivery.
- The Settings three-dot logout menu now opens correctly and the logout step passed.
- PWA auth E2E then failed at scripts/test-local-worker-auth-e2e.mjs line 580: after password login and confirmation of the original recovery phrase, the displayed settings profile ID did not match the originally registered account ID.
- Traced the client path: authFlow.login returns the account object from the OPAQUE login-finish response; the login handler passes its ID to showAccount; the legacy recovery phrase handler reuses that captured name/ID when returning to the account screen. Both should render the same nine-digit ID.
- Do not weaken the assertion or modify cryptographic authentication blindly. Next inspect auth-api account parsing and add diagnostics showing the actual server-returned ID, profile ID, account ID field and server status at the failing point.
- The PWA test stops before the three-user group messaging scenario, so group browser send/receive remains unverified. No APK has been packaged.

## Checkpoint: server login challenge identity mapping reviewed
- In src/auth/handlers.ts startLogin, the normalized login digest selects one account row and stores that row's account_uuid in login_challenges; OPAQUE userIdentifier is set to the same account UUID.
- finishLogin verifies the stored OPAQUE server state, creates the session for challenge.account_uuid, then selects the account row by that same UUID and returns publicAccount(account), where publicAccount maps id from accounts.public_id.
- No obvious account-UUID/public-ID mix-up is present in these SQL paths. The mismatch is not yet explained.
- Next inspect the PWA E2E's login variable and test sequencing for duplicate test accounts or a stale expected accountId; add safe diagnostic output for the actual login response account ID and rendered profile ID before any source changes.
