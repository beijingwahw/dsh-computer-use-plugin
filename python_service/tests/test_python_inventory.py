"""Regression cases for the service's unittest collection gate."""
from collections import Counter
import io
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
try:
    from python_test_inventory import AccountedResult, cases, inventory, reconcile, require_same_sources, source_snapshot
finally:
    sys.path.pop(0)


class TestInventory(unittest.TestCase):
    def test_rejects_invisible_or_overwritten_checks_without_importing(self):
        with tempfile.TemporaryDirectory() as root:
            folder = Path(root)
            file = folder / "test_sample.py"
            for source, reason in [
                ("def test_lost(): pass", "module-level"),
                ("print('import-only checks')", "no test methods"),
                ("class Tests:\n def test_x(self): check()\n async def test_x(self): check()", "duplicate test"),
                ("class Tests:\n def test_x(self): pass", "empty or ignored"),
                ("class Tests:\n def test_x(self): 'TODO'; ...", "empty or ignored"),
                ("class Tests:\n async def test_x(self): return actual == expected", "empty or ignored"),
                ("class Tests:\n def test_x(self): return False", "empty or ignored"),
                ("class Tests:\n def test_x(self): assert True", "empty or ignored"),
                ("class Tests:\n def test_x(self):\n  def uncalled(): self.fail()", "empty or ignored"),
            ]:
                with self.subTest(reason=reason):
                    file.write_text(source, encoding="utf-8")
                    with self.assertRaisesRegex(ValueError, reason):
                        inventory(folder)
            file.write_text("raise RuntimeError('never import')\nclass Tests:\n async def test_x(self): await check()",
                            encoding="utf-8")
            self.assertEqual(inventory(folder), Counter(["test_sample.Tests.test_x"]))

    def test_hidden_test_files_are_not_accepted_as_helpers(self):
        with tempfile.TemporaryDirectory() as root:
            folder = Path(root)
            (folder / "test_visible.py").write_text("class T:\n def test_a(self): check()", encoding="utf-8")
            nested = folder / "nested"
            nested.mkdir()
            helper = nested / "helpers.py"
            helper.write_text("def helper(): return 42", encoding="utf-8")
            before = {}
            self.assertEqual(inventory(folder, snapshot=before), Counter(["test_visible.T.test_a"]))
            self.assertEqual(before, source_snapshot(folder))
            self.assertIn("nested/helpers.py", before)
            helper.write_text("class Lost:\n def test_b(self): self.fail()", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "helpers.py.*outside unittest discovery"):
                inventory(folder)

    def test_same_method_count_does_not_hide_changed_tests_or_shared_helpers(self):
        with tempfile.TemporaryDirectory() as root:
            folder = Path(root)
            source = folder / "test_sample.py"
            helper = folder / "helper.py"
            source.write_text("class T:\n def test_x(self): pass", encoding="utf-8")
            helper.write_text("value = True", encoding="utf-8")
            before = source_snapshot(folder)
            (folder / "cache.pyc").write_bytes(b"cache")
            require_same_sources(folder, before)
            source.write_text("class T:\n def test_x(self): raise AssertionError", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "test_sample.py"):
                require_same_sources(folder, before)
            before = source_snapshot(folder)
            helper.unlink()
            with self.assertRaisesRegex(ValueError, "helper.py"):
                require_same_sources(folder, before)

    def test_conditional_checks_are_counted_without_executing_branches(self):
        with tempfile.TemporaryDirectory() as root:
            folder = Path(root)
            (folder / "test_sample.py").write_text(
                "if False:\n class Tests:\n  if True:\n   def test_missing(self): self.fail()\n"
                "class Live:\n def test_visible(self):\n  def test_helper(): self.fail()\n  test_helper()\n",
                encoding="utf-8",
            )
            expected = inventory(folder)
            self.assertEqual(expected, Counter(["test_sample.Tests.test_missing", "test_sample.Live.test_visible"]))
            with self.assertRaisesRegex(ValueError, "discovery mismatch.*test_missing"):
                reconcile(expected, Counter(["test_sample.Live.test_visible"]), "discovery")

    def test_rejects_missing_extra_and_replaced_ids_even_with_matching_counts(self):
        expected = Counter(["a", "b"])
        reconcile(expected, Counter(["b", "a"]), "start")
        for items in (["a"], ["a", "b", "c"], ["a", "a"], ["a", "c"]):
            with self.subTest(items=items), self.assertRaisesRegex(ValueError, "stop mismatch"):
                reconcile(expected, Counter(items), "stop")

    def test_discovery_rejects_tests_that_unittest_would_never_enter(self):
        class Invisible(unittest.TestCase):
            async def test_no_await(self):
                self.fail()

            def test_generator(self):
                self.fail()
                yield 1

        class AsyncGenerator(unittest.IsolatedAsyncioTestCase):
            async def test_generator(self):
                self.fail()
                yield 1

        for case, reason in [
            (Invisible("test_no_await"), "IsolatedAsyncioTestCase"),
            (Invisible("test_generator"), "generator test"),
            (AsyncGenerator("test_generator"), "generator test"),
        ]:
            with self.subTest(case=case), self.assertRaisesRegex(ValueError, reason):
                list(cases(unittest.TestSuite([case])))

    def test_ordinary_hooks_are_not_awaited_even_on_async_test_cases(self):
        async def async_hook(self):
            self.fail()

        def generator_hook(self):
            self.fail()
            yield

        for base, hook, method in [
            (unittest.TestCase, "asyncSetUp", async_hook),
            (unittest.TestCase, "tearDown", generator_hook),
            (unittest.IsolatedAsyncioTestCase, "setUp", async_hook),
            (unittest.IsolatedAsyncioTestCase, "asyncTearDown", generator_hook),
            (unittest.TestCase, "tearDownClass", classmethod(async_hook)),
        ]:
            case = type("BrokenHook", (base,), {hook: method, "test_x": lambda self: self.fail()})
            with self.subTest(hook=hook), self.assertRaisesRegex(ValueError, hook):
                list(cases(unittest.TestLoader().loadTestsFromTestCase(case)))

        class Synchronous(unittest.TestCase):
            def test_body(self):
                self.fail()

        with patch.object(sys.modules[__name__], "setUpModule", async_hook, create=True):
            with self.assertRaisesRegex(ValueError, "setUpModule"):
                list(cases(unittest.TestLoader().loadTestsFromTestCase(Synchronous)))

    def test_result_requires_one_outcome_for_each_started_test(self):
        class Incomplete(unittest.TestCase):
            def test_hidden(self):
                self.fail()

            def run(self, result):
                result.startTest(self)
                for _ in range(self.reports):
                    result.addSuccess(self)
                result.stopTest(self)
                return result

        for reports in (0, 2):
            case = Incomplete("test_hidden")
            case.reports = reports
            result = unittest.TextTestRunner(stream=io.StringIO(), resultclass=AccountedResult).run(case)
            self.assertTrue(result.wasSuccessful())
            with self.subTest(reports=reports), self.assertRaisesRegex(ValueError, "outcome mismatch"):
                result.verify(Counter([case.id()]))

    def test_real_async_skip_subtests_and_expected_failure_are_accounted(self):
        entered = []

        class Mixed(unittest.IsolatedAsyncioTestCase):
            async def test_awaited(self):
                entered.append("awaited")

            def test_skipped(self):
                self.skipTest("fixture")

            def test_subtests(self):
                for index in range(2):
                    with self.subTest(index=index):
                        self.skipTest("conditional")

            @unittest.expectedFailure
            def test_expected(self):
                self.fail()

        suite = unittest.TestLoader().loadTestsFromTestCase(Mixed)
        expected = Counter(cases(suite))
        result = unittest.TextTestRunner(stream=io.StringIO(), resultclass=AccountedResult).run(suite)
        self.assertTrue(result.verify(expected))
        self.assertEqual(entered, ["awaited"])
        self.assertEqual(len(result.skipped), 3)
        self.assertEqual(result.skipped_subtests, 2)
        self.assertEqual(result.skipped_methods, Counter([
            Mixed("test_subtests").id(), Mixed("test_skipped").id(),
        ]))
        self.assertEqual(result.passed, Counter([Mixed("test_awaited").id()]))
        self.assertEqual(len(result.expectedFailures), 1)
