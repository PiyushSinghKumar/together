# Together

A two-person couples game built around privacy. The current version supports online rooms, a one-time invite code, ephemeral nicknames, and three simultaneous-answer games.

## Privacy model

- Names and game answers are encrypted in each browser with an ephemeral ECDH P-256 key agreement and AES-GCM before they leave the device.
- The six-digit safety number is derived from the shared secret. Both players should compare it through a separate trusted channel and confirm it in the app before playing.
- The server relays public handshake keys and ciphertext only. It has no decryption key.
- The relay uses Redis Pub/Sub only. The app does not write profiles, room histories, answers, or ciphertext to Redis keys, streams, or a database.
- The client uses no cookies, localStorage, sessionStorage, IndexedDB, analytics, advertising, external fonts, photos, or videos.
- Names, answers, and the in-memory session key are cleared when the session closes. Browser memory reclamation is controlled by the browser; JavaScript cannot guarantee immediate physical memory erasure.
- Hosting and relay providers still process transient network metadata (such as IP addresses and room-routing information). The user has accepted transient network metadata for online play.
- This project has not had an independent cryptographic security audit. Do not use it for highly sensitive conversations until it has been reviewed.

The invite code is a random 128-bit room identifier, not an encryption key. Share it only with the person you intend to invite. If a second device enters the one-time room, the clients close the session.

## Deploy to Vercel

1. Create an Upstash Redis database and copy its REST URL and token. This app uses only Redis Pub/Sub; it does not create Redis keys or message history.
2. Import this GitHub repository into Vercel.
3. Connect the Upstash for Redis database to the Vercel project. The integration provides `KV_REST_API_URL` and `KV_REST_API_TOKEN` as sensitive server-only environment variables. The relay reads those names and supports the equivalent `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` names for manual setup. Never expose either token to browser code.
4. Deploy. If the relay environment variables are missing, room creation fails closed; there is no local-only fallback.

The site is plain static HTML/CSS/JavaScript plus a Vercel Node.js WebSocket function. It has no build step. Local development uses `vercel dev` with the same server-only variables.
