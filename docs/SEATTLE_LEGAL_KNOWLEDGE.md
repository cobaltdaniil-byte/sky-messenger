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
- On every assistant request, Seattle is the sole enabled legal source. The local retrieval layer splits all 35 documents into article/section chunks and selects up to four relevant passages.
- Gemini receives these passages as `candidate_seattle_sources`. The legacy MAJESTIC legal corpus is deliberately excluded from assistant retrieval and from answer citations.
- Model citations are accepted only when their `citation_id` is one of the retrieved Seattle passages. The assistant UI displays source title, chapter/article, excerpt and original source link in a separate Seattle block.
- The previous MAJESTIC legal articles and user-supplied MAJESTIC law corpus remain archived in their existing storage, but they are disabled for the assistant and are not used as a fallback if Seattle retrieval finds no match.
- If Seattle retrieval finds no suitable passage, the assistant must say that no supporting Seattle provision was found rather than revive the old MAJESTIC articles or invent a rule.
- The collection is in-game GTA 5 role-play law for the Armadaistic/Seattle setting, not real-world law.

The text view normalizes whitespace only. The raw HTML is the preserved source if any formatting or extraction detail needs checking.

This collection is in-game GTA 5 role-play law for the Armadaistic/Seattle setting, not real-world law.
