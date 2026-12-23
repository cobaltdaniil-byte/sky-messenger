# Majestic Government VDS deployment

This directory contains a standalone RP-only HTML page and an Nginx installer.

The complete MAJESTIC GOVERNMENT site is served from
`https://gov.cobaltinc.ru/` using `/var/www/majestic-government`.

The former `https://avito.cobaltinc.ru/Majestic` URL is retired and returns
HTTP `410 Gone`. The deployment keeps the dedicated Nginx route disabled on
the Avito host and retains the shared page files because they are still used by
`gov.cobaltinc.ru`. Automated checks verify both the retired Avito URL and the
live gov page/parser. The change does not rebuild or restart the Avito parser,
change its database, or alter the Avito domain's root location.

The workflow reuses the already configured VDS Actions Secrets:
`VPS_ROOT_PASSWORD` and optional `VPS_SSH_PORT` (defaults to 22). It connects as
`root` to `194.147.114.241` and verifies the ED25519 host fingerprint against
the fingerprint used by the existing successful VDS deployment workflow.

The installer stops without changing an existing `/Majestic` route if it cannot
uniquely identify the HTTPS vhost or detects an unmanaged file at its target
paths. It makes backups and restores the previous page/configuration if the
Nginx test or reload fails.

The workflow stages the HTML at `/tmp/majestic-government-index.html` and the installer at `/tmp/install-nginx.sh`; these filenames are part of the installer contract.

## Document reader

- Up to ten files can be attached to a staff task.
- PNG, JPG/JPEG, WEBP, BMP and TIFF images are recognized in the browser with Tesseract.js 5.1.1 using Russian and English language data.
- PDFs are read through PDF.js: the embedded text layer is preferred, and scanned/image pages are rendered locally and passed to Tesseract.js.
- Tall, narrow image scans use the proven browser preparation path: proportional enlargement up to 3×, grayscale/contrast enhancement and up to six overlapping vertical OCR strips. The current reader does not force a 2000 px width or twelve fixed slices.
- TXT is read directly. DOC/DOCX, ODT and RTF use the private VDS document extractor as a compatibility fallback; no external OCR provider receives documents.
- Task attachments remain in the authenticated VDS file store. For image/PDF recognition the browser fetches the original attachment and performs OCR locally; the OCR script and language data are loaded from jsDelivr.
- Browser PDF processing reads up to the first eight pages. The VDS compatibility extractor supports the additional office formats and its own file/page limits.
- The browser extracts the case number, underlying case type, court, date, act code, and explicitly named participants. It creates a separate editable notice for each recipient and offers copy-one/copy-all actions.
- Named judges and judicial secretaries are also included when the operative order explicitly directs that they be notified, sent the act, or otherwise informed. A judge mentioned only in the document heading or signature is not added as a recipient. Institution assignments such as USSS remain visible in the shared instruction block rather than being fabricated as a personal recipient.
- Recognition is assistive, not a legal review: all extracted fields and recipients should be checked before using the RP notice.

Task-card analysis uses cache key `20261223-tesseract-browser-restore-v1`. Existing saved analyses with an older OCR version are rebuilt from the original attachments using the restored browser path; an incomplete retry does not overwrite the previous saved result.

The document reader separately detects the published document type from its heading
(for example, `ОПРЕДЕЛЕНИЕ` becomes `определение`) and places that exact type in the
notification instead of the generic word "акт". The underlying case type (for example,
`иск`) remains a separate field.


The operative section (`ОПРЕДЕЛИЛ`, `ПОСТАНОВИЛ`, or `РЕШИЛ`) is also parsed
into two editable notification additions: orders explicitly addressed to USSS and
separate procedural explanations addressed to participants. Unrelated deadlines and
orders without a USSS addressee are not inserted into the USSS task block.


OCR cleanup: the operative section is cut off at judge signature/seal markers, and
trailing low-quality OCR text from pale watermarks is removed when it has a strong
short-token/noise signature. The original source documents remain untouched.


Notification layout: every recipient gets only the original short notice text
(address, case, court, document/date/code, and USSS sender signature). Extracted
USSS instructions and participant explanations are displayed once in a separate
shared block below all notices, with one copy action. They are never repeated in
each recipient's individual message.




Case-number fallback: when a published document code is found as `DC-828-03`,
the notice uses `DC-828` as the case number while preserving `DC-828-03` as the
published document number. A stray OCR letter after the phrase "по делу" is not
accepted as an identifier.


Favicon: the page embeds a small SVG site icon directly in the HTML head. It matches
the pink-to-red rounded-square brand mark with a white capital M; no separate server
asset or additional Nginx route is required.

## Staff registration, approval and administrator workspace

Staff registration collects first name, last name, in-game name, in-game static ID, a separate login, password, and repeated password. No email is required. The login remains the credential used at sign-in. Passwords are stored as salted scrypt hashes. The notification builder loads the authenticated approved staff profile from `/api/auth/me` and fills the sender's in-game RP name (`rpName`) and that user's own static ID automatically. First/last name and display name are only fallbacks for older profiles without an RP name. Sender fields are locked when profile values are available. Recipient names remain separate from the sender profile, and duplicate recipient names are removed before individual notices are generated.

New registrations are created with status `pending`; no session is issued until an administrator approves the request. A pending or rejected user cannot read the legal library or call the assistant. The separate administrator page at `/admin` lists pending registrations and lets the administrator approve or reject them. Static IDs and logins must be unique.

The first administrator is provisioned only on `/admin` through a one-time bootstrap form protected by a high-entropy code. The verifier is stored as a SHA-256 hash in the private API source; the plaintext code is never stored in the repository or deployment logs. Once the first approved administrator exists, the bootstrap endpoint permanently refuses further administrator creation. The owner receives the bootstrap code separately and must use it once to create the administrator's personal name, RP name, static ID, login and password.

The API migrates the existing SQLite user table in place. Accounts created by the earlier registration flow are not promoted to administrator; migrated accounts receive the pending status until reviewed. Existing hashes and account records are preserved.

The administrator workspace is a standalone page at `https://gov.cobaltinc.ru/admin`, separate from the staff homepage. It supports pending requests and user status review, lists only accounts with the `user` role, and excludes administrator accounts from staff totals. An administrator can create a staff account directly with RP name, static ID, login, and password; manually created staff accounts are immediately approved and can sign in. All admin endpoints check both an approved session and the `admin` role.

The staff workspace contains the existing document constructor plus four private reference sections: general laws, the USSS law, the Criminal Code, and the Administrative Code. The separate AI assistant accepts text and browser-supported Russian speech input. Every library endpoint and assistant request is checked server-side against an approved user session.

The standard-library Python API runs as the dedicated `majestic-government` system user on `127.0.0.1:8765`, supervised by `majestic-government.service`. Its SQLite database and legal corpus are outside the public web root:
- Database: `/var/lib/majestic-government/app.sqlite3`
- Legal corpus: `/var/lib/majestic-government/legal-corpus.json`
- Private service environment: `/etc/majestic-government/environment` (root-owned, mode 0600)

The source corpus is stored in `docs/majestic-legal-corpus.json` and contains the exact documents supplied by the owner: **16 articles of the USSS Law** and **160 articles of the Criminal Code of San Andreas**. In the member portal, the USSS Law is shown under `Закон о USSS`, and the Criminal Code under `Уголовный кодекс`. Both categories are also available to the AI assistant as separate sources; article numbers, titles, and source text are preserved.

During deployment, the installer merges only those two named documents into `/var/lib/majestic-government/legal-corpus.json`. Previously stored laws with other categories or titles are preserved. The API imports the private corpus into SQLite on service startup and verifies the USSS and Criminal Code article counts before deployment can pass.

The assistant returns an officer-first response on the first description. The visible result starts with a ready-to-say Russian phrase, then a short action sequence, legal basis, and an important nuance. It separates the employee's mission from the incident: protective escort, court-order/warrant execution, field operations, investigative/operational work, and protective security can coexist with incidents such as detention, search, violence, obstruction, property damage, controlled substances, or vehicle events. It does not ask follow-up questions; missing facts are presented as an on-scene verification checklist. A described escort is treated as the assigned mission even outside USSS premises; Article 4(3)(e) governs the escort team's presence on territory where the protected person may lawfully be and has invited the team. Other protectees still require the protected status or order specified by Article 4(2). Presenting an ID confirms identity and status, never independent authority.

### Russian conversational language and roleplay terms

The local recognition lexicon contains **884 phrases across 26 concept groups**. It covers everyday Russian, slang, informal action descriptions, inflections, common speech-to-text variants, and Russian pronunciations of English abbreviations. Examples include "эл-эс-пи-ди" / LSPD, "пи-ди" / PD, "эф-ай-би" / FIB, and "эф-би-ай" / FBI, as well as "глава смены", "старший смены", and "начальник смены". PD is not silently treated as LSPD, and FIB is not confused with FBI. Role titles identify a position, not legal authority by themselves.

Incident wording includes phrases such as "вмазал", "махач", "повязали", "прошмонал", "достал ствол", "дебошит", "закладка", and "скрылся с места ДТП". These aliases help classify the topic and retrieve relevant article candidates; a phrase match does not prove an offence, guilt, or a right to use force. Negative wording and context must still be considered.

### Local generative language model

When VDS resources allow, the installer provisions a local llama.cpp runtime and a Russian-capable GGUF model. Inference runs on the VDS at loopback address 127.0.0.1:9931; case descriptions are not sent to an external AI API. The deployment selects a model tier using detected RAM and free disk: GigaChat 3.1 Lightning 10B/1.8B-active GGUF on the largest tier, Qwen3-4B on the middle tier, and Qwen3-1.7B on the smallest supported tier. If the runtime or model cannot be installed or loaded, the portal keeps working with the deterministic legal-rules fallback and shows which mode produced the answer.

The language model receives the original Russian situation, trusted local role/department recognition, and a compact set of relevant articles from the local legal corpus. Its article selections are accepted only when the exact category and article exist in that candidate set; displayed references and quoted statute text are rendered from the local corpus, not invented by the model. The model may explain and structure a response, but the supplied server laws remain the legal source of truth. The local model is not fine-tuned on staff cases, and the lexicon is expanded through reviewed phrase groups and regression tests rather than by treating every user sentence as a new rule.

The assistant is configured as an expert USSS roleplay staff adviser. Its first result window is «Конкретные действия»: a ready-to-say phrase, a numbered immediate action plan, per-step legal references and an on-scene checklist. The second window is «Разбор законодательства»: exact source citations and quoted text with plain-language explanation. It gives a preliminary qualification, checks USSS authority and jurisdiction, For detention-related requests it includes the legal basis, evidence threshold, permitted force boundaries, limitations/release checks, priority rules, and hand-off for regional matters, using only the supplied texts.

The local legal corpus now includes the supplied Processual Code (76 indexed article entries) and Ethics Code (34 indexed article entries), plus the full Constitution (130 numbered articles and six supplementary subarticles, 136 indexed entries) used for rights, limits of authority, inter-agency competence and legal hierarchy. The visible legal library uses dedicated Constitution, Processual Code, Ethics Code, USSS Law, Criminal Code and Administrative Code sections; the empty general «Законы» tab is not published. Article numbering gaps in the source documents are preserved; missing articles are not fabricated.

No external AI API key is required or supported for the staff assistant. The model endpoint is private and bound to loopback; model files and inference run on the VDS. If model capacity is unavailable, the deterministic local rules engine remains the fallback. No AI API credentials or staff case descriptions are sent to a third-party inference service.

## VDS test deployment

The protected staff portal is being deployed from the dedicated `majestic-government-auth-ai` validation branch to `gov.cobaltinc.ru`. The feature remains separate from `main`; merging is not part of this test deployment. The existing Avito host continues to return HTTP 410 for the retired `/Majestic` path and is not modified by the site root.


Validation deployment trigger: this update publishes the current authenticated staff portal from this branch to the VDS.


## MAJESTIC AI improvement plan

The legal assistant is being evolved in layers while retaining the existing local-only VDS deployment and approved-staff access gate:

1. Completed: deterministic scenario extraction suppresses explicitly denied events such as «не ударил», «задержание не проводили» and «обыск не выполняли», while preserving positive events and the separate mission/incident model.
2. Completed: local BM25-style semantic retrieval uses Russian word-family normalization, curated colloquial aliases, field weighting and inverse-document-frequency ranking over the supplied corpus. Exact article identifiers and source text remain attached to every result.
3. Preserved: the Russian-capable model remains VDS-local and bound to loopback. Its draft is subordinate to the legal corpus; citations are filtered through a separate local source-and-fact gate. No external AI API receives staff case descriptions.
4. Preserved: no follow-up questions are asked. Qualification-critical unknowns are presented as an on-scene checklist.
5. Completed: every proposed model citation is checked for an exact source row, non-empty article text, offence elements, mission context, explicit negation and relevance. Unsupported citations are removed, and the staff UI shows counts of checked, applicable and rejected candidates.

The existing browser-based court-document OCR and notification generator are preserved. Sender identity is taken from the authenticated user profile, not OCR text.

A complete one-token RP name remains eligible when it is attached to an explicit person role. This exception does not apply to incomplete one-word OCR rows in a participant list.

Cached task analyses are refreshed from archived OCR text when the recognition rules improve; stale auto-detected recipients are replaced, while instruction recipients and confirmed agency contacts are preserved.

The account page now imports the parser with cache version `20261223-format-v3`; deployment verification checks this exact version so staff browsers do not keep an older parser module.

The public deployment smoke test verifies the v3 queue declaration using literal-string matching.

Task module diagnostics additionally record the module startup stage and write captured runtime or import errors directly into pending task cards; the bootstrap watchdog reports a missing module registration after five seconds.

Staff task cards now include "Обновить распознавание": it bypasses cached analysis, downloads the original attachments with cache disabled, runs browser-local OCR again, and replaces the shared saved analysis only after every attachment is read successfully. A failed or partial retry leaves the previous saved result intact.

The staff-page parser import now runs through a staged dynamic import with an explicit versioned URL. Import and synchronous module initialization failures are reported directly into every task card, including cards created after the failure; this prevents tasks from remaining indefinitely at the module-connection placeholder.

Deployment note: the ES-module loader update is accompanied by a parser URL cache-bust to `20261223-ppocrv5-browser-v4`; the deployment smoke test checks that task-card import failures are surfaced rather than left at the loading placeholder.

The public HTTPS smoke test is pinned to the current v4 dynamic parser import and verifies that module import diagnostics are present on the deployed staff page.

Task recognition no longer requires ES-module execution. Deployment derives a classic `majestic-ai.browser.js` bundle from the same tested `majestic-ai.js` parser source, publishes it atomically with the page, and the staff analyzer runs as a regular script. The task list loader is single-flight so overlapping view/session initialization cannot replace task cards before startup diagnostics run.

The task-card initialization request is single-flight: entering the Tasks view and the authenticated-session bootstrap share one list load, so a second response cannot detach a card before the recognition runner starts.
