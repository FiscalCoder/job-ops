"""python3 diagnose_test.py: the limits, the menus and the conversation, with a made-up Claude."""
import datetime as dt
import json
import os
import sys
import tempfile
import unittest

HOME = tempfile.mkdtemp()
os.environ.update(KEEPER_HOME=HOME, HEAL_HOME=f"{HOME}/heal", AUTO_HOME=f"{HOME}/auto", SETTLE_SECONDS="0")
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import diagnose as d  # noqa: E402

for folder in ("state", "heal/io/private", "heal/base/docs", "auto/state"):
    os.makedirs(f"{HOME}/{folder}")
AT = dt.datetime(2026, 12, 22, 8, tzinfo=dt.timezone.utc)
ago = lambda h, *cases: {"at": (AT - dt.timedelta(hours=h)).isoformat(), "cases": list(cases)}


class Limits(unittest.TestCase):
    def test_twice_a_day_and_not_the_same_again(self):
        self.assertEqual(d.may_start(["tunnel"], [], AT)[0], ["tunnel"])
        self.assertEqual(d.may_start(["tunnel"], [ago(5, "tunnel")], AT)[0], [])
        self.assertEqual(d.may_start(["tunnel", "disk"], [ago(5, "tunnel")], AT)[0], ["disk"])
        self.assertEqual(d.may_start(["disk"], [ago(5, "a"), ago(9, "b")], AT)[0], [])
        self.assertEqual(d.may_start(["tunnel"], [ago(25, "tunnel")], AT)[0], ["tunnel"])


class Menus(unittest.TestCase):
    def test_only_what_is_on_the_list(self):
        ran = []
        d.run, kept = (lambda args, *a, **k: ran.append(args) or (0, "")), d.run
        try:
            seen = d.carry_out({"looks": [{"look": "logs", "name": "mysql"}, {"look": "shell", "name": "id"}, {"look": "file", "name": "../config"}, {"look": "file", "name": "/etc/shadow"}],
                                "actions": [{"do": "restart", "name": "mysql"}, {"do": "recreate", "name": "sites"}, {"do": "rm"}]}, [], lambda c: [])
        finally:
            d.run = kept
        self.assertEqual(ran, [])
        self.assertEqual(sum("refused" in s for s in seen), 7)

    def test_secrets_are_hidden(self):
        for text in ("Authorization: Bearer abc.def", "NTFY_TOKEN=tk_abcdef", '"password":"hunter2"', "me@mail.example", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIi.abc"):
            self.assertIn("[hidden]", d.mask(text))
            self.assertNotRegex(d.mask(text), "hunter2|abcdef|me@|eyJ|abc.def")

    def test_code_faults_go_to_self_heal(self):
        self.assertEqual(d.do_code({"text": "short"})[0], 1)
        self.assertEqual(d.do_code({"title": "lists", "text": "x" * 100})[0], 0)
        self.assertIn("lists", json.load(open(f"{HOME}/heal/io/private/from-keeper.json"))["key"])


class Conversation(unittest.TestCase):
    def test_looks_acts_and_ends(self):
        asked, ran = [], []
        answers = iter(["Let me look.", '{"looks": [{"look": "applying"}]}', '```json\n{"actions": [{"do": "pause"}], "why": "x"}\n```', '{"done": "fixed", "cause": "c", "what": "w"}'])
        d.run, kept = (lambda args, *a, **k: ran.append(args) or (0, "fine")), d.run
        try:
            end = d.diagnose({"disk": "full"}, lambda p: asked.append(p) or next(answers), lambda c: ["disk"])
        finally:
            d.run = kept
        self.assertEqual(end["done"], "fixed")
        self.assertEqual(len(asked), 4)
        self.assertIn("couldn't be read", asked[1])
        self.assertIn("still broken after that: disk", asked[3])
        self.assertTrue(os.path.exists(f"{HOME}/auto/pause"))

    def test_it_ends_by_itself(self):
        d.run, kept = (lambda *a, **k: (0, "")), d.run
        try:
            turns = []
            end = d.diagnose({"disk": "full"}, lambda p: turns.append(p) or '{"looks": []}', lambda c: c)
        finally:
            d.run = kept
        self.assertEqual((end["done"], len(turns)), ("can't", d.MAX_TURNS))


if __name__ == "__main__":
    unittest.main()
