#[derive(Clone, Debug)]
pub enum Const {
    Text(String),
    Int(i32),
    Float(f32),
    Long(i64),
    Double(f64),
    Class(u16),
    Str(u16),
    Pair(u16, u16),
    Member(u16, u16),
    Handle(u8, u16),
    Dynamic(u16, u16),
    Other,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Member {
    pub owner: String,
    pub name: String,
    pub desc: String,
}

pub struct Method {
    pub name: String,
    pub desc: String,
    pub fixed: bool,
    pub code: Vec<u8>,
}

pub struct Class {
    pub name: String,
    pub parent: String,
    pub pool: Vec<Const>,
    pub methods: Vec<Method>,
    boots: Vec<Vec<u16>>,
}

pub struct Bytes<'a> {
    data: &'a [u8],
    pub at: usize,
}

impl<'a> Bytes<'a> {
    pub fn new(data: &'a [u8]) -> Self {
        Bytes { data, at: 0 }
    }

    pub fn take(&mut self, size: usize) -> Option<&'a [u8]> {
        let end = self.at.checked_add(size)?;
        let out = self.data.get(self.at..end)?;
        self.at = end;
        Some(out)
    }

    pub fn u1(&mut self) -> Option<u8> {
        Some(self.take(1)?[0])
    }

    pub fn u2(&mut self) -> Option<u16> {
        Some(u16::from_be_bytes(self.take(2)?.try_into().ok()?))
    }

    pub fn u4(&mut self) -> Option<u32> {
        Some(u32::from_be_bytes(self.take(4)?.try_into().ok()?))
    }

    fn u8(&mut self) -> Option<u64> {
        Some(u64::from_be_bytes(self.take(8)?.try_into().ok()?))
    }
}

impl Class {
    pub fn read(data: &[u8]) -> Option<Class> {
        let mut from = Bytes::new(data);
        if from.u4()? != 0xcafe_babe {
            return None;
        }
        from.take(4)?;
        let count = from.u2()? as usize;
        let mut pool = vec![Const::Other];
        while pool.len() < count {
            let one = match from.u1()? {
                1 => {
                    let size = from.u2()? as usize;
                    Const::Text(String::from_utf8_lossy(from.take(size)?).into_owned())
                }
                3 => Const::Int(from.u4()? as i32),
                4 => Const::Float(f32::from_bits(from.u4()?)),
                5 => Const::Long(from.u8()? as i64),
                6 => Const::Double(f64::from_bits(from.u8()?)),
                7 => Const::Class(from.u2()?),
                8 => Const::Str(from.u2()?),
                9..=11 => Const::Member(from.u2()?, from.u2()?),
                12 => Const::Pair(from.u2()?, from.u2()?),
                15 => Const::Handle(from.u1()?, from.u2()?),
                17 | 18 => Const::Dynamic(from.u2()?, from.u2()?),
                16 | 19 | 20 => {
                    from.take(2)?;
                    Const::Other
                }
                _ => return None,
            };
            let wide = matches!(one, Const::Long(_) | Const::Double(_));
            pool.push(one);
            if wide {
                pool.push(Const::Other);
            }
        }
        let mut out = Class { name: String::new(), parent: String::new(), pool, methods: Vec::new(), boots: Vec::new() };
        from.take(2)?;
        out.name = out.class(from.u2()?)?.to_string();
        out.parent = out.class(from.u2()?).unwrap_or_default().to_string();
        let faces = from.u2()? as usize;
        from.take(faces * 2)?;
        for _ in 0..from.u2()? {
            from.take(6)?;
            for _ in 0..from.u2()? {
                from.take(2)?;
                let size = from.u4()? as usize;
                from.take(size)?;
            }
        }
        for _ in 0..from.u2()? {
            let flags = from.u2()?;
            let name = out.text(from.u2()?)?.to_string();
            let desc = out.text(from.u2()?)?.to_string();
            let mut code = Vec::new();
            for _ in 0..from.u2()? {
                let kind = from.u2()?;
                let size = from.u4()? as usize;
                let body = from.take(size)?;
                if out.text(kind) == Some("Code") {
                    let mut inner = Bytes::new(body);
                    inner.take(4)?;
                    let length = inner.u4()? as usize;
                    code = inner.take(length)?.to_vec();
                }
            }
            out.methods.push(Method { name, desc, fixed: flags & 8 != 0, code });
        }
        for _ in 0..from.u2()? {
            let kind = from.u2()?;
            let size = from.u4()? as usize;
            let body = from.take(size)?;
            if out.text(kind) == Some("BootstrapMethods") {
                let mut inner = Bytes::new(body);
                for _ in 0..inner.u2()? {
                    inner.take(2)?;
                    let args = inner.u2()?;
                    out.boots.push((0..args).map_while(|_| inner.u2()).collect());
                }
            }
        }
        Some(out)
    }

    pub fn text(&self, at: u16) -> Option<&str> {
        match self.pool.get(at as usize)? {
            Const::Text(text) => Some(text),
            Const::Str(at) => match self.pool.get(*at as usize)? {
                Const::Text(text) => Some(text),
                _ => None,
            },
            _ => None,
        }
    }

    pub fn class(&self, at: u16) -> Option<&str> {
        match self.pool.get(at as usize)? {
            Const::Class(at) => self.text(*at),
            _ => None,
        }
    }

    fn pair(&self, at: u16) -> Option<(&str, &str)> {
        match self.pool.get(at as usize)? {
            Const::Pair(name, desc) => Some((self.text(*name)?, self.text(*desc)?)),
            _ => None,
        }
    }

    pub fn member(&self, at: u16) -> Option<Member> {
        let Const::Member(owner, pair) = self.pool.get(at as usize)? else { return None };
        let (name, desc) = self.pair(*pair)?;
        Some(Member { owner: self.class(*owner)?.into(), name: name.into(), desc: desc.into() })
    }

    pub fn call_desc(&self, at: u16) -> Option<&str> {
        match self.pool.get(at as usize)? {
            Const::Dynamic(_, pair) => Some(self.pair(*pair)?.1),
            _ => None,
        }
    }

    pub fn handle(&self, at: u16) -> Option<(u8, Member)> {
        let Const::Dynamic(boot, _) = self.pool.get(at as usize)? else { return None };
        self.boots.get(*boot as usize)?.iter().find_map(|one| match self.pool.get(*one as usize)? {
            Const::Handle(kind, target) => Some((*kind, self.member(*target)?)),
            _ => None,
        })
    }

    pub fn strings(&self) -> impl Iterator<Item = &str> {
        self.pool.iter().filter_map(|one| match one {
            Const::Str(at) => self.text(*at),
            _ => None,
        })
    }
}

pub fn step(code: &[u8], at: usize) -> Option<usize> {
    let op = *code.get(at)?;
    let int = |from: usize| Some(i32::from_be_bytes(code.get(from..from + 4)?.try_into().ok()?));
    Some(match op {
        0x10 | 0x12 | 0x15..=0x19 | 0x36..=0x3a | 0xa9 | 0xbc => 2,
        0x11 | 0x13 | 0x14 | 0x84 | 0x99..=0xa8 | 0xb2..=0xb8 | 0xbb | 0xbd | 0xc0 | 0xc1 | 0xc6 | 0xc7 => 3,
        0xb9 | 0xba | 0xc8 | 0xc9 => 5,
        0xc5 => 4,
        0xc4 => 4 + if *code.get(at + 1)? == 0x84 { 2 } else { 0 },
        0xaa => {
            let start = (at + 4) & !3;
            let count = int(start + 8)?.checked_sub(int(start + 4)?)?.checked_add(1)?;
            start - at + 12 + usize::try_from(count).ok()?.checked_mul(4)?
        }
        0xab => {
            let start = (at + 4) & !3;
            start - at + 8 + usize::try_from(int(start + 4)?).ok()?.checked_mul(8)?
        }
        _ => 1,
    })
}

pub fn args_of(desc: &str) -> (Vec<&str>, &str) {
    let mut out = Vec::new();
    let Some((inner, back)) = desc.strip_prefix('(').and_then(|one| one.split_once(')')) else { return (out, "V") };
    let mut rest = inner;
    while !rest.is_empty() {
        let lead = rest.bytes().take_while(|one| *one == b'[').count();
        let size = match rest.as_bytes().get(lead) {
            Some(b'L') => rest.find(';').map_or(rest.len(), |at| at + 1),
            Some(_) => lead + 1,
            None => rest.len(),
        };
        let (one, more) = rest.split_at(size);
        out.push(one);
        rest = more;
    }
    (out, back)
}
