# worker tests

No framework, no dependencies. Run with Node 20+:

```sh
node test/webhook.test.mjs
```

`webhook.test.mjs` drives the real worker through its default export with a
throwaway Ed25519 key, a Map standing in for KV, and a controllable stub for
Resend. It covers the path that costs real money: a customer pays, the mail
provider is down, and the licence must still reach them on Creem's retry
without a second licence being minted.
