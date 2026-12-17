#!/usr/bin/env python3
"""生成 macOS / Windows / Linux 统一的圆角满幅应用图标。

三个平台统一使用同一张圆角满幅母版（1024x1024，RADIUS_RATIO=0.225，四角透明）：
  * assets/icon-macos.png   1024，圆角满幅（macOS Dock / setIcon）
  * assets/icon.icns        macOS 打包用（仅 macOS 上通过 iconutil 生成）
  * assets/icon-linux.png   1024，圆角满幅（Linux freedesktop）
  * assets/icon.ico         16/24/32/48/64/128/256，圆角满幅（Windows）

不再给 macOS 单独缩进 824/1024 或烘焙投影——在新版 macOS 上额外留白只会让图标显得更小。
母版是 assets/icon.png（不覆盖）。

用法：
    python3 scripts/make-platform-icons.py
"""

from __future__ import annotations

import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

try:
    from PIL import Image, ImageDraw
except ImportError:  # pragma: no cover
    sys.exit('需要 Pillow：python3 -m pip install Pillow')

DESKTOP = Path(__file__).resolve().parent.parent
ASSETS = DESKTOP / 'assets'
SOURCE = ASSETS / 'icon.png'

# 全平台统一圆角比例：22.5%，四角 alpha=0。
RADIUS_RATIO = 0.225
SS = 4  # 蒙版超采样倍率，抗锯齿靠它

ICO_SIZES = (16, 24, 32, 48, 64, 128, 256)
ICNS_SIZES = (
    ('icon_16x16.png', 16),
    ('icon_16x16@2x.png', 32),
    ('icon_32x32.png', 32),
    ('icon_32x32@2x.png', 64),
    ('icon_128x128.png', 128),
    ('icon_128x128@2x.png', 256),
    ('icon_256x256.png', 256),
    ('icon_256x256@2x.png', 512),
    ('icon_512x512.png', 512),
    ('icon_512x512@2x.png', 1024),
)


def rounded(source: Image.Image, radius_ratio: float = RADIUS_RATIO) -> Image.Image:
    """把满幅方图裁成圆角满幅方图（保留原画布尺寸，四角变透明）。"""
    w, h = source.size
    radius = int(round(min(w, h) * radius_ratio))
    mask = Image.new('L', (w * SS, h * SS), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        (0, 0, w * SS - 1, h * SS - 1), radius=radius * SS, fill=255
    )
    mask = mask.resize((w, h), Image.LANCZOS)

    out = source.convert('RGBA').copy()
    out.putalpha(mask)
    return out


def build_icns(round_src: Image.Image, dest: Path) -> bool:
    iconutil = shutil.which('iconutil')
    if iconutil:
        with tempfile.TemporaryDirectory(prefix='plobi_icon_') as tmp:
            iconset = Path(tmp) / 'Plobi.iconset'
            iconset.mkdir()
            for filename, size in ICNS_SIZES:
                frame = round_src if size == round_src.size[0] else round_src.resize((size, size), Image.LANCZOS)
                frame.convert('RGBA').save(iconset / filename, 'PNG')
            proc = subprocess.run([iconutil, '-c', 'icns', str(iconset), '-o', str(dest)], capture_output=True, text=True)
            if proc.returncode == 0:
                return True
    round_src.convert('RGBA').save(dest, 'ICNS', sizes=[(s, s) for s in (16, 32, 64, 128, 256, 512, 1024)])
    return True


def verify_rounded_full_bleed(path: Path) -> None:
    im = Image.open(path).convert('RGBA')
    a = im.getchannel('A')
    w, h = im.size
    bbox = a.getbbox()
    if bbox != (0, 0, w, h):
        sys.exit(f'{path.name} 不是满幅（bbox={bbox}，期望 (0, 0, {w}, {h})）')
    for corner in ((0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1)):
        if a.getpixel(corner) != 0:
            sys.exit(f'{path.name} 的角 {corner} 不透明（{a.getpixel(corner)}），圆角没生效')


def main() -> int:
    if not SOURCE.exists():
        sys.exit(f'母版不存在：{SOURCE}')

    src = Image.open(SOURCE).convert('RGBA')
    if src.size[0] != src.size[1]:
        sys.exit(f'母版必须是正方形，实际 {src.size}')

    round_src = rounded(src)

    macos_png = ASSETS / 'icon-macos.png'
    linux_png = ASSETS / 'icon-linux.png'
    ico = ASSETS / 'icon.ico'
    icns = ASSETS / 'icon.icns'

    round_src.save(macos_png, 'PNG', optimize=True)
    round_src.save(linux_png, 'PNG', optimize=True)
    round_src.save(ico, 'ICO', sizes=[(s, s) for s in ICO_SIZES])

    outputs = [macos_png, linux_png, ico]
    icns_built = build_icns(round_src, icns)
    if icns_built:
        outputs.append(icns)

    for p in outputs:
        print(f'{p.relative_to(DESKTOP)}  {p.stat().st_size} B')

    for p in (macos_png, linux_png, ico):
        verify_rounded_full_bleed(p)

    print('全平台圆角满幅校验通过（bbox 满幅 + 四角 alpha=0）')
    if not icns_built:
        print('提示：未检测到 iconutil，跳过 icon.icns 生成（请在 macOS 上重跑以更新 .icns）')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
