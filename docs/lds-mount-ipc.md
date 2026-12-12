# Experimental LDS local filesystem transport

The local IPC bridge is an intermediate step toward a Linux native filesystem
client. It does not mount a kernel filesystem, expose writable storage, implement
multi-user ACLs, or provide production failover. It requires an exclusively
owned live namespace or a named snapshot.

A trusted process calls `openLdsMountIpc(namespace, {snapshot, parent})`.
The optional parent must be controlled by the service owner or a trusted
sticky temporary directory. The bridge creates a fresh 0700 directory
containing a 0600 Unix socket; access is restricted to that UID (and root).
Do not share that UID with untrusted workloads or expose the socket over TCP.

Each connection sends one UTF-8 JSON request (at most 16 KiB) and half-closes
its write stream. The reply is one JSON object followed by EOF:
`{"ok":true,"result":...}` or `{"ok":false,"error":"EINVAL"}`.
Operations: getattr, readdir (offset, limit), read (offset, length).
Other operations return EROFS. Reads are limited to 1 MiB before base64.
At most eight clients are admitted, with an absolute five-second socket
deadline. Namespace access remains serialized by the mount contract.
The service owner must await bridge.close() before closing the namespace;
close drains executing requests and removes the private socket directory.

Run `node --test test/lds-mount-ipc.test.mjs test/lds-mount-contract.test.mjs`
on Linux with Unix-domain socket access. Restricted sandboxes may deny bind;
the integration tests must pass in Linux CI before promotion. Use disposable
namespace data, never a production pool.
