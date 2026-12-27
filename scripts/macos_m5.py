#!/usr/bin/env python3
# [INPUT]: 手机端五音色定稿包、固定版本的 Apple Silicon ONNX Runtime。
# [OUTPUT]: 私人安装包中的朗读程序、动态库和许可。音色不写回源码目录。
# [POS]: 只由显式传入 SIP_M5_KIT 的本机安装调用。正式发布不读取私人文件。
# [PROTOCOL]: Update this header on change, then check AGENTS.md
import base64
import hashlib
import json
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tempfile
import zipfile

HERE = Path(__file__).resolve().parent
ORT = "onnxruntime-osx-arm64-1.24.2"
SHA = "0af4fa503e8ea285245b47ee42d0a7461b8156a81270857da0c1d4ecf858abde"
VOICES = "3539dfb1203565ecf57b4f6925fc18e7a713b20f4b3460a460c239a0bdd94362"


def generate(kit, work):
    pack = kit / "M5.zip"
    if hashlib.sha256(pack.read_bytes()).hexdigest() != VOICES:
        raise ValueError("请使用手机端五音色定稿包（知夏 A、晚宁 B）")
    with zipfile.ZipFile(pack) as z:
        voices = json.loads(z.read("manifest.json"))["voices"]
        if [v["id"] for v in voices] != ["joe", "yun", "night", "yuan", "qing"]:
            raise ValueError("音色顺序不匹配")
        lines = ["static NSDictionary *sipM5Voices() { return @{"]
        for v in voices:
            key = v["id"]
            prompts = [v["referenceTranscript"].encode(), z.read(key + "/codes.i64le"),
                       z.read(key + "/prompt.f32le")]
            fields = ",".join('@"' + base64.b64encode(p).decode() + '"' for p in prompts)
            lines.append(f'@"{key}": @[{fields}],')
        lines.append("}; }")
        (work / "M5Kit").mkdir()
        (work / "M5Kit/Voices.inc").write_text("\n".join(lines))


def build(app, kit, work, identity):
    if platform.machine() != "arm64":
        raise ValueError("本机 M5 测试包仅支持 Apple Silicon")
    generate(kit, work)
    cache = Path.home() / "Library/Caches/sip-build" / (ORT + ".tgz")
    if not cache.is_file():
        cache.parent.mkdir(parents=True, exist_ok=True)
        url = f"https://github.com/microsoft/onnxruntime/releases/download/v1.24.2/{cache.name}"
        tmp = work / cache.name
        subprocess.run(["curl", "-fsSL", "--retry", "2", "-o", tmp, url], check=True)
        if hashlib.sha256(tmp.read_bytes()).hexdigest() != SHA:
            raise ValueError("ONNX Runtime 下载校验失败")
        shutil.copyfile(tmp, cache)
    if hashlib.sha256(cache.read_bytes()).hexdigest() != SHA:
        raise ValueError("ONNX Runtime 缓存校验失败")
    subprocess.run(["tar", "-xzf", cache, "-C", work], check=True)
    ort = work / ORT
    helper = app / "Contents/Helpers/sip-m5"
    lib = app / "Contents/Frameworks/libonnxruntime.1.24.2.dylib"
    for path in (helper, lib):
        path.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(ort / "lib" / lib.name, lib)
    resource = app / "Contents/Resources"
    resource.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(HERE / "M5-NOTICE.txt", resource / "M5-NOTICE.txt")
    shutil.copyfile(ort / "ThirdPartyNotices.txt", resource / "M5-ThirdPartyNotices.txt")
    subprocess.run(["xcrun", "clang++", "-std=c++17", "-O3", "-fobjc-arc", "-fblocks",
                    "-I", work, "-I", ort / "include", HERE / "sip_m5.mm", lib,
                    "-Wl,-rpath,@executable_path/../Frameworks", "-framework", "Foundation",
                    "-o", helper], check=True)
    for path in (lib, helper):
        subprocess.run(["codesign", "--force", *(["--options", "runtime"] if identity else []), "--sign", identity or "-", path], check=True)
        subprocess.run(["codesign", "--verify", "--strict", path], check=True)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as temp:
        build(Path(sys.argv[1]), Path(sys.argv[2]), Path(temp), sys.argv[3])
