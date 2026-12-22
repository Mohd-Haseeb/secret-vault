#!/usr/bin/env python3
"""Builds the Play Store images from raw device screenshots.

Usage: python3 scripts/store-assets/compose.py <raw-dir>

<raw-dir> holds `adb exec-out screencap -p` captures (see docs/PLAY_STORE.md):
  phone (1080 px wide):  01-list 02-detail 03-generator 04-codes 05-health 06-wifi 08-import 09-backup
  tablet (1600x2560):    tab-01-list tab-02-detail tab-03-codes
Writes fastlane/metadata/android/en-US/images/: phoneScreenshots (1080x1920), seven/tenInch
screenshots (1440x2560), featureGraphic.png (1024x500) and icon.png (512x512).
Needs Pillow and google-chrome (headless) with the Noto Sans Display font.
"""
import html
import os
import shutil
import subprocess
import sys
import tempfile

from PIL import Image, ImageDraw

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT = os.path.join(ROOT, 'fastlane', 'metadata', 'android', 'en-US', 'images')

PHONE = [
    ('01-list', 'Your passwords.<br><em>Only on your phone.</em>', 'No account, no cloud, no internet permission.'),
    ('02-detail', 'Passwords and 2FA,<br><em>one tap away</em>', 'Unlocked with your fingerprint or screen lock.'),
    ('04-codes', 'Built-in<br><em>2FA codes</em>', 'Scan once. Codes refresh on your phone.'),
    ('03-generator', 'Strong passwords<br><em>in a tap</em>', 'Random passwords or easy-to-type passphrases.'),
    ('05-health', 'Spot <em>weak and reused</em><br>passwords', 'Checked on your device. Nothing is uploaded.'),
    ('06-wifi', 'Share Wi-Fi<br><em>with a QR code</em>', 'Guests scan to join. No typing the password.'),
    ('08-import', 'Move in from<br><em>any password manager</em>', 'Chrome, Apple, Bitwarden, 1Password and more.'),
    ('09-backup', 'Encrypted backups<br><em>you control</em>', 'Password-protected files, saved where you choose.'),
]
TABLET = [
    ('tab-01-list', 'Your passwords.<br><em>Only on your device.</em>', 'No account, no cloud, no internet permission.'),
    ('tab-02-detail', 'Passwords and 2FA,<br><em>one tap away</em>', 'Unlocked with your fingerprint or screen lock.'),
    ('tab-03-codes', 'Built-in<br><em>2FA codes</em>', 'Scan once. Codes refresh on your device.'),
]

CSS = """
*{margin:0;padding:0;box-sizing:border-box}
html,body{width:%(W)dpx;height:%(H)dpx;overflow:hidden}
body{background:#06111f;font-family:'Noto Sans Display','Noto Sans',sans-serif;color:#f7fbff;position:relative}
.glow{position:absolute;inset:0;background:
 radial-gradient(ellipse %(gw)dpx %(gh)dpx at 50%% %(gy)dpx, rgba(213,255,95,.16), rgba(213,255,95,0) 70%%),
 radial-gradient(ellipse 120%% 60%% at 50%% 0%%, #10233d 0%%, #06111f 70%%)}
.cap{position:absolute;left:0;right:0;top:%(ct)dpx;text-align:center;padding:0 %(pad)dpx}
h1{font-weight:700;font-size:%(h1)dpx;line-height:1.08;letter-spacing:-.01em}
h1 em{font-style:normal;color:#d5ff5f}
p{margin-top:%(pm)dpx;font-size:%(p)dpx;line-height:1.3;color:#a7b7cf}
.dev{position:absolute;left:50%%;top:%(dt)dpx;width:%(dw)dpx;transform:translateX(-50%%);
 border-radius:%(r)dpx;border:%(b)dpx solid #1c2a41;background:#1c2a41;overflow:hidden;
 box-shadow:0 0 0 2px rgba(213,255,95,.25),0 40px 120px rgba(0,0,0,.6)}
.dev img{display:block;width:100%%}
"""
PHONE_LAYOUT = dict(W=1080, H=1920, gw=1100, gh=900, gy=1250, ct=120, pad=70, h1=82, pm=24, p=40, dt=470, dw=800, r=72, b=14)
TABLET_LAYOUT = dict(W=1440, H=2560, gw=1500, gh=1200, gy=1650, ct=150, pad=110, h1=104, pm=30, p=50, dt=560, dw=1160, r=56, b=16)

FEATURE = """<!DOCTYPE html><html><head><meta charset="utf-8"><style>
*{margin:0;padding:0;box-sizing:border-box}
html,body{width:1024px;height:500px;overflow:hidden}
body{background:#06111f;font-family:'Noto Sans Display','Noto Sans',sans-serif;color:#f7fbff;position:relative}
.glow{position:absolute;inset:0;background:radial-gradient(ellipse 520px 420px at 790px 300px,rgba(213,255,95,.18),rgba(213,255,95,0) 70%),radial-gradient(ellipse 900px 500px at 0 0,#12284a 0%,#06111f 70%)}
.left{position:absolute;left:64px;top:0;bottom:0;width:560px;display:flex;flex-direction:column;justify-content:center}
.brand{display:flex;align-items:center;gap:22px}
.brand img{width:104px;height:104px;border-radius:26px;box-shadow:0 10px 40px rgba(0,0,0,.5)}
.brand span{font-size:54px;font-weight:700;letter-spacing:-.01em}
h1{margin-top:30px;font-size:44px;line-height:1.12;font-weight:700}
h1 em{font-style:normal;color:#d5ff5f}
.chips{margin-top:26px;display:flex;gap:10px}
.chips span{font-size:19px;color:#dde7f6;border:1.5px solid #5a759f;border-radius:999px;padding:7px 16px}
.phone{position:absolute;left:668px;top:52px;width:300px;border-radius:34px;border:8px solid #1c2a41;overflow:hidden;transform:rotate(6deg);
 box-shadow:0 0 0 2px rgba(213,255,95,.3),0 30px 80px rgba(0,0,0,.65)}
.phone img{display:block;width:100%}
</style></head><body><div class="glow"></div>
<div class="left"><div class="brand"><img src="file://ICON"><span>Secret Vault</span></div>
<h1>Your passwords.<br><em>Only on your phone.</em></h1>
<div class="chips"><span>No account</span><span>No cloud</span><span>No internet permission</span></div></div>
<div class="phone"><img src="file://SHOT"></div></body></html>"""


def chrome(html_path, out, w, h):
    subprocess.run(['google-chrome', '--headless=new', '--disable-gpu', '--hide-scrollbars',
                    '--force-device-scale-factor=1', '--allow-file-access-from-files',
                    f'--window-size={w},{h}', f'--screenshot={out}', 'file://' + html_path],
                   check=True, capture_output=True)
    Image.open(out).convert('RGB').save(out)  # Play wants no alpha


def clean(src, dst):
    """Blanks the status bar (time, notifications) and trims it off the top."""
    im = Image.open(src).convert('RGB')
    w, h = im.size
    bar = 150 if w == 1080 else 140
    ImageDraw.Draw(im).rectangle((0, 0, w, bar), fill=im.getpixel((5, bar + 5)))
    im.crop((0, 105 if w == 1080 else 95, w, h)).save(dst)


def main():
    raw = os.path.abspath(sys.argv[1])
    tmp = tempfile.mkdtemp(prefix='store-assets-')
    for name, *_ in PHONE + TABLET:
        clean(os.path.join(raw, name + '.png'), os.path.join(tmp, name + '.png'))

    def slides(items, layout, folders, prefix_len):
        for d in folders:
            shutil.rmtree(os.path.join(OUT, d), ignore_errors=True)
            os.makedirs(os.path.join(OUT, d))
        for i, (name, title, sub) in enumerate(items, 1):
            doc = (f'<!DOCTYPE html><html><head><meta charset="utf-8"><style>{CSS % layout}</style></head><body>'
                   f'<div class="glow"></div><div class="cap"><h1>{title}</h1><p>{html.escape(sub)}</p></div>'
                   f'<div class="dev"><img src="file://{tmp}/{name}.png"></div></body></html>')
            hp = os.path.join(tmp, f'{name}.html')
            open(hp, 'w').write(doc)
            first = os.path.join(OUT, folders[0], f'{i}_{name[prefix_len:]}.png')
            chrome(hp, first, layout['W'], layout['H'])
            for d in folders[1:]:
                shutil.copy(first, os.path.join(OUT, d))
            print(first)

    slides(PHONE, PHONE_LAYOUT, ['phoneScreenshots'], 3)
    slides(TABLET, TABLET_LAYOUT, ['sevenInchScreenshots', 'tenInchScreenshots'], 7)

    hp = os.path.join(tmp, 'feature.html')
    open(hp, 'w').write(FEATURE.replace('ICON', os.path.join(ROOT, 'assets', 'icon.png'))
                        .replace('SHOT', os.path.join(tmp, '01-list.png')))
    chrome(hp, os.path.join(OUT, 'featureGraphic.png'), 1024, 500)
    Image.open(os.path.join(ROOT, 'assets', 'icon.png')).convert('RGB').resize((512, 512), Image.LANCZOS) \
        .save(os.path.join(OUT, 'icon.png'))
    shutil.rmtree(tmp)
    print('feature graphic and icon written')


if __name__ == '__main__':
    main()
