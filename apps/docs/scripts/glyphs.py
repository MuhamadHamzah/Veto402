"""Writes src/gate/glyphs.json: the outlines of the display font that the letters of the gate are cut from.

    pip install fonttools brotli
    python scripts/glyphs.py

The site only needs the JSON file. Run this again after a change of the font or of the characters.
"""
import json
import string
from pathlib import Path

from fontTools.pens.basePen import decomposeQuadraticSegment
from fontTools.pens.recordingPen import DecomposingRecordingPen
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

APP = Path(__file__).resolve().parent.parent
CHARACTERS = string.ascii_letters + string.digits + string.punctuation

font = instantiateVariableFont(
    TTFont(APP / "src/app/fonts/archivo.woff2"), {"wght": 700, "wdth": 112}, inplace=False
)
glyph_set, names = font.getGlyphSet(), font.getBestCmap()


def outline(name: str) -> str:
    """Commands of three.js: `m x y`, `l x y` and `q x y cx cy`, where the end comes first."""
    pen = DecomposingRecordingPen(glyph_set)
    glyph_set[name].draw(pen)
    out: list[str] = []
    number = lambda value: str(round(value))
    for command, points in pen.value:
        if command == "moveTo":
            out += ["m", *map(number, points[0])]
        elif command == "lineTo":
            out += ["l", *map(number, points[0])]
        elif command == "qCurveTo":
            assert points[-1] is not None, name
            for control, end in decomposeQuadraticSegment(points):
                out += ["q", *map(number, end), *map(number, control)]
    return " ".join(out)


glyphs = {
    char: {"ha": round(glyph_set[names[ord(char)]].width), "o": outline(names[ord(char)])}
    for char in CHARACTERS
}
target = APP / "src/gate/glyphs.json"
target.write_text(
    json.dumps({"resolution": font["head"].unitsPerEm, "glyphs": glyphs}, separators=(",", ":")) + "\n",
    encoding="utf-8",
    newline="\n",
)
print(f"{len(glyphs)} glyphs, {target.stat().st_size / 1024:.0f} KB")
