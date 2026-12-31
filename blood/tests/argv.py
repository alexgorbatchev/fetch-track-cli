"""Differential argv comparison of an original CLI and its port, both compiled.

usage: argv-diff.py <original> <port> <spec.py> [show]

spec.py defines COMMANDS (list of command paths as lists), FLAGS, WORDS and FIXED (extra argv lists).
Each case runs both binaries in an empty directory with no PATH and no HOME, then compares exit
status, stdout, stderr and the files left behind.
"""
import os, random, re, subprocess, sys, tempfile

original, port = (os.path.abspath(p) for p in sys.argv[1:3])
spec = {}
exec(open(sys.argv[3]).read(), spec)
show = int(sys.argv[4]) if len(sys.argv) > 4 else 12

def run(binary, argv, env):
    with tempfile.TemporaryDirectory() as cwd, tempfile.TemporaryDirectory() as home:
        env = {**env, "HOME": home}
        done = subprocess.run([*spec.get("WRAP", []), binary, *argv], capture_output=True, cwd=cwd, env=env, timeout=60,
                              stdin=subprocess.DEVNULL)
        files = sorted(os.path.relpath(os.path.join(r, n), cwd) for r, d, f in os.walk(cwd) for n in f + d)
        out, err = (s.replace(cwd.encode(), b"<cwd>").replace(home.encode(), b"<home>") for s in (done.stdout, done.stderr))
        # Progress records carry a random job id and the wall clock.
        out, err = (re.sub(rb'("job_id":"|"timestamp":")[^"]*"', rb'\1"', s) for s in (out, err))
        return done.returncode, out, err, files

paths = spec["COMMANDS"]
fixed = [[]] + [list(c) for c in paths]
for c in paths:
    fixed += [[*c, "--help"], [*c, "-h"], ["help", *c], [*c, "--bogus"], [*c, "extra", "extra2", "extra3"]]
fixed += [["--version"], ["-V"], ["-v"], ["help"], ["help", "help"], ["help", "nope"]]
fixed += [["completion", s] for s in ["bash", "zsh", "fish", "elvish", "powershell", "tcsh"]]
fixed += spec.get("FIXED", [])
random.seed(20261230)
top = sorted({w for c in paths for w in c} | {"help"})
for _ in range(int(os.environ.get("RANDOM_CASES", "1500"))):
    argv = list(random.choice([[]] + paths))
    for _ in range(random.choice([1, 1, 2, 2, 3, 4])):
        pool = random.choices([top, spec["FLAGS"], spec["WORDS"]], weights=[10, 55, 35])[0]
        argv.insert(random.randint(0, len(argv)) if random.random() < 0.2 else len(argv), random.choice(pool))
    fixed.append(argv)

failures = []
for index, argv in enumerate(fixed):
    if argv in spec.get("KNOWN", []):
        continue
    for agent, columns in ((False, None), (True, None), (False, "50")):
        if columns and index > 200:
            continue
        env = {"PATH": "/nonexistent", "HOME": "/nonexistent"}
        if agent: env["AGENT"] = "1"
        if columns: env["COLUMNS"] = columns
        a, b = run(original, argv, env), run(port, argv, env)
        if a != b and not spec.get("DELIBERATE", lambda port: False)(b):
            failures.append((argv, agent, columns, a, b))
for argv, agent, columns, a, b in failures[:show]:
    print(f"DIFF argv={argv!r} agent={agent} columns={columns}\n  original {a!r}"[:900])
    print(f"  port     {b!r}"[:900])
print(f"{len(fixed)} argument vectors, {len(failures)} differences")
sys.exit(1 if failures else 0)
