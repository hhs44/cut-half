#!/usr/bin/env python3
"""taptap-apply-materials.py — 按字节冻结纪律把定稿素材写入 TapTap app 字段。

流水线（与 docs/compliance/TapTap-素材替换清单.md 4.5 一一对应）：

  步骤 0  核对 rev/path/sha256（交付说明给的 sha256 必须命中）
  步骤 1  从 git blob 导出定稿字节到 WORKDIR（不用工作区文件）
  步骤 2  上传取 assetId / videoId（图片按 icon→banner→square→screenshots 顺序）
  步骤 3  现读 get-module 取 expected / old_value
  步骤 4  生成 changes.json → dry-run
  步骤 5  --apply 才真写（同一幂等键），随后跑复核

纪律（不可放宽）：
  · 导出字节只来自 git（git show <rev>:<path>）；工作区文件一律不读
  · 上传前复验 sha256 与交付说明一致，不一致立即停
  · 每条 change 必须带 expected（未填字段用 null）与 old_value（replace_one）
  · 绝不使用 force=true
  · 失败重试必须用同一幂等键（换 key 重投 replace_one 会 400）
  · 本脚本永不调用 submit-review / withdraw / 任何审核动作

用法：
  # 只演练到 dry-run（安全，不写任何东西）
  python3 taptap-apply-materials.py --rev <commit|branch> --assets assets.json

  # no-op 演练：不需素材，用当前字段现值当 value，验证 payload 生成与 dry-run
  python3 taptap-apply-materials.py --noop

  # 真写（需显式 --apply）
  python3 taptap-apply-materials.py --rev <commit|branch> --assets assets.json --apply

**只写指定字段**：写入范围 = `--assets` 里列出的键，一一对应，不会多写也不会重传别的。
本脚本按 assets.json 的键驱动，不存在「默认全写」；想只换两个宣传图位，就只列这两个键：

  # 第二批：只换 banner_4 + square_promo_image，icon / screenshots / gameplay_demo_video 不参与
  cat > /tmp/assets-batch2.json <<'JSON'
  {
    "banner_4":          {"path": "docs/art/promo-v2/promo_landscape_v3_a2.png", "sha256": "<sha>"},
    "square_promo_image":{"path": "docs/art/promo-v2/promo_square_v3_a2.png",    "sha256": "<sha>"}
  }
  JSON
  python3 taptap-apply-materials.py --rev <promo-commit> --assets /tmp/assets-batch2.json

列出的键才会被上传与写入；未列出的字段既不读也不改。`expected` 一律现读服务端现值，
`replace_one` 必带 `old_value`，数组用 `op:"replace"`，不使用 force。
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

APP_ID = 1198434
DEV_ID = 596287
WORKDIR = Path("/tmp/taptap-final")

# 写入幂等键**按批换新**：同 key 重放返回首次结果 → 旧键会被静默吞掉（不报错但新值不生效）。
# 第一批（5 截图 + 录屏）已用过 IDEM_WRITE；第二批（宣传图 v3）已用过 IDEM_WRITE_BATCH2。
# 第三批（宣传图 v4，排版/构图层返工）必须用新键 —— 绝不复用前两批的键。
IDEM_WRITE = "cuthalfA-v3-save-materials-20261224"
IDEM_WRITE_BATCH2 = "cuthalfA-v3-save-promos-20261224"
IDEM_WRITE_BATCH3 = "cuthalfA-v3-save-promos-v4-20261224"
IDEM_UPLOAD = {
    "icon": "cuthalfA-v3-icon",
    "banner_4": "cuthalfA-v3-banner",
    "square_promo_image": "cuthalfA-v3-square",
    "screenshots": "cuthalfA-v3-shots",
    "gameplay_demo_video": "cuthalfA-v3-video-gameplay",
}
# 上传幂等键**同样按批换新**：同 key 重放不会重复上传，而是**返回上一次的 assetId** →
# 第三批若复用第二批的上传键，就会拿到旧图的 assetId，把旧图写回字段（极隐蔽）。
IDEM_UPLOAD_BATCH3 = {
    "banner_4": "cuthalfA-v3-upload-promo-landscape-v4-20261224",
    "square_promo_image": "cuthalfA-v3-upload-promo-square-v4-20261224",
}

# 上一批落到服务端的 assetId —— 上传后必须与它不同（相同 = 上传键被复用或传了旧字节）
PRIOR_ASSET_ID = {
    "banner_4": "1681239",                 # 第二批（宣传图 v3）
    "square_promo_image": "1681243",       # 第二批（宣传图 v3）
    "gameplay_demo_video": "6329980",     # 第一批（录屏）
}

# 字段 → (模块, 数组?, 官方 rule)
FIELD_SPEC = {
    "icon": ("basic-info", False, "icon"),
    "banner_4": ("assets-upload", False, "header_banner"),
    "square_promo_image": ("assets-upload", False, "square_promo_image"),
    "screenshots": ("assets-upload", True, "screenshot"),
    "gameplay_demo_video": ("assets-upload", False, None),
}


def run(cmd: list[str], cwd: Path | None = None) -> tuple[int, str, str]:
    p = subprocess.run(cmd, cwd=str(cwd) if cwd else None, capture_output=True, text=True)
    return p.returncode, p.stdout, p.stderr


def cli(args: list[str], cwd: Path | None = None, allow_fail: bool = False) -> dict:
    rc, out, err = run(["taptap-cli", *args], cwd=cwd)
    if rc != 0 and not allow_fail:
        raise SystemExit(f"命令失败 rc={rc}: {' '.join(args)}\n{out}\n{err}")
    try:
        return json.loads(out) if out.strip() else {}
    except json.JSONDecodeError:
        if allow_fail:
            return {}
        raise SystemExit(f"非 JSON 输出: {' '.join(args)}\n{out[:800]}")


def _raw_blob(rev: str, path: str) -> bytes:
    p = subprocess.run(["git", "cat-file", "blob", f"{rev}:{path}"], capture_output=True)
    if p.returncode != 0:
        raise SystemExit(f"git blob 不存在: {rev}:{path}")
    return p.stdout


def sha256_bytes(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def sha256_file(p: Path) -> str:
    h = hashlib.sha256()
    with p.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def git_blob_sha256(rev: str, path: str) -> str:
    """git blob 的字节 sha256（与 git cat-file blob 一致）。"""
    return sha256_bytes(_raw_blob(rev, path))


def export_from_git(rev: str, path: str, dest_name: str, subdir: str | None = None) -> Path:
    """步骤 1：从 git blob 导出（字节无损）。"""
    base = WORKDIR / subdir if subdir else WORKDIR
    base.mkdir(parents=True, exist_ok=True)
    dest = base / dest_name
    dest.write_bytes(_raw_blob(rev, path))
    return dest


def check_expected_sha(rev: str, path: str, expect_sha: str | None) -> str:
    """步骤 0：交付说明给的 sha256 必须与 git blob 一致，否则停。"""
    actual = git_blob_sha256(rev, path)
    if expect_sha and actual != expect_sha:
        raise SystemExit(
            f"sha256 不一致，停：{rev}:{path}\n  交付说明 {expect_sha}\n  git blob  {actual}"
        )
    return actual


def validate_images(files: list[Path], rule: str) -> None:
    """官方规格校验（只做规格层，不代替机审）。

    ⚠️ 截图规则带 count_range → **必须整批（目录）校验**；逐张会误报
    「at least 3 image files are required; found 1」，而 candidates[].valid 仍为 true。
    """
    if rule == "screenshot":
        d = files[0].parent
        manifest = d.parent / f".validate-{rule}.json"
        cli([
            "asset-library", "+ai-image-validate", d.name,
            "--rule", rule, "--manifest", manifest.name, "--json",
        ], cwd=d.parent, allow_fail=True)
        m = json.loads(manifest.read_text()) if manifest.exists() else {}
        cands = m.get("candidates", [])
        ok = [c for c in cands if c.get("valid")]
        print(f"  [validate 整批 {d.name}/] valid={m.get('valid')} 候选 {len(cands)} 张，"
              f"其中 valid {len(ok)} 张；errors={m.get('errors')}")
        manifest.unlink(missing_ok=True)
        if cands and not ok:
            raise SystemExit("截图整批校验无一张 valid，停")
        return
    for f in files:
        manifest = f.parent / f".validate-{f.stem}.json"
        cli([
            "asset-library", "+ai-image-validate", f.name,
            "--rule", rule, "--manifest", manifest.name, "--json",
        ], cwd=f.parent, allow_fail=True)
        m = json.loads(manifest.read_text()) if manifest.exists() else {}
        cands = m.get("candidates", [])
        print(f"  [validate] {f.name}: valid={m.get('valid')} "
              f"候选 valid={sum(1 for c in cands if c.get('valid'))} errors={m.get('errors')}")
        manifest.unlink(missing_ok=True)
        if cands and not any(c.get("valid") for c in cands):
            raise SystemExit(f"{f.name} 校验不通过，停")


# 服务端 image_spec 带 aspect_ratio —— 比例不符即判不合格，所以必须是**精确**尺寸，
# 不是「≥下限」即可。宣传图：banner_4 = 16:9 精确 1920×1080；square = 1:1 精确 1440×1440。
EXACT_SIZE = {
    "icon": (512, 512),
    "banner_4": (1920, 1080),
    "square_promo_image": (1440, 1440),
    "screenshots": (1440, 2560),
    "gameplay_demo_video": (720, 1280),
}


def assert_exact_size(field_id: str, path: Path) -> None:
    """上传前断言尺寸精确匹配；aspect_ratio 不符会被服务端判不合格。"""
    want = EXACT_SIZE.get(field_id)
    if not want:
        return
    if path.suffix.lower() == ".mp4":
        rc, out, _ = run(["ffprobe", "-v", "error", "-select_streams", "v:0",
                          "-show_entries", "stream=width,height", "-of", "csv=p=0", str(path)])
        if rc != 0:
            raise SystemExit(f"ffprobe 读不到 {path}")
        got = tuple(int(x) for x in out.strip().split(",")[:2])
    else:
        from PIL import Image
        with Image.open(path) as im:
            got = (im.width, im.height)
    if got != want:
        raise SystemExit(
            f"{field_id} 尺寸必须**精确** {want[0]}×{want[1]}（aspect_ratio 不符会被判不合格），"
            f"实际 {got[0]}×{got[1]} —— 停，不上传"
        )
    print(f"  [size] {path.name} {got[0]}×{got[1]} ✓")


def upload_image(app_id: int, dev_id: int, path: Path, idem: str) -> dict:
    """步骤 2：上传取 assetId（顶层 data 里取 assetId / url / info）。"""
    out = cli([
        "upload", path.name,
        "--app-id", str(app_id), "--dev-id", str(dev_id),
        "--idempotency-key", idem, "--yes", "--json",
    ], cwd=path.parent)
    data = out.get("data", {})
    if not data.get("assetId"):
        raise SystemExit(f"上传未返回 assetId: {json.dumps(out, ensure_ascii=False)[:600]}")
    return data


def assert_upload_fingerprint(field_id: str, data: dict, blob_sha256: str, blob_size: int,
                             prior_asset_id: str | None = None) -> None:
    """上传后三项核对，任何一项不符就停下（绝不进入写入）。

    ① sha256：导出字节必须等于 commit 里那张图的 sha256（不能只信文件名）
    ② assetId：必须 ≠ 上一批的值 —— 相等说明上传幂等键被复用或传了旧字节
       （表现是 ok=true、字段被写成旧图，极隐蔽）
    ③ info 五项：info.size 必须等于 git blob 的字节数
    """
    got_id = str(data.get("assetId") or "")
    info = data.get("info") or {}
    got_size = info.get("size")
    problems = []
    if prior_asset_id and got_id == str(prior_asset_id):
        problems.append(f"assetId 与上一批相同（{got_id}）→ 上传幂等键被复用或传了旧字节")
    if got_size is not None and int(got_size) != int(blob_size):
        problems.append(f"info.size={got_size} ≠ git blob 字节数 {blob_size}")
    if not got_id:
        problems.append("服务端未返回 assetId")
    print(f"  [核对] {field_id}: sha256={blob_sha256}")
    print(f"  [核对] {field_id}: assetId={got_id}"
          + (f"（≠ 上一批 {prior_asset_id} ✅）"
             if prior_asset_id and got_id and got_id != str(prior_asset_id) else ""))
    print(f"  [核对] {field_id}: info={json.dumps(info, ensure_ascii=False, sort_keys=True)}"
          f"（size 应 = blob {blob_size}）")
    if problems:
        raise SystemExit(f"❌ 上传后核对不通过，**不写入**：\n   - " + "\n   - ".join(problems))


def upload_video(app_id: int, dev_id: int, path: Path, idem: str) -> int:
    out = cli([
        "upload-video", path.name,
        "--app-id", str(app_id), "--dev-id", str(dev_id),
        "--scene", "gameplay_demo_video",
        "--idempotency-key", idem, "--yes", "--json",
    ], cwd=path.parent)
    data = out.get("data", {})
    vid = data.get("videoId")
    if not isinstance(vid, int):
        raise SystemExit(f"上传未返回 videoId: {json.dumps(out, ensure_ascii=False)[:600]}")
    return vid


def read_module(module_id: str) -> dict:
    """步骤 3：现读字段现值（expected / old_value 一律取服务端当前值）。"""
    out = cli([
        "app", "get-module",
        "--app-id", str(APP_ID), "--dev-id", str(DEV_ID),
        "--data", json.dumps({"module_id": module_id}), "--json",
    ])
    data = out.get("data", {})
    res = data.get("result", data)
    fields = res.get("fields", res)
    return fields if isinstance(fields, dict) else {}


def field_current(fields: dict, field_id: str):
    f = fields.get(field_id)
    if f is None:
        return None
    if isinstance(f, dict):
        if "current_value" in f:
            return f["current_value"]
        return f.get("value")
    return f


INFO_KEYS = ("format", "width", "height", "size", "image_ave")


def assert_readback(values: dict) -> None:
    """写入后读回核对：字段现值必须等于本次写入的值，否则停下并打印原文。

    服务端 current_value **不含 assetId**（实测只有 url + info）→ 用 url 精确串 + info 指纹锁定，
    url 是内容哈希文件名（img-tc.tapimg.com/market/images/<hash>.png），不同批次必然不同。
    """
    fields_assets = read_module("assets-upload")
    fields_basic = read_module("basic-info")
    problems = []
    for field_id, v in values.items():
        module, _, _ = FIELD_SPEC[field_id]
        fields = fields_basic if module == "basic-info" else fields_assets
        cur = field_current(fields, field_id)
        if cur is None:
            problems.append(f"{field_id}: 读回时字段不存在")
            continue
        if field_id == "gameplay_demo_video":
            ok = str(cur) == str(v)
            print(f"  [读回] {field_id}: 现值={cur}  本次写入={v}  {'✅' if ok else '❌'}")
        else:
            cur = cur or {}
            cur_url, want_url = cur.get("url"), v.get("url")
            cur_info = cur.get("info") or {}
            want_info = v.get("info") or {}
            ok = cur_url == want_url and all(
                cur_info.get(k) == want_info.get(k) for k in INFO_KEYS
            )
            print(f"  [读回] {field_id}: 现值 url={cur_url}")
            print(f"          本次写入 url={want_url}")
            print(f"          info 现值={json.dumps(cur_info, ensure_ascii=False, sort_keys=True)}")
            print(f"          info 本次={json.dumps(want_info, ensure_ascii=False, sort_keys=True)}  {'✅' if ok else '❌'}")
        if not ok:
            problems.append(f"{field_id}: 读回值与本次写入不一致")
    if problems:
        raise SystemExit(
            "❌ 写入后读回核对不通过（**写入已发生** → 立刻把上面的原文贴给队长，别自行重写）：\n   - "
            + "\n   - ".join(problems)
        )


def build_changes(values: dict, fields_basic: dict, fields_assets: dict) -> list[dict]:
    changes = []
    for field_id, value in values.items():
        module, is_arr, _ = FIELD_SPEC[field_id]
        fields = fields_basic if module == "basic-info" else fields_assets
        current = field_current(fields, field_id)
        expected = current
        if field_id == "screenshots":
            changes.append({
                "field_id": field_id, "op": "replace",
                "expected": current, "value": value,
            })
        else:
            changes.append({
                "field_id": field_id, "op": "replace_one",
                "expected": expected, "old_value": current, "value": value,
            })
    return changes


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--rev", help="git rev（commit sha 或分支名）")
    ap.add_argument("--assets", help="JSON：{field_id: {path, sha256?}}；screenshots 用 {files:[{path,sha256?}],}")
    ap.add_argument("--preloaded", help="JSON 文件：{field_id: {url, info, assetId}} —— 已上传完时用；跳过上传，只做现读 expected → 生成 changes → dry-run（→ 写入）")
    ap.add_argument("--upload-idem", help="JSON 文件：{field_id: 幂等键} —— 覆盖上传幂等键（跨批必须换新）")
    ap.add_argument("--upload-idem-batch3", action="store_true", help="用内置的第三批上传键 IDEM_UPLOAD_BATCH3")
    ap.add_argument("--prior-asset-id", help="JSON 文件：{field_id: 上一批 assetId} —— 覆盖内置 PRIOR_ASSET_ID（上传后必须 ≠ 它）")
    ap.add_argument("--apply", action="store_true", help="真写（默认只到 dry-run）")
    ap.add_argument("--noop", action="store_true", help="演练：用现值当 value，不需素材")
    ap.add_argument("--idem", default=IDEM_WRITE,
                    help="写入幂等键。**每批新变更必须换新键**（同 key 重放返回首次结果 → "
                         "旧键会被静默吞掉）；**同一次失败重试必须用同一键**。第二批用 "
                         f"{IDEM_WRITE_BATCH2}")
    args = ap.parse_args()

    # 上传幂等键与「上一批 assetId」两套覆盖
    upload_idem: dict = {}
    if args.upload_idem_batch3:
        upload_idem.update(IDEM_UPLOAD_BATCH3)
    if args.upload_idem:
        upload_idem.update(json.loads(Path(args.upload_idem).read_text()))
    prior_asset_id: dict = dict(PRIOR_ASSET_ID)
    if args.prior_asset_id:
        prior_asset_id.update(json.loads(Path(args.prior_asset_id).read_text()))

    if WORKDIR.exists() and not args.noop:
        shutil.rmtree(WORKDIR)
    WORKDIR.mkdir(parents=True, exist_ok=True)

    uploads: dict = {}

    if args.noop:
        print("[noop] 用当前字段现值当 value，只验证 payload 生成与 dry-run")
        values = {f: field_current(read_module(FIELD_SPEC[f][0]), f) for f in FIELD_SPEC}
        uploads = {}
    else:
        if args.preloaded:
            # 已上传完的批次：直接用上传返回的 url/info/assetId，不重复上传
            pre = json.loads(Path(args.preloaded).read_text())
            values = {k: v for k, v in pre.items() if k in FIELD_SPEC}
            for field_id, v in values.items():
                print(f"  [preloaded] {field_id} → assetId={v.get('assetId')} url=…{str(v.get('url'))[-24:]}")
        elif not args.rev or not args.assets:
            raise SystemExit("需要 --rev 与 --assets，或 --preloaded（已上传），或用 --noop 演练")
        spec = json.loads(Path(args.assets).read_text()) if args.assets else {}
        values = values if args.preloaded else {}
        for field_id, entry in spec.items():
            module, is_arr, rule = FIELD_SPEC[field_id]
            if field_id == "screenshots":
                files = []
                for i, item in enumerate(entry["files"]):
                    rev_path, sha = item["path"], item.get("sha256")
                    actual = check_expected_sha(args.rev, rev_path, sha)
                    dest = export_from_git(args.rev, rev_path, f"shot-{i + 1:02d}{Path(rev_path).suffix}",
                                           subdir="shots")
                    if sha256_file(dest) != actual:
                        raise SystemExit(f"导出后 sha256 变化：{rev_path}")
                    files.append(dest)
                validate_images(files, rule)
                infos = []
                for i, f in enumerate(files):
                    assert_exact_size("screenshots", f)
                    data = upload_image(APP_ID, DEV_ID, f, f"{IDEM_UPLOAD['screenshots']}-{i + 1}")
                    infos.append({"url": data.get("url"), "info": data.get("info"),
                                  "assetId": data.get("assetId")})
                    print(f"  [upload] {f.name} → assetId={data.get('assetId')}")
                values["screenshots"] = infos
            elif field_id == "gameplay_demo_video":
                rev_path, sha = entry["path"], entry.get("sha256")
                check_expected_sha(args.rev, rev_path, sha)
                dest = export_from_git(args.rev, rev_path, f"video{Path(rev_path).suffix}")
                assert_exact_size("gameplay_demo_video", dest)
                vid = upload_video(APP_ID, DEV_ID, dest, IDEM_UPLOAD["gameplay_demo_video"])
                print(f"  [upload] {dest.name} → videoId={vid}")
                values["gameplay_demo_video"] = vid
            else:
                rev_path, sha = entry["path"], entry.get("sha256")
                actual = check_expected_sha(args.rev, rev_path, sha)
                dest = export_from_git(args.rev, rev_path, f"{field_id}{Path(rev_path).suffix}")
                if sha256_file(dest) != actual:
                    raise SystemExit(f"导出后 sha256 变化：{rev_path}")
                validate_images([dest], rule)
                assert_exact_size(field_id, dest)
                idem = upload_idem.get(field_id) or IDEM_UPLOAD[field_id]
                data = upload_image(APP_ID, DEV_ID, dest, idem)
                print(f"  [upload] {dest.name} → assetId={data.get('assetId')}（幂等键 {idem}）")
                assert_upload_fingerprint(field_id, data, actual, dest.stat().st_size,
                                          prior_asset_id.get(field_id))
                values[field_id] = {"url": data.get("url"), "info": data.get("info"),
                                    "assetId": data.get("assetId")}

    fields_basic = read_module("basic-info")
    fields_assets = read_module("assets-upload")
    changes = build_changes(values, fields_basic, fields_assets)

    payload = {"app_id": APP_ID, "changes": changes}
    changes_path = WORKDIR / "changes.json"
    changes_path.write_text(json.dumps(payload, ensure_ascii=False, indent=1))
    print(f"[payload] {changes_path}")

    # 注意：--data @file 的路径必须落在 cwd 内 → cwd=WORKDIR + 相对文件名
    rc, out, err = run([
        "taptap-cli", "app", "save-changes",
        "--app-id", str(APP_ID), "--dev-id", str(DEV_ID),
        "--data", "@changes.json", "--idempotency-key", args.idem,
        "--dry-run", "--json",
    ], cwd=WORKDIR)
    print(f"[dry-run] rc={rc}")
    print(out[:2000] or err[:2000])

    if not args.apply:
        print("[停] 未加 --apply —— 没有写入任何东西。确认后再加 --apply。")
        return

    if rc != 0:
        raise SystemExit("dry-run 失败，先排查；不要直接加 --apply")

    rc, out, err = run([
        "taptap-cli", "app", "save-changes",
        "--app-id", str(APP_ID), "--dev-id", str(DEV_ID),
        "--data", "@changes.json", "--idempotency-key", args.idem,
        "--yes", "--json",
    ], cwd=WORKDIR)
    print(f"[write] rc={rc}")
    print(out[:3000] or err[:3000])
    if rc != 0:
        raise SystemExit(
            "写入失败：**用同一幂等键重试**（换 key 重投 replace_one 会 400）；"
            "若 400 且怀疑跨模块被拒 → 拆 basic-info 与 assets-upload 两笔，各用独立幂等键"
        )
    # 写入后读回核对（url + info 指纹）：不一致立刻停并打印原文，贴给队长
    assert_readback(values)


if __name__ == "__main__":
    main()
