# Groq API validation trigger

This non-runtime marker ensures the MAJESTIC GOVERNMENT deployment workflow runs
the Groq key and `openai/gpt-oss-120b` inference smoke test after API access changes.

The deployment workflow validates Groq before any SSH connection or VDS change.

The MAJESTIC server client sends a descriptive User-Agent header to the Groq API. This is required because the provider edge rejects the default Python urllib signature with Cloudflare Error 1010.

The deployment workflow exposes the secret only to the API validation step and the protected VDS upload step; local-fallback unit tests run without the provider key.

The deployment writes the protected key file with an actual LF terminator and checks the file format, avoiding escaped literal text.
