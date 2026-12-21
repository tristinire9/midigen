# minimal TFRecord/protobuf reader
import struct,numpy as np
def records(path):
  with open(path,'rb') as f:
    while True:
      h=f.read(12)
      if len(h)<12: return
      n=struct.unpack('<Q',h[:8])[0]; d=f.read(n); f.read(4); yield d
def varint(b,i):
  r=s=0
  while True:
    c=b[i]; i+=1; r|=(c&127)<<s; s+=7
    if c<128: return r,i
def fields(b):
  b=memoryview(b); i=0
  while i<len(b):
    k,i=varint(b,i); w=k&7; f=k>>3
    if w==0: v,i=varint(b,i)
    elif w==1: v=bytes(b[i:i+8]); i+=8
    elif w==2: n,i=varint(b,i); v=b[i:i+n]; i+=n
    elif w==5: v=bytes(b[i:i+4]); i+=4
    yield f,v
def example(b,skip=()):
  out={}
  for _,feats in fields(b):
    for _,e in fields(feats):
      kv=dict(fields(e)); name=bytes(kv[1]).decode()
      if name in skip: continue
      for kind,v in fields(kv.get(2,b'')):
        items=list(fields(v))
        if kind==1: out[name]=[bytes(x) for _,x in items]
        elif kind==2: out[name]=np.concatenate([np.frombuffer(x,'<f4') for _,x in items]) if items else np.zeros(0)
        else:
          r=[]
          for _,x in items:
            if isinstance(x,int): r.append(x); continue
            j=0
            while j<len(x): q,j=varint(x,j); r.append(q)
          out[name]=r
  return out
