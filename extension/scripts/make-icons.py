# Regenerates static/icons from the app's launcher icon (../assets/icon.png).
# Usage: python3 scripts/make-icons.py
import sys
from PIL import Image, ImageDraw

src = sys.argv[1] if len(sys.argv) > 1 else '../assets/icon.png'
im = Image.open(src).convert('RGBA')
w, h = im.size
crop = int(w * 0.12)
im = im.crop((crop, crop, w - crop, h - crop))

def rounded(img, size):
    img = img.resize((size, size), Image.LANCZOS)
    mask = Image.new('L', (size * 4, size * 4), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, size * 4 - 1, size * 4 - 1), radius=int(size * 4 * 0.22), fill=255)
    img.putalpha(mask.resize((size, size), Image.LANCZOS))
    return img

for size in (16, 32, 48):
    rounded(im, size).save(f'static/icons/icon-{size}.png')
# Chrome Web Store guidance: 128px icon with the artwork in the central 96px.
canvas = Image.new('RGBA', (128, 128), (0, 0, 0, 0))
canvas.paste(rounded(im, 112), (8, 8))
canvas.save('static/icons/icon-128.png')
print('ok')
