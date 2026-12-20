"""Reconcile Python test methods with unittest discovery and execution."""
from __future__ import annotations

import ast
from collections import Counter
import hashlib
import inspect
from pathlib import Path
import sys
import unittest

SERVICE = Path(__file__).resolve().parents[1] / "python_service"
TEST_PREFIX = "test_"


def definitions(scope: ast.AST):
    """Include conditional definitions, stopping at each new lexical scope."""
    for child in ast.iter_child_nodes(scope):
        if isinstance(child, (ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
            yield child
        elif not isinstance(child, ast.expr):
            yield from definitions(child)


def _empty_check(node: ast.stmt) -> bool:
    """Reject only plainly inert bodies. A helper call can be an assertion."""
    if isinstance(node, (ast.Pass, ast.FunctionDef, ast.AsyncFunctionDef)):
        return True
    if isinstance(node, ast.Assert):
        return isinstance(node.test, ast.Constant) and node.test.value is True
    if isinstance(node, (ast.Expr, ast.Return)):
        return node.value is None or isinstance(node.value, (ast.Constant, ast.Compare))
    return False


def _sources(folder: Path):
    for path in sorted(folder.rglob("*.py")):
        yield path.relative_to(folder).as_posix(), path.read_bytes()


def inventory(folder: Path, *, snapshot: dict[str, str] | None = None) -> Counter[str]:
    declared: Counter[str] = Counter()
    for name, source in _sources(folder):
        if snapshot is not None:
            snapshot[name] = hashlib.sha256(source).hexdigest()
        path = folder / name
        module = name[:-3].replace("/", ".")
        tree = ast.parse(source, filename=str(path))
        count = 0
        for node in definitions(tree):
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name.startswith("test"):
                raise ValueError(f"{path}:{node.lineno}: unittest ignores module-level {node.name}")
            if not isinstance(node, ast.ClassDef):
                continue
            for method in definitions(node):
                if isinstance(method, (ast.FunctionDef, ast.AsyncFunctionDef)) and method.name.startswith("test"):
                    key = f"{module}.{node.name}.{method.name}"
                    declared[key] += 1
                    if declared[key] != 1:
                        raise ValueError(f"{path}:{method.lineno}: duplicate test {key}")
                    if all(_empty_check(stmt) for stmt in method.body):
                        raise ValueError(f"{path}:{method.lineno}: empty or ignored check {key}")
                    count += 1
        if count and not path.name.startswith(TEST_PREFIX):
            raise ValueError(f"{path}: tests outside unittest discovery pattern {TEST_PREFIX}*.py")
        if not count and path.name.startswith(TEST_PREFIX):
            raise ValueError(f"{path}: no test methods")
    if not declared:
        raise ValueError("No Python test files")
    return declared


def _check_callable(method, name: str, *, async_allowed: bool) -> None:
    if inspect.isgeneratorfunction(method) or inspect.isasyncgenfunction(method):
        raise ValueError(f"{name}: unittest cannot iterate a generator test or fixture")
    if inspect.iscoroutinefunction(method) and not async_allowed:
        raise ValueError(f"{name}: async test requires IsolatedAsyncioTestCase and an async-compatible hook")


def _flatten(suite: unittest.TestSuite):
    for item in suite:
        if isinstance(item, unittest.TestSuite):
            yield from _flatten(item)
        else:
            yield item


def _fixtures(owner, hooks, *, isolated=False) -> None:
    if owner is None:
        return
    for hook in hooks:
        method = getattr(owner, hook, None)
        if method is None:
            continue
        if hook.startswith("async") and not isolated:
            raise ValueError(f"{owner.__name__}: unittest ignores {hook} on a plain TestCase")
        _check_callable(method, f"{owner.__name__}.{hook}", async_allowed=hook.startswith("async"))


def cases(suite: unittest.TestSuite):
    checked = set()
    for item in _flatten(suite):
        isolated = isinstance(item, unittest.IsolatedAsyncioTestCase)
        _check_callable(getattr(item, item._testMethodName), item.id(), async_allowed=isolated)
        cls = type(item)
        if cls.__module__ not in checked:
            checked.add(cls.__module__)
            _fixtures(sys.modules.get(cls.__module__), ("setUpModule", "tearDownModule"))
        if cls not in checked:
            checked.add(cls)
            # Even IsolatedAsyncioTestCase invokes ordinary fixtures synchronously.
            _fixtures(cls, ("setUp", "tearDown", "setUpClass", "tearDownClass"))
            _fixtures(cls, ("asyncSetUp", "asyncTearDown"), isolated=isolated)
        yield item.id()


def reconcile(expected: Counter[str], actual: Counter[str], phase: str) -> None:
    if actual != expected:
        missing = list((expected - actual).elements())[:8]
        extra = list((actual - expected).elements())[:8]
        raise ValueError(f"{phase} mismatch, missing={missing}, unexpected={extra}")


class AccountedResult(unittest.TextTestResult):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.started: Counter[str] = Counter()
        self.stopped: Counter[str] = Counter()
        self.passed: Counter[str] = Counter()
        self.skipped_methods: Counter[str] = Counter()
        self.skipped_subtests = 0

    def startTest(self, test):
        self.started[test.id()] += 1
        super().startTest(test)

    def stopTest(self, test):
        self.stopped[test.id()] += 1
        super().stopTest(test)

    def addSuccess(self, test):
        self.passed[test.id()] += 1
        super().addSuccess(test)

    def verify(self, expected: Counter[str]) -> bool:
        reconcile(expected, self.started, "start")
        reconcile(expected, self.stopped, "stop")
        if not self.wasSuccessful() or self.testsRun != sum(expected.values()):
            return False
        # startTest/stopTest alone do not demonstrate a terminal result.
        skipped_methods: Counter[str] = Counter()
        skipped_parents: set[str] = set()
        for test, _ in self.skipped:
            # unittest reports each skipped subtest separately and suppresses
            # addSuccess for its parent. Only the parent is in the inventory.
            parent = getattr(test, "test_case", None)
            if isinstance(parent, unittest.TestCase) and test.id().startswith(parent.id() + " "):
                skipped_parents.add(parent.id())
            else:
                skipped_methods[test.id()] += 1
        self.skipped_subtests = len(self.skipped) - sum(skipped_methods.values())
        skipped_methods.update(skipped_parents - skipped_methods.keys())
        self.skipped_methods = skipped_methods
        outcomes = self.passed + skipped_methods
        outcomes.update(test.id() for test, _ in self.expectedFailures)
        reconcile(expected, outcomes, "outcome")
        return True


def source_snapshot(folder: Path) -> dict[str, str]:
    return {name: hashlib.sha256(source).hexdigest() for name, source in _sources(folder)}


def require_same_sources(folder: Path, before: dict[str, str]) -> None:
    after = source_snapshot(folder)
    if before != after:
        changed = sorted(name for name in before.keys() | after.keys() if before.get(name) != after.get(name))
        raise ValueError(f"test sources changed during execution: {changed[:8]}")


def main() -> int:
    if not __debug__:
        raise RuntimeError("Python optimization disables assert statements")
    folder = SERVICE / "tests"
    sys.path.insert(0, str(SERVICE))
    before: dict[str, str] = {}
    expected = inventory(folder, snapshot=before)
    loader = unittest.TestLoader()
    suite = loader.discover(str(folder), pattern=f"{TEST_PREFIX}*.py")
    if loader.errors:
        raise RuntimeError("\n".join(loader.errors))
    reconcile(expected, Counter(cases(suite)), "discovery")
    require_same_sources(folder, before)
    result = unittest.TextTestRunner(resultclass=AccountedResult).run(suite)
    require_same_sources(folder, before)
    if not result.verify(expected):
        return 1
    files = sum(Path(name).name.startswith(TEST_PREFIX) for name in before)
    print(f"[python-inventory] {files} files, "
          f"{result.testsRun} tests, {len(result.passed)} passed, {len(result.skipped_methods)} skipped, "
          f"{len(result.expectedFailures)} expected failures, {result.skipped_subtests} skipped subtests")
    return 0


if __name__ == "__main__":
    sys.exit(main())
