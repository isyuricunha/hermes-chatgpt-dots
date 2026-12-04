import importlib.util
from pathlib import Path
import unittest
import argparse
spec=importlib.util.spec_from_file_location("dots_plugin",Path(__file__).resolve().parents[1]/"__init__.py")
p=importlib.util.module_from_spec(spec);spec.loader.exec_module(p)
class Tests(unittest.TestCase):
    def test_validation(self):
        p.validate({"action":"send","request_id":"one","text":"Olá"})
        for args in ({"action":"send","request_id":"../a","text":"x"},{"action":"send","request_id":"a","text":" "},{"action":"check","text":"x"},{"action":"configure","name":"Test"},{"action":"send","request_id":"a","text":"😀"*5001}):
            with self.assertRaises(ValueError):p.validate(args)
    def test_cli_schema(self):
        parser=argparse.ArgumentParser();p.setup_cli(parser)
        self.assertEqual(p.cli_args(parser.parse_args(["configure","--name","Test"])),{"action":"configure","name":"Test"})
        self.assertEqual(p.cli_args(parser.parse_args(["status","--request-id","one"])),{"action":"status","request_id":"one"})
    def test_registration(self):
        class C:
            def register_tool(self,**kw): self.tool=kw
            def register_cli_command(self,**kw): self.cli=kw
            def register_skill(self,name,path,description): self.skill=(name,path,description)
        c=C();p.register(c)
        self.assertEqual(c.tool["name"],"chatgpt_dots")
        self.assertEqual(c.cli["name"],"chatgpt-dots")
        self.assertEqual(c.skill[0], "sending-dot-messages")
        self.assertTrue(c.skill[1].is_file())
    def test_secret_rejection(self):
        class C:
            def redact_text(self,text,force):return "redacted"
        out=p.invoke(C(),{"action":"send","request_id":"one","text":"sensitive"})
        self.assertFalse(out["success"]);self.assertIn("credentials",out["error"])
if __name__=="__main__":unittest.main()
