"""On Windows x64: python windows/portable/build.py [official-embed.zip] [release-ref]"""
import hashlib
import io
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import urllib.request
import zipfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
NAME = "Chrono-Windows-v1.0-x64-Portable"
PYTHON = "https://www.python.org/ftp/python/3.14.11/python-3.14.11-embed-amd64.zip"
HASH = "52b9775fe08eb7344068fb2ea161482cd78fdccbbe921603271cd60aaaec5964"
CSC = Path(os.environ["WINDIR"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"


def build(work):
    runtime = Path(sys.argv[1]).read_bytes() if len(sys.argv) > 1 else urllib.request.urlopen(PYTHON, timeout=90).read()
    if hashlib.sha256(runtime).hexdigest() != HASH:
        raise ValueError("Unexpected Python runtime digest")
    folder = work / NAME
    app = folder / "app"
    with zipfile.ZipFile(io.BytesIO(runtime)) as z:
        z.extractall(app / "runtime")
    (app / "runtime/python314._pth").write_bytes(b"python314.zip\r\n.\r\n..\r\n")
    ref = sys.argv[2] if len(sys.argv) > 2 else "HEAD"
    tree = subprocess.check_output(["git", "rev-parse", "--verify", "--end-of-options", ref + "^{tree}"],
                                   cwd=ROOT, text=True).strip()
    sources = subprocess.check_output(
        ["git", "-c", "core.autocrlf=false", "archive", "--format=zip", tree, "--", "backend", "frontend"], cwd=ROOT)
    with zipfile.ZipFile(io.BytesIO(sources)) as z:
        z.extractall(app)
    (app / "portable_server.py").write_bytes((HERE / "portable_server.py").read_bytes())
    (folder / "使用说明.txt").write_text((HERE / "使用说明.txt").read_text(encoding="utf-8"), encoding="utf-8-sig")
    frontend = app / "frontend"
    icon = work / "Chrono.ico"
    subprocess.run(["node", ROOT / "tools/design/icon.cjs", frontend / "apple-touch-icon.png", icon], check=True)
    exe = folder / "Chrono.exe"
    subprocess.run([CSC, "/nologo", "/codepage:65001", "/target:winexe", "/platform:x64", "/optimize+",
                    "/r:System.Windows.Forms.dll", "/r:System.Drawing.dll", "/win32icon:" + str(icon),
                    "/out:" + str(exe), HERE / "Chrono.cs"], check=True)
    # Verify each size was embedded in the PE, including 16px tray and 256px Explorer.
    raw = icon.read_bytes()
    binary = exe.read_bytes()
    for i in range(int.from_bytes(raw[4:6], "little")):
        pos = 6 + 16 * i
        length = int.from_bytes(raw[pos+8:pos+12], "little")
        offset = int.from_bytes(raw[pos+12:pos+16], "little")
        if raw[offset:offset+length] not in binary:
            raise ValueError("Missing icon frame")
    output = ROOT / "dist" / (NAME + ".zip")
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED) as z:
        for path in sorted(folder.rglob("*")):
            if path.is_file():
                z.write(path, path.relative_to(work))
    digest = hashlib.sha256(output.read_bytes()).hexdigest()
    output.with_suffix(".zip.sha256").write_bytes(f"{digest}  {output.name}\n".encode("ascii"))
    print("Verified icon frames:", int.from_bytes(raw[4:6], "little"))
    print(output, digest)


if __name__ == "__main__":
    (ROOT / "dist").mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=ROOT / "dist") as directory:
        build(Path(directory))
