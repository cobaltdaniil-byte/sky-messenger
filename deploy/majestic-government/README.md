# Majestic Government VDS deployment

This directory contains a standalone RP-only HTML page and an Nginx installer.

The deployment workflow is scoped to the exact HTTPS virtual host for
`avito.cobaltinc.ru` and the URL prefix `/Majestic/`. It writes the page to
`/var/www/majestic-government`, adds a dedicated Nginx snippet, tests the Nginx
configuration, and reloads Nginx. It does not rebuild or restart the application,
change its database, or alter the domain's root location.

The workflow reuses the already configured VDS Actions Secrets:
`VPS_ROOT_PASSWORD` and optional `VPS_SSH_PORT` (defaults to 22). It connects as
`root` to `194.147.114.241` and verifies the ED25519 host fingerprint against
the fingerprint used by the existing successful VDS deployment workflow.

The installer stops without changing an existing `/Majestic` route if it cannot
uniquely identify the HTTPS vhost or detects an unmanaged file at its target
paths. It makes backups and restores the previous page/configuration if the
Nginx test or reload fails.

The workflow stages the HTML at `/tmp/majestic-government-index.html` and the installer at `/tmp/install-nginx.sh`; these filenames are part of the installer contract.
