//! Bounded systematic P/Q parity stripes. Erasures only: callers must verify
//! content hashes and mark corrupted shards missing before reconstruction.
pub const MAX_DATA: usize = 16;
pub const MAX_SHARD: usize = 1024 * 1024;

type Result<T> = std::result::Result<T, &'static str>;

// GF(2^8), primitive polynomial x^8+x^4+x^3+x^2+1 (0x11d).
fn mul(mut a: u8, mut b: u8) -> u8 {
    let mut result = 0;
    while b != 0 {
        if b & 1 != 0 {
            result ^= a;
        }
        let hi = a & 0x80;
        a <<= 1;
        if hi != 0 {
            a ^= 0x1d;
        }
        b >>= 1;
    }
    result
}

fn inverse(a: u8) -> u8 {
    debug_assert_ne!(a, 0);
    let mut x = 1;
    for _ in 0..254 {
        x = mul(x, a);
    }
    x
}

fn coefficient(index: usize) -> u8 {
    (0..index).fold(1, |a, _| mul(a, 2))
}

fn table(coef: u8) -> [u8; 256] {
    std::array::from_fn(|i| mul(coef, i as u8))
}

pub fn validate(data: usize, parity: usize, size: usize) -> Result<()> {
    if !(2..=MAX_DATA).contains(&data) || !(1..=2).contains(&parity) ||
        !(1..=MAX_SHARD).contains(&size) {
        return Err("invalid stripe dimensions");
    }
    Ok(())
}

fn add_shard(p: &mut [u8], q: Option<&mut [u8]>, data: &[u8], index: usize) {
    for (out, value) in p.iter_mut().zip(data) {
        *out ^= *value;
    }
    if let Some(q) = q {
        let lookup = table(coefficient(index));
        for (out, value) in q.iter_mut().zip(data) {
            *out ^= lookup[*value as usize];
        }
    }
}

pub fn encode(data: &[&[u8]], parity: usize) -> Result<Vec<Vec<u8>>> {
    let size = data.first().map_or(0, |s| s.len());
    validate(data.len(), parity, size)?;
    if data.iter().any(|s| s.len() != size) {
        return Err("shard size mismatch");
    }
    let mut p = vec![0; size];
    let mut q = if parity == 2 { Some(vec![0; size]) } else { None };
    for (i, shard) in data.iter().enumerate() {
        add_shard(&mut p, q.as_deref_mut(), shard, i);
    }
    let mut result = vec![p];
    if let Some(q) = q {
        result.push(q);
    }
    Ok(result)
}

// Reconstruct missing shards without modifying any surviving shard. If there
// are surviving parity equations, validate them before returning the result.
pub fn reconstruct(shards: &[Option<Vec<u8>>], data: usize, parity: usize, size: usize)
    -> Result<Vec<(usize, Vec<u8>)>>
{
    validate(data, parity, size)?;
    if shards.len() != data + parity || shards.iter().flatten().any(|s| s.len() != size) {
        return Err("shard size mismatch");
    }
    let missing: Vec<_> = (0..shards.len()).filter(|&i| shards[i].is_none()).collect();
    if missing.len() > parity {
        return Err("insufficient surviving shards");
    }
    let missing_data: Vec<_> = missing.iter().copied().filter(|&i| i < data).collect();
    let mut p = vec![0; size];
    let mut q = if parity == 2 { Some(vec![0; size]) } else { None };
    for (i, shard) in shards[..data].iter().enumerate() {
        if let Some(shard) = shard {
            add_shard(&mut p, q.as_deref_mut(), shard, i);
        }
    }
    let mut recovered: Vec<(usize, Vec<u8>)> = Vec::new();
    match missing_data.as_slice() {
        [] => {}
        &[a] => {
            let bytes = if let Some(stored_p) = &shards[data] {
                p.iter().zip(stored_p).map(|(x, y)| *x ^ *y).collect()
            } else if let (Some(partial_q), Some(stored_q)) = (q.as_ref(), shards.get(data + 1).and_then(Option::as_ref)) {
                let lookup = table(inverse(coefficient(a)));
                partial_q.iter().zip(stored_q).map(|(x, y)| lookup[(*x ^ *y) as usize]).collect()
            } else {
                return Err("no surviving parity equation");
            };
            recovered.push((a, bytes));
        }
        &[a, b] => {
            let stored_p = shards[data].as_ref().ok_or("missing P")?;
            let stored_q = shards[data + 1].as_ref().ok_or("missing Q")?;
            let partial_q = q.as_ref().ok_or("missing Q equation")?;
            let cb = table(coefficient(b));
            let inv = table(inverse(coefficient(a) ^ coefficient(b)));
            let mut aa = vec![0; size];
            let mut bb = vec![0; size];
            for i in 0..size {
                let px = p[i] ^ stored_p[i];
                let qx = partial_q[i] ^ stored_q[i];
                aa[i] = inv[(qx ^ cb[px as usize]) as usize];
                bb[i] = px ^ aa[i];
            }
            recovered.push((a, aa));
            recovered.push((b, bb));
        }
        _ => return Err("insufficient surviving shards"),
    }
    let data_refs: Vec<&[u8]> = (0..data).map(|i| {
        shards[i].as_deref().or_else(|| recovered.iter().find(|(j, _)| *j == i).map(|(_, b)| b.as_slice()))
            .ok_or("unrecovered data")
    }).collect::<Result<_>>()?;
    let expected = encode(&data_refs, parity)?;
    for (i, bytes) in expected.into_iter().enumerate() {
        let index = data + i;
        if let Some(existing) = &shards[index] {
            if *existing != bytes {
                return Err("surviving parity mismatch");
            }
        } else {
            recovered.push((index, bytes));
        }
    }
    recovered.sort_by_key(|(i, _)| *i);
    Ok(recovered)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn known_vector() {
        let d: &[&[u8]] = &[&[0x80, 3], &[0x80, 5], &[1, 9]];
        assert_eq!(encode(d, 2).unwrap(), vec![vec![1, 15], vec![0x99, 0x2d]]);
    }
    #[test]
    fn reconstruct_every_one_and_two_shard_loss() {
        for parity in 1..=2 {
            for n in 2..=MAX_DATA {
                let data: Vec<Vec<u8>> = (0..n).map(|i| (0..257).map(|j| ((i*79+j*17+j*i)%256) as u8).collect()).collect();
                let refs: Vec<_> = data.iter().map(Vec::as_slice).collect();
                let mut full = data.clone();
                full.extend(encode(&refs, parity).unwrap());
                for a in 0..full.len() {
                    for b in a..full.len() {
                        if a != b && parity == 1 { continue; }
                        let mut shards: Vec<_> = full.iter().cloned().map(Some).collect();
                        shards[a] = None;
                        shards[b] = None;
                        let out = reconstruct(&shards, n, parity, 257).unwrap();
                        assert_eq!(out.len(), if a == b {1} else {2});
                        for (i, bytes) in out { assert_eq!(bytes, full[i]); }
                    }
                }
            }
        }
    }
    #[test]
    fn fails_closed_on_bad_geometry_and_surviving_parity() {
        assert!(encode(&[&[1], &[2,3]], 2).is_err());
        assert!(reconstruct(&[None,None,None], 2, 1, 1).is_err());
        assert!(reconstruct(&[Some(vec![1]),Some(vec![2]),Some(vec![4])],2,1,1).is_err());
        assert!(validate(17,2,1).is_err());
    }
}
