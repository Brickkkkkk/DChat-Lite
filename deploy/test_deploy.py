"""Exercise deployment planning against a fake CLI. Never call Google Cloud."""
import base64
import hashlib
import hmac
import io
import json
import subprocess
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

import cloud
import invite


class InviteTests(unittest.TestCase):
    def test_signed_expiring_invitation(self):
        key = "ab" * 32
        url = "https://example-xyz.a.run.app"
        with patch.object(invite.time, "time", return_value=1700000000):
            code = invite.mint(url, key)
            self.assertNotEqual(code, invite.mint(url, key))
        self.assertTrue(code.startswith("dchat-invite-v1."))
        self.assertNotIn("=", code)
        decoded = json.loads(base64.urlsafe_b64decode(code.split(".")[1] + "=="))
        self.assertEqual(decoded["url"], url)
        exp, nonce, sig = decoded["token"].split(".")
        self.assertEqual(int(exp), 1700000600)
        self.assertRegex(nonce, "^[a-f0-9]{32}$")
        self.assertEqual(sig, hmac.new(bytes.fromhex(key), f"{exp}.{nonce}".encode(),
                                       hashlib.sha256).hexdigest())

    def test_rejects_bad_input(self):
        url = "https://example.run.app"
        for host in ("https://run.app", url + "/a", url + ".invalid", "https://a@b.run.app",
                     "http://example.run.app", "https://127.0.0.1"):
            with self.assertRaises(ValueError):
                invite.mint(host, "aa" * 32)
        with self.assertRaises(ValueError):
            invite.mint(url, "too short")


class DeploymentTests(unittest.TestCase):
    def setUp(self):
        self.cloud = cloud.Cloud("sample-cloud", "us-central1")
        self.commands = []
        self.secret = None
        self.billing = True
        self.db = []
        self.budgets = []
        self.service = {
            "metadata": {"name": cloud.SERVICE, "labels": {"dchatmanaged": "true"}},
            "status": {"url": "https://example.run.app", "latestReadyRevisionName": "r1",
                       "latestCreatedRevisionName": "r1"},
            "spec": {"template": {"spec": {"containers": [{"env": [
                {"name": "DCHAT_INVITE_KEY", "valueFrom": {"secretKeyRef": {
                    "name": cloud.KEY, "key": "1"}}}
            ]}]}}}
        }
        cli = patch.object(subprocess, "run", side_effect=self.fake_cli)
        cli.start()
        self.addCleanup(cli.stop)
        health = patch.object(cloud.urllib.request, "urlopen")
        health.start().return_value.__enter__.return_value.read.return_value = b'{"ok":true}'
        self.addCleanup(health.stop)
        output = redirect_stdout(io.StringIO())
        self.stdout = output.__enter__()
        self.addCleanup(output.__exit__, None, None, None)

    def fake_cli(self, cmd, input=None, **kwargs):
        self.assertIn("--project=sample-cloud", cmd)
        self.assertIn("--no-log-http", cmd)
        self.assertIn("--quiet", cmd)
        action = " ".join(cmd[1:]).split(" --")[0]
        self.commands.append(cmd)
        if action == "secrets create dchat-lite-invites":
            self.assertRegex(input, "^[0-9a-f]{64}$")
            self.secret = input
        if action == "run deploy dchat-lite":
            source = Path(next(v.split("=", 1)[1] for v in cmd if v.startswith("--source=")))
            self.assertEqual({p.name for p in source.iterdir()}, {
                "Dockerfile", "server.js", "mailbox.js", "protocol.js", "http.js",
                "firestore.js", "package.json", "package-lock.json"
            })
        results = {
            "billing projects describe sample-cloud": {"billingEnabled": self.billing,
                                                     "billingAccountName": "billingAccounts/demo"},
            "run services list": [self.service] if self.secret else [],
            "run services describe dchat-lite": self.service,
            "firestore databases list": self.db,
            "secrets list": [{"name": cloud.KEY, "labels": {"dchatmanaged": "true"}}] if self.secret else [],
            "secrets versions describe latest": {"state": "ENABLED", "name": "versions/1"},
            "iam service-accounts list": [],
            "firestore fields ttls list": [],
            "billing budgets list": self.budgets,
            "projects describe sample-cloud": {"projectNumber": "123456789"},
        }
        result = self.secret if action == "secrets versions access 1" else json.dumps(results.get(action, {}))
        return subprocess.CompletedProcess(cmd, 0, stdout=result)

    def test_missing_billing_stops_before_changes(self):
        self.billing = False
        with self.assertRaisesRegex(SystemExit, "Billing"):
            self.cloud.deploy()
        self.assertEqual(len(self.commands), 1)

    def test_refuses_foreign_resources(self):
        self.service["metadata"]["labels"].clear()
        with self.assertRaisesRegex(SystemExit, "Refusing"):
            self.cloud.pause()
        self.db = [{"name": "databases/dchat-lite"}]
        with self.assertRaisesRegex(SystemExit, "database"):
            self.cloud.deploy()
        self.assertIsNone(self.secret)

    def test_deploy_redeploy_invite_and_pause(self):
        self.cloud.deploy()
        key = self.secret
        self.db = [{"name": "databases/dchat-lite", "locationId": "us-central1",
                    "type": "FIRESTORE_NATIVE"}]
        self.cloud.deploy()
        self.assertEqual(self.secret, key)
        self.assertNotIn("dchat-invite-v1.", self.stdout.getvalue())
        self.cloud.invite()
        self.assertIn("dchat-invite-v1.", self.stdout.getvalue())
        self.cloud.pause()
        self.assertNotIn(key, self.stdout.getvalue() + str(self.commands))
        commands = "\n".join(" ".join(args) for args in self.commands)
        for flag in ("--scaling=0", "--min=0", "--max=1", "--cpu-throttling",
                     "--set-secrets=DCHAT_INVITE_KEY=dchat-lite-invites:1",
                     "projects/sample-cloud/databases/dchat-lite", "--enable-ttl"):
            self.assertIn(flag, commands)
        self.assertEqual(commands.count("firestore databases create"), 1)
        self.assertNotIn("budgets create", commands)

    def test_budget_project_scope(self):
        self.cloud.budget()
        self.assertIn("--filter-projects=projects/123456789", self.commands[-1])
        self.assertIn("--budget-amount=5USD", self.commands[-1])
        self.budgets = [{"displayName": "DChat Lite - sample-cloud"}]
        self.cloud.budget()
        self.assertEqual(self.commands[-1][1:4], ["billing", "budgets", "list"])


if __name__ == "__main__":
    unittest.main()
