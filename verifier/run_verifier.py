#!/usr/bin/env python3
"""#09893 物业报修与巡检台「重构迁移」— 独立判分器入口（64 项）。

用法（在题包根或任意目录）:
    python verifier/run_verifier.py --target task/initial       --out verifier/initial-report.json
    python verifier/run_verifier.py --target solution/reference --out verifier/report.json
调试用可选参数: --skip-npm-test  --no-smoke（正式结果不带这两个参数）

判分组成:
  - A01–A08  架构与安全（静态扫描 + 运行期暴露面/未知通道/坏 payload）
  - B01–B20  v1/v2/v3 新行为（分片存储/迁移/备份/回退/审计/导入/撤销重做/合并/上限/持久化）
  - C01–C08  一致性与边界（摘要一致、撤销后一致、存储计数、楼栋删除撤销、状态机、导入撤销、审计分页、迁移后持久化）
  - R00      既有测试与 harness 与包内 goldens 逐字节一致
  - R01–R24  在目标 workspace 实跑 `npm test`（24 项既有行为，解析 TAP）
  - S01      真实 Electron 启动冒烟（node scripts/smoke.js）
  - S02–S03  jsdom 黑盒启动（零 console 错误 + 视图）与性能预算（150 次 create < 8000ms）

判分器不修改被测源码（smoke 会在目标下写 smoke-out/，可用 SMOKE_OUT 指定临时目录）。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path

VERIFIER = Path(__file__).resolve().parent
PKG = VERIFIER.parent
GOLDENS = VERIFIER / 'goldens' / 'tests'
POLICY = 'b5-electron-refactor-migrate-09893-v1'
NODE = os.environ.get('NODE_BIN', 'node')

R_TITLES = {}


def _fill_titles():
    legacy_titles = [
        ('R01', 'L01 buildings:create 返回 BLD-0001 + 默认值并落库'),
        ('R02', 'L02 buildings:list 按 id 升序并支持 query 过滤'),
        ('R03', 'L03 buildings:update 更新字段并持久化'),
        ('R04', 'L04 buildings:delete 与 BUILDING_IN_USE 保护'),
        ('R05', 'L05 buildings:create 校验 name/floors'),
        ('R06', 'L06 residents:create 返回 RES-0001、role 默认 owner'),
        ('R07', 'L07 residents:list 过滤 buildingId 与 query'),
        ('R08', 'L08 residents:update 更新 phone/unit/role'),
        ('R09', 'L09 residents:delete 与 RESIDENT_HAS_TICKETS 保护'),
        ('R10', 'L10 residents:create 校验 name/phone/buildingId/role'),
        ('R11', 'L11 tickets:create 返回 TKT-0001、status=open、楼栋快照'),
        ('R12', 'L12 tickets:create 校验 resident/category/title/priority'),
        ('R13', 'L13 tickets:list 过滤与排序'),
        ('R14', 'L14 tickets:update 与 TICKET_CLOSED 保护'),
        ('R15', 'L15 tickets:assign 仅 open 可派单'),
        ('R16', 'L16 tickets:complete 仅 assigned 可完成'),
        ('R17', 'L17 tickets:cancel 与状态机'),
        ('R18', 'L18 inspections:create 返回 INS-0001、issueCount'),
        ('R19', 'L19 inspections:list 过滤与排序'),
        ('R20', 'L20 dashboard:summary 汇总计数'),
        ('R21', 'L21 持久化：重启后数据仍在且编号延续'),
        ('R22', 'L22 全新数据目录：空状态 + 未知通道 VALIDATION'),
        ('R23', 'L23 渲染器：标题、5 个视图 tab、默认总览'),
        ('R24', 'L24 渲染器：tab 切换与工单行渲染'),
    ]
    for rid, t in legacy_titles:
        R_TITLES[rid] = t + '（目标 workspace 实跑 npm test）'


_fill_titles()
R00_TITLE = '既有测试与 harness 与包内 goldens 逐字节一致（behaviors.test.js / boot.cjs）'
S01_TITLE = '真实 Electron 启动冒烟（node scripts/smoke.js：exit=0、PNG 非空、consoleErrors=0）'
GOLDEN_FILES = [
    ('tests/legacy/behaviors.test.js', 'behaviors.test.js'),
    ('tests/harness/boot.cjs', 'boot.cjs'),
]


def sha256_file(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def run(cmd, cwd, timeout=300, env=None):
    e = os.environ.copy()
    if env:
        e.update(env)
    try:
        p = subprocess.run(cmd, cwd=str(cwd), capture_output=True, text=True, timeout=timeout, encoding='utf-8', errors='replace', env=e)
        return p.returncode, (p.stdout or '') + (p.stderr or '')
    except subprocess.TimeoutExpired:
        return 124, 'TIMEOUT'
    except FileNotFoundError as exc:
        return 127, str(exc)


def parse_tap(out: str):
    """Return dict test_number -> bool from node --test TAP output."""
    res = {}
    for line in out.splitlines():
        line = line.strip()
        m = re.match(r'^(ok|not ok)\s+(\d+)\s+-\s+(.*)$', line)
        if m:
            ok = m.group(1) == 'ok'
            num = int(m.group(2))
            title = m.group(3)
            res[num] = (ok, title)
    return res


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--target', required=True)
    ap.add_argument('--out', default=None)
    ap.add_argument('--skip-npm-test', action='store_true')
    ap.add_argument('--no-smoke', action='store_true')
    args = ap.parse_args()

    target = Path(args.target).resolve()
    checks = []

    def add(cid, title, ok, evidence=''):
        checks.append({'id': cid, 'title': title, 'ok': bool(ok), 'evidence': str(evidence)[:600]})

    # 1) checks.cjs (A/B/C/S02/S03)
    tmp_out = Path(tempfile.mkstemp(prefix='v18906-', suffix='.json')[1])
    try:
        rc, out = run([NODE, str(VERIFIER / 'harness' / 'checks.cjs'), str(target), str(tmp_out)], cwd=PKG, timeout=900)
        if tmp_out.exists() and tmp_out.stat().st_size > 0:
            data = json.loads(tmp_out.read_text(encoding='utf-8'))
            for it in data:
                add(it['id'], it['title'], it['ok'], it.get('evidence', ''))
        else:
            add('CHECKS', 'checks.cjs failed to run', False, out[-400:])
    finally:
        try:
            tmp_out.unlink()
        except OSError:
            pass

    # 2) R00 golden byte-compare
    bad = []
    for rel, gname in GOLDEN_FILES:
        tp = target / rel
        gp = GOLDENS / gname
        if not tp.exists():
            bad.append(rel + ':missing')
            continue
        if not gp.exists():
            bad.append(gname + ':golden-missing')
            continue
        if sha256_file(tp) != sha256_file(gp):
            bad.append(rel + ':differs')
    add('R00', R00_TITLE, not bad, 'ok' if not bad else ','.join(bad))

    # 3) R01–R24: npm test via node --test
    if args.skip_npm_test:
        for i in range(1, 25):
            add('R%02d' % i, R_TITLES['R%02d' % i], False, 'skipped')
    else:
        rc, out = run([NODE, '--test', 'tests/legacy/behaviors.test.js'], cwd=target, timeout=300)
        tap = parse_tap(out)
        for i in range(1, 25):
            ok, title = tap.get(i, (False, ''))
            add('R%02d' % i, R_TITLES['R%02d' % i], ok, title[:200] if title else ('no TAP result (rc=%s)' % rc))
        if rc != 0:
            # 即使单项全 ok，退出码非 0 也视为失败（例如测试文件语法错）
            for c in checks:
                if c['id'].startswith('R') and c['id'] != 'R00' and c['ok']:
                    c['ok'] = False
                    c['evidence'] = (c.get('evidence') or '') + ' | npm test rc=' + str(rc)

    # 4) S01: real Electron smoke
    if args.no_smoke:
        add('S01', S01_TITLE, False, 'skipped')
    else:
        smoke_out = Path(tempfile.mkdtemp(prefix='v18906-smoke-'))
        env = {'SMOKE_OUT': str(smoke_out)}
        rc, out = run([NODE, 'scripts/smoke.js'], cwd=target, timeout=240, env=env)
        m = None
        for line in out.splitlines():
            mm = re.search(r'smoke: exit=(\d+) secs=([0-9.]+) marker=(\w+) shot=(\w+) png=(\d+) consoleErrors=(\d+)', line)
            if mm:
                m = mm
        if m:
            ex, secs, marker, shot, png, cerr = int(m.group(1)), m.group(2), m.group(3), m.group(4), int(m.group(5)), int(m.group(6))
            ok = (rc == 0 and ex == 0 and marker == 'true' and shot == 'true' and png > 1000 and cerr == 0)
            add('S01', S01_TITLE, ok, 'exit=%s secs=%s png=%s consoleErrors=%s rc=%s' % (ex, secs, png, cerr, rc))
        else:
            add('S01', S01_TITLE, False, 'no smoke line: ' + out[-300:])

    # 5) summary
    by_id = {c['id']: c for c in checks}
    total = len(checks)
    passed = sum(1 for c in checks if c['ok'])
    failed = [c['id'] for c in checks if not c['ok']]
    overall = 'PASS' if passed == total and total == 64 else 'FAIL'
    report = {
        'policy_version': POLICY,
        'target': os.path.relpath(str(target), str(PKG)).replace('\\', '/'),
        'generated_at_utc': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
        'total': total,
        'passed': passed,
        'failed': len(failed),
        'failed_ids': failed,
        'overall': overall,
        'checks': checks,
    }
    if args.out:
        outp = Path(args.out)
        outp.parent.mkdir(parents=True, exist_ok=True)
        outp.write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding='utf-8')
    print('== #09893 verifier: %d/%d PASS overall=%s target=%s' % (passed, total, overall, report['target']))
    if failed:
        print('   failed ids:', ','.join(failed))
    return 0 if overall == 'PASS' else 1


if __name__ == '__main__':
    sys.exit(main())
