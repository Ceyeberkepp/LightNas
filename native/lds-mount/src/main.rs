//! Linux FUSE client for LDS snapshots and explicitly opted-in live namespaces.
use base64::{engine::general_purpose::STANDARD, Engine};
use fuser::{FileAttr, FileType, Filesystem, KernelConfig, MountOption, ReplyAttr, ReplyCreate, ReplyData,
    ReplyDirectory, ReplyEmpty, ReplyEntry, ReplyOpen, ReplyWrite, Request, TimeOrNow};
use serde_json::{json, Value};
use std::{collections::HashMap, ffi::OsStr, io::{BufRead, BufReader, Read, Write},
    os::unix::net::UnixStream, path::{Path, PathBuf}, time::{Duration, SystemTime, UNIX_EPOCH}};

const TTL: Duration = Duration::from_secs(1);
const LIVE_TTL: Duration = Duration::ZERO;
const MAX_WRITE: u32 = 128 * 1024;
const MAX_FILE: u64 = 64 * 1024 * 1024;
const DIRECT_IO: u32 = 1; // FOPEN_DIRECT_IO; don't acknowledge buffered writes.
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
            Some("ESTALE") => libc::ESTALE, Some("EEXIST") => libc::EEXIST,
            Some("ENOSPC") => libc::ENOSPC, Some("EFBIG") => libc::EFBIG, Some("ENOTEMPTY") => libc::ENOTEMPTY,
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
    let max_request = if request["op"] == "write" || request["op"] == "append" { 8192 + (MAX_WRITE as usize).div_ceil(3) * 4 } else { 8192 };
    let mut bytes = serde_json::to_vec(&request).map_err(|_| libc::EIO)?;
    bytes.push(b'\n');
    if bytes.len() > max_request { return Err(libc::ENAMETOOLONG); }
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
fn validate_mode(info: &Value, writable: bool) -> Result<()> {
    if info["version"].as_u64() != Some(1) || info["readOnly"].as_bool() != Some(!writable) {
        return Err(libc::EINVAL);
    }
    if if writable { info.get("snapshot") != Some(&Value::Null) }
        else { !info["snapshot"].as_str().is_some_and(|s| !s.is_empty()) } {
        return Err(libc::EINVAL);
    }
    Ok(())
}

fn write_request(path: &str, id: &str, offset: i64, data: &[u8], append: bool) -> Result<Value> {
    if data.len() > MAX_WRITE as usize { return Err(libc::EINVAL); }
    if append {
        return Ok(json!({"op":"append","path":path,"id":id,"data":STANDARD.encode(data)}));
    }
    let offset = u64::try_from(offset).map_err(|_| libc::EINVAL)?;
    if offset.checked_add(data.len() as u64).map_or(true, |end| end > MAX_FILE) {
        return Err(libc::EFBIG);
    }
    Ok(json!({"op":"write","path":path,"id":id,"offset":offset,"data":STANDARD.encode(data)}))
}

struct Mount {
    socket: PathBuf,
    writable: bool,
    append_supported: bool,
    paths: HashMap<u64, (String, String)>, // kernel inode -> (path, LDS id)
    ids: HashMap<String, u64>,
    next: u64,
    uid: u32,
    gid: u32,
}
impl Mount {
    fn new(socket: PathBuf, writable: bool) -> Result<Self> {
        let info = rpc(&socket, json!({"op":"info"}))?;
        validate_mode(&info, writable)?;
        let append_supported = writable && info["append"].as_bool() == Some(true);
        let mut fs = Self { socket, writable, append_supported, paths: HashMap::new(), ids: HashMap::new(),
            next: 1, uid: unsafe { libc::geteuid() }, gid: unsafe { libc::getegid() } };
        let root = fs.stat("/")?;
        if root.ino != 1 || root.kind != FileType::Directory { return Err(libc::EIO); }
        Ok(fs)
    }
    fn ttl(&self) -> &Duration { if self.writable { &LIVE_TTL } else { &TTL } }
    fn inode_id(&self, ino: u64) -> Result<&str> {
        self.paths.get(&ino).map(|p| p.1.as_str()).ok_or(libc::ESTALE)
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
            kind, perm: match (self.writable, directory) {
                (true, true) => 0o700, (true, false) => 0o600,
                (false, true) => 0o500, (false, false) => 0o400,
            },
            nlink: if directory { 2 } else { 1 }, uid: self.uid, gid: self.gid,
            rdev: 0, blksize: 4096, flags: 0 })
    }
    fn checked_stat(&mut self, ino: u64) -> Result<FileAttr> {
        let attr = self.stat(&self.path(ino)?)?;
        if attr.ino != ino { return Err(libc::ESTALE); }
        Ok(attr)
    }
    fn create_entry(&mut self, parent: u64, name: &OsStr, is_dir: bool) -> Result<FileAttr> {
        if !self.writable { return Err(libc::EROFS); }
        if self.checked_stat(parent)?.kind != FileType::Directory { return Err(libc::ENOTDIR); }
        let path = join(&self.path(parent)?, name)?;
        let result = rpc(&self.socket, json!({"op":if is_dir {"mkdir"} else {"create"},"path":path}))?;
        let attr = self.stat(&path)?;
        if result["id"].as_str() != Some(self.inode_id(attr.ino)?) { return Err(libc::ESTALE); }
        if attr.kind != if is_dir { FileType::Directory } else { FileType::RegularFile } {
            return Err(libc::EIO);
        }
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
            let mut request = json!({"op":"readdir","path":path,"offset":cursor,"limit":256});
            if self.writable { request["id"] = json!(self.inode_id(ino)?); }
            let v = rpc(&self.socket, request)?;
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
    fn init(&mut self, _: &Request<'_>, config: &mut KernelConfig) -> Result<()> {
        if self.writable { config.set_max_write(MAX_WRITE).map_err(|_| libc::EINVAL)?; }
        Ok(())
    }
    fn create(&mut self, _: &Request<'_>, parent: u64, name: &OsStr, _: u32, _: u32,
        flags: i32, reply: ReplyCreate) {
        if self.writable && !self.append_supported && flags & libc::O_APPEND != 0 { reply.error(libc::EOPNOTSUPP); return; }
        match self.create_entry(parent, name, false) {
            Ok(attr) => reply.created(self.ttl(), &attr, 0, attr.ino, DIRECT_IO),
            Err(e) => reply.error(e),
        }
    }
    fn mkdir(&mut self, _: &Request<'_>, parent: u64, name: &OsStr, _: u32, _: u32,
        reply: ReplyEntry) {
        match self.create_entry(parent, name, true) {
            Ok(attr) => reply.entry(self.ttl(), &attr, 0),
            Err(e) => reply.error(e),
        }
    }
    fn write(&mut self, _: &Request<'_>, ino: u64, fh: u64, offset: i64, data: &[u8],
        _: u32, flags: i32, _: Option<u64>, reply: ReplyWrite) {
        let result = (|| {
            if !self.writable { return Err(libc::EROFS); }
            if fh != ino { return Err(libc::ESTALE); }
            let append = flags & libc::O_APPEND != 0;
            if append && !self.append_supported { return Err(libc::EOPNOTSUPP); }
            let response = rpc(&self.socket, write_request(&self.path(ino)?, self.inode_id(ino)?, offset, data, append)?)?;
            if response["length"].as_u64() != Some(data.len() as u64) { return Err(libc::EIO); }
            Ok(data.len() as u32)
        })();
        match result { Ok(n) => reply.written(n), Err(e) => reply.error(e) }
    }
    fn setattr(&mut self, _: &Request<'_>, ino: u64, mode: Option<u32>, uid: Option<u32>,
        gid: Option<u32>, size: Option<u64>, atime: Option<TimeOrNow>, mtime: Option<TimeOrNow>,
        ctime: Option<SystemTime>, fh: Option<u64>, crtime: Option<SystemTime>,
        chgtime: Option<SystemTime>, bkuptime: Option<SystemTime>, flags: Option<u32>, reply: ReplyAttr) {
        let result = (|| {
            if !self.writable { return Err(libc::EROFS); }
            if mode.is_some() || uid.is_some() || gid.is_some() || flags.is_some() {
                return Err(libc::EOPNOTSUPP);
            }
            let _ = (atime, mtime, ctime, crtime, chgtime, bkuptime);
            let size = size.ok_or(libc::EOPNOTSUPP)?;
            if size > MAX_FILE { return Err(libc::EFBIG); }
            if fh.is_some_and(|handle| handle != ino) { return Err(libc::ESTALE); }
            let v = rpc(&self.socket,json!({"op":"truncate","path":self.path(ino)?,
                "id":self.inode_id(ino)?,"size":size}))?;
            if v["committed"].as_bool() != Some(true) { return Err(libc::EIO); }
            self.checked_stat(ino)
        })();
        match result { Ok(attr) => reply.attr(self.ttl(), &attr), Err(e) => reply.error(e) }
    }
    fn fsync(&mut self, _: &Request<'_>, ino: u64, fh: u64, _: bool, reply: ReplyEmpty) {
        // Live writes are synchronous and bypass the kernel page cache. The
        // server acknowledges only after the data quorum and WAL commit.
        if self.writable && fh != ino { reply.error(libc::ESTALE); return; }
        match self.checked_stat(ino) { Ok(_) => reply.ok(), Err(e) => reply.error(e) }
    }
    fn lookup(&mut self, _: &Request<'_>, parent: u64, name: &OsStr, reply: ReplyEntry) {
        let result = self.checked_stat(parent).and_then(|a| {
            if a.kind != FileType::Directory { return Err(libc::ENOTDIR); }
            self.stat(&join(&self.path(parent)?, name)?)
        });
        match result { Ok(a) => reply.entry(self.ttl(), &a, 0), Err(e) => reply.error(e) }
    }
    fn getattr(&mut self, _: &Request<'_>, ino: u64, reply: ReplyAttr) {
        match self.checked_stat(ino) { Ok(a) => reply.attr(self.ttl(), &a), Err(e) => reply.error(e) }
    }
    fn readdir(&mut self, _: &Request<'_>, ino: u64, _: u64, offset: i64, mut reply: ReplyDirectory) {
        match self.directory(ino, offset, &mut reply) { Ok(()) => reply.ok(), Err(e) => reply.error(e) }
    }
    fn open(&mut self, _: &Request<'_>, ino: u64, flags: i32, reply: ReplyOpen) {
        if !self.writable && (flags & libc::O_ACCMODE != libc::O_RDONLY || flags & libc::O_TRUNC != 0) {
            reply.error(libc::EROFS); return;
        }
        let result = (|| {
            if self.writable && !self.append_supported && flags & libc::O_APPEND != 0 { return Err(libc::EOPNOTSUPP); }
            if self.checked_stat(ino)?.kind != FileType::RegularFile { return Err(libc::EISDIR); }
            if self.writable && flags & libc::O_TRUNC != 0 {
                let response = rpc(&self.socket, json!({"op":"truncate","path":self.path(ino)?,
                    "id":self.inode_id(ino)?,"size":0}))?;
                if response["committed"].as_bool() != Some(true) { return Err(libc::EIO); }
            }
            Ok(())
        })();
        match result {
            Ok(()) => reply.opened(if self.writable { ino } else { 0 }, if self.writable { DIRECT_IO } else { 0 }),
            Err(e) => reply.error(e),
        }
    }
    fn read(&mut self, _: &Request<'_>, ino: u64, fh: u64, offset: i64, size: u32,
        _: i32, _: Option<u64>, reply: ReplyData) {
        let result = (|| {
            if offset < 0 { return Err(libc::EINVAL); }
            if self.writable && fh != ino { return Err(libc::ESTALE); }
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
                let mut request = json!({"op":"read","path":self.path(ino)?,
                    "offset":offset+data.len() as u64,"length":length});
                if self.writable { request["id"] = json!(self.inode_id(ino)?); }
                let v = rpc(&self.socket, request)?;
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
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let (writable, socket, target) = match args.as_slice() {
        [socket, target] => (false, socket, target),
        [mode, socket, target] if mode == "--experimental-write" => (true, socket, target),
        _ => {
            eprintln!("usage: lds-mount [--experimental-write] PRIVATE_SOCKET MOUNTPOINT|--probe");
            std::process::exit(2);
        }
    };
    let socket = PathBuf::from(socket);
    let mountpoint = PathBuf::from(target);
    let probe = target == "--probe";
    if !socket.is_absolute() || (!probe && !mountpoint.is_absolute()) {
        eprintln!("socket and mountpoint must be absolute"); std::process::exit(2);
    }
    let fs = Mount::new(socket, writable).unwrap_or_else(|e| {
        eprintln!("LDS {} unavailable: {}", if writable {"live namespace"} else {"snapshot"}, std::io::Error::from_raw_os_error(e));
        std::process::exit(1);
    });
    if probe {
        println!("LDS {} root available", if writable {"live namespace"} else {"snapshot"});
        return;
    }
    let opts = [if writable { MountOption::RW } else { MountOption::RO },
        MountOption::FSName(if writable {"lds-live"} else {"lds-snapshot"}.into()),
        MountOption::DefaultPermissions, MountOption::NoSuid, MountOption::NoDev, MountOption::NoExec];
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
    #[test] fn mount_modes_cannot_be_swapped() {
        let snapshot = json!({"version":1,"readOnly":true,"snapshot":"checkpoint"});
        let live = json!({"version":1,"readOnly":false,"snapshot":null});
        assert!(validate_mode(&snapshot,false).is_ok());
        assert!(validate_mode(&live,true).is_ok());
        assert_eq!(validate_mode(&snapshot,true),Err(libc::EINVAL));
        assert_eq!(validate_mode(&live,false),Err(libc::EINVAL));
    }
    #[test] fn live_write_pins_identity_and_enforces_bounds() {
        let r = write_request("/file","inode-1",4,b"abc",false).unwrap();
        assert_eq!(r,json!({"op":"write","path":"/file","id":"inode-1","offset":4,"data":"YWJj"}));
        assert_eq!(write_request("/file","id",-1,b"a",false),Err(libc::EINVAL));
        assert_eq!(write_request("/file","id",MAX_FILE as i64,b"a",false),Err(libc::EFBIG));
        assert_eq!(write_request("/file","id",0,&vec![0;MAX_WRITE as usize+1],false),Err(libc::EINVAL));
        assert_eq!(write_request("/file","id",42,b"a",true).unwrap(),
            json!({"op":"append","path":"/file","id":"id","data":"YQ=="}));
        assert_eq!(decode_response(br#"{"ok":false,"error":"EFBIG"}"#),Err(libc::EFBIG));
    }

}
