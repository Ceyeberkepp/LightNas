use std::io::{self, Read, Write};
use lds_parity::{encode, reconstruct, validate};

fn run(input: &mut impl Read, output: &mut impl Write) -> Result<(), Box<dyn std::error::Error>> {
    let mut header = [0u8; 16];
    input.read_exact(&mut header)?;
    if &header[..4] != b"LDP1" || header[7] != 0 {
        return Err("invalid parity protocol".into());
    }
    let op = header[4];
    let data = header[5] as usize;
    let parity = header[6] as usize;
    let size = u32::from_be_bytes(header[8..12].try_into()?) as usize;
    let missing = u32::from_be_bytes(header[12..16].try_into()?);
    validate(data, parity, size)?;
    if (op != 1 && op != 2) || missing >> (data + parity) != 0 ||
        (op == 1 && missing != 0) || (op == 2 && missing.count_ones() as usize > parity) {
        return Err("invalid parity request".into());
    }
    let total = if op == 1 { data } else { data + parity };
    let mut shards = Vec::with_capacity(total);
    for i in 0..total {
        if missing & (1 << i) != 0 {
            shards.push(None);
        } else {
            let mut bytes = vec![0; size];
            input.read_exact(&mut bytes)?;
            shards.push(Some(bytes));
        }
    }
    let mut trailing = [0u8; 1];
    if input.read(&mut trailing)? != 0 {
        return Err("trailing parity request data".into());
    }
    if op == 1 {
        let refs: Vec<_> = shards.iter().map(|s| s.as_deref().ok_or("missing data")).collect::<Result<_,_>>()?;
        for shard in encode(&refs, parity)? {
            output.write_all(&shard)?;
        }
    } else {
        for (_, shard) in reconstruct(&shards, data, parity, size)? {
            output.write_all(&shard)?;
        }
    }
    output.flush()?;
    Ok(())
}

fn main() {
    if let Err(error) = run(&mut io::stdin().lock(), &mut io::stdout().lock()) {
        eprintln!("LDS parity: {error}");
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_oversize_and_truncated_frames() {
        let mut header = *b"LDP1\x01\x02\x01\x00\x00\x00\x00\x01\x00\x00\x00\x00";
        assert!(run(&mut &header[..], &mut vec![]).is_err());
        header[8..12].copy_from_slice(&u32::MAX.to_be_bytes());
        assert!(run(&mut &header[..], &mut vec![]).is_err());
    }
}
