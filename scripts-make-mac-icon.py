"""
Sync desktop icons (build/icons/*.png, icon.ico, icon.icns) and web/PWA icons
from the full-bleed 1024×1024 app icon master (`build/icon.png`), and the
standalone transparent logos (public/logo.png, website/assets/logo.png) and
browser-tab favicon (public/favicon-32.png) from the transparent mascot master
(`build/icon.src.png`).
"""
from pathlib import Path
import os
import shutil
import subprocess
import tempfile
from PIL import Image

SIZE = 1024
LOGO_SIZE = 512
LOGO_PADDING = 24
FAVICON_SIZE = 32

if not os.path.exists('build/icon.src.png'):
    raise SystemExit('[mac-icon] missing transparent mascot master: build/icon.src.png')
if not os.path.exists('build/icon.png'):
    raise SystemExit('[mac-icon] missing full-bleed app icon master: build/icon.png')


def fit_centered(img, size, padding=0):
    inner = size - padding * 2
    scale = inner / max(img.size)
    fitted = img.resize((round(img.width * scale), round(img.height * scale)), Image.LANCZOS)
    canvas = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    canvas.alpha_composite(fitted, dest=((size - fitted.width) // 2, (size - fitted.height) // 2))
    return canvas


# 1. Standalone transparent logo for in-app and website branding, and the
#    transparent browser-tab favicon.
cloud = Image.open('build/icon.src.png').convert('RGBA')
mascot = cloud.crop(cloud.getchannel('A').getbbox())
logo_canvas = fit_centered(mascot, LOGO_SIZE, LOGO_PADDING)
logo_canvas.save('public/logo.png', optimize=True)
if os.path.isdir('website/assets'):
    logo_canvas.save('website/assets/logo.png', optimize=True)
fit_centered(mascot, FAVICON_SIZE).save('public/favicon-32.png', optimize=True)
print('[mac-icon] wrote public/logo.png + website/assets/logo.png + public/favicon-32.png (transparent)')

# 2. Keep build/icon.png as a 1024×1024 opaque full-bleed square master.
master = Image.open('build/icon.png').convert('RGB')
if master.size != (SIZE, SIZE):
    master = master.resize((SIZE, SIZE), Image.LANCZOS)
    master.save('build/icon.png', optimize=True)

# 3. Desktop multi-size PNGs, Windows ICO, and macOS ICNS.
icons_dir = Path('build/icons')
icons_dir.mkdir(parents=True, exist_ok=True)
for sz in (16, 24, 32, 48, 64, 128, 256, 512, 1024):
    master.resize((sz, sz), Image.LANCZOS).save(icons_dir / f'{sz}x{sz}.png', optimize=True)

master.save(
    icons_dir / 'icon.ico',
    format='ICO',
    sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
)

if shutil.which('iconutil'):
    with tempfile.TemporaryDirectory() as tmp:
        iconset = Path(tmp) / 'Cumora.iconset'
        iconset.mkdir()
        slots = [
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
        ]
        for fname, px in slots:
            master.resize((px, px), Image.LANCZOS).save(iconset / fname)
        subprocess.run(['iconutil', '-c', 'icns', str(iconset), '-o', str(icons_dir / 'icon.icns')], check=True)
    print('[mac-icon] built build/icons/*.png, icon.ico, and icon.icns')
else:
    print('[mac-icon] built build/icons/*.png and icon.ico (iconutil unavailable outside macOS)')

# 4. Web/PWA icon derivatives from the full-bleed master.
master.resize((512, 512), Image.LANCZOS).save('public/icon.png', optimize=True)
icon_192 = master.resize((192, 192), Image.LANCZOS)
icon_192.save('public/icon-192.png', optimize=True)
if os.path.isdir('website/assets'):
    icon_192.save('website/assets/icon-192.png', optimize=True)
print('[mac-icon] synced web/PWA icons from build/icon.png')
