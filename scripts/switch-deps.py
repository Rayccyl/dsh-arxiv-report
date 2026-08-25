#!/usr/bin/env python3
"""Switch arxiv-digest-plugin platform deps between link (B) and npm (A) forms.

B (link)  — platform deps point at a local deepseek-harness checkout so the
            family compiles against monorepo HEAD (incl. unreleased APIs like
            fs.writeBytes). Used for local iteration.
A (npm)   — platform deps use published npm versions; the few APIs not yet
            published are supplied via pnpm patchedDependencies. Used when the
            repo must be installable from npm/git alone.

Usage: python3 scripts/switch-deps.py [link|npm] [--monorepo PATH]
  default PATH is ../deepseek-harness (sibling of this repo).
"""
from __future__ import annotations
import argparse
import json
import os
import sys
from pathlib import Path

# name -> monorepo-relative directory (verified to ship lib/ with the API)
MONOREPO_PATHS: dict[str, str] = {
    "@deepseek-ai/cordis": "vendor/cordis",
    "@deepseek-ai/cordis-plugin-include": "vendor/include",
    "@deepseek-ai/cordis-plugin-loader": "vendor/loader",
    "@deepseek-ai/schemastery": "vendor/schemastery",
    "@deepseek-ai/dsh-agent": "packages/core/agent",
    "@deepseek-ai/dsh-agent-loop": "packages/core/agent-loop",
    "@deepseek-ai/dsh-agent-presets": "packages/preset/agent-presets",
    "@deepseek-ai/dsh-atomic-write": "packages/util/atomic-write",
    "@deepseek-ai/dsh-brand": "packages/util/brand",
    "@deepseek-ai/dsh-code-runtime": "packages/code-runtime/code-runtime",
    "@deepseek-ai/dsh-fs": "packages/fs/fs",
    "@deepseek-ai/dsh-fs-local": "packages/fs/fs-local",
    "@deepseek-ai/dsh-fs-sandbox": "packages/fs/fs-sandbox",
    "@deepseek-ai/dsh-home-paths": "packages/util/home-paths",
    "@deepseek-ai/dsh-invariants": "packages/runtime-diagnostics/invariants",
    "@deepseek-ai/dsh-jobs": "packages/jobs/jobs",
    "@deepseek-ai/dsh-llm": "packages/llm/llm",
    "@deepseek-ai/dsh-native-command": "packages/util/native-command",
    "@deepseek-ai/dsh-sandbox": "packages/sandbox/sandbox",
    "@deepseek-ai/dsh-sandbox-policy": "packages/sandbox/sandbox-policy",
    "@deepseek-ai/dsh-scope": "packages/core/scope",
    "@deepseek-ai/dsh-session": "packages/core/session",
    "@deepseek-ai/dsh-session-persistence": "packages/session/session-persistence",
    "@deepseek-ai/dsh-session-projection": "packages/session/session-projection",
    "@deepseek-ai/dsh-session-projection-cache": "packages/session/session-projection-cache",
    "@deepseek-ai/dsh-settings": "packages/settings/settings",
    "@deepseek-ai/dsh-storage": "packages/storage/storage",
    "@deepseek-ai/dsh-storage-domain": "packages/storage/storage-domain",
    "@deepseek-ai/dsh-storage-json": "packages/storage/storage-json",
    "@deepseek-ai/dsh-subagent": "packages/subagent/subagent",
    "@deepseek-ai/dsh-subprocess": "packages/subprocess/subprocess",
    "@deepseek-ai/dsh-subprocess-local": "packages/subprocess/subprocess-local",
    "@deepseek-ai/dsh-system-prompt": "packages/core/system-prompt",
    "@deepseek-ai/dsh-tools": "packages/core/tools",
    "@deepseek-ai/dsh-typert-protocol": "packages/typert/protocol",
    "@deepseek-ai/dsh-user-approval": "packages/interaction/user-approval",
    "@deepseek-ai/dsh-web": "packages/web/web",
    "@deepseek-ai/dsh-workflow": "packages/workflow/workflow",
    "@deepseek-ai/dsh-workflow-worker-thread": "packages/workflow/workflow-worker-thread",
}

# npm-published versions (A form). rc.8 line for dsh-*, fixed for cordis/etc.
NPM_VERSIONS: dict[str, str] = {
    "@deepseek-ai/cordis": "4.0.1",
    "@deepseek-ai/cordis-plugin-include": "1.0.6",
    "@deepseek-ai/cordis-plugin-loader": "1.0.2",
    "@deepseek-ai/schemastery": "3.18.1",
    # dsh-* platform: 0.1.1-rc.2 is the newest published line that closes the
    # peer gaps (dsh-type-meta/dsh-paths/dsh-tasks are gone). writeBytes is
    # supplied by the patches in A form.
    **{n: "0.1.1-rc.2" for n in MONOREPO_PATHS if n.startswith("@deepseek-ai/dsh-")},
}

# family-internal packages (stay workspace:^ in both forms — they live in repo)
FAMILY = {
    "@deepseek-ai/dsh-arxiv-digest",
    "@deepseek-ai/dsh-arxiv-digest-local",
    "@deepseek-ai/dsh-arxiv-digest-clarification",
    "@deepseek-ai/dsh-arxiv-digest-scheduler",
    "@deepseek-ai/dsh-tool-arxiv-digest",
    "@deepseek-ai/dsh-tool-arxiv-digest-review",
    "@deepseek-ai/dsh-tool-arxiv-digest-delivery",
    "@deepseek-ai/dsh-delivery",  # vendored into this repo
    "@deepseek-ai/dsh-arxiv-monthly-digest",
}

ROOT = Path(__file__).resolve().parent.parent
PKG_GLOBS = ("packages/arxiv/*/package.json", "packages/delivery/*/package.json", "packages/bundle/*/package.json")


def _rel_link(pkg_json: Path, monorepo_abs: Path) -> str:
    """link: specifier from a package dir to the monorepo target dir."""
    # pkg_json is at <repo>/packages/<grp>/<pkg>/package.json
    pkg_dir = pkg_json.parent
    # monorepo is a sibling of repo: <repo>/../deepseek-harness
    # from pkg_dir, that is ../../<monorepo-basename>/<target>
    repo_dir = ROOT
    monorepo_basename = os.path.basename(os.path.normpath(str(monorepo_abs)))
    # compute relative path from pkg_dir to monorepo_abs
    rel = os.path.relpath(str(monorepo_abs), start=str(pkg_dir))
    return "link:" + rel


def switch(mode: str, monorepo: str) -> None:
    monorepo_abs = (ROOT / monorepo).resolve()
    import glob
    if mode == "link":
        if not (monorepo_abs / "packages").is_dir():
            sys.exit(f"monorepo not found at {monorepo_abs} (expected sibling deepseek-harness)")
        # sanity: every mapped target exists
        for name, rel in MONOREPO_PATHS.items():
            if not (monorepo_abs / rel).is_dir():
                sys.exit(f"missing in monorepo: {name} -> {rel}")
    changed = 0
    for pat in PKG_GLOBS:
        for f in glob.glob(str(ROOT / pat)):
            pj = Path(f)
            d = json.loads(pj.read_text())
            touched = False
            for sec in ("dependencies", "peerDependencies", "devDependencies"):
                deps = d.get(sec)
                if not deps:
                    continue
                for name in list(deps):
                    if name in FAMILY:
                        deps[name] = "workspace:^"
                        touched = True
                    elif name in MONOREPO_PATHS:
                        # peerDependencies may NOT use link: (pnpm rejects it).
                        # In peer form they declare compatibility only — use the
                        # published npm version range; at build time the same name
                        # is satisfied from dependencies/devDependencies via link.
                        if sec == "peerDependencies":
                            deps[name] = NPM_VERSIONS[name]
                        elif mode == "link":
                            deps[name] = _rel_link(pj, monorepo_abs / MONOREPO_PATHS[name])
                        else:
                            deps[name] = NPM_VERSIONS[name]
                        touched = True
            if touched:
                pj.write_text(json.dumps(d, indent=2) + "\n")
                changed += 1
                print(f"  {pj.relative_to(ROOT)}")
    print(f"switched {changed} manifests to {mode}")
    _sync_patch_config(mode)


def _sync_patch_config(mode: str) -> None:
    """Enable the writeBytes type patch only in npm mode.

    In link mode the family resolves dsh-fs from the monorepo checkout (which
    already ships writeBytes), so the patch is neither needed nor applicable.
    pnpm ignores patchedDependencies whose target version isn't installed, but
    we keep the file explicit so the chosen mode is self-documenting.
    """
    ws = (ROOT / "pnpm-workspace.yaml").read_text()
    marker = "# --- writeBytes type patch (npm mode only) ---\n"
    block = (
        marker
        + "patchedDependencies:\n"
        + "  '@deepseek-ai/dsh-fs@0.1.1-rc.2': patches/@deepseek-ai__dsh-fs@0.1.1-rc.2.patch\n"
    )
    # strip any existing patch block (marker-bounded) and the bare patchedDependencies key
    lines = ws.splitlines()
    out = []
    skip = False
    for line in lines:
        if line.startswith(marker.rstrip()):
            skip = True
            continue
        if skip and (line.startswith("patchedDependencies:") or line.startswith("  ")):
            continue
        if line.startswith("patchedDependencies:"):
            skip = True
            continue
        skip = False
        out.append(line)
    text = "\n".join(out).rstrip() + "\n"
    if mode == "npm":
        text += "\n" + block
    (ROOT / "pnpm-workspace.yaml").write_text(text)
    print(f"patch config: {'enabled (npm mode)' if mode == 'npm' else 'disabled (link mode)'}")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["link", "npm"])
    ap.add_argument("--monorepo", default="../deepseek-harness",
                    help="path to deepseek-harness checkout (default ../deepseek-harness)")
    a = ap.parse_args()
    switch(a.mode, a.monorepo)


if __name__ == "__main__":
    main()
