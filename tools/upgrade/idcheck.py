#!/usr/bin/env python3
"""Check a built program .so carries the mainnet program id and no devnet/test id.
Usage: python3 idcheck.py FILE.so [EXTRA_FORBIDDEN_ID ...]   exit 0 = ok, 1 = refuse."""
import sys, hashlib
A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
def b58(s):
    n = 0
    for c in s: n = n * 58 + A.index(c)
    b = n.to_bytes(32, 'big')
    return b
MAINNET = 'A4qiiHiNFffqmD4bJxNVKNrPnUkARqVoE1jG4RGEuLoZ'
FORBID = ['AcJafqfom3vE9xYVT3pomxFoVojow7jhY8vn9ZbENgrJ',  # id written in the source (devnet)
          'JDAJ4iF1QEJWfjbrBcrs55n9kkxJRmD4TsmqzUgrW2Jh',  # testnet site program
          'GaTKGsTfTsjsQMUPiPUNbCXtYoKLR6rGRTrJSUWTaLoY'] + sys.argv[2:]  # first devnet deploy + any test ids given
data = open(sys.argv[1], 'rb').read()
ok = True
n = data.count(b58(MAINNET))
print(f'{MAINNET} (mainnet)  found {n}x'); ok &= n > 0
for f in FORBID:
    k = data.count(b58(f)); print(f'{f} must be absent: found {k}x'); ok &= k == 0
print('size', len(data), 'sha256', hashlib.sha256(data).hexdigest())
print('OK: mainnet id only' if ok else 'REFUSE: wrong program id in this file')
sys.exit(0 if ok else 1)
