# Browser voice-message seekability

The browser initially plays incoming WebM/Opus voice notes from their original Blob URL. Some MediaRecorder WebM streams do not include a Cues index, so the browser can play them sequentially but cannot reliably seek to a later cluster.

On the first seek (or media decode error), the browser now decodes that message with Web Audio and creates a mono, 16 kHz, 16-bit PCM WAV Blob. WAV has fixed-duration/sample indexing, so the existing browser audio controls can seek normally. The conversion is lazy and cached by immutable delivery ID; audio that is only played from the beginning is not transcoded. Both original and prepared Blob URLs are released when the message leaves the visible history or the page is closed.

The transmitted voice-message format and encrypted message payload are unchanged. This is a browser playback compatibility fix only; it does not deploy to the VDS or modify server/API/database state.

Regression coverage checks WAV headers, PCM metadata, caching, and Blob URL cleanup. A real-browser playback/seek smoke test is still required on the user's target browser with an actual WebM/Opus message.
