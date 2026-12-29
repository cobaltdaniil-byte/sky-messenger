# Seattle game-law knowledge archive

The source collection is the 35-document legal index at https://docossum.com/legal/seattle.

The deployment workflow downloads the linked documents at deploy time and sends the archive directly to the VDS. The full document bodies are not committed to this public repository.

Private VDS destination:

- /opt/majestic-government/knowledge/seattle/manifest.json — inventory, source URL, fetch time and SHA-256 values.
- /opt/majestic-government/knowledge/seattle/raw/ — original downloaded HTML pages (canonical preserved source).
- /opt/majestic-government/knowledge/seattle/text/ — one readable text file per source document.
- /opt/majestic-government/knowledge/seattle/corpus.json — all 35 extracted documents as JSON.

Assistant integration:

- The private API reads `corpus.json` from the VDS path above.
- On each assistant request, a local BM25-style search splits documents into article/section chunks and selects up to four relevant passages.
- Gemini receives these passages as `candidate_seattle_sources`, separately from the existing MAJESTIC `candidate_legal_articles`.
- Model citations are accepted only when their `citation_id` is one of the retrieved passages. The assistant UI displays source title, chapter/article, excerpt and original source link in a separate Seattle block.
- Explicit Seattle questions run in Seattle-primary mode; comparison questions expose both databases separately; ordinary USSS operational questions keep MAJESTIC primary and Seattle supplemental.
- Seattle rules are treated as a distinct game-law source. They must not be presented as MAJESTIC rules or mixed with the existing MAJESTIC database when the sources differ.

The text view normalizes whitespace only. The raw HTML is the preserved source if any formatting or extraction detail needs checking.

This collection is in-game GTA 5 role-play law for the Armadaistic/Seattle setting, not real-world law.
