#!/usr/bin/env python3
"""Convert the existing LightNAS artwork to a UEFI-compatible RGB BMP."""
import sys
from PIL import Image

with Image.open(sys.argv[1]) as original:
    logo = original.convert("RGBA")
    logo = logo.crop(logo.getbbox())
    logo.thumbnail((288, 96), Image.Resampling.LANCZOS)
    canvas = Image.new("RGB", (320, 112), "white")
    canvas.paste(logo, ((320-logo.width)//2, (112-logo.height)//2), logo)
    canvas.save(sys.argv[2], format="BMP")
