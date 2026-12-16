import sys

src, dst = sys.argv[1:3]
data = open(src, 'rb').read()

def vint_len(b):
    if not b: raise ValueError('zero vint')
    mask=0x80
    n=1
    while n<=8 and not (b&mask): mask >>= 1; n += 1
    if n>8: raise ValueError('bad vint')
    return n

def read_size(buf, p):
    n=vint_len(buf[p]); mask=(1<<(8-n))-1
    v=buf[p]&mask
    for x in buf[p+1:p+n]: v=(v<<8)|x
    return v,n

def enc_size(v):
    for n in range(1,9):
        if v < (1<<(7*n))-1:
            out=bytearray(v.to_bytes(n,'big'))
            out[0] |= 1<<(8-n)
            return bytes(out)
    raise ValueError('size too large')

def elem(eid, body):
    return eid+enc_size(len(body))+body

def read_id(buf,p):
    n=vint_len(buf[p]); v=0
    for x in buf[p:p+n]: v=(v<<8)|x
    return v,n

# Parse EBML top-level, descend into Segment, rewrite Cluster payloads.
out=bytearray(); pos=0; converted=0
while pos<len(data):
    ident, il=read_id(data,pos); sz,sl=read_size(data,pos+il)
    body_at=pos+il+sl; unknown=sz==((1<<(7*sl))-1)
    if ident != 0x18538067:
        if unknown: raise ValueError('unexpected unknown top-level')
        out += data[pos:body_at+sz]; pos=body_at+sz; continue
    # Segment body may have a known size or unknown size.
    end=len(data) if unknown else body_at+sz
    seg=bytearray(); q=body_at
    while q<end:
        cid,cl=read_id(data,q); csz,csl=read_size(data,q+cl)
        cb=q+cl+csl; cunknown=csz==((1<<(7*csl))-1)
        if cunknown: raise ValueError('unknown child in segment')
        cend=cb+csz
        if cid != 0x1f43b675:
            seg += data[q:cend]
        else:
            cluster=bytearray(); r=cb
            while r<cend:
                eid, el=read_id(data,r); esz,esl=read_size(data,r+el)
                eb=r+el+esl; ee=eb+esz
                if eid != 0xa3:
                    cluster += data[r:ee]
                else:
                    block=bytearray(data[eb:ee])
                    h=vint_len(block[0]); flags=h+2
                    key=bool(block[flags]&0x80)
                    block[flags] &= 0x7f
                    group=elem(b'\xa1',bytes(block))
                    if not key: group += b'\xfb\x81\xff'  # ReferenceBlock = -1
                    cluster += elem(b'\xa0',group)
                    converted += 1
                r=ee
            seg += elem(b'\x1f\x43\xb6\x75',bytes(cluster))
        q=cend
    if unknown:
        out += data[pos:body_at] + bytes(seg)
    else:
        out += elem(b'\x18\x53\x80\x67',bytes(seg))
    pos=end
open(dst,'wb').write(out)
print('wrapped SimpleBlocks as BlockGroups:', converted, 'blocks')
