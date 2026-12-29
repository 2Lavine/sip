#!/usr/bin/env python3
"""[INPUT]: Git 工作树、origin/main、NSH、Cargo 和本机用户目录。可选环境变量 SIP_BUILD_JOBS / SIP_CARGO_JOBS / SIP_TEST_JOBS 覆盖默认并发度。
[OUTPUT]: 隔离增量测试、日常 fast 集成门禁与 full 全量回归，按本机核数动态分配并发度。只从已核对的主干启动打包。
[POS]: Sip 两仓共享同一组文件锁。脚本保留在各仓，支持独立检出。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
import argparse
from contextlib import contextmanager, ExitStack
import fcntl
import os
from pathlib import Path
import subprocess as sp
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
QUEUE = Path.home() / ".local" / "state" / "sip-work"
GATE = QUEUE / "build.lock"


def git(*args):
    return sp.check_output(["git", *args], cwd=ROOT, text=True, timeout=45,
                           env=dict(os.environ, GIT_TERMINAL_PROMPT="0")).strip()


def check_checkout():
    if git("branch", "--show-current") not in ("", "main"):
        raise SystemExit("功能分支只能做局部验证。合并后从最新 main 或其独立检出构建。")
    if git("status", "--porcelain", "--untracked-files=normal"):
        raise SystemExit("主干含未提交内容，停止构建或安装。")


def check_main(expected=None):
    check_checkout()
    head = git("rev-parse", "HEAD")
    if expected and head != expected:
        raise SystemExit("构建期间 HEAD 已变化，停止安装。")
    if git("ls-remote", "--exit-code", "origin", "refs/heads/main").split()[0] != head:
        raise SystemExit("已过期。同步 origin/main 后重新验证最新一批。")
    return head


@contextmanager
def reserve(heavy=True):
    # 全量回归、CI 备包、模拟器和安装独占。小任务最多两个。
    QUEUE.mkdir(mode=0o700, parents=True, exist_ok=True)
    start = time.monotonic()
    with ExitStack() as stack:
        def opened(path):
            return stack.enter_context(path.open("a"))
        gate = opened(GATE)
        print("Sip 排队", "独占" if heavy else "局部验证", ROOT.name, flush=True)
        fcntl.flock(gate, fcntl.LOCK_EX if heavy else fcntl.LOCK_SH)
        if not heavy:
            slots = [opened(QUEUE / f"quick-{i}.lock") for i in range(2)]
            while True:
                for slot in slots:
                    try:
                        fcntl.flock(slot, fcntl.LOCK_EX | fcntl.LOCK_NB)
                        break
                    except BlockingIOError:
                        pass
                else:
                    time.sleep(.25)
                    continue
                break
        entered = time.monotonic()
        print(f"Sip 已获资源，等待 {entered-start:.1f} 秒", flush=True)
        try:
            yield gate.fileno()
        finally:
            print(f"Sip 本次用时 {time.monotonic()-entered:.1f} 秒", flush=True)


def inherited():
    # shell 子进程和 iOS 临时归档沿用外层锁。单独设置环境变量无效。
    try:
        fd = int(os.environ["SIP_WORK_FD"])
        if os.path.samestat(os.fstat(fd), GATE.stat()):
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return fd
    except (KeyError, ValueError, OSError):
        pass
    return None


def build_cargo_jobs():
    return os.environ.get("SIP_BUILD_JOBS") or str(min(12, max(6, (os.cpu_count() or 8) - 3)))


def verify_cargo_jobs(full):
    return os.environ.get("SIP_CARGO_JOBS") or (
        str(min(10, max(6, (os.cpu_count() or 8) - 4))) if full else "6"
    )


def verify_test_jobs(full):
    return os.environ.get("SIP_TEST_JOBS") or ("6" if full else "3")


@contextmanager
def build():
    fd = inherited()
    if fd is not None:
        yield fd
        return
    check_checkout()
    with reserve() as fd:
        sha = check_main()
        os.environ.update(SIP_WORK_FD=str(fd), SIP_WORK_SHA=sha,
                          CARGO_BUILD_JOBS=build_cargo_jobs(), PYTHONDONTWRITEBYTECODE="1")
        print("构建主干", sha, flush=True)
        yield fd
        if git("rev-parse", "HEAD") != sha:
            raise SystemExit("构建期间工作树已切换，丢弃本次产物。")


def pure_ts_tests():
    found = []
    skip_dirs = {".nsh", "target", "node_modules", "extensions", ".git"}
    for sub in (ROOT, ROOT / "tests", ROOT / "src"):
        if not sub.is_dir():
            continue
        if sub == ROOT:
            for item in sub.iterdir():
                if item.is_file() and item.name.endswith(".test.ts"):
                    found.append(item.relative_to(ROOT).as_posix())
        else:
            for dirpath, dirnames, filenames in os.walk(sub):
                dirnames[:] = [d for d in dirnames if d not in skip_dirs]
                for name in filenames:
                    if name.endswith(".test.ts"):
                        found.append((Path(dirpath) / name).relative_to(ROOT).as_posix())
    return sorted(set(found))


def fast_base(explicit=None):
    if explicit:
        return explicit
    head = git("rev-parse", "HEAD")
    base = git("merge-base", "HEAD", "origin/main")
    if base == head:
        try:
            return git("rev-parse", "HEAD~1")
        except sp.CalledProcessError:
            return base
    return base


def changed_details(base):
    paths = set()
    deleted_non_test = False

    def is_test_file(path):
        return path.endswith(".test.ts") or path.endswith(".test.tsx")

    try:
        out = git("diff", "--name-status", base, "HEAD")
        for line in out.splitlines():
            parts = line.split("\t")
            if len(parts) < 2:
                continue
            status = parts[0]
            if status.startswith("D"):
                if not is_test_file(parts[1]):
                    deleted_non_test = True
            elif status.startswith(("R", "C")) and len(parts) >= 3:
                if status.startswith("R") and not is_test_file(parts[1]):
                    deleted_non_test = True
                paths.add(parts[2].strip())
            else:
                paths.add(parts[1].strip())
    except sp.CalledProcessError:
        pass
    dirty = sp.check_output(
        ["git", "status", "--porcelain", "--untracked-files=all"],
        cwd=ROOT, text=True, timeout=45,
        env=dict(os.environ, GIT_TERMINAL_PROMPT="0"),
    )
    for line in dirty.splitlines():
        if len(line) < 4:
            continue
        code = line[:2]
        raw = line[3:].strip()
        if " -> " in raw:
            old, new = (part.strip() for part in raw.split(" -> ", 1))
            if not is_test_file(old):
                deleted_non_test = True
            if new:
                paths.add(new)
        elif raw:
            if "D" in code and not is_test_file(raw):
                deleted_non_test = True
            elif "D" not in code:
                paths.add(raw)
    return paths, deleted_non_test


def verify(mode, args):
    if mode == "quick" and any(arg.startswith("-") or not (ROOT / arg).is_file() for arg in args):
        raise SystemExit("quick 只接收测试文件路径。")
    if mode == "fast" and len(args) > 1:
        raise SystemExit("fast 最多接收一个基准提交或分支参数。")
    if mode == "cargo" and (not args or args[0] not in ("check", "test", "clippy")):
        raise SystemExit("cargo 只支持 check、test 和 clippy。")
    full = mode == "full"
    with reserve(full), tempfile.TemporaryDirectory(prefix="sip-verify-") as tmp:
        agents = Path(tmp) / "agents"
        agents.mkdir()
        env = dict(os.environ, SIP_DATA_DIR=tmp+"/sip", SUBCAST_DATA_DIR=tmp+"/subcast",
                   SUBCAST_TEST_AGENT_DIR=str(agents),
                   CARGO_BUILD_JOBS=verify_cargo_jobs(full or mode == "fast"),
                   RUST_TEST_THREADS="1", PYTHONDONTWRITEBYTECODE="1")

        def run(*command):
            sp.run(command, cwd=ROOT, env=env, check=True)

        if mode == "cargo":
            run("cargo", *args)
            return
        if mode != "retry":
            run("nsh", "check")
        if mode == "check":
            return
        if mode == "fast":
            base = fast_base(args[0] if args else None)
            jobs = os.environ.get("SIP_TEST_JOBS") or "6"
            changed, has_deleted_non_test = changed_details(base)
            root_cargo_changed = any(p in ("Cargo.toml", "Cargo.lock") for p in changed)
            for crate, lib_only in (
                ("ext/sip-sync-core", False),
                ("ext/sip-native", True),
                ("ext/sip-pocket", True),
            ):
                manifest = ROOT / crate / "Cargo.toml"
                if manifest.is_file() and (root_cargo_changed or any(p.startswith(crate + "/") for p in changed)):
                    cmd = ["cargo", "test", "--manifest-path", f"{crate}/Cargo.toml"]
                    if lib_only:
                        cmd.append("--lib")
                    run(*cmd)
            ts_files = pure_ts_tests()
            triggers_full_fallback = has_deleted_non_test or any(
                p.startswith("ext/") or p in ("nsh.json", "nsh.lock", "tsconfig.json", "Cargo.toml", "Cargo.lock")
                for p in changed
            )
            if triggers_full_fallback:
                selected = set(ts_files)
                for p in changed:
                    if p.endswith(".test.tsx") and (ROOT / p).is_file():
                        selected.add(p)
                needs_smoke = any(
                    p.startswith(("ext/", "src/", "locales/"))
                    or p in ("nsh.json", "App.tsx")
                    for p in changed
                )
                if needs_smoke and (ROOT / "App.test.tsx").is_file():
                    selected.add("App.test.tsx")
                if selected:
                    run("nsh", "test", "--jobs", jobs, *sorted(selected))
            else:
                has_non_ts_app_change = any(
                    not p.endswith(".test.ts")
                    and (
                        p.startswith(("src/", "tests/", "locales/"))
                        or p == "App.tsx"
                        or (p.startswith("App") and p.endswith(".test.tsx"))
                    )
                    for p in changed
                )
                if ts_files:
                    run("nsh", "test", "--jobs", jobs, *ts_files)
                if has_non_ts_app_change:
                    run("nsh", "test", "--jobs", jobs, "--changed=" + base)
            return
        if mode == "retry":
            args = ["--only-failed"]
        elif mode == "quick" and not args:
            args = ["--changed=" + git("merge-base", "HEAD", "origin/main")]
        run("nsh", "test", "--jobs", verify_test_jobs(full), *args)


def main():
    parser = argparse.ArgumentParser(description="Sip 本机验证和主干构建")
    parser.add_argument("mode", choices=("quick", "fast", "retry", "full", "check", "cargo",
                                         "shell", "held", "confirm", "main"))
    parser.add_argument("args", nargs=argparse.REMAINDER)
    parsed = parser.parse_args()
    mode, args = parsed.mode, parsed.args
    if mode == "shell":
        if not args or Path(args[0]).resolve() not in {
                ROOT / "scripts" / name for name in ("install-local.sh", "preview.sh")}:
            parser.error("请从安装或预览脚本调用")
        with build() as fd:
            result = sp.run(["bash", str(Path(args[0]).resolve()), "--sip-locked", *args[1:]], cwd=ROOT, pass_fds=(fd,))
            if result.returncode:
                raise SystemExit(result.returncode)
    elif mode in ("held", "confirm"):
        if inherited() is None:
            raise SystemExit("请从正式脚本入口排队。")
        if mode == "confirm":
            check_main(os.environ["SIP_WORK_SHA"])
    elif mode == "main":
        print(check_main())
    else:
        if args and mode not in ("quick", "fast", "cargo"):
            parser.error("此模式不接收其他参数")
        verify(mode, args)


if __name__ == "__main__":
    try:
        main()
    except sp.CalledProcessError as exc:
        raise SystemExit(exc.returncode) from None
