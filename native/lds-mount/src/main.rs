//! Read-only Linux FUSE client for the local LDS snapshot service.
use base64::{engine::general_purpose::STANDARD, Engine};
use fuser::{FileAttr, FileType, Filesystem, MountOption, ReplyAttr, ReplyData,
    ReplyDirectory, ReplyEntry, ReplyOpen, Request};
use serde_json::{json, Value};
use std::{collections::HashMap, ffi::OsStr, io::{BufRead, BufReader, Read, Write},
    os::unix::net::UnixStream, path::{Path, PathBuf}, time::{Duration, UNIX_EPOCH}};

const TTL: Duration = Duration::from_secs(1);
const MAX_READ: u32 = 1024 * 1024;
const MAX_RESPONSE: u64 = 2 * 1024 * 1024;
type Result<T> = std::result::Result<T, i32>;

fn decode_response(line: &[u8]) -> Result<Value> {
    let response: Value = serde_json::from_slice(line).map_err(|_| libc::EIO)?;
    match response["ok"].as_bool() {
        Some(true) => response.get("result").cloned().ok_or(libc::EIO),
        Some(false) => Err(match response["error"].as_str() {
            Some("EINVAL") => libc::EINVAL, Some("ENOENT") => libc::ENOENT,
            Some("EISDIR") => libc::EISDIR, Some("ENOTDIR") => libc::ENOTDIR,
            Some("EROFS") => libc::EROFS, Some("EBUSY") => libc::EBUSY,
            _ => libc::EIO,
        }),
        None => Err(libc::EIO),
    }
}
fn rpc(socket: &Path, request: Value) -> Result<Value> {
    let mut stream = UnixStream::connect(socket).map_err(|_| libc::EIO)?;
    let timeout = Some(Duration::from_secs(15));
    stream.set_read_timeout(timeout).map_err(|_| libc::EIO)?;
    stream.set_write_timeout(timeout).map_err(|_| libc::EIO)?;
    let mut bytes = serde_json::to_vec(&request).map_err(|_| libc::EIO)?;
    bytes.push(b'\n');
    if bytes.len() > 8192 { return Err(libc::ENAMETOOLONG); }
    stream.write_all(&bytes).map_err(|_| libc::EIO)?;
    let mut response = Vec::new();
    BufReader::new(stream.take(MAX_RESPONSE + 1)).read_until(b'\n', &mut response)
        .map_err(|_| libc::EIO)?;
    if response.len() as u64 > MAX_RESPONSE || response.last() != Some(&b'\n') {
        return Err(libc::EIO);
    }
    decode_response(&response)
}
fn join(parent: &str, name: &OsStr) -> Result<String> {
    let name = name.to_str().ok_or(libc::EINVAL)?;
    if name.is_empty() || name == "." || name == ".." || name.contains('/') ||
        name.contains('\0') || name.len() > 255 { return Err(libc::EINVAL); }
    let path = format!("{}/{}", parent.trim_end_matches('/'), name);
    if path.len() > 4096 { return Err(libc::ENAMETOOLONG); }
    Ok(path)
}
fn parse_type(value: &Value) -> Result<FileType> {
    match value.as_str() {
        Some("directory") => Ok(FileType::Directory),
        Some("file") => Ok(FileType::RegularFile),
        _ => Err(libc::EIO),
    }
}
fn decode_data(value: &Value, requested: u32) -> Result<Vec<u8>> {
    let size = value["length"].as_u64().ok_or(libc::EIO)?;
    if size > u64::from(requested) { return Err(libc::EIO); }
    let bytes = STANDARD.decode(value["data"].as_str().ok_or(libc::EIO)?)
        .map_err(|_| libc::EIO)?;
    if bytes.len() as u64 != size { return Err(libc::EIO); }
    Ok(bytes)
}
struct Mount {
    socket: PathBuf,
    paths: HashMap<u64, (String, String)>, // kernel inode -> (path, LDS id)
    ids: HashMap<String, u64>,
    next: u64,
    uid: u32,
    gid: u32,
}
impl Mount {
    fn new(socket: PathBuf) -> Result<Self> {
        let info = rpc(&socket, json!({"op":"info"}))?;
        if info["version"].as_u64() != Some(1) || info["readOnly"].as_bool() != Some(true)
            || !info["snapshot"].as_str().is_some_and(|s| !s.is_empty()) {
            return Err(libc::EINVAL);
        }
        let mut fs = Self { socket, paths: HashMap::new(), ids: HashMap::new(),
            next: 1, uid: unsafe { libc::geteuid() }, gid: unsafe { libc::getegid() } };
        let root = fs.stat("/")?;
        if root.ino != 1 || root.kind != FileType::Directory { return Err(libc::EIO); }
        Ok(fs)
    }
    fn path(&self, ino: u64) -> Result<String> {
        self.paths.get(&ino).map(|p| p.0.clone()).ok_or(libc::ESTALE)
    }
    fn stat(&mut self, path: &str) -> Result<FileAttr> {
        let v = rpc(&self.socket, json!({"op":"getattr","path":path}))?;
        let id = v["id"].as_str().filter(|id| !id.is_empty() && id.len() <= 128)
            .ok_or(libc::EIO)?;
        let kind = parse_type(&v["type"])?;
        let size = v["size"].as_u64().ok_or(libc::EIO)?;
        let ino = if let Some(&i) = self.ids.get(id) {
            if self.paths.get(&i).map(|p| p.0.as_str()) != Some(path) {
                return Err(libc::ESTALE);
            }
            i
        } else {
            if path == "/" && self.next != 1 { return Err(libc::ESTALE); }
            let i = self.next;
            self.next = self.next.checked_add(1).ok_or(libc::EOVERFLOW)?;
            self.ids.insert(id.to_owned(), i);
            self.paths.insert(i, (path.to_owned(), id.to_owned()));
            i
        };
        let directory = kind == FileType::Directory;
        Ok(FileAttr { ino, size, blocks: size.saturating_add(511)/512,
            atime: UNIX_EPOCH, mtime: UNIX_EPOCH, ctime: UNIX_EPOCH, crtime: UNIX_EPOCH,
            kind, perm: if directory { 0o500 } else { 0o400 },
            nlink: if directory { 2 } else { 1 }, uid: self.uid, gid: self.gid,
            rdev: 0, blksize: 4096, flags: 0 })
    }
    fn checked_stat(&mut self, ino: u64) -> Result<FileAttr> {
        let attr = self.stat(&self.path(ino)?)?;
        if attr.ino != ino { return Err(libc::ESTALE); }
        Ok(attr)
    }
    fn directory(&mut self, ino: u64, offset: i64, reply: &mut ReplyDirectory) -> Result<()> {
        if offset < 0 { return Err(libc::EINVAL); }
        let path = self.path(ino)?;
        if self.checked_stat(ino)?.kind != FileType::Directory { return Err(libc::ENOTDIR); }
        if offset == 0 && reply.add(ino, 1, FileType::Directory, ".") { return Ok(()); }
        if offset <= 1 {
            let parent = path.rsplit_once('/').map(|p| p.0).filter(|p| !p.is_empty()).unwrap_or("/");
            let p = self.stat(parent)?;
            if reply.add(p.ino, 2, FileType::Directory, "..") { return Ok(()); }
        }
        let mut cursor = offset.saturating_sub(2).max(0) as u64;
        loop {
            let v = rpc(&self.socket, json!({"op":"readdir","path":path,"offset":cursor,"limit":256}))?;
            let entries = v["entries"].as_array().ok_or(libc::EIO)?;
            if entries.len() > 256 { return Err(libc::EIO); }
            for entry in entries {
                let name = entry["name"].as_str().ok_or(libc::EIO)?;
                let p = join(&path, OsStr::new(name))?;
                let attr = self.stat(&p)?;
                if attr.kind != parse_type(&entry["type"])? { return Err(libc::EIO); }
                cursor = cursor.checked_add(1).ok_or(libc::EOVERFLOW)?;
                let cookie = i64::try_from(cursor).map_err(|_| libc::EOVERFLOW)?
                    .checked_add(2).ok_or(libc::EOVERFLOW)?;
                if reply.add(attr.ino, cookie, attr.kind, name) { return Ok(()); }
            }
            match v.get("next") {
                Some(Value::Null) => return Ok(()),
                Some(next) if !entries.is_empty() && next.as_u64() == Some(cursor) => {},
                _ => return Err(libc::EIO),
            }
        }
    }
}
impl Filesystem for Mount {
    fn lookup(&mut self, _: &Request<'_>, parent: u64, name: &OsStr, reply: ReplyEntry) {
        let result = self.checked_stat(parent).and_then(|a| {
            if a.kind != FileType::Directory { return Err(libc::ENOTDIR); }
            self.stat(&join(&self.path(parent)?, name)?)
        });
        match result { Ok(a) => reply.entry(&TTL, &a, 0), Err(e) => reply.error(e) }
    }
    fn getattr(&mut self, _: &Request<'_>, ino: u64, reply: ReplyAttr) {
        match self.checked_stat(ino) { Ok(a) => reply.attr(&TTL, &a), Err(e) => reply.error(e) }
    }
    fn readdir(&mut self, _: &Request<'_>, ino: u64, _: u64, offset: i64, mut reply: ReplyDirectory) {
        match self.directory(ino, offset, &mut reply) { Ok(()) => reply.ok(), Err(e) => reply.error(e) }
    }
    fn open(&mut self, _: &Request<'_>, ino: u64, flags: i32, reply: ReplyOpen) {
        if flags & libc::O_ACCMODE != libc::O_RDONLY || flags & libc::O_TRUNC != 0 {
            reply.error(libc::EROFS); return;
        }
        match self.checked_stat(ino) {
            Ok(a) if a.kind == FileType::RegularFile => reply.opened(0, 0),
            Ok(_) => reply.error(libc::EISDIR), Err(e) => reply.error(e),
        }
    }
    fn read(&mut self, _: &Request<'_>, ino: u64, _: u64, offset: i64, size: u32,
        _: i32, _: Option<u64>, reply: ReplyData) {
        let result = (|| {
            if offset < 0 { return Err(libc::EINVAL); }
            let attr = self.checked_stat(ino)?;
            if attr.kind != FileType::RegularFile { return Err(libc::EISDIR); }
            let offset = offset as u64;
            // FUSE expects a full read unless EOF. Split large reads rather than
            // report a short read to the kernel and silently zero-fill the rest.
            let total = u64::from(size).min(attr.size.saturating_sub(offset));
            if total > 16 * 1024 * 1024 { return Err(libc::EINVAL); }
            let mut data = Vec::with_capacity(total as usize);
            while (data.len() as u64) < total {
                let length = (total-data.len() as u64).min(u64::from(MAX_READ)) as u32;
                let v = rpc(&self.socket, json!({"op":"read","path":self.path(ino)?,
                    "offset":offset+data.len() as u64,"length":length}))?;
                let bytes = decode_data(&v,length)?;
                if bytes.len() != length as usize { return Err(libc::EIO); }
                data.extend_from_slice(&bytes);
            }
            Ok(data)
        })();
        match result { Ok(bytes) => reply.data(&bytes), Err(e) => reply.error(e) }
    }
}
fn main() {
    let args: Vec<_> = std::env::args_os().collect();
    if args.len() != 3 {
        eprintln!("usage: lds-mount PRIVATE_SNAPSHOT_SOCKET MOUNTPOINT");
        std::process::exit(2);
    }
    let socket = PathBuf::from(&args[1]);
    let mountpoint = PathBuf::from(&args[2]);
    let probe = args[2].as_os_str() == OsStr::new("--probe");
    if !socket.is_absolute() || (!probe && !mountpoint.is_absolute()) {
        eprintln!("socket and mountpoint must be absolute"); std::process::exit(2);
    }
    let fs = Mount::new(socket).unwrap_or_else(|e| {
        eprintln!("LDS snapshot unavailable: {}", std::io::Error::from_raw_os_error(e));
        std::process::exit(1);
    });
    if probe { println!("LDS snapshot root available"); return; }
    let opts = [MountOption::RO, MountOption::FSName("lds-snapshot".into()),
        MountOption::DefaultPermissions, MountOption::NoSuid, MountOption::NoDev,
        MountOption::NoExec];
    if let Err(e) = fuser::mount2(fs, mountpoint, &opts) {
        eprintln!("LDS mount failed: {e}"); std::process::exit(1);
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn paths_and_errors() {
        assert_eq!(join("/",OsStr::new("hello")).unwrap(),"/hello");
        assert_eq!(join("/a",OsStr::new("..")),Err(libc::EINVAL));
        assert_eq!(decode_response(br#"{"ok":false,"error":"ENOENT"}"#),Err(libc::ENOENT));
        assert_eq!(decode_response(br#"{"ok":true}"#),Err(libc::EIO));
    }
    #[test] fn bounded_data() {
        assert_eq!(decode_data(&json!({"data":"YWJj","length":3}),3).unwrap(),b"abc");
        assert!(decode_data(&json!({"data":"YWJj","length":2}),3).is_err());
        assert!(decode_data(&json!({"data":"YWJj","length":3}),2).is_err());
    }
}
