#!/usr/bin/env python3
"""Fail on a Python test file that loads a name nothing in that file binds.

Why this exists: `web/tests/browser_e2e.py` and `tests/browser.py` are only ever executed in CI's Browser job,
because this development sandbox has no Chromium (the browser download host is not reachable) — so the local
verification available for those files is `python3 -m py_compile`, which checks *syntax* and nothing else. A file
can therefore compile clean, pass review, go red in CI, and the message arrives a round later. One of them did:
`axe_path = Path(__file__)` in a file that imports `pathlib` and never binds `Path` — a NameError raised only
when the suite actually runs, invisible to every local check.

The rule is deliberately narrow so it cannot produce a false alarm: a name is reported only when it is *loaded*
and bound **nowhere** in the file — not by an import, an assignment, a function or class definition, a parameter,
a comprehension target, an `except ... as`, a walrus, a `global`/`nonlocal` declaration, or a builtin. Union over
all scopes means this can miss a use-before-definition inside a narrower scope; it cannot invent one, and the
class worth catching is the typo/renamed-import case, where the binding does not exist at all.

Files that use `from x import *` are skipped with a note, because their name set is not knowable from the file.

Usage: python3 scripts/check_python_names.py <file.py> [...]
Exit 0 with nothing printed when every file is clean.
"""
from __future__ import annotations

import ast
import builtins
import sys

# Module-level names CPython injects without a binding site.
MODULE_DUNDERS = {
    "__file__", "__name__", "__doc__", "__package__", "__loader__",
    "__spec__", "__builtins__", "__debug__", "__class__",
}


def collect(tree: ast.AST) -> tuple[set[str], bool]:
    """Return (every name bound anywhere in the file, whether the file star-imports)."""
    bound: set[str] = set(dir(builtins)) | MODULE_DUNDERS
    star = False
    for node in ast.walk(tree):
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            for alias in node.names:
                if alias.name == "*":
                    star = True
                bound.add(alias.asname or alias.name.split(".")[0])
        elif isinstance(node, ast.Name) and isinstance(node.ctx, (ast.Store, ast.Del)):
            bound.add(node.id)
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            bound.add(node.name)
            a = node.args
            for arg in [*a.posonlyargs, *a.args, *a.kwonlyargs, a.vararg, a.kwarg]:
                if arg is not None:
                    bound.add(arg.arg)
        elif isinstance(node, ast.ClassDef):
            bound.add(node.name)  # a class body's names are stored bindings, caught by the Name/Store branch
        elif isinstance(node, ast.Lambda):
            a = node.args
            for arg in [*a.posonlyargs, *a.args, *a.kwonlyargs, a.vararg, a.kwarg]:
                if arg is not None:
                    bound.add(arg.arg)
        elif isinstance(node, ast.ExceptHandler) and node.name:
            bound.add(node.name)
        elif isinstance(node, (ast.Global, ast.Nonlocal)):
            bound.update(node.names)
        elif isinstance(node, ast.NamedExpr):  # walrus
            if isinstance(node.target, ast.Name):
                bound.add(node.target.id)
        elif isinstance(node, (ast.Import, ast.ImportFrom)):
            pass  # handled above; kept here so the branch order stays readable
    return bound, star


def check(path: str) -> list[str]:
    src = open(path, encoding="utf-8").read()
    tree = ast.parse(src, filename=path)
    bound, star = collect(tree)
    if star:
        print(f"note: {path} uses `import *`; name resolution skipped", file=sys.stderr)
        return []
    bad = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Load) and node.id not in bound:
            bad.append(f"{path}:{node.lineno}: name {node.id!r} is used but bound nowhere in the file")
    return bad


def main(argv: list[str]) -> int:
    problems: list[str] = []
    for path in argv:
        try:
            problems.extend(check(path))
        except OSError as exc:
            problems.append(f"{path}: cannot read ({exc})")
        except SyntaxError as exc:
            problems.append(f"{path}: does not parse ({exc})")
    for line in dict.fromkeys(problems):
        print(line)
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
