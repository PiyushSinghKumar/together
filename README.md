# together

A small couples game app built around a strict privacy rule.

## Current state

This is a local-only interface preview. It has no accounts, multiplayer, invite codes, network requests, analytics, browser storage, or persistent user data. Answers exist only in the current page's JavaScript memory and disappear on refresh or when the tab closes. It is not yet the encrypted multiplayer app.

## Privacy gates for the real app

- End-to-end encryption must be implemented and independently reviewed before private multiplayer launches.
- No server, database, analytics provider, or deployment logs may receive plaintext private content.
- No user-content persistence, including encrypted game history. Session state exists only while needed and is discarded at session end.
- No image or video sharing. The web platform cannot reliably prevent screen capture.
- If a direct peer connection cannot be established without violating these rules, the feature must fail closed. No hidden relay or persistent fallback.
- No tracking pixels, third-party analytics, advertising SDKs, or third-party font requests. The preview uses system fonts and a restrictive Content Security Policy.
- Hosting providers can process connection metadata such as IP addresses and request times. Before launch, the host's logging and retention behavior must be checked against the no-retention rule; the app cannot promise zero metadata retention just because it stores no game data.
- Privacy claims must describe actual verified behavior, not intended behavior.

## Deployment

The static preview can be served from Vercel. Do not enable analytics, session replay, or user-content logging. Production launch requires the privacy gates above to be satisfied first.
