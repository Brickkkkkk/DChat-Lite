"""Exercise deployment planning against a fake CLI. Never call Google Cloud."""
import base64
import hashlib
import hmac
import io
import json
import os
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
        env = patch.dict(os.environ, {"DCHAT_PRIVATE_MODE": "0",
                                      "DCHAT_FIREBASE_PROJECT": "sample-spark"}, clear=True)
        env.start()
        self.addCleanup(env.stop)
        self.cloud = cloud.Cloud("sample-cloud", "us-central1")
        self.commands = []
        self.secret = None
        self.billing = True
        self.db = []
        self.budgets = []
        self.spark = {"projectId": "sample-spark", "billingEnabled": False, "billingAccountName": ""}
        self.keys = [{"name": "projects/123/locations/global/keys/mock-id",
                      "displayName": "Browser key (auto created by Firebase)"}]
        self.api = "mock_" + "B" * 34
        self.flags = []
        self.failed = None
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
        self.health = health.start().return_value.__enter__.return_value
        self.health.read.return_value = b'{"ok":true}'
        self.health.headers = {"X-DeepChat-Email-Code": "1"}
        self.addCleanup(health.stop)
        output = redirect_stdout(io.StringIO())
        self.stdout = output.__enter__()
        self.addCleanup(output.__exit__, None, None, None)

    def update(self, settings):
        entries = self.service["spec"]["template"]["spec"]["containers"][0]["env"]
        entries[:] = [item for item in entries if item["name"] not in settings]
        entries.extend({"name": name, "value": value} for name, value in settings.items())

    def fake_cli(self, cmd, input=None, **kwargs):
        self.assertIn("--no-log-http", cmd)
        self.assertIn("--quiet", cmd)
        self.assertEqual(kwargs["env"]["CLOUDSDK_CORE_DISABLE_FILE_LOGGING"], "true")
        self.assertEqual(kwargs["stderr"], subprocess.PIPE)
        action = " ".join(cmd[1:]).split(" --")[0]
        self.commands.append(cmd)
        spark = {
            "billing projects describe sample-spark": self.spark,
            "services api-keys list": self.keys,
            "services api-keys get-key-string mock-id": {"keyString": self.api},
        }
        project = "sample-spark" if action in spark else "sample-cloud"
        self.assertEqual([v for v in cmd if v.startswith("--project=")], ["--project=" + project])
        if action.startswith("services api-keys get-key-string"):
            self.assertIn("--location=global", cmd)
        for arg in cmd:
            if arg.startswith("--flags-file="):
                path = Path(arg.split("=", 1)[1])
                self.assertEqual(path.stat().st_mode & 0o777, 0o600)
                self.assertEqual(action, "run services update dchat-lite")
                self.flags.append(path)
                payload = json.loads(path.read_text())
                self.assertEqual(list(payload), ["--update-env-vars"])
                if payload["--update-env-vars"].get("DCHAT_EMAIL_METHOD") == "code":
                    self.assertEqual(set(payload["--update-env-vars"]),
                                     {"DCHAT_EMAIL_METHOD", "DCHAT_PRIVATE_IDS", "DCHAT_ACCESS_MODE"})
                else:
                    self.assertEqual(set(payload["--update-env-vars"]), set(cloud.EMAIL_SETTINGS) - {"DCHAT_EMAIL_METHOD"})
                if action != self.failed:
                    self.update(payload["--update-env-vars"])
        if action == self.failed:
            raise subprocess.CalledProcessError(1, cmd, stderr="sensitive: " + self.api)
        if action in spark:
            return subprocess.CompletedProcess(cmd, 0, stdout=json.dumps(spark[action]))
        if action == "secrets versions add dchat-lite-code-sender":
            self.assertIn("--data-file=-", cmd)
            self.assertIn("--format=value(name)", cmd)
            self.sender_data = json.loads(input)
            return subprocess.CompletedProcess(cmd, 0, stdout="projects/123/secrets/dchat-lite-code-sender/versions/4")
        if action == "run services update dchat-lite" and any(v.startswith("--update-secrets=") for v in cmd):
            self.assertIn("--update-secrets=DCHAT_CODE_SENDER=dchat-lite-code-sender:4", cmd)
            entries = self.service["spec"]["template"]["spec"]["containers"][0]["env"]
            entries[:] = [e for e in entries if e["name"] != "DCHAT_CODE_SENDER"]
            entries.append({"name": "DCHAT_CODE_SENDER", "valueFrom": {"secretKeyRef": {
                "name": cloud.SENDER, "key": "4"}}})
        if action == "secrets create dchat-lite-invites":
            self.assertRegex(input, "^[0-9a-f]{64}$")
            self.secret = input
        if action == "run deploy dchat-lite":
            options = next(v.split("=", 1)[1] for v in cmd if v.startswith("--update-env-vars="))
            self.update(dict(item.split("=", 1) for item in options.split(",")))
            source = Path(next(v.split("=", 1)[1] for v in cmd if v.startswith("--source=")))
            self.assertTrue(all((p.stat().st_mode & 0o777) == 0o644 for p in source.iterdir()))
            self.assertEqual({p.name for p in source.iterdir()}, {
                "Dockerfile", "server.js", "mailbox.js", "protocol.js", "http.js",
                "firestore.js", "package.json", "package-lock.json", "email.js", "accounts.js",
                "captcha.js", "codes.js", "mailer.js", "delivery.js", "signals.js"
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

    def test_code_deployment_preserves_existing_login_ids_and_never_exposes_credentials(self):
        self.secret = "ab" * 32
        entries = ["a@example.test", "b@example.test"]
        self.update({"DCHAT_FIREBASE_PROJECT": "sample-spark", "DCHAT_ACCESS_MODE": "private"})
        deployment = "D" * 44
        key = "ef" * 32
        with patch.object(cloud.getpass, "getpass", side_effect=[deployment, key]):
            self.cloud.configure_code(True)
        self.assertEqual(self.sender_data, {"type": "google", "deployment": deployment, "key": key})
        self.assertEqual(cloud.email_settings(self.service)["DCHAT_PRIVATE_IDS"], "")
        with patch.object(cloud.getpass, "getpass", side_effect=entries):
            self.cloud.configure_code()
        settings = cloud.email_settings(self.service)
        self.assertEqual(settings["DCHAT_EMAIL_METHOD"], "code")
        self.assertEqual(settings["DCHAT_ACCESS_MODE"], "private")
        self.assertEqual(settings["DCHAT_PRIVATE_IDS"],
                         ":".join(cloud.address_id(bytes.fromhex(self.secret), email) for email in entries))
        self.assertEqual(cloud.sender_version(self.service), "4")
        self.assertFalse(any(c[1] == "billing" for c in self.commands))
        with self.assertRaisesRegex(SystemExit, "Refusing"):
            self.cloud.configure_code(True)
        with self.assertRaisesRegex(SystemExit, "configure-code"):
            self.cloud.configure_email()
        self.cloud.deploy()
        self.assertEqual(cloud.email_settings(self.service), settings)
        self.assertEqual(cloud.sender_version(self.service), "4")
        for value in [deployment, key, *entries, self.secret, settings["DCHAT_PRIVATE_IDS"], "--set-secrets="]:
            self.assertNotIn(value, str(self.commands) + self.stdout.getvalue())
        self.assertFalse(any(path.exists() for path in self.flags))

    def test_configure_code_refuses_old_servers_wrong_key_and_unsafe_sender(self):
        self.secret = "ab" * 32
        with patch.dict(self.health.headers, clear=True), self.assertRaisesRegex(SystemExit, "Deploy"):
            self.cloud.configure_code(True)
        for inputs in (["X" * 40, "0" * 64], ["https://example.test/", "ab" * 32],
                       ["x" * 40, "invalid"], EOFError):
            with patch.object(cloud.getpass, "getpass", side_effect=inputs), self.assertRaises(SystemExit):
                self.cloud.configure_code(True)
        with patch.object(self.cloud, "secret_version", return_value="2"), self.assertRaisesRegex(
                SystemExit, "Secret version mismatch"):
            self.cloud.configure_code(True)
        self.assertFalse(self.flags)
        self.assertFalse(any(c[1:3] == ["secrets", "create"] for c in self.commands))

    def test_open_code_opt_in_does_not_prompt_for_addresses_or_enable_invitations(self):
        self.secret = "ab" * 32
        self.update({"DCHAT_ACCESS_MODE": "private", "DCHAT_PRIVATE_IDS": ""})
        with patch.object(cloud.getpass, "getpass", side_effect=["D" * 44, "cd" * 32]) as prompts:
            self.cloud.configure_code(open_signup=True)
            self.assertEqual(prompts.call_count, 2)
        self.assertEqual(cloud.email_settings(self.service), {
            "DCHAT_ACCESS_MODE": "open", "DCHAT_PRIVATE_IDS": "", "DCHAT_EMAIL_METHOD": "code"})
        with self.assertRaisesRegex(SystemExit, "disabled"):
            self.cloud.invite()
        with self.assertRaisesRegex(SystemExit, "cannot be combined"):
            self.cloud.configure_code(empty=True, open_signup=True)
        self.cloud.deploy()
        self.assertEqual(cloud.email_settings(self.service)["DCHAT_ACCESS_MODE"], "open")
        self.cloud.configure_code(empty=True)
        self.assertEqual(cloud.email_settings(self.service)["DCHAT_ACCESS_MODE"], "private")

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
                     "--update-secrets=DCHAT_INVITE_KEY=dchat-lite-invites:1",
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

    def configure(self, *flags):
        with patch("sys.argv", ["cloud.py", "configure-email", "sample-cloud", "us-central1", *flags]):
            cloud.main()

    def test_first_revision_private_empty_and_redeploy_preserves_settings(self):
        with patch.dict(os.environ, DCHAT_PRIVATE_MODE="1"):
            self.cloud.deploy()
        deploy = [cmd for cmd in self.commands if cmd[1:3] == ["run", "deploy"]]
        self.assertEqual(len(deploy), 1)
        self.assertIn("--update-env-vars=GOOGLE_CLOUD_PROJECT=sample-cloud,"
                      "DCHAT_DATABASE=dchat-lite,DCHAT_ACCESS_MODE=private", deploy[0])
        self.assertFalse(any(cmd[1:4] == ["run", "services", "update"] for cmd in self.commands))
        with self.assertRaisesRegex(SystemExit, "disabled"):
            self.cloud.invite()
        self.assertNotIn("secrets versions access", str(self.commands[-1]))
        self.commands.clear()
        with patch.object(cloud.getpass, "getpass", side_effect=AssertionError("interactive")):
            self.configure("--empty")
        expected = {"DCHAT_ACCESS_MODE": "private", "DCHAT_FIREBASE_PROJECT": "sample-spark",
                    "DCHAT_FIREBASE_API_KEY": self.api, "DCHAT_PRIVATE_IDS": ""}
        self.assertEqual(cloud.email_settings(self.service), expected)
        self.assertEqual(len(self.flags), 1)
        self.assertFalse(self.flags[0].exists())
        self.assertTrue(all(cmd[1:3] in (["run", "services"], ["billing", "projects"],
                                        ["services", "api-keys"]) for cmd in self.commands))
        self.cloud.deploy()
        self.assertEqual(cloud.email_settings(self.service), expected)
        self.assertNotIn(self.api, str(self.commands) + self.stdout.getvalue())

    def test_interactive_uses_node_compatible_ids_and_private_file_only(self):
        self.secret = "ab" * 32
        entries = ["  A.B+mail@EXAMPLE.test  ", "Bob@example.test"]
        with patch.object(cloud.getpass, "getpass", side_effect=entries) as prompt:
            self.configure()
        self.assertEqual(prompt.call_count, 2)
        # Fixed vectors from cloud/email.js using the synthetic secret above.
        ids = ["99dcb717eac7db6dbec466cc2f2f9bc6b312dfca339eb0a6eb5ad36b048f67b7",
               "c2c00f486156f9ee875cbf1aabaa644ea7643556b48298d75c6eaaf8c4a4dd55"]
        expected = cloud.email_settings(self.service)
        self.assertEqual(expected["DCHAT_PRIVATE_IDS"], ":".join(ids))
        self.assertEqual(expected["DCHAT_ACCESS_MODE"], "private")
        del os.environ["DCHAT_FIREBASE_PROJECT"]
        with self.assertRaisesRegex(SystemExit, "Refusing"):
            self.configure("--empty")
        self.cloud.deploy()
        self.assertEqual(cloud.email_settings(self.service), expected)
        for value in [*ids, *entries, self.api, self.secret]:
            self.assertNotIn(value.lower().strip(), (str(self.commands) + self.stdout.getvalue()).lower())
        self.assertFalse(self.flags[0].exists())

    def test_no_upgrade_billing_link_or_writes_on_unsafe_spark_selection(self):
        for project in ("sample-cloud", "", "bad.project"):
            with patch.dict(os.environ, DCHAT_FIREBASE_PROJECT=project), self.assertRaisesRegex(
                    SystemExit, "separate"):
                self.configure("--empty")
        for fields in ({"billingEnabled": True}, {"billingAccountName": "billingAccounts/closed"},
                       {"billingEnabled": None}, {"projectId": "other-project"}):
            with patch.dict(self.spark, fields), self.assertRaisesRegex(SystemExit, "no linked billing"):
                self.configure("--empty")
        self.assertTrue(all(cmd[1:4] in (["run", "services", "describe"],
                                        ["billing", "projects", "describe"]) for cmd in self.commands))
        self.assertFalse(self.flags)

    def test_configured_mailbox_never_silently_rotates_account_secret(self):
        self.secret = "ab" * 32
        self.update({"DCHAT_FIREBASE_PROJECT": "sample-spark", "DCHAT_ACCESS_MODE": "private"})
        with patch.object(self.cloud, "secret_version", return_value="2"), self.assertRaisesRegex(
                SystemExit, "Secret version mismatch"):
            self.cloud.deploy()
        self.assertFalse(any(cmd[1:3] == ["run", "deploy"] for cmd in self.commands))

    def test_private_traffic_validation_accepts_latest_and_flags_old_tagged_revisions(self):
        status = self.service["status"]
        status["traffic"] = [{"latestRevision": True, "percent": 100}, {"revisionName": "old"}]
        cloud.check_ready(self.service, private=True)
        for target in ({"revisionName": "old", "percent": 1}, {"revisionName": "old", "tag": "test"}):
            status["traffic"] = [target]
            with self.assertRaisesRegex(SystemExit, "older Cloud Run revision"):
                cloud.check_ready(self.service, private=True)

    def test_api_key_errors_are_actionable_and_redacted(self):
        original = self.keys[0]
        for keys in ([], [original, original], [{**original, "displayName": "Android key"}],
                     [{**original, "deleteTime": "2025-01-01T00:00:00Z"}]):
            self.keys = keys
            with self.assertRaisesRegex(SystemExit, "Browser key"):
                self.configure("--empty")
        self.keys = [original]
        for action in ("billing projects describe sample-spark", "services api-keys list",
                       "services api-keys get-key-string mock-id"):
            self.failed = action
            with self.assertRaisesRegex(SystemExit, "permissions") as error:
                self.configure("--empty")
            self.assertNotIn(self.api, str(error.exception))
        self.assertFalse(self.flags)
        self.failed = "run services update dchat-lite"
        with self.assertRaisesRegex(SystemExit, "gcloud run services failed") as error:
            self.configure("--empty")
        self.assertFalse(self.flags[0].exists())
        self.assertNotIn(self.api, str(error.exception) + self.stdout.getvalue() + str(self.commands))

    def test_hidden_prompts_require_two_distinct_valid_addresses_and_unchanged_revision(self):
        self.secret = "ab" * 32
        for values in (["a..b@example.test"], ["a@-x.test"], ["a@example.test", " A@example.TEST "],
                       cloud.getpass.GetPassWarning, EOFError, KeyboardInterrupt):
            with patch.object(cloud.getpass, "getpass", side_effect=values), self.assertRaises(SystemExit):
                self.configure()
        values = iter(["a@example.test", "b@example.test"])

        def concurrent_update(_):
            self.update({"DCHAT_PRIVATE_IDS": "changed"})
            return next(values)

        with patch.object(cloud.getpass, "getpass", side_effect=concurrent_update), self.assertRaisesRegex(
                SystemExit, "changed"):
            self.configure()
        self.assertFalse(self.flags)


if __name__ == "__main__":
    unittest.main()
