# Opted-in cluster enrollment trust handoff

The Admin Center preview shows the owner the currently observed enrollment revision for each known remote node in their scope. Revision zero means no enrollment history. The revision is an input to an atomic compare-and-set, not permission, a credential, or evidence that a remote peer owns a particular key.

Do not build a browser form over the existing POST until a trusted operator handoff exists. The preview POST rechecks the same local owner scope before any enrollment database mutation. An owner's password confirms local intent; it does not authenticate facts about the remote node. Verify the node identity, its Ed25519 public key, and the peer certificate fingerprint through a trusted independent provisioning channel. Do not source them from incoming inventory reports, accept a self-reported fingerprint on first contact, or copy private keys into the appliance. A fresh signed report means only that the previously approved key signed inventory; it is not live activation or workload control.

Retain the explicit local HTTPS administrator reauthentication and atomic revision check. If the revision changed, start a new review without applying the stale request. No discovery, listener, trust enrollment action, licensing change, or default activation is introduced by this read-only prerequisite.
