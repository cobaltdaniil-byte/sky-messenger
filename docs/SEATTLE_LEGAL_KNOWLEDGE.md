# Seattle game-law knowledge archive

The source collection is the 35-document legal index at https://docossum.com/legal/seattle.

The deployment workflow downloads the linked documents at deploy time and sends the archive directly to the VDS. The full document bodies are not committed to this public repository.

Private VDS destination:

- /opt/majestic-government/knowledge/seattle/manifest.json — inventory, source URL, fetch time and SHA-256 values.
- /opt/majestic-government/knowledge/seattle/raw/ — original HTML responses, preserved byte-for-byte.
- /opt/majestic-government/knowledge/seattle/text/ — one readable text file per source document.
- /opt/majestic-government/knowledge/seattle/corpus.json — all 35 extracted documents as JSON for future AI indexing.

The text view normalizes whitespace only. The raw HTML is the preserved source if any formatting or extraction detail needs checking.

This collection is in-game GTA 5 role-play law for the Armadaistic/Seattle setting, not real-world law.
