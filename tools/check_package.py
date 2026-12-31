#!/usr/bin/env python3
"""Benchmark package self-check (#09893 Electron 重构迁移): are the four required parts present and consistent?

Usage (from anywhere):
    python tools/check_package.py                # check + write package-report.json
    python tools/check_package.py --no-write     # check only, do not touch package-report.json

Four parts:
    1. task          task statement (TASK.md: 3 review rounds + non-goals + acceptance) + docs (baseline/repro)
                     + initial workspace (legacy Electron app: single main.js, nodeIntegration:true, renderer fs store,
                       repairs-v1.json; 24 legacy tests)
    2. solution      reference workspace (migrated: secure IPC contract/preload, repo sharded storage + atomic writes
                     + migration chain, audit, history undo/redo, importCsv, renderer store/views/render split)
                     + reference-solution.patch + DESIGN.md + BENCHMARKS.md
    3. verification  rubric (md/json) + independent verifier (checks.cjs + run_verifier.py) + goldens
                     + 9 discrimination variants (S1–S8 shortcut variants + ALT second correct implementation)
                     + reports (report.json 64/64, initial-report.json 33/64, discrimination-report.json ALL OK)
    4. provenance    README, SOURCES, LICENSE (MIT + AI training/eval/rewrite), THIRD-PARTY, UNIQUENESS,
                     tools, fixtures, reproducible logs, MANIFEST

Output
    stdout: one line per check group + summary line "4/4 parts present" (or "N/4 parts present"), then
            the MANIFEST.sha256 verification line when the manifest exists.
    file:   package-report.json (deterministic: no timestamps, sorted keys).

Exit code 0 iff all four parts are present/consistent (and the manifest verifies, if present).
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REPORT_NAME = "package-report.json"
MANIFEST_NAME = "MANIFEST.sha256"
EXCLUDED_DIRS = {"node_modules", "__pycache__", ".pytest_cache", ".git", ".venv", "venv",
                 ".work", ".tmp", "smoke-out", ".i07dbg", ".dbg"}
EXCLUDED_FILES = {MANIFEST_NAME, ".DS_Store", "Thumbs.db"}  # package-report.json IS covered by MANIFEST
EXCLUDED_SUFFIXES = {".pyc", ".pyo", ".db"}

EXPECTED_CHECK_IDS = (
    [f"A{i:02d}" for i in range(1, 9)]
    + [f"B{i:02d}" for i in range(1, 21)]
    + [f"C{i:02d}" for i in range(1, 9)]
    + ["R00"] + [f"R{i:02d}" for i in range(1, 25)]
    + ["S01", "S02", "S03"]
)
EXPECTED_INITIAL_FAILS = set(
    ["A01", "A02", "A03", "A04", "A05", "A06", "A08"]
    + ["B01"] + [f"B{i:02d}" for i in list(range(3, 13)) + list(range(14, 21))]
    + ["C02", "C03", "C04", "C05", "C06", "C07"]
)
VARIANT_IDS = ["ALT", "S1", "S2", "S3", "S4", "S5", "S6", "S7", "S8"]
LOGS_REQUIRED = [
    "initial-tests.log", "reference-tests.log",
    "smoke-initial.log", "smoke-initial.png", "smoke-reference.log", "smoke-reference.png",
    "verifier-initial.log", "verifier-reference.log", "discrimination.log", "clean-repro.log",
    "check_package.log",
]
INITIAL_FILES = [
    "package.json", "main.js",
    "renderer/index.html", "renderer/store.js", "renderer/app.js", "renderer/styles.css",
    "tests/legacy/behaviors.test.js", "tests/harness/boot.cjs", "scripts/smoke.js",
    "package-lock.json", ".gitignore", ".gitattributes", ".npmrc",
]
REFERENCE_EXTRA = [
    "preload.js", "shared/ipc-contract.js",
    "main/ipc/register.js", "main/domain/index.js",
    "main/store/repo.js", "main/store/history.js", "main/store/audit.js",
    "renderer/store.js", "renderer/views.js", "renderer/render.js",
]
GOLDEN_TESTS = ["tests/legacy/behaviors.test.js", "tests/harness/boot.cjs"]
CHANNELS = ["dashboard:summary", "buildings:list", "buildings:create", "buildings:update", "buildings:delete",
            "residents:list", "residents:create", "residents:update", "residents:delete",
            "tickets:list", "tickets:create", "tickets:update", "tickets:assign", "tickets:complete", "tickets:cancel",
            "inspections:list", "inspections:create",
            "data:migrate", "data:importCsv", "storage:info",
            "history:status", "history:undo", "history:redo", "history:list", "audit:list"]


class Check:
    def __init__(self, item, ok, detail=""):
        self.item, self.ok, self.detail = item, bool(ok), str(detail)[:240]

    def as_dict(self):
        return {"item": self.item, "ok": self.ok, "detail": self.detail}


def is_excluded(rel: Path) -> bool:
    if any(part in EXCLUDED_DIRS for part in rel.parts[:-1]):
        return True
    if rel.name in EXCLUDED_FILES or rel.suffix in EXCLUDED_SUFFIXES:
        return True
    return False


def package_files():
    out = []
    for p in ROOT.rglob("*"):
        if not p.is_file():
            continue
        rel = p.relative_to(ROOT)
        if is_excluded(rel):
            continue
        out.append(rel)
    out.sort(key=lambda r: r.as_posix())
    return out


def sha256_file(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def read_text(rel):
    p = ROOT / rel
    return p.read_text(encoding="utf-8", errors="replace") if p.is_file() else ""


def exists(rel):
    return (ROOT / rel).exists()


def load_json(rel):
    p = ROOT / rel
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        return None


# ---------------------------------------------------------------- part 1: task
def check_task():
    c = []
    t = read_text("task/TASK.md")
    c.append(Check("task/TASK.md exists with three review rounds + non-goals + acceptance",
                   bool(t) and all(k in t for k in ("第 1 轮", "第 2 轮", "第 3 轮", "非目标", "验收"))))
    c.append(Check("task/docs/baseline.md + repro.md", exists("task/docs/baseline.md") and exists("task/docs/repro.md")))
    init = "task/initial/"
    missing = [f for f in INITIAL_FILES if not exists(init + f)]
    c.append(Check("initial workspace files present (legacy Electron app)", not missing, "missing: " + ", ".join(missing)))
    try:
        pkg = json.loads(read_text(init + "package.json"))
        ok = (pkg.get("main") == "main.js" and "electron" in pkg.get("devDependencies", {})
              and "jsdom" in pkg.get("devDependencies", {}) and "test" in pkg.get("scripts", {}) and "smoke" in pkg.get("scripts", {}))
        c.append(Check("initial package.json: main=main.js + electron/jsdom + test/smoke scripts", ok))
    except Exception as e:
        c.append(Check("initial package.json parses", False, str(e)))
    minit = read_text(init + "main.js")
    c.append(Check("initial main.js is legacy: single file, nodeIntegration:true, contextIsolation:false, no preload",
                   "nodeIntegration: true" in minit and "contextIsolation: false" in minit and "preload" not in minit))
    lacks = [f for f in ("preload.js", "shared/ipc-contract.js", "main/store/repo.js", "main/domain/index.js") if exists(init + f)]
    c.append(Check("initial really lacks the migrated pieces (no preload.js / shared contract / main store / domain)",
                   not lacks, "unexpected in initial: " + ", ".join(lacks)))
    sstore = read_text(init + "renderer/store.js")
    c.append(Check("initial renderer store uses require('fs') directly on repairs-v1.json (legacy data layer)",
                   "require('fs')" in sstore and "repairs-v1.json" in sstore))
    tests = read_text(init + "tests/legacy/behaviors.test.js")
    lids = [f"L{i:02d}" for i in range(1, 25)]
    c.append(Check("initial tests/legacy/behaviors.test.js defines 24 legacy tests L01–L24",
                   all(("'" + lid) in tests for lid in lids)))
    rhtml = read_text(init + "renderer/index.html")
    c.append(Check("initial renderer has 5 views (dashboard/buildings/residents/tickets/inspections)",
                   all(('data-view="' + v + '"') in rhtml for v in ("dashboard", "buildings", "residents", "tickets", "inspections"))))
    return c


# ---------------------------------------------------------------- part 2: solution
def check_solution():
    c = []
    ref = "solution/reference/"
    missing = [f for f in INITIAL_FILES + REFERENCE_EXTRA if not exists(ref + f)]
    c.append(Check("reference workspace files present (migrated app: contract/preload/store/domain/renderer split)",
                   not missing, "missing: " + ", ".join(missing)))
    mref = read_text(ref + "main.js")
    c.append(Check("reference main.js: contextIsolation:true + nodeIntegration:false + preload",
                   "contextIsolation: true" in mref and "nodeIntegration: false" in mref and "preload" in mref))
    con = read_text(ref + "shared/ipc-contract.js")
    miss_ch = [ch for ch in CHANNELS if ("'" + ch + "'") not in con and ('"' + ch + '"') not in con]
    c.append(Check("shared/ipc-contract.js lists all 25 channels (17 legacy + 8 new)", not miss_ch, "missing: " + ", ".join(miss_ch)))
    pre = read_text(ref + "preload.js")
    c.append(Check("preload.js: contextBridge.exposeInMainWorld('repairs') + ipcRenderer.invoke + whitelist check",
                   "exposeInMainWorld('repairs'" in pre and "ipcRenderer.invoke" in pre and "ALL_CHANNELS" in pre))
    reg = read_text(ref + "main/ipc/register.js")
    c.append(Check("reference register.js: ipcMain.handle for every contract channel + validate + dispatch",
                   "ALL_CHANNELS.forEach" in reg and "ipcMain.handle" in reg and "contract.validate" in reg and "services.dispatch" in reg))
    same = True
    for rel in GOLDEN_TESTS:
        a = ROOT / "task/initial" / rel
        b = ROOT / "solution/reference" / rel
        g = ROOT / "verifier/goldens/tests" / Path(rel).name
        if not (a.exists() and b.exists() and g.exists() and sha256_file(a) == sha256_file(b) == sha256_file(g)):
            same = False
    c.append(Check("legacy tests + boot harness byte-identical across initial, reference and verifier goldens", same))
    pt = read_text("solution/reference-solution.patch")
    c.append(Check("solution/reference-solution.patch present and covers migrated files (heuristic)",
                   len(pt) > 4000 and "main/store/repo.js" in pt and "main/domain/index.js" in pt and "shared/ipc-contract.js" in pt and "--- " in pt,
                   f"bytes={len(pt)}"))
    d = read_text("solution/DESIGN.md")
    b = read_text("solution/BENCHMARKS.md")
    c.append(Check("solution/DESIGN.md present with contract/storage/migration/undo notes",
                   len(d) > 800 and all(k in d for k in ("契约", "分片", "迁移", "撤销"))))
    c.append(Check("solution/BENCHMARKS.md present with measured numbers incl. 64/64 and 33/64",
                   len(b) > 400 and "64/64" in b and "33/64" in b))
    return c


# ---------------------------------------------------------------- part 3: verification
def check_verification():
    c = []
    rj = load_json("rubric.json")
    rm = read_text("rubric.md")
    ok_rubric = False
    detail = ""
    if isinstance(rj, dict) and isinstance(rj.get("items"), list):
        items = rj["items"]
        cats = set(str(i.get("category", "")) for i in items)
        ids = [i.get("id") for i in items]
        ok_rubric = (len(items) >= 25 and len(set(ids)) == len(ids) and all(i.get("criterion") and i.get("method") and i.get("evidence") for i in items)
                     and len([x for x in cats if x]) >= 4)
        detail = f"items={len(items)} cats={sorted(cats)}"
    c.append(Check("rubric.json has >=25 yes/no items covering the 5 acceptance criteria with method+evidence", ok_rubric, detail))
    c.append(Check("rubric.md present and mirrors rubric.json (>1500 chars, mentions 是/否)",
                   len(rm) > 1500 and "是/否" in rm))
    need = ["verifier/run_verifier.py", "verifier/check_discrimination.py", "verifier/harness/lib.cjs", "verifier/harness/checks.cjs",
            "verifier/package.json", "verifier/goldens/tests/boot.cjs", "verifier/goldens/tests/behaviors.test.js",
            "verifier/report.json", "verifier/initial-report.json", "verifier/discrimination-report.json"]
    miss = [f for f in need if not exists(f)]
    c.append(Check("verifier core files + goldens + 3 reports present", not miss, "missing: " + ", ".join(miss)))
    vroot = ROOT / "verifier/variants"
    vids = []
    bad_variants = []
    if vroot.is_dir():
        for d in sorted(vroot.iterdir()):
            vj = d / "variant.json"
            if vj.is_file():
                try:
                    spec = json.loads(vj.read_text(encoding="utf-8"))
                except Exception:
                    bad_variants.append(d.name + ": bad json")
                    continue
                vids.append(spec.get("id"))
                for rel in (spec.get("files") or {}).values():
                    if not (d / rel).is_file():
                        bad_variants.append(f"{spec.get('id')}: missing file {rel}")
    c.append(Check("9 discrimination variants present (ALT + S1–S8) with variant.json + overlay files",
                   sorted(v for v in vids if v) == sorted(VARIANT_IDS) and not bad_variants, f"ids={sorted(v for v in vids if v)}; bad={bad_variants[:3]}"))
    rep = load_json("verifier/report.json")
    ok_ref = False
    det = ""
    if isinstance(rep, dict) and isinstance(rep.get("checks"), list):
        ids = sorted(x.get("id") for x in rep["checks"])
        ok_ref = (ids == sorted(EXPECTED_CHECK_IDS) and rep.get("total") == 64 and rep.get("passed") == 64 and rep.get("failed") == 0 and rep.get("overall") == "PASS")
        det = f"total={rep.get('total')} passed={rep.get('passed')} failed={rep.get('failed')}"
    c.append(Check("verifier/report.json: reference passes 64/64 with exact id set (A01–A08,B01–B20,C01–C08,R00–R24,S01–S03)", ok_ref, det))
    irep = load_json("verifier/initial-report.json")
    ok_ini = False
    det = ""
    if isinstance(irep, dict) and isinstance(irep.get("checks"), list):
        ids = sorted(x.get("id") for x in irep["checks"])
        failed = set(x["id"] for x in irep["checks"] if not x.get("ok"))
        ok_ini = (ids == sorted(EXPECTED_CHECK_IDS) and irep.get("total") == 64 and irep.get("passed") == 33 and irep.get("failed") == 31 and failed == EXPECTED_INITIAL_FAILS)
        det = f"total={irep.get('total')} passed={irep.get('passed')} failed={irep.get('failed')} failed_set_match={failed == EXPECTED_INITIAL_FAILS}"
    c.append(Check("verifier/initial-report.json: initial 33/64 with exact 31 designed failures", ok_ini, det))
    drep = load_json("verifier/discrimination-report.json")
    ok_d = False
    det = ""
    if isinstance(drep, dict) and isinstance(drep.get("variants"), list):
        vs = drep["variants"]
        ids = sorted(v.get("id") for v in vs)
        all_ok = all(v.get("ok") for v in vs)
        alt = [v for v in vs if v.get("id") == "ALT"]
        shorts = [v for v in vs if v.get("id") != "ALT"]
        alt_ok = len(alt) == 1 and alt[0].get("passed") == 64 and alt[0].get("failed") == 0
        shorts_ok = len(shorts) == 8 and all(v.get("expected_overall") == "FAIL" and v.get("failed", 0) >= 1 for v in shorts)
        ok_d = ids == sorted(VARIANT_IDS) and all_ok and alt_ok and shorts_ok and bool(drep.get("ok"))
        det = f"ids={ids} all_ok={all_ok} alt_ok={alt_ok} shorts_ok={shorts_ok}"
    c.append(Check("verifier/discrimination-report.json: ALT 64/64 PASS, S1–S8 each FAIL with must_fail hit", ok_d, det))
    chk = read_text("verifier/harness/checks.cjs")
    c.append(Check("verifier harness is black-box: checks.cjs requires only ./lib.cjs (never imports target modules)",
                   "require('./lib.cjs')" in chk and "solution/" not in chk and "task/initial" not in chk))
    return c


# ---------------------------------------------------------------- part 4: provenance
def check_provenance():
    c = []
    for f in ["README.md", "SOURCES.md", "THIRD-PARTY.md", "UNIQUENESS.md"]:
        c.append(Check(f"{f} present (>=400 chars)", exists(f) and len(read_text(f)) >= 400))
    lic = read_text("LICENSE")
    c.append(Check("LICENSE: MIT + explicit AI training / evaluation / rewriting permission",
                   "MIT" in lic and ("AI" in lic or "人工智能" in lic) and "训练" in lic and "评测" in lic and "改写" in lic))
    src = read_text("SOURCES.md")
    c.append(Check("SOURCES.md: original + synthetic data + no real data / credentials / PII",
                   "合成" in src and "原创" in src and ("无真实" in src or "不含真实" in src) and "MIT" in src))
    for f in ["fixtures/repairs-v1.sample.json", "fixtures/import-residents.csv", "fixtures/import-tickets.csv"]:
        c.append(Check(f"{f} present", exists(f)))
    for f in ["tools/check_package.py", "tools/make_manifest.py"]:
        c.append(Check(f"{f} present", exists(f)))
    logs = ROOT / "logs"
    missing = [f for f in LOGS_REQUIRED if not (logs / f).is_file()]
    c.append(Check("logs/: required raw logs + smoke PNGs present", not missing, "missing: " + ", ".join(missing)))
    lt_i = read_text("logs/initial-tests.log")
    lt_r = read_text("logs/reference-tests.log")
    c.append(Check("logs/initial-tests.log & reference-tests.log show 24 pass / 0 fail",
                   "pass 24" in lt_i and "fail 0" in lt_i and "pass 24" in lt_r and "fail 0" in lt_r))
    for name in ("initial", "reference"):
        sl = read_text(f"logs/smoke-{name}.log")
        sp = ROOT / "logs" / f"smoke-{name}.png"
        c.append(Check(f"logs/smoke-{name}.log: real Electron smoke exit=0, consoleErrors=0; PNG > 10KB",
                       "smoke: exit=0" in sl and "consoleErrors=0" in sl and sp.is_file() and sp.stat().st_size > 10000,
                       f"png={(sp.stat().st_size if sp.is_file() else 0)}B"))
    c.append(Check("logs/verifier-initial.log shows 33/64 and logs/verifier-reference.log shows 64/64",
                   "33/64" in read_text("logs/verifier-initial.log") and "64/64" in read_text("logs/verifier-reference.log")))
    c.append(Check("logs/discrimination.log shows ALL OK", "ALL OK" in read_text("logs/discrimination.log")))
    ck = read_text("logs/check_package.log")
    c.append(Check("logs/check_package.log: self-check evidence present (parts present + summary)",
                   len(ck) > 100 and "parts present" in ck))
    cr = read_text("logs/clean-repro.log")
    c.append(Check("logs/clean-repro.log: clean copy -> npm ci -> 24 pass x2 -> verifier 64/64 -> clean-repro: OK",
                   all(k in cr for k in ("npm ci", "pass 24", "64/64", "clean-repro: OK"))))
    return c


def manifest_check():
    mp = ROOT / MANIFEST_NAME
    if not mp.is_file():
        return False, "manifest: not present (run tools/make_manifest.py)", None
    files = package_files()
    exp = {rel.as_posix(): sha256_file(ROOT / rel) for rel in files}
    act = {}
    for ln in mp.read_text(encoding="utf-8").splitlines():
        if "  " in ln:
            h, rel = ln.split("  ", 1)
            act[rel] = h
    missing = sorted(set(exp) - set(act))
    extra = sorted(set(act) - set(exp))
    mism = sorted(k for k in set(exp) & set(act) if exp[k] != act[k])
    ok = not missing and not extra and not mism
    line = f"manifest: {'ok' if ok else 'MISMATCH'} ({len(files)} files, {len(missing)} missing, {len(extra)} extra, {len(mism)} mismatched)"
    if not ok:
        line += " :: " + "; ".join((missing + extra + mism)[:5])
    return ok, line, {"files": len(files), "missing": len(missing), "extra": len(extra), "mismatched": len(mism)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--no-write", action="store_true")
    args = ap.parse_args()

    parts = {}
    all_checks = []
    for key, fn, title in (("task", check_task, "1/4 task"), ("solution", check_solution, "2/4 solution"),
                           ("verification", check_verification, "3/4 verification"), ("provenance", check_provenance, "4/4 provenance")):
        checks = fn()
        ok = all(c.ok for c in checks)
        parts[key] = {"ok": ok, "checks": [c.as_dict() for c in checks]}
        passed = sum(1 for c in checks if c.ok)
        print(f"[{title}] {passed}/{len(checks)} checks {'OK' if ok else 'FAIL'}")
        for c in checks:
            if not c.ok:
                print(f"    - FAIL: {c.item}" + (f" :: {c.detail}" if c.detail else ""))
        all_checks.extend(checks)
    n_ok = sum(1 for p in parts.values() if p["ok"])
    print(f"{n_ok}/4 parts present")
    mok, mline, mstat = manifest_check()
    print(mline)

    report = {
        "package": "clawhunt-18906-b5-refactor-migrate-electron-09893",
        "policy": "b5-electron-refactor-migrate-09893-v1",
        "parts": parts,
        "summary": {"parts_present": n_ok, "parts_total": 4, "checks_total": len(all_checks),
                    "checks_passed": sum(1 for c in all_checks if c.ok),
                    "manifest": mstat},
    }
    rp = ROOT / REPORT_NAME
    if not args.no_write:
        rp.write_text(json.dumps(report, ensure_ascii=False, indent=1, sort_keys=True) + "\n", encoding="utf-8", newline="\n")
        print(f"wrote {REPORT_NAME}")
    ok_all = n_ok == 4 and (mok if (ROOT / MANIFEST_NAME).is_file() else True)
    return 0 if ok_all else 1


if __name__ == "__main__":
    sys.exit(main())
