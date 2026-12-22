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

- Up to four local files can be selected at once.
- Supported formats: PDF, JPG/JPEG, PNG, WEBP, BMP and TXT; each file is limited to 20 MB.
- Text-based PDFs use their embedded text. Image scans and pictures use Tesseract OCR
  (Russian and English); scanned PDF pages are rendered locally with PDF.js before OCR.
- The current implementation processes up to the first eight pages of each PDF.
- The browser extracts the case number, underlying case type, court, date, act code,
  and explicitly named participants. It creates a separate editable notice for each
  recipient and offers copy-one/copy-all actions.
- Uploaded documents stay in the browser and are not posted to this VDS. OCR libraries
  and language data are downloaded from public CDNs when the user starts recognition.
- Recognition is assistive, not a legal review: all extracted fields and recipients
  should be checked before using the RP notice.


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

Staff registration requires only an in-game name, in-game static ID, a separate login, password, and repeated password. There are no separate first-name/last-name fields and no email field. The login remains the credential used at sign-in. Passwords are stored as salted scrypt hashes.

New registrations are created with status `pending`; no session is issued until an administrator approves the request. A pending or rejected user cannot read the legal library or call the assistant. The separate administrator page at `/admin` lists pending registrations and lets the administrator approve or reject them. Static IDs and logins must be unique.

The first administrator is provisioned only on `/admin` through a one-time bootstrap form protected by a high-entropy code. The verifier is stored as a SHA-256 hash in the private API source; the plaintext code is never stored in the repository or deployment logs. Once the first approved administrator exists, the bootstrap endpoint permanently refuses further administrator creation. The owner receives the bootstrap code separately and must use it once to create the administrator's personal name, RP name, static ID, login and password.

The API migrates the existing SQLite user table in place. Accounts created by the earlier registration flow are not promoted to administrator; migrated accounts receive the pending status until reviewed. Existing hashes and account records are preserved.

The administrator workspace is a standalone page at `https://gov.cobaltinc.ru/admin`, separate from the staff homepage. It supports pending requests and user status review, lists only accounts with the `user` role, and excludes administrator accounts from staff totals. An administrator can create a staff account directly with RP name, static ID, login, and password; manually created staff accounts are immediately approved and can sign in. All admin endpoints check both an approved session and the `admin` role.

The staff workspace contains the existing document constructor plus four private reference sections: general laws, the USSS law, the Criminal Code, and the Administrative Code. The separate AI assistant accepts text and browser-supported Russian speech input. Every library endpoint and assistant request is checked server-side against an approved user session.

The standard-library Python API runs as the dedicated `majestic-government` system user on `127.0.0.1:8765`, supervised by `majestic-government.service`. Its SQLite database and legal corpus are outside the public web root:
- Database: `/var/lib/majestic-government/app.sqlite3`
- Legal corpus: `/var/lib/majestic-government/legal-corpus.json`
- Private service environment: `/etc/majestic-government/environment` (root-owned, mode 0600)

The legal corpus is deliberately empty until the owner supplies the exact in-game laws. Each entry uses the JSON structure documented above. Allowed categories are `laws`, `usss`, `criminal`, and `administrative`. The service loads the corpus into its private database at startup; the assistant does not infer a legal article when the supplied corpus does not support one.

The AI endpoint is OpenAI-compatible and remains disabled until `MAJESTIC_AI_API_KEY` and `MAJESTIC_AI_MODEL` are configured in the private environment file. API credentials must never be put in HTML, JavaScript, or repository files.

## VDS test deployment

The protected staff portal is being deployed from the dedicated `majestic-government-auth-ai` validation branch to `gov.cobaltinc.ru`. The feature remains separate from `main`; merging is not part of this test deployment. The existing Avito host continues to return HTTP 410 for the retired `/Majestic` path and is not modified by the site root.


Validation deployment trigger: this update publishes the current authenticated staff portal from this branch to the VDS.
