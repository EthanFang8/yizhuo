import sys
p, t = sys.argv[1:]
s = open(p).read().rstrip()
assert s.endswith("}")
open(p, "w").write(s[:-1] + open(t).read())
