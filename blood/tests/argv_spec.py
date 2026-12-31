import shutil
# No case may reach a network service, so both binaries run with networking denied where possible.
WRAP = [shutil.which("sandbox-exec"), "-p", "(version 1)(allow default)(deny network*)"] if shutil.which("sandbox-exec") else []
COMMANDS = [["track"], ["track", "verify"], ["verify"], ["dependencies"], ["deps"], ["dependencies", "check"], ["dependencies", "install"],
            ["deps", "add"], ["deps", "get"], ["dependencies", "update"], ["deps", "upgrade"], ["self"], ["self", "update"], ["upgrade"],
            ["self-update"], ["update-self"], ["skill"], ["skill", "install"], ["completion"]]
# `--auto-install` is left out: without tools it would download releases.
FLAGS = ["--help", "-h", "--version", "--json", "-v", "--verbose", "--debug", "-o", "--out-dir", "-s", "--sources", "--skip-verify", "--skip-metadata",
         "--no-metadata", "-i", "--interactive", "--no-cache", "--list-candidates", "--candidate-url", "--min-bandwidth-khz", "--confirm-fingerprint",
         "--skip-fingerprint", "--js-runtime", "--progress-target", "--progress-socket", "--job-id", "--confirm-fingerprint=false",
         "--confirm-fingerprint=x", "--json=1", "--sources=", "--jso", "--no-metadat", "-x", "-V", "-vv", "-ox", "-hv"]
WORDS = ["a", "b", "", "-", "--", "x y", "youtube", "bandcamp,youtube", "true", "false", "node", "0", "19", "-1", "1e999", "abc", "nan",
         "stdout", "stderr", "fd://2", "unix:///nope", "tcp://x", "https://example.invalid/a", "ffmpeg", "nope.wav"]
FIXED = [a.split(" ") for a in [
    "track help", "track help help", "help track help", "track help verify", "track help verify extra", "dependencies help", "dependencies help nope",
    "deps help install", "skill help", "self help", "help help track", "help track verify", "help deps add", "deps ins", "self upgrade", "help upgrade",
    "help verify", "a track", "a verify", "-- track", "--json", "--json track", "--json verify", "--json track verify", "verify a b", "a --bogus track",
    "--min-bandwidth-khz=-1 a", "--min-bandwidth-khz=inf a", "--min-bandwidth-khz=abc a", "--min-bandwidth-khz= a", "--min-bandwidth-khz -1 a",
    "--sources x a", "--sources youtube,x a", "--sources youtube, a", "--progress-target x a", "--progress-target fd://x a", "--progress-target tcp:// a",
    "--progress-target unix:// a", "--progress-socket x://y a", "--progress-socket= a", "--confirm-fingerprint= a", "--confirm-fingerprint=TRUE a",
    "--confirm-fingerprint --confirm-fingerprint=false a", "--js-runtime deno2 a", "--out-dir= a", "--candidate-url= a", "--job-id= a",
    "dependencies install foo", "dependencies install ffmpeg foo", "track verify --sources x", "-o x track verify --json a", "--version --bogus",
    "--bogus --version", "--version track", "--version completion bash", "completion bash --version", "-h extra", "skill --bogus", "skill install",
    "a", "a b", "--json a", "--list-candidates a", "--skip-verify --skip-metadata a", "verify x", "--json verify x", "dependencies", "dependencies check --json",
]]

def DELIBERATE(port):
    """The two intended differences: URL queries are restricted, and there is no release channel."""
    return any(text in port[2] for text in (b"expected an HTTP(S) URL without credentials", b"requires a published Blood release"))
