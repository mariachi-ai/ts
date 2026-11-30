---
"@mariachi/ai": minor
"@mariachi/config": minor
---

Apps set how much a reply may write: `createAI({ maxOutputTokens })` (`AI_MAX_OUTPUT_TOKENS` in config), a
session's `maxOutputTokens`, or a call's (`send`/`stream` options), the closest winning. A session budget still
lowers it when less is left. Without one, the provider SDK's limit applies, which is 4096 tokens for a model it
doesn't know, such as one a gateway chooses. Streams now pass a call's options through, not only its signal.
