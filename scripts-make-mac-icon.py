"""
Sync desktop icons (build/icons/*.png, icon.ico, icon.icns) and web/PWA icons
from the full-bleed 1024×1024 app icon master (`build/icon.png`), and the
standalone transparent logos (public/logo.png, website/assets/logo.png) from
the transparent mascot master (`build/icon.src.png`). The favicons and the
menu-bar templates are drawn as SVG; scripts-gen-small-icons.mjs renders them.
The macOS icons, icon.icns and the Dock's build/icon-mac.png, have the shape of
a Mac app icon drawn in; every other icon is the full square.
"""
from pathlib import Path
import os
import shutil
import subprocess
import tempfile
from PIL import Image, ImageDraw, ImageFilter

SIZE = 1024
# The tile and the shadow macOS 26 draws for an app icon on a 1024px canvas.
MAC_TILE = 824
MAC_RADIUS = 216
MAC_SHADOW_OFFSET = 8
MAC_SHADOW_BLUR = 16
MAC_SHADOW_ALPHA = 61
LOGO_SIZE = 512
LOGO_PADDING = 24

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


# 1. Standalone transparent logo for in-app and website branding.
cloud = Image.open('build/icon.src.png').convert('RGBA')
mascot = cloud.crop(cloud.getchannel('A').getbbox())
logo_canvas = fit_centered(mascot, LOGO_SIZE, LOGO_PADDING)
logo_canvas.save('public/logo.png', optimize=True)
if os.path.isdir('website/assets'):
    logo_canvas.save('website/assets/logo.png', optimize=True)
print('[mac-icon] wrote public/logo.png + website/assets/logo.png (transparent)')

# 2. Keep build/icon.png as a 1024×1024 opaque full-bleed square master.
master = Image.open('build/icon.png').convert('RGB')
if master.size != (SIZE, SIZE):
    master = master.resize((SIZE, SIZE), Image.LANCZOS)
    master.save('build/icon.png', optimize=True)

# 3. The master in the shape of a Mac app icon, for the images macOS shows as they
# are: the one the running app gives the Dock and, before macOS 26, the ICNS.
inset = (SIZE - MAC_TILE) // 2
corners = Image.new('L', (MAC_TILE * 4, MAC_TILE * 4), 0)
ImageDraw.Draw(corners).rounded_rectangle((0, 0, MAC_TILE * 4 - 1, MAC_TILE * 4 - 1), MAC_RADIUS * 4, fill=255)
corners = corners.resize((MAC_TILE, MAC_TILE), Image.LANCZOS)
tile = master.resize((MAC_TILE, MAC_TILE), Image.LANCZOS)
tile.putalpha(corners)
shadow = Image.new('L', (SIZE, SIZE), 0)
shadow.paste(corners.point(lambda a: a * MAC_SHADOW_ALPHA // 255), (inset, inset + MAC_SHADOW_OFFSET))
mac_icon = Image.new('RGBA', (SIZE, SIZE), (0, 0, 0, 0))
mac_icon.putalpha(shadow.filter(ImageFilter.GaussianBlur(MAC_SHADOW_BLUR)))
mac_icon.alpha_composite(tile, (inset, inset))
mac_icon.save('build/icon-mac.png', optimize=True)

# 4. Desktop multi-size PNGs, Windows ICO, and macOS ICNS.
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
            mac_icon.resize((px, px), Image.LANCZOS).save(iconset / fname)
        subprocess.run(['iconutil', '-c', 'icns', str(iconset), '-o', str(icons_dir / 'icon.icns')], check=True)
    print('[mac-icon] built build/icons/*.png, icon.ico, and icon.icns')
else:
    print('[mac-icon] built build/icons/*.png and icon.ico (iconutil unavailable outside macOS)')

# 5. Web/PWA icon derivatives from the full-bleed master.
master.resize((512, 512), Image.LANCZOS).save('public/icon.png', optimize=True)
icon_192 = master.resize((192, 192), Image.LANCZOS)
icon_192.save('public/icon-192.png', optimize=True)
if os.path.isdir('website/assets'):
    icon_192.save('website/assets/icon-192.png', optimize=True)
print('[mac-icon] synced web/PWA icons from build/icon.png')
