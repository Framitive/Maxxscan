"""No Modal credentials or SDK required to verify the adapter's control flow."""
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

from scanner_adapter import configuration,execute

class AdapterTest(unittest.TestCase):
    def test_fixed_config_rejects_redirecting_scope(self):
        with tempfile.TemporaryDirectory() as d:
            config=Path(d)/"input.json"
            config.write_text(json.dumps(dict(app="local",image="not-used",target="https://else.invalid/",timeout_seconds=110)))
            with self.assertRaises(ValueError):
                configuration(config)

    def test_no_decryption_or_public_ports_and_cleanup_on_failure(self):
        route=Mock()
        sdk=SimpleNamespace(App=Mock(),Image=Mock(),Sandbox=Mock(),OutboundRoute=route,OutboundPolicy=Mock())
        sandbox=sdk.Sandbox.create.return_value
        sandbox.wait.side_effect=RuntimeError("injected failure")
        with self.assertRaisesRegex(RuntimeError,"injected failure"):
            execute(dict(app="approved-test",image="example.invalid/repo@sha256:"+"f"*64,target="https://example.com/",timeout_seconds=110),sdk)
        sdk.App.lookup.assert_called_once_with("approved-test",create_if_missing=False)
        route.tls.assert_called_once_with(domains=["example.com"])
        route.any.return_value.block.assert_called_once_with()
        self.assertFalse(sdk.OutboundPolicy.call_args.kwargs["allow_tls_decryption"])
        self.assertFalse(set(sdk.Sandbox.create.call_args.kwargs)&{"encrypted_ports","unencrypted_ports","secrets"})
        sandbox.terminate.assert_called_once_with()

if __name__=="__main__":
    unittest.main()
