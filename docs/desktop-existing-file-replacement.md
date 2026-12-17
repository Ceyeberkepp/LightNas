# Existing-file sync: replacement gate

LightNAS Desktop create-only HTTPS continues to refuse existing paths; the
shared-folder transport does too. A fresh SHA-256 comparison is necessary but
cannot authorize replacement by itself. No capability flag or client report
changes that behavior.

A future managed destination must bind the intended share, path, and identity
to an authenticated, narrowly authorized request. Stage and verify immutable
source bytes first. Atomically compare both the destination version (non-reused
generation) and content identity and publish a new version in a single durable
transaction. A stale destination must leave the competing edit untouched, even
if it changed away from and back to the same bytes. Recovery after an interrupted
publication must resolve whether the version committed; a lost response must
not authorize a retry against a newer version. Re-scan both peers before
advancing baseline state.

An ordinary local folder, SMB/NFS-backed path, or NAS folder writable by
external editors does not satisfy the transaction merely by using a process
mutex, file lock other editors can ignore, or re-hash then rename. Keep
automatic replacement off for these paths unless the transport can prove its
atomic semantics against all writers; continue offering review copies.

The test fixture is only an in-memory reference model for version races. It
proves neither durability, real filesystem or multi-process isolation, nor
production replacement support.

## Receipt access

Only a currently authorized actor may query a receipt, with the original share,
object identity and non-reused authorization epoch. A request identifier alone
is not authorization. An authorization revoked and later reissued cannot recover
a receipt from its previous epoch. A receipt reports past commit outcome, not
permission for a fresh write. A managed implementation must ensure commit and
authorization changes serialize together; the lookup fixture does not establish
that guarantee or add any route.
