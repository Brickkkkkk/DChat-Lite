"""Deploy the optional DeepChat mailbox and configure private email login."""
import argparse
import getpass
import hmac
import json
import os
import re
import secrets
import shutil
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
import warnings
from pathlib import Path

from invite import check_url, mint

SERVICE = "dchat-lite"
DATABASE = "dchat-lite"
KEY = "dchat-lite-invites"
SENDER = "dchat-lite-code-sender"
RUNTIME = "dchat-lite-runtime"
BUILDER = "dchat-lite-builder"
OWNER = "dchatmanaged"
SOURCE = Path(__file__).resolve().parent.parent / "cloud"
PROJECT_ID = re.compile(r"[a-z][a-z0-9-]{4,28}[a-z0-9]")
EMAIL_SETTINGS = ("DCHAT_ACCESS_MODE", "DCHAT_FIREBASE_PROJECT", "DCHAT_FIREBASE_API_KEY",
                  "DCHAT_PRIVATE_IDS", "DCHAT_EMAIL_METHOD")


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def named(items, name):
    return next((v for v in items if v["name"].split("/")[-1] == name), None)


def address_id(key, raw):
    # Same normalization, validation and HMAC domain as cloud/email.js.
    address = raw.strip().lower()
    user, _, host = address.partition("@")
    require(len(address) <= 254 and len(user) <= 64 and "." in host
            and re.fullmatch(r"[a-z0-9_+%'-]+(?:\.[a-z0-9_+%'-]+)*", user)
            and all(re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label)
                    for label in host.split(".")), "Invalid email address. No changes made.")
    return hmac.digest(key, ("deepchat/account/v1\n" + address).encode(), "sha256").hex()


def email_settings(service):
    entries = service["spec"]["template"]["spec"]["containers"][0]["env"]
    settings = {}
    for item in entries:
        if item["name"] in EMAIL_SETTINGS:
            require("valueFrom" not in item, "Unsupported email setting reference. No changes made.")
            settings[item["name"]] = item.get("value") or ""
    return settings


def sender_version(service):
    entries = service["spec"]["template"]["spec"]["containers"][0]["env"]
    reference = next((item.get("valueFrom", {}).get("secretKeyRef", {}) for item in entries
                      if item["name"] == "DCHAT_CODE_SENDER"), {})
    version = str(reference.get("key", ""))
    require(reference.get("name") == SENDER and version.isdecimal(),
            "Missing or unrecognized code sender reference. Check Secret Manager.")
    return version


def hidden_value(prompt):
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", getpass.GetPassWarning)
            return getpass.getpass(prompt).strip()
    except (getpass.GetPassWarning, EOFError, KeyboardInterrupt):
        raise SystemExit("Use an interactive Cloud Shell terminal. No changes made.")


def check_ready(service, private=False):
    status = service["status"]
    ready = status.get("latestReadyRevisionName")
    require(ready and ready == status.get("latestCreatedRevisionName", ready),
            "The latest revision is not ready. Check Cloud Run.")
    if private:
        for target in status.get("traffic") or []:
            # A tagged revision can be reached directly even at zero percent.
            if target.get("revisionName") and target["revisionName"] != ready:
                require(not target.get("tag") and not int(target.get("percent") or 0),
                        "An older Cloud Run revision is still reachable. Review traffic and revision tags.")


def check_secret_reference(service, version):
    entries = service["spec"]["template"]["spec"]["containers"][0]["env"]
    reference = next((item["valueFrom"]["secretKeyRef"] for item in entries
                      if item["name"] == "DCHAT_INVITE_KEY"), {})
    require(reference.get("name") == KEY and str(reference.get("key")) == version,
            "Secret version mismatch. Changing the signing secret changes private account identifiers.")


class Cloud:
    def __init__(self, project, region):
        self.project = project
        self.region = region
        self.location = f"--region={region}"
        self.runtime = f"{RUNTIME}@{project}.iam.gserviceaccount.com"
        self.builder = f"{BUILDER}@{project}.iam.gserviceaccount.com"

    def run(self, *args, data=None):
        # No interactive prompts, credential export, CLI config writes, or raw payload logging.
        command = ["gcloud", *args, "--project=" + self.project, "--quiet", "--no-log-http"]
        return subprocess.run(command, input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                              env={**os.environ, "CLOUDSDK_CORE_DISABLE_FILE_LOGGING": "true"},
                              text=True, check=True).stdout.strip()

    def get(self, *args):
        return json.loads(self.run(*args, "--format=json"))

    def billing(self):
        info = self.get("billing", "projects", "describe", self.project)
        require(info.get("billingEnabled") is True and info.get("billingAccountName"),
                "Billing is not active on the project. No billing account was changed.")
        return info["billingAccountName"].split("/")[-1]

    def budget(self):
        account = "--billing-account=" + self.billing()
        self.run("services", "enable", "billingbudgets.googleapis.com")
        name = "DChat Lite - " + self.project
        budgets = self.get("billing", "budgets", "list", account)
        if any(b.get("displayName") == name for b in budgets):
            print("A budget with the same name exists. Review its thresholds in Cloud Billing.")
            return
        number = str(self.get("projects", "describe", self.project)["projectNumber"])
        require(number.isdecimal(), "Unable to determine project number.")
        self.run("billing", "budgets", "create", account, "--display-name=" + name,
                 "--filter-projects=projects/" + number, "--budget-amount=5USD",
                 "--calendar-period=month", "--threshold-rule=percent=0.5",
                 "--threshold-rule=percent=0.9", "--threshold-rule=percent=1")
        print("Created a project-wide monthly US$5 alert. This does not cap spending.")

    def service(self):
        service = self.get("run", "services", "describe", SERVICE, self.location)
        require(service["metadata"].get("labels", {}).get(OWNER) == "true",
                "Refusing to manage a service not created by this script.")
        return service

    def pause(self):
        self.service()
        self.run("run", "services", "update", SERVICE, self.location, "--scaling=0")
        print("Cloud Run disabled. Database, secrets, logs and build artifacts remain.")

    def secret_version(self):
        version = self.get("secrets", "versions", "describe", "latest", "--secret=" + KEY)
        require(version["state"] == "ENABLED", "The latest invite secret is not enabled.")
        number = version["name"].split("/")[-1]
        require(number.isdecimal(), "Expected a numeric secret version.")
        return number

    def signing_key(self, service):
        version = self.secret_version()
        check_secret_reference(service, version)
        key = self.run("secrets", "versions", "access", version, "--secret=" + KEY)
        require(re.fullmatch("[a-f0-9]{64}", key) and int(key, 16), "Invalid signing secret.")
        return key

    def invite(self):
        service = self.service()
        require(email_settings(service).get("DCHAT_ACCESS_MODE", "invite") == "invite",
                "Invitations are disabled in private mode.")
        url = check_url(service["status"]["url"])
        print(mint(url, self.signing_key(service)))

    def browser_key(self):
        # This instance targets the separate Firebase project. Read only.
        try:
            billing = self.get("billing", "projects", "describe", self.project)
        except subprocess.CalledProcessError:
            raise SystemExit("Cannot verify Firebase project billing. Check billing read permissions.")
        require(billing.get("projectId", self.project) == self.project and billing.get("billingEnabled") is False
                and not billing.get("billingAccountName"),
                "Firebase must use a separate project with no linked billing account. No changes made.")
        try:
            keys = self.get("services", "api-keys", "list") or []
            candidates = [item for item in keys if not item.get("deleteTime")
                          and item.get("displayName") == "Browser key (auto created by Firebase)"]
            require(len(candidates) == 1,
                    "Expected exactly one Firebase auto-created Browser key. No changes made.")
            name = candidates[0].get("name", "")
            require(re.fullmatch(r"projects/(?:[0-9]+|" + re.escape(self.project)
                                 + r")/locations/global/keys/[a-zA-Z0-9_-]+", name),
                    "Invalid Firebase Browser key resource. No changes made.")
            # Resolve the ID against the selected project rather than trusting a project in the name.
            info = self.get("services", "api-keys", "get-key-string", name.split("/")[-1],
                            "--location=global")
        except subprocess.CalledProcessError:
            raise SystemExit("Cannot read Firebase Browser key. Check API Keys API and list/getKeyString permissions.")
        api = info.get("keyString") or ""
        require(re.fullmatch("[a-zA-Z0-9_-]{30,64}", api), "Missing or invalid Firebase Browser key.")
        return api

    def private_ids(self, service, empty):
        if empty:
            return ""
        key = bytes.fromhex(self.signing_key(service))
        ids = [address_id(key, hidden_value(f"Private email {i} (hidden): ")) for i in (1, 2)]
        require(ids[0] != ids[1], "Enter two distinct email addresses. No changes made.")
        return ":".join(ids)

    def configure_code(self, empty=False, open_signup=False):
        require(not (empty and open_signup), "--empty and --open cannot be combined.")
        service = self.service()
        check_ready(service, private=True)
        current = email_settings(service)
        require(not empty or not current.get("DCHAT_PRIVATE_IDS"),
                "Refusing to clear an existing private access list with --empty.")
        url = check_url(service["status"]["url"])
        with urllib.request.urlopen(url + "/health", timeout=20) as response:
            require(response.headers.get("X-DeepChat-Email-Code") == "1",
                    "Deploy the mailbox with code support before configuring login.")
        check_secret_reference(service, self.secret_version())
        ids = self.private_ids(service, empty or open_signup)
        # Reuse a pinned sender when changing the access list. No secret is printed.
        if current.get("DCHAT_EMAIL_METHOD") == "code":
            version = sender_version(service)
        else:
            existing = named(self.get("secrets", "list"), SENDER)
            require(not existing or existing.get("labels", {}).get(OWNER) == "true",
                    "The sender secret belongs to another application.")
            deployment = hidden_value("Apps Script deployment ID (hidden): ")
            key = hidden_value("DEEPCHAT_KEY from script properties (hidden): ")
            require(re.fullmatch("[A-Za-z0-9_-]{30,256}", deployment)
                    and re.fullmatch("[a-f0-9]{64}", key) and int(key, 16),
                    "Invalid sender settings. No changes made.")
            if not existing:
                self.run("secrets", "create", SENDER, "--replication-policy=automatic",
                         "--labels=" + OWNER + "=true")
            data = json.dumps({"type": "google", "deployment": deployment, "key": key})
            name = self.run("secrets", "versions", "add", SENDER, "--data-file=-",
                            "--format=value(name)", data=data)
            version = name.split("/")[-1]
            require(version.isdecimal(), "Could not pin the sender secret version.")
            self.run("secrets", "add-iam-policy-binding", SENDER,
                     "--member=serviceAccount:" + self.runtime, "--condition=None",
                     "--role=roles/secretmanager.secretAccessor", "--format=none")
        latest = self.service()
        check_ready(latest, private=True)
        require(service["status"]["latestReadyRevisionName"] == latest["status"]["latestReadyRevisionName"]
                and current == email_settings(latest), "Cloud Run configuration changed. Retry this operation.")
        settings = {"DCHAT_PRIVATE_IDS": ids, "DCHAT_ACCESS_MODE": "open" if open_signup else "private",
                    "DCHAT_EMAIL_METHOD": "code"}
        with tempfile.NamedTemporaryFile(mode="w", prefix="dchat-private-", suffix=".json") as flags:
            json.dump({"--update-env-vars": settings}, flags)
            flags.flush()
            self.run("run", "services", "update", SERVICE, self.location, "--flags-file=" + flags.name,
                     f"--update-secrets=DCHAT_CODE_SENDER={SENDER}:{version}", "--format=none")
        updated = self.service()
        check_ready(updated, private=True)
        actual = email_settings(updated)
        actual.setdefault("DCHAT_PRIVATE_IDS", "")
        require(actual == {**current, **settings} and sender_version(updated) == version,
                "Code configuration did not apply. Check Cloud Run.")
        print("Open email registration configured. No test email was sent." if open_signup
              else "Private login disabled (empty access list)." if empty
              else "Email codes configured for two addresses. No test email was sent.")

    def configure_email(self, empty=False):
        service = self.service()
        check_ready(service)
        current = email_settings(service)
        require(not empty or not current.get("DCHAT_PRIVATE_IDS"),
                "Refusing to clear an existing private access list with --empty.")
        require("DCHAT_EMAIL_METHOD" not in current,
                "Use configure-code for code login. No automatic method change.")
        project = os.environ.get("DCHAT_FIREBASE_PROJECT", current.get("DCHAT_FIREBASE_PROJECT", ""))
        require(PROJECT_ID.fullmatch(project) and project != self.project,
                "Set DCHAT_FIREBASE_PROJECT to a separate Firebase Spark project ID.")
        api = Cloud(project, self.region).browser_key()
        ids = self.private_ids(service, empty)
        latest = self.service()
        check_ready(latest)
        require(service["status"]["latestReadyRevisionName"] == latest["status"]["latestReadyRevisionName"]
                and current == email_settings(latest), "Cloud Run configuration changed. Retry this operation.")
        settings = {"DCHAT_FIREBASE_PROJECT": project, "DCHAT_FIREBASE_API_KEY": api,
                    "DCHAT_PRIVATE_IDS": ids, "DCHAT_ACCESS_MODE": "private"}
        # NamedTemporaryFile creates a 0600 file, unlinked even if gcloud fails.
        with tempfile.NamedTemporaryFile(mode="w", prefix="dchat-private-", suffix=".json") as flags:
            json.dump({"--update-env-vars": settings}, flags)
            flags.flush()
            self.run("run", "services", "update", SERVICE, self.location,
                     "--flags-file=" + flags.name, "--format=none")
        updated = self.service()
        check_ready(updated, private=True)
        actual = email_settings(updated)
        actual.setdefault("DCHAT_PRIVATE_IDS", "")
        require(actual == settings, "Email configuration did not apply. Check Cloud Run.")
        print("Private email login disabled (empty access list)." if empty
              else "Private email login configured for two addresses.")

    def provision(self):
        # Refuse same-name resources from other applications, including a pre-existing DB.
        existing = self.get("run", "services", "list", self.location)
        service = self.service() if any(s["metadata"]["name"] == SERVICE for s in existing) else None
        dbs = self.get("firestore", "databases", "list")
        db = named(dbs["databases"] if isinstance(dbs, dict) else dbs, DATABASE)
        secret = named(self.get("secrets", "list"), KEY)
        if secret:
            require(secret.get("labels", {}).get(OWNER) == "true",
                    "The invitation secret belongs to another application.")
        if db:
            require(secret and db["locationId"] == self.region and db["type"] == "FIRESTORE_NATIVE",
                    "The database is already in use or in a different region.")
        accounts = {a["email"]: a for a in self.get("iam", "service-accounts", "list")}
        for email in (self.runtime, self.builder):
            name = email.split("@")[0]
            title = "DChat Lite managed " + name
            if email in accounts:
                require(accounts[email].get("displayName") == title,
                        "Service account name conflict: " + name)
            else:
                self.run("iam", "service-accounts", "create", name, "--display-name=" + title)
        if not secret:
            self.run("secrets", "create", KEY, "--replication-policy=automatic",
                     "--labels=" + OWNER + "=true", "--data-file=-", data=secrets.token_hex(32))
        if not db:
            self.run("firestore", "databases", "create", "--database=" + DATABASE,
                     "--type=firestore-native", "--location=" + self.region)
        self.run("projects", "add-iam-policy-binding", self.project,
                 "--member=serviceAccount:" + self.builder, "--role=roles/run.builder",
                 "--condition=None", "--format=none")
        self.run("projects", "add-iam-policy-binding", self.project,
                 "--member=serviceAccount:" + self.runtime, "--role=roles/datastore.user",
                 f'--condition=expression=resource.name=="projects/{self.project}/databases/{DATABASE}",title=DChatLiteDatabase',
                 "--format=none")
        self.run("secrets", "add-iam-policy-binding", KEY,
                 "--member=serviceAccount:" + self.runtime, "--condition=None",
                 "--role=roles/secretmanager.secretAccessor", "--format=none")
        scope = ["--database=" + DATABASE, "--collection-group=dchat_expiring"]
        fields = self.get("firestore", "fields", "ttls", "list", *scope)
        if not named(fields, "expiresAt"):
            self.run("firestore", "fields", "ttls", "update", "expiresAt", *scope,
                     "--enable-ttl", "--async")
        return service

    def deploy(self):
        private = os.environ.get("DCHAT_PRIVATE_MODE", "0")
        require(private in ("0", "1"), "DCHAT_PRIVATE_MODE must be 0 or 1.")
        self.billing()
        self.run("services", "enable", "run.googleapis.com", "firestore.googleapis.com",
                 "secretmanager.googleapis.com", "cloudbuild.googleapis.com", "iam.googleapis.com",
                 "artifactregistry.googleapis.com", "cloudresourcemanager.googleapis.com")
        existing = self.provision()
        expected = email_settings(existing) if existing else {}
        version = self.secret_version()
        sender = sender_version(existing) if expected.get("DCHAT_EMAIL_METHOD") == "code" else None
        if expected.get("DCHAT_ACCESS_MODE") == "open":
            expected.setdefault("DCHAT_PRIVATE_IDS", "")
        if sender or expected.get("DCHAT_FIREBASE_PROJECT") or expected.get("DCHAT_PRIVATE_IDS"):
            check_secret_reference(existing, version)
        updates = f"GOOGLE_CLOUD_PROJECT={self.project},DCHAT_DATABASE={DATABASE}"
        if private == "1":
            updates += ",DCHAT_ACCESS_MODE=private"
            expected["DCHAT_ACCESS_MODE"] = "private"
        with tempfile.TemporaryDirectory(prefix="dchat-source-") as directory:
            for name in ("Dockerfile", "package.json", "package-lock.json", "server.js",
                         "mailbox.js", "protocol.js", "http.js", "firestore.js", "email.js", "accounts.js",
                         "captcha.js", "codes.js", "mailer.js", "delivery.js", "signals.js"):
                path = SOURCE / name
                require(path.is_file() and not path.is_symlink(), "Invalid source file: " + name)
                output = Path(directory) / name
                shutil.copyfile(path, output)
                output.chmod(0o644)
            self.run("run", "deploy", SERVICE, self.location, "--source=" + directory,
                     f"--build-service-account=projects/{self.project}/serviceAccounts/{self.builder}",
                     "--service-account=" + self.runtime, "--update-labels=" + OWNER + "=true",
                     "--no-invoker-iam-check", "--ingress=all", "--scaling=auto",
                     "--min=0", "--max=1", "--cpu-throttling", "--no-cpu-boost",
                     "--cpu=1", "--memory=512Mi", "--concurrency=16", "--timeout=20s",
                     "--update-env-vars=" + updates,
                     f"--update-secrets=DCHAT_INVITE_KEY={KEY}:{version}")
        service = self.service()
        url = check_url(service["status"]["url"])
        check_ready(service, private=expected.get("DCHAT_ACCESS_MODE") in ("private", "open"))
        if sender:
            require(sender_version(service) == sender, "Sender changed during deployment.")
        actual = email_settings(service)
        if "DCHAT_PRIVATE_IDS" in expected:
            actual.setdefault("DCHAT_PRIVATE_IDS", "")
        require(actual == expected, "Unexpected email configuration. Check Cloud Run.")
        for attempt in range(4):
            try:
                with urllib.request.urlopen(url + "/health", timeout=20) as response:
                    if json.loads(response.read(1024)).get("ok") is True:
                        print(f"Mailbox ready at {url}. Keep this address private.")
                        return
            except (urllib.error.URLError, OSError, ValueError):
                pass
            time.sleep(attempt + 1)
        raise SystemExit("Deployment finished but health check failed. Check Cloud Run and IAM.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("deploy", "invite", "pause", "budget", "configure-email", "configure-code"))
    parser.add_argument("project")
    parser.add_argument("region", nargs="?", default="asia-northeast1")
    parser.add_argument("--empty", action="store_true", help="Initialize private login with an empty access list")
    parser.add_argument("--open", action="store_true", help="Allow verified email registration without invites or a list")
    args = parser.parse_args()
    require(not args.open or (args.action == "configure-code" and not args.empty),
            "--open requires configure-code and cannot be combined with --empty.")
    require(PROJECT_ID.fullmatch(args.project), "Invalid project ID.")
    require(re.fullmatch(r"[a-z]+-[a-z]+[0-9]+", args.region), "Invalid region.")
    require(not args.empty or args.action in ("configure-email", "configure-code"), "--empty requires an email configuration action.")
    cloud = Cloud(args.project, args.region)
    try:
        if args.action == "configure-code":
            cloud.configure_code(args.empty, args.open)
        elif args.action == "configure-email":
            cloud.configure_email(args.empty)
        else:
            getattr(cloud, args.action)()
    except (urllib.error.URLError, TimeoutError):
        raise SystemExit("Service unreachable. Verify that the mailbox is running.")
    except FileNotFoundError:
        raise SystemExit("Install Google Cloud CLI or use Cloud Shell.")
    except subprocess.CalledProcessError as error:
        action = " ".join(error.cmd[1:3])
        raise SystemExit(f"gcloud {action} failed. Check permissions and project settings. No automatic rollback.")
    except (ValueError, KeyError, TypeError, IndexError):
        raise SystemExit("Unexpected gcloud response. Check the SDK version and project configuration.")


if __name__ == "__main__":
    main()
