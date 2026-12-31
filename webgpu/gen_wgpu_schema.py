#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Generate the JS struct-layout / enum schema for the WASI WebGPU bridge.

The browser host (webgpu.js) receives raw pointers to Dawn `webgpu.h` structs
in the Cangjie wasm linear memory. Instead of hand-maintaining offsets, this
script parses `bgfx.cmake/bgfx/3rdparty/dawn/include/webgpu/webgpu.h` and emits:

  generated/wgpu_schema.js          enum value -> member name, struct field layout
  generated/wgpu_layout_check.cpp   static_assert(offsetof/sizeof) verification

The generated C++ file is compiled once by webgpu_build.py (syntax only) so the
JS layout is guaranteed to match the C ABI used by bgfx.
"""

from __future__ import annotations

import argparse
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
CXX_ROOT = os.path.dirname(HERE)
DEFAULT_HEADER = os.path.join(
    CXX_ROOT, "bgfx.cmake", "bgfx", "3rdparty", "dawn", "include", "webgpu", "webgpu.h"
)

# wasm32 scalar sizes (bytes): (size, align)
SCALARS = {
    "void": (1, 1),
    "char": (1, 1),
    "signed char": (1, 1),
    "unsigned char": (1, 1),
    "int8_t": (1, 1),
    "uint8_t": (1, 1),
    "short": (2, 2),
    "unsigned short": (2, 2),
    "int16_t": (2, 2),
    "uint16_t": (2, 2),
    "int": (4, 4),
    "unsigned int": (4, 4),
    "int32_t": (4, 4),
    "uint32_t": (4, 4),
    "float": (4, 4),
    "long long": (8, 8),
    "unsigned long long": (8, 8),
    "int64_t": (8, 8),
    "uint64_t": (8, 8),
    "double": (8, 8),
    "size_t": (4, 4),
    "uintptr_t": (4, 4),
    "intptr_t": (4, 4),
    "WGPUBool": (4, 4),
    "WGPUFlags": (8, 8),
}

ENUM_SIZE = (4, 4)
POINTER_SIZE = (4, 4)


def strip_comments(text: str) -> str:
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    text = re.sub(r"//[^\n]*", "", text)
    return text


def parse_header(header_text: str):
    text = strip_comments(header_text)

    # typedef uint64_t WGPUFlags;  /  typedef WGPUFlags WGPUTextureUsage;
    typedefs = {}
    for m in re.finditer(r"typedef\s+([A-Za-z_][\w\s]*?)\s+(\w+)\s*;", text):
        base = re.sub(r"\s+", " ", m.group(1)).strip()
        alias = m.group(2)
        if base in ("struct", "enum"):
            continue
        typedefs[alias] = base
    # opaque handle typedefs: typedef struct WGPUxxxImpl* WGPUxxx;
    handles = set()
    for m in re.finditer(r"typedef\s+struct\s+\w+Impl\s*\*\s*(\w+)\s*(?:WGPU_OBJECT_ATTRIBUTE)?\s*;", text):
        handles.add(m.group(1))
    # callback / proc function-pointer typedefs (wasm32 pointer size)
    for m in re.finditer(r"typedef\s+[^;{}]*?\(\s*\*\s*(\w+)\s*\)\s*\([^;]*?;", text, re.S):
        handles.add(m.group(1))

    # enums
    enums = {}
    for m in re.finditer(
        r"typedef\s+enum\s+(\w+)\s*\{(.*?)\}\s*\1\s*(?:WGPU_ENUM_ATTRIBUTE)?\s*;",
        text,
        re.S,
    ):
        name, body = m.group(1), m.group(2)
        values = {}
        current = -1
        for item in body.split(","):
            item = item.strip()
            if not item:
                continue
            if "=" in item:
                k, v = item.split("=", 1)
                k = k.strip()
                v = v.strip()
                try:
                    current = int(v, 0)
                except ValueError:
                    # reference to another enumerator (e.g. alias = Other_Value)
                    current = values.get(v, current + 1)
            else:
                k = item
                current += 1
            values[k] = current
        enums[name] = values

    # structs
    raw_structs = {}
    for m in re.finditer(
        r"typedef\s+struct\s+(\w+)\s*\{(.*?)\}\s*\1\s*(?:WGPU_STRUCTURE_ATTRIBUTE)?\s*;",
        text,
        re.S,
    ):
        name, body = m.group(1), m.group(2)
        fields = []
        for decl in body.split(";"):
            decl = decl.strip()
            if not decl:
                continue
            fields.append(decl)
        raw_structs[name] = fields

    return typedefs, handles, enums, raw_structs


class Layout:
    def __init__(self, typedefs, handles, enums, raw_structs):
        self.typedefs = typedefs
        self.handles = handles
        self.enums = enums
        self.raw_structs = raw_structs
        self.cache = {}
        self.fields = {}

    def resolve_alias(self, t: str) -> str:
        seen = set()
        while t in self.typedefs and t not in seen:
            seen.add(t)
            t = self.typedefs[t]
        return t

    def sizeof(self, type_str: str):
        type_str = type_str.strip()
        if type_str.endswith("*"):
            return POINTER_SIZE
        if type_str in ("", "void"):
            return (1, 1)
        base = self.resolve_alias(type_str)
        if base in SCALARS:
            return SCALARS[base]
        if type_str in self.handles or base in self.handles:
            return POINTER_SIZE
        if base in self.enums or type_str in self.enums:
            return ENUM_SIZE
        if base in self.raw_structs:
            return self.struct_layout(base)
        raise KeyError(f"unknown type: {type_str!r} (base {base!r})")

    def struct_layout(self, name: str):
        if name in self.cache:
            return self.cache[name]
        fields = []
        offset = 0
        max_align = 1
        for decl in self.raw_structs[name]:
            decl = decl.strip()
            decl = decl.replace("WGPU_NULLABLE", " ").strip()
            decl = re.sub(r"\s+", " ", decl)
            # array field
            arr_count = 1
            am = re.search(r"\[(\d+)\]\s*$", decl)
            if am:
                arr_count = int(am.group(1))
                decl = decl[: am.start()].strip()
            # last token is the field name
            fm = re.search(r"([A-Za-z_]\w*)\s*$", decl)
            if not fm:
                raise ValueError(f"cannot parse field {decl!r} in {name}")
            fname = fm.group(1)
            ftype = decl[: fm.start()].strip()
            # collapse pointer stars
            ftype = re.sub(r"\s*\*\s*$", "*", ftype)
            if ftype.endswith("*"):
                # strip qualifiers before the star
                ftype = "void*"
                size, align = POINTER_SIZE
            else:
                size, align = self.sizeof(ftype)
            offset = (offset + align - 1) // align * align
            fields.append((fname, ftype, offset, arr_count, size))
            offset += size * arr_count
            max_align = max(max_align, align)
        total = (offset + max_align - 1) // max_align * max_align
        self.cache[name] = (total, max_align)
        self.fields[name] = fields
        return self.cache[name]

    def build(self):
        for name in self.raw_structs:
            self.struct_layout(name)
        return self.fields


def js_ident(s: str) -> str:
    return s


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--header", default=DEFAULT_HEADER)
    ap.add_argument("--out-dir", default=os.path.join(HERE, "generated"))
    ap.add_argument("--check-cpp", default=None,
                    help="optional path to write the static_assert verification source")
    args = ap.parse_args()

    header_text = open(args.header, encoding="utf-8").read()
    typedefs, handles, enums, raw_structs = parse_header(header_text)
    layout = Layout(typedefs, handles, enums, raw_structs)
    fields = layout.build()

    os.makedirs(args.out_dir, exist_ok=True)

    # ---- JS schema ----
    lines = []
    lines.append("// AUTO-GENERATED by webgpu/gen_wgpu_schema.py from Dawn webgpu.h. Do not edit.")
    lines.append("// Enum values are numeric C enum values; struct fields are wasm32 offsets.")
    lines.append("export const ENUMS = {")
    for ename, members in sorted(enums.items()):
        prefix = ename + "_"
        entries = []
        for k, v in members.items():
            short = k[len(prefix):] if k.startswith(prefix) else k
            entries.append(f"{v}: {short!r}")
        lines.append(f"  {ename}: {{{', '.join(entries)}}},")
    lines.append("};")
    lines.append("")
    lines.append("export const STRUCTS = {")
    for sname, flist in sorted(fields.items()):
        size, align = layout.cache[sname]
        fentries = []
        for fname, ftype, off, count, fsize in flist:
            # only keep struct field names/types; sizes are recomputed in JS
            fentries.append(f"[{fname!r}, {ftype!r}, {off}, {count}]")
        lines.append(f"  {sname}: {{ size: {size}, align: {align}, fields: [{', '.join(fentries)}] }},")
    lines.append("};")
    lines.append("")
    lines.append("export const TYPEDEFS = " + repr({k: v for k, v in sorted(typedefs.items())}) + ";")
    lines.append("")
    lines.append("export const ENUM_NAMES = " + repr(sorted(enums.keys())) + ";")
    lines.append("")

    out_js = os.path.join(args.out_dir, "wgpu_schema.js")
    with open(out_js, "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(lines))
    print(f"[gen_wgpu_schema] {len(enums)} enums, {len(fields)} structs -> {out_js}")

    # ---- C++ layout verification source ----
    check_path = args.check_cpp or os.path.join(args.out_dir, "wgpu_layout_check.cpp")
    cpp = []
    cpp.append("// AUTO-GENERATED by webgpu/gen_wgpu_schema.py. Compile-only verification.")
    cpp.append('#include <cstddef>')
    cpp.append('#include <dawn/include/webgpu/webgpu.h>')
    for sname, flist in sorted(fields.items()):
        size, align = layout.cache[sname]
        cpp.append(f'static_assert(sizeof({sname}) == {size}, "size {sname}");')
        for fname, ftype, off, count, fsize in flist:
            cpp.append(f'static_assert(offsetof({sname}, {fname}) == {off}, "offset {sname}.{fname}");')
    cpp.append("int wgpu_layout_check_anchor = 0;")
    with open(check_path, "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(cpp) + "\n")
    print(f"[gen_wgpu_schema] layout check -> {check_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
