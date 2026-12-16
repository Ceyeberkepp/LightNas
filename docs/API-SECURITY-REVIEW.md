# LightNAS API security release checks

Scope: the LightNAS appliance and its shipped edge configuration, API, and
browser client. Check the same contract on the current Node runtime and any
future native compatibility runtime. Control Center internals and unmanaged
reverse proxies need their own evidence; the appliance review does not certify
them. No finding here is a claim of a private or live system being tested.

| # | Check | Current evidence and release requirement |
| --- | --- | --- |
| 1 | HTTP/2 Rapid Reset | Appliance listener uses Node HTTP/HTTPS, not an HTTP/2 server. Record each production HTTP/2 terminator, verify its supported patched version and connection/stream protection, or leave HTTP/2 off at that edge. |
| 2 | Long username | Local user creation accepts only a bounded ASCII identifier. Verify identical bounds and canonicalization at setup, sign-in, imported identities, and any future federated login. The screenshot's length is not by itself a vulnerability. |
| 3 | SAML bypass | Provider settings are not assurance of safe federation. Prove that only correctly signed, intended, fresh assertions can map users before enabling SAML sign-in. |
| 4 | OAuth email identity | Verify adoption or linking uses the issuer and stable subject and never the email claim alone. Review each identity integration separately; do not infer coverage from provider settings. |
| 5 | GraphQL query complexity | No GraphQL listener or dependency was identified in the appliance server/package reviewed. Confirm the route inventory before release; require complexity and result limits if GraphQL is added. |
| 6 | MFA code reuse | This draft consumes an accepted account TOTP counter and saves it before login success. Enrollment also consumes its counter. SMS and passkey challenges use separate code paths; review those independently. |
| 7 | Regular-expression resource use | Review user-controlled inputs before matching, cap lengths, and prefer bounded expressions or linear parsing. Coverage not yet complete. |
| 8 | Token algorithm confusion | License receipt verification is pinned to an Ed25519 key, not an algorithm supplied by a token. Review all token/key paths independently and reject unexpected algorithms, issuers, scopes, and expired tokens. |
| 9 | HTTP request smuggling | Do not enable permissive HTTP parsing. Verify the patched, strict parser and consistent handling of ambiguous requests across each supported proxy chain before release. |
| 10 | Cache poisoning | Appliance owner avatars are non-storable. Cacheable authenticated file previews, thumbnails and catalog icons remain browser-private and vary by session cookie or authorization header. Local successful binary and ranged responses check those headers. This does not revoke already-downloaded files or qualify shared-cache, trusted-host, or proxy behavior at a production edge; verify those separately. |
| 11 | Spoofed IP/forwarding metadata | The API limit uses the connected peer. HTTPS forwarding is accepted only from explicit trusted peers. Verify real edge configuration and what it strips/overwrites. |
| 12 | Views bypass row access | Appliance uses local state, not a PostgreSQL RLS-backed API. Prove file, ticket, job and VM ownership at each route. Any future DB-backed views and Control Center scope require separate verification. |
| 13 | Weak random tokens | Session and API-token generation use crypto random bytes in reviewed code. Audit other credential and nonce producers for the same property. |
| 14 | Timing leaks | Some comparisons already use a constant-time primitive. That does not establish uniform response behavior across sign-in, token lookup or entitlement failures. Review and test them separately. |
| 15 | Padding oracle | Inventory crypto usage and error handling. Use established authenticated cryptography and reject invalid records consistently; never write custom padding/crypto. |
| 16 | Prototype pollution | Review request schemas, object transforms and settings persistence. Reject unexpected keys and avoid merging attacker-controlled objects into trusted configuration. |
| 17 | Template injection | Check escaped output and context-aware rendering for every untrusted input. Browser-rendered text must never become HTML, a template, or executable code. |
| 18 | XML external entities | XML serving is not parsing. Inventory parsers in integrations/imports; disable external entity/DTD resolution and external fetches. Verify without reading real appliance files. |
| 19 | WebSocket hijacking | Existing upgrade path checks origin, authentication, and route permissions. Verify exact origin semantics and expiry/permission enforcement across supported proxy and session configurations. |
| 20 | Unicode look-alike account | Local user creation uses ASCII; preserve human display names separately and never use them as login identity. Review canonicalization, duplicate handling and federation. |

Use code review and disposable functional/denial tests only. Track exact
revision, configuration and test evidence for each item. A partially covered or
unverified item is not a pass. Never run tests against a customer appliance or
send actual customer data.
