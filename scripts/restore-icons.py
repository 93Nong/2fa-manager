#!/usr/bin/env python3
"""Restore icon.ico / icon.png from the .b64 text files next to them.

The icons are stored as base64 text so the repository contains only
UTF-8 text files. Run this once before building.
"""
import base64
import pathlib

icons = pathlib.Path(__file__).resolve().parent.parent / "src-tauri" / "icons"
for b64_file in sorted(icons.glob("*.b64")):
    target = icons / b64_file.name[: -len(".b64")]
    target.write_bytes(base64.b64decode(b64_file.read_text()))
    print("restored", target)
