#!/usr/bin/env python3
"""Regenerate the bundled bank logo pack from auraveni/global-bank-logos.

The pack is committed: `npm run build`, the Vercel deploy and the Android
build read it from the repository and need no network. Run this script only
to change the pack (a new bank, an alias, a newer upstream commit):

    python3 scripts/build_logo_pack.py            # rewrite the pack
    python3 scripts/build_logo_pack.py --check    # exit 1 if the pack is stale
    python3 scripts/build_logo_pack.py --source /path/to/checkout

Modelled on itsluminous/ClearSMS scripts/build_logo_pack.py, with three
differences: the upstream is pinned to one commit (UPSTREAM_SHA) instead of
the latest HEAD, the SVGs are shipped as SVG (sanitized, numbers rounded)
instead of rasterized, and only the Indian banks in BANKS below are taken.

Output:
  public/bank-logos/<key>.svg            one file per bank in BANKS
  public/bank-logos/LICENSE.txt          upstream MIT licence text (required)
  public/bank-logos/MANIFEST.md          provenance: commit, source file, size
  src/lib/bank-logos/pack.generated.ts   key -> name, aliases, file

`public/` is served by the web build and copied into the Android app by
`cap sync`, so both apps get the same files.

Safety: the upstream repository is data, never code. It is fetched with git
at the pinned commit (git verifies the content against the SHA), no hook,
filter, submodule or LFS step runs, and nothing in it is executed. Source
paths and output names come only from the BANKS table in this file (checked
against a strict pattern), sources are refused if they are symlinks or
resolve outside the checkout, and every SVG is parsed and checked against an
element and attribute allowlist (no script, foreignObject, event handler,
external reference, DOCTYPE or entity) before it is written.

Requires: Python 3.9 or later (standard library only) and git. Trademark note: the
upstream MIT licence covers the packaging of the files; the marks belong to
the banks and are used only to label the user's own accounts.
"""

from __future__ import annotations

import argparse
import os
import re
import shutil
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = REPO_ROOT / "public" / "bank-logos"
TS_OUT = REPO_ROOT / "src" / "lib" / "bank-logos" / "pack.generated.ts"
PUBLIC_PREFIX = "/bank-logos/"

UPSTREAM_URL = "https://github.com/auraveni/global-bank-logos.git"
UPSTREAM_SHA = "ad33060ca976397a9fcb46dd40c2d77bce5ce7e1"  # 2026-06-18 main
UPSTREAM_LICENSE = "LICENSE"
SRC_DIR = "assets/bank/indian-bank"

MAX_SVG_BYTES = 80 * 1024  # after rounding; Bank of India is 86 KB before, about 65 KB after
DECIMALS = 2  # every source viewBox is 24 units or larger: 0.01 unit is under 0.02 px at 40 px

# key: (upstream file in SRC_DIR, display name, aliases)
# The key is the output file name and the app's logo id. Aliases are matched
# after normalization (see src/lib/bank-logos/index.ts): upper case, letters
# and digits only, "&" read as "AND", a trailing LTD/LIMITED dropped.
BANKS: dict[str, tuple[str, str, tuple[str, ...]]] = {
    "sbi": ("sbi.svg", "State Bank of India", ("SBI", "State Bank of India", "State Bank")),
    "hdfc": ("hdfc.svg", "HDFC Bank", ("HDFC", "HDFC Bank")),
    "icici": ("icici.svg", "ICICI Bank", ("ICICI", "ICICI Bank")),
    "pnb": ("pnb.svg", "Punjab National Bank", ("PNB", "Punjab National Bank")),
    "axis": ("axis.svg", "Axis Bank", ("Axis", "Axis Bank")),
    "kotak": ("kotak.svg", "Kotak Mahindra Bank", ("Kotak", "Kotak Bank", "Kotak Mahindra", "Kotak Mahindra Bank")),
    "bob": ("bob.svg", "Bank of Baroda", ("BOB", "Bank of Baroda", "Baroda")),
    "canara": ("canara.svg", "Canara Bank", ("Canara", "Canara Bank")),
    "union": ("ubi.svg", "Union Bank of India", ("Union Bank", "Union Bank of India", "UBI")),
    "boi": ("boi.svg", "Bank of India", ("BOI", "Bank of India")),
    "indian": ("indian.svg", "Indian Bank", ("Indian Bank",)),
    "iob": ("iob.svg", "Indian Overseas Bank", ("IOB", "Indian Overseas Bank")),
    "central": ("cbi.svg", "Central Bank of India", ("Central Bank", "Central Bank of India", "CBI")),
    "uco": ("uco.svg", "UCO Bank", ("UCO", "UCO Bank")),
    "bom": ("bom.svg", "Bank of Maharashtra", ("Bank of Maharashtra", "Mahabank")),
    "psb": ("psb.svg", "Punjab & Sind Bank", ("Punjab & Sind Bank", "Punjab and Sind Bank", "PSB")),
    "idbi": ("idbi.svg", "IDBI Bank", ("IDBI", "IDBI Bank")),
    "idfc": ("idfc.svg", "IDFC FIRST Bank", ("IDFC", "IDFC Bank", "IDFC First", "IDFC First Bank")),
    "indusind": ("indus.svg", "IndusInd Bank", ("IndusInd", "IndusInd Bank")),
    "yes": ("yes.svg", "YES Bank", ("YES Bank",)),
    "federal": ("federal.svg", "Federal Bank", ("Federal", "Federal Bank")),
    "au": ("ausfb.svg", "AU Small Finance Bank", ("AU Bank", "AU Small Finance Bank", "AU SFB")),
    "bandhan": ("bandhan.svg", "Bandhan Bank", ("Bandhan", "Bandhan Bank")),
    "rbl": ("rbl.svg", "RBL Bank", ("RBL", "RBL Bank")),
    "sib": ("sib.svg", "South Indian Bank", ("South Indian Bank", "SIB")),
    "kvb": ("kvb.svg", "Karur Vysya Bank", ("KVB", "Karur Vysya Bank")),
    "karnataka": ("karnataka.svg", "Karnataka Bank", ("Karnataka Bank",)),
    "ippb": ("indiapost.svg", "India Post Payments Bank", ("IPPB", "India Post", "India Post Payments Bank")),
}

KEY_RE = re.compile(r"^[a-z0-9]{2,20}$")
FILE_RE = re.compile(r"^[a-z0-9-]{1,40}\.svg$")
TEXT_RE = re.compile(r"^[A-Za-z0-9 &.,'-]{1,60}$")

SVG_NS = "http://www.w3.org/2000/svg"
XLINK_NS = "http://www.w3.org/1999/xlink"
ALLOWED_ELEMENTS = {
    "svg", "g", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon",
    "defs", "clipPath", "mask", "linearGradient", "radialGradient", "stop", "style",
    "use", "title", "desc",
}
ALLOWED_ATTRS = {
    "version", "viewBox", "width", "height", "x", "y", "x1", "y1", "x2", "y2",
    "cx", "cy", "r", "rx", "ry", "fx", "fy", "d", "points", "transform", "id", "class",
    "style", "fill", "fill-rule", "fill-opacity", "clip-path", "clip-rule", "mask",
    "opacity", "stroke", "stroke-width", "stroke-miterlimit", "stroke-linecap",
    "stroke-linejoin", "stroke-opacity", "stop-color", "stop-opacity", "offset",
    "gradientUnits", "gradientTransform", "spreadMethod", "maskUnits",
    "maskContentUnits", "clipPathUnits", "preserveAspectRatio", "href",
}
NUMERIC_ATTRS = {"d", "points", "transform", "gradientTransform", "x", "y", "x1", "y1",
                 "x2", "y2", "cx", "cy", "r", "rx", "ry", "fx", "fy", "width", "height",
                 "stroke-width", "offset"}
# CSS in <style> and style="" may only be selectors and simple declarations:
# no url(), no @import, no quotes, no escapes.
CSS_RE = re.compile(r"^[A-Za-z0-9\s.#:;{}\-_,%]*$")
# A value may reference only an element of the same file, url(#id).
URL_RE = re.compile(r"url\(([^)]*)\)")
NUM_RE = re.compile(r"-?(?:\d+\.\d*|\.\d+)(?:[eE][-+]?\d+)?")


def log(msg: str) -> None:
    print(msg, flush=True)


def normalize_bank_name(name: str) -> str:
    """The same normalization as normalizeBankName in src/lib/bank-logos/index.ts."""
    compact = re.sub(r"[^A-Z0-9]", "", name.upper().replace("&", "AND"))
    return re.sub(r"(?:LTD|LIMITED)$", "", compact)


def fail(msg: str) -> None:
    print(f"ERROR: {msg}", file=sys.stderr, flush=True)
    sys.exit(1)


def git(args: list[str], cwd: Path) -> str:
    env = {
        "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
        # HOME and XDG_CONFIG_HOME point at nothing: git reads no user config,
        # attributes or ignore files, so nothing can name a hook or a filter.
        "HOME": os.devnull,
        "XDG_CONFIG_HOME": os.devnull,
        "GIT_CONFIG_NOSYSTEM": "1",
        "GIT_CONFIG_GLOBAL": os.devnull,
        "GIT_TERMINAL_PROMPT": "0",
        "GIT_LFS_SKIP_SMUDGE": "1",
    }
    cmd = ["git", "-c", "core.hooksPath=" + os.devnull, "-c", "protocol.file.allow=never",
           "-c", "core.symlinks=false", *args]
    proc = subprocess.run(cmd, cwd=cwd, env=env, capture_output=True, text=True)
    if proc.returncode != 0:
        fail(f"git {' '.join(args)} failed:\n{proc.stderr.strip()}")
    return proc.stdout.strip()


def fetch_pinned(dest: Path) -> None:
    """Fetch exactly UPSTREAM_SHA into dest and check it out, no submodules."""
    dest.mkdir(parents=True)
    git(["init", "--quiet"], dest)
    git(["fetch", "--quiet", "--depth", "1", "--no-tags", "--no-recurse-submodules",
         UPSTREAM_URL, UPSTREAM_SHA], dest)
    git(["checkout", "--quiet", "--detach", "FETCH_HEAD"], dest)


def verify_checkout(root: Path) -> None:
    head = git(["rev-parse", "HEAD"], root)
    if head != UPSTREAM_SHA:
        fail(f"{root} is at {head}, expected the pinned {UPSTREAM_SHA}")
    if git(["status", "--porcelain", "--untracked-files=no"], root):
        fail(f"{root} has local changes; use a clean checkout of {UPSTREAM_SHA}")


def source_file(root: Path, rel: str) -> Path:
    """The upstream file at rel, refused if it is a symlink or leaves the checkout."""
    path = root
    for part in Path(rel).parts:
        if part in ("", ".", "..") or "/" in part or "\\" in part:
            fail(f"{rel} has a path component that is not a plain name")
        path = path / part
        if path.is_symlink():
            fail(f"{rel} is or sits under a symlink; refusing it")
    real = path.resolve()
    if not real.is_relative_to(root.resolve()) or not real.is_file():
        fail(f"{rel} is not a regular file inside the checkout")
    return real


def local(tag: str) -> str:
    return tag.split("}", 1)[1] if tag.startswith("{") else tag


def round_numbers(value: str) -> str:
    """Round decimal numbers to DECIMALS places, keeping tokens apart."""
    out: list[str] = []
    last = 0
    prev = ""  # the last character written so far
    for m in NUM_RE.finditer(value):
        gap = value[last:m.start()]
        out.append(gap)
        if gap:
            prev = gap[-1]
        if "e" in m.group(0).lower():
            text = m.group(0)
        else:
            text = f"{float(m.group(0)):.{DECIMALS}f}".rstrip("0").rstrip(".")
            if text in ("-0", ""):
                text = "0"
        # "1.0004.5" is two numbers; once the first loses its dot they would merge.
        if (prev.isdigit() or prev == ".") and not text.startswith("-"):
            text = " " + text
        out.append(text)
        prev = text[-1]
        last = m.end()
    out.append(value[last:])
    return "".join(out)


def check_reference(value: str, where: str) -> None:
    for ref in URL_RE.findall(value):
        if not re.fullmatch(r"#[A-Za-z0-9_\-]+", ref.strip()):
            fail(f"{where}: reference {ref!r} is not a same-file #id")


def sanitize_svg(raw: bytes, name: str) -> bytes:
    text = raw.decode("utf-8")
    if re.search(r"<!(DOCTYPE|ENTITY)|<\?xml-stylesheet", text, re.IGNORECASE):
        fail(f"{name}: DOCTYPE, entity or stylesheet declaration")
    try:
        root = ET.fromstring(text)
    except ET.ParseError as e:
        fail(f"{name}: not well-formed XML ({e})")
    if root.tag != f"{{{SVG_NS}}}svg":
        fail(f"{name}: root element is {root.tag}, not an SVG")
    if "viewBox" not in root.attrib:
        fail(f"{name}: no viewBox, so it cannot scale")
    for el in root.iter():
        tag = local(el.tag)
        if not el.tag.startswith(f"{{{SVG_NS}}}") or tag not in ALLOWED_ELEMENTS:
            fail(f"{name}: element <{el.tag}> is not allowed")
        if tag == "style" and not CSS_RE.match(el.text or ""):
            fail(f"{name}: <style> holds more than simple declarations")
        if tag != "style" and (el.text or "").strip() and tag not in ("title", "desc"):
            fail(f"{name}: unexpected text in <{tag}>")
        for attr in list(el.attrib):
            value = el.attrib[attr]
            aname = local(attr)
            if attr.startswith("{") and not attr.startswith(f"{{{XLINK_NS}}}"):
                fail(f"{name}: attribute {attr} is not allowed")
            if aname.lower().startswith("on") or aname not in ALLOWED_ATTRS:
                fail(f"{name}: attribute {attr} on <{tag}> is not allowed")
            if aname == "href" and not re.fullmatch(r"#[A-Za-z0-9_\-]+", value):
                fail(f"{name}: href {value!r} is not a same-file #id")
            if aname == "style" and not CSS_RE.match(value):
                fail(f"{name}: style attribute holds more than simple declarations")
            check_reference(value, name)
            # Arc commands pack their 0/1 flags against the next number
            # ("a1 1 0 01.5.5"), which the number pattern cannot tell apart,
            # so path data with arcs is kept exactly as upstream wrote it.
            if aname in NUMERIC_ATTRS and not (aname == "d" and re.search(r"[aA]", value)):
                el.attrib[attr] = round_numbers(value)
        # Whitespace between elements is not content; drop it.
        if tag != "style":
            el.text = None if not (el.text or "").strip() else el.text
        el.tail = None
    ET.register_namespace("", SVG_NS)
    ET.register_namespace("xlink", XLINK_NS)
    out = ET.tostring(root, encoding="unicode", short_empty_elements=True)
    data = (out + "\n").encode("utf-8")
    if len(data) > MAX_SVG_BYTES:
        fail(f"{name}: {len(data)} bytes after rounding, over {MAX_SVG_BYTES}")
    return data


def ts_string(s: str) -> str:
    if not TEXT_RE.match(s):
        fail(f"text {s!r} has characters outside the allowed set")
    return "'" + s.replace("'", "\\'") + "'"


def render_ts() -> str:
    lines = [
        "// GENERATED by scripts/build_logo_pack.py. Do not edit by hand; edit the",
        "// BANKS table there and rerun it.",
        f"// Source: {UPSTREAM_URL.removesuffix('.git')} at {UPSTREAM_SHA} (MIT).",
        "",
        "export interface BankLogoEntry {",
        "  /** Bank name to show, for example \"Punjab National Bank\". */",
        "  name: string;",
        "  /** Names this logo answers to; matched after normalizeBankName. */",
        "  aliases: readonly string[];",
        "  /** Path under the site root; the file is in public/. */",
        "  file: string;",
        "}",
        "",
        "export const BANK_LOGO_PACK = {",
    ]
    for key in sorted(BANKS):
        _, name, aliases = BANKS[key]
        alias_list = ", ".join(ts_string(a) for a in aliases)
        lines.append(f"  {key}: {{ name: {ts_string(name)}, aliases: [{alias_list}], "
                     f"file: '{PUBLIC_PREFIX}{key}.svg' }},")
    lines += [
        "} as const satisfies Record<string, BankLogoEntry>;",
        "",
        "export type BankLogoKey = keyof typeof BANK_LOGO_PACK;",
        "",
    ]
    return "\n".join(lines)


def render_manifest(sizes: dict[str, int]) -> str:
    lines = [
        "# Bank logo pack - provenance",
        "",
        "Generated by `python3 scripts/build_logo_pack.py` from",
        f"[auraveni/global-bank-logos]({UPSTREAM_URL.removesuffix('.git')}) at commit",
        f"`{UPSTREAM_SHA}` (MIT licence, see LICENSE.txt in this folder).",
        "Each SVG was checked against an allowlist and re-serialized: whitespace",
        "between elements removed, attributes rewritten, and plain decimals",
        f"rounded to {DECIMALS} places (path data with arcs and numbers in",
        "exponent form are left as upstream wrote them). Shapes are unchanged.",
        "",
        "| File | Bank | Upstream file | Bytes |",
        "| --- | --- | --- | --- |",
    ]
    for key in sorted(BANKS):
        src, name, _ = BANKS[key]
        lines.append(f"| `{key}.svg` | {name} | `{SRC_DIR}/{src}` | {sizes[key]} |")
    lines += [
        "",
        "The marks remain the property of the banks they identify. Balance",
        "Tracker shows them only to label the user's own accounts.",
        "",
    ]
    return "\n".join(lines)


def build(root: Path) -> dict[Path, bytes]:
    """Every output file and its bytes, keyed by absolute path."""
    files: dict[Path, bytes] = {}
    sizes: dict[str, int] = {}
    seen: dict[str, str] = {}
    for key, (src, name, aliases) in BANKS.items():
        if not KEY_RE.match(key) or not FILE_RE.match(src):
            fail(f"bad key or source name in BANKS: {key!r} -> {src!r}")
        for text in (name, *aliases):
            ts_string(text)
            norm = normalize_bank_name(text)
            if not norm:
                fail(f"{key}: alias {text!r} normalizes to nothing")
            if seen.get(norm, key) != key:
                fail(f"alias {text!r} of {key} collides with {seen[norm]}")
            seen[norm] = key
        data = sanitize_svg(source_file(root, f"{SRC_DIR}/{src}").read_bytes(), src)
        files[OUT_DIR / f"{key}.svg"] = data
        sizes[key] = len(data)
    licence = source_file(root, UPSTREAM_LICENSE).read_bytes()
    if b"MIT License" not in licence:
        fail("upstream LICENSE is no longer the MIT licence; review before shipping")
    files[OUT_DIR / "LICENSE.txt"] = licence
    files[OUT_DIR / "MANIFEST.md"] = render_manifest(sizes).encode("utf-8")
    files[TS_OUT] = render_ts().encode("utf-8")
    return files


def existing_outputs() -> set[Path]:
    found = {TS_OUT} if TS_OUT.exists() else set()
    if OUT_DIR.exists():
        found |= {p for p in OUT_DIR.iterdir()}
    return found


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--check", action="store_true",
                    help="compare with the committed pack and exit 1 if it differs")
    ap.add_argument("--source", type=Path,
                    help="an existing clean checkout of the upstream at the pinned commit")
    args = ap.parse_args()

    work = Path(tempfile.mkdtemp(prefix="bank-logo-pack-"))
    try:
        if args.source:
            root = args.source.resolve()
        else:
            log(f"Fetching {UPSTREAM_URL} at {UPSTREAM_SHA[:12]} ...")
            root = work / "upstream"
            fetch_pinned(root)
        verify_checkout(root)
        files = build(root)
    finally:
        shutil.rmtree(work, ignore_errors=True)

    stale = {p for p in existing_outputs() if p not in files}
    changed = [p for p, data in files.items() if not p.exists() or p.read_bytes() != data]
    if args.check:
        for p in sorted(changed) + sorted(stale):
            log(f"out of date: {p.relative_to(REPO_ROOT)}")
        if changed or stale:
            fail("the committed logo pack differs from what the script builds")
        log(f"Logo pack is up to date ({len(BANKS)} banks).")
        return

    for p in stale:
        if p.is_symlink() or not p.is_file():
            fail(f"{p} is not a regular file; remove it by hand")
        p.unlink()
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    TS_OUT.parent.mkdir(parents=True, exist_ok=True)
    for p, data in files.items():
        p.write_bytes(data)
    total = sum(len(d) for p, d in files.items() if p.suffix == ".svg")
    log(f"Wrote {len(BANKS)} logos ({total} bytes), LICENSE.txt, MANIFEST.md and "
        f"{TS_OUT.relative_to(REPO_ROOT)}; removed {len(stale)} stale files.")


if __name__ == "__main__":
    main()
