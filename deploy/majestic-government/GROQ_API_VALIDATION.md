# Groq API validation trigger

This non-runtime marker ensures the MAJESTIC GOVERNMENT deployment workflow runs
the Groq key and `openai/gpt-oss-120b` inference smoke test after API access changes.

The deployment workflow validates Groq before any SSH connection or VDS change.
