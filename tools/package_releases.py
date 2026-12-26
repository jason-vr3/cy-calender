"""Build reproducible platform ZIPs from a Git commit or tree (Python 3.11+)."""

import argparse
import hashlib
import io
from pathlib import Path
import subprocess
import tarfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
REPO = "https://github.com/jason-vr3/cy-calender"
COMMON = ("frontend/", "docs/holidays.md", ".gitignore")
PYTHON = ("backend/", "requirements.txt", "tests/test_backend.py")
TARGETS = {
    "v1.0": ("Windows", "Windows 单机版", PYTHON + ("windows/", "1-*.bat", "2-*.vbs", "3-*.bat")),
    "v2.0": ("Server", "NAS / 服务器版", PYTHON + ("deploy/", "Dockerfile", "docker-compose.yml", ".dockerignore")),
    "v3.0": ("Cloudflare", "Cloudflare 云端版", ("cloudflare/", "wrangler.toml", "package.json", ".node-version",
                                               "4-*.bat", "tests/*.mjs", "tests/browser.cjs")),
}


def readme(source, tag, title):
    intro = source.split("## 选择版本并下载")[0].replace("# 行历 Chrono", f"# 行历 Chrono {tag} · {title}")
    sections = source.split('<a id="cloudflare"></a>')[1]
    cloud, rest = sections.split('<a id="windows"></a>')
    windows, rest = rest.split('<a id="docker"></a>')
    server, phone = rest.split("## iPhone 使用")
    guide = {"v1.0": windows, "v2.0": server, "v3.0": cloud}[tag]
    if tag == "v3.0":
        guide = guide.replace("本仓库右上角", f"[项目主页]({REPO})右上角")
    else:
        guide += "\nPython 版使用 Web Push 需要 HTTPS 和可选依赖 pywebpush。\n"
    text = (intro + "> 首次注册的账号会成为管理员，随后自动关闭公开注册。请先完成注册，再分享网址。\n"
            + guide + "## iPhone 使用" + phone)
    return text.replace("](docs/operations.md", f"]({REPO}/blob/{tag}/docs/operations.md")


def package(tree, tag, output):
    platform, title, paths = TARGETS[tag]
    # Old tags retain their original root-level entry points and file names.
    revised = bool(subprocess.check_output(["git", "ls-tree", tree, "deploy/Dockerfile"], cwd=ROOT))
    if revised:
        paths = {
            "v1.0": ("backend/", "tests/test_backend.py", "windows/*.bat", "windows/*.vbs", "windows/*.py",
                     ":(exclude)windows/portable/"),
            "v2.0": ("backend/", "tests/test_backend.py", "deploy/"),
            "v3.0": ("cloudflare/", "wrangler.toml", "package.json", ".node-version", "tests/*.mjs", "tests/browser.cjs"),
        }[tag]
    name = f"Chrono-{platform}-{tag}" + ("-r2" if revised else "")
    archive = subprocess.check_output(
        ["git", "-c", "core.autocrlf=false", "archive", "--format=tar", tree, "--", "README.md", *COMMON, *paths], cwd=ROOT)
    target = output / (name + ".zip")
    with tarfile.open(fileobj=io.BytesIO(archive)) as tar, zipfile.ZipFile(target, "w") as z:
        for member in sorted(tar, key=lambda m: m.name):
            if member.isdir():
                continue
            if not member.isfile():
                raise ValueError(member.name)
            data = tar.extractfile(member).read()
            if member.name == "README.md":
                data = readme(data.decode("utf-8"), tag, title).encode("utf-8")
            if member.name.endswith((".bat", ".vbs")):
                data = data.replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
            info = zipfile.ZipInfo(f"{name}/{member.name}")
            info.create_system = 3
            info.external_attr = (0o100755 if member.name.endswith(".sh") else 0o100644) << 16
            z.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    checksum = hashlib.sha256(target.read_bytes()).hexdigest()
    target.with_suffix(".zip.sha256").write_bytes(f"{checksum}  {target.name}\n".encode())
    print(name, checksum)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ref", help="Release commit, tag or tree")
    parser.add_argument("--output", type=Path, default=ROOT / "dist")
    parser.add_argument("--only", choices=TARGETS)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    tree = subprocess.check_output(["git", "rev-parse", "--verify", "--end-of-options", args.ref + "^{tree}"],
                                   cwd=ROOT, text=True).strip()
    for tag in [args.only] if args.only else TARGETS:
        package(tree, tag, args.output)
