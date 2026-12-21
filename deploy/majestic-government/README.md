# Majestic Government VDS deployment

This directory contains a standalone RP-only HTML page and an Nginx installer.

The deployment workflow is intentionally scoped to the exact HTTPS virtual host for
`avito.cobaltinc.ru` and the URL prefix `/Majestic/`. It writes the page to
`/var/www/majestic-government`, adds a dedicated Nginx snippet, tests the Nginx
configuration, and reloads Nginx. It does not rebuild or restart the application,
change its database, or alter the domain's root location.

The workflow uses a root SSH key from repository or organization Actions Secrets.
Recognized private-key secret names are listed in the workflow. For stronger SSH
host authentication, configure `VDS_SSH_KNOWN_HOSTS` (or `SSH_KNOWN_HOSTS`) with
the trusted known_hosts entry for `194.147.114.241`.

The installer stops without changing the existing route if it finds an existing
`/Majestic` location, cannot uniquely identify the HTTPS vhost, or detects an
unmanaged file at its target paths. It makes backups and restores the previous
page/configuration if the Nginx test or reload fails.
