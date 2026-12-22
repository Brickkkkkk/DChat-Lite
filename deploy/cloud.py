"""Deploy the optional single-project DChat mailbox using the operator's gcloud CLI."""
import argparse
import json
import re
import secrets
import shutil
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

from invite import check_url, mint

SERVICE = "dchat-lite"
DATABASE = "dchat-lite"
KEY = "dchat-lite-invites"
RUNTIME = "dchat-lite-runtime"
BUILDER = "dchat-lite-builder"
OWNER = "dchatmanaged"
SOURCE = Path(__file__).resolve().parent.parent / "cloud"


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def named(items, name):
    return next((v for v in items if v["name"].split("/")[-1] == name), None)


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
        return subprocess.run(command, input=data, stdout=subprocess.PIPE,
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

    def invite(self):
        service = self.service()
        url = check_url(service["status"]["url"])
        version = self.secret_version()
        env = service["spec"]["template"]["spec"]["containers"][0]["env"]
        reference = next((item["valueFrom"]["secretKeyRef"] for item in env
                          if item["name"] == "DCHAT_INVITE_KEY"), {})
        require(reference.get("name") == KEY and str(reference.get("key")) == version,
                "Secret version mismatch. Check the deployment before inviting devices.")
        key = self.run("secrets", "versions", "access", version, "--secret=" + KEY)
        print(mint(url, key))

    def provision(self):
        # Refuse same-name resources from other applications, including a pre-existing DB.
        existing = self.get("run", "services", "list", self.location)
        if any(s["metadata"]["name"] == SERVICE for s in existing):
            self.service()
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

    def deploy(self):
        self.billing()
        self.run("services", "enable", "run.googleapis.com", "firestore.googleapis.com",
                 "secretmanager.googleapis.com", "cloudbuild.googleapis.com", "iam.googleapis.com",
                 "artifactregistry.googleapis.com", "cloudresourcemanager.googleapis.com")
        self.provision()
        version = self.secret_version()
        with tempfile.TemporaryDirectory(prefix="dchat-source-") as directory:
            for name in ("Dockerfile", "package.json", "package-lock.json", "server.js",
                         "mailbox.js", "protocol.js", "http.js", "firestore.js"):
                path = SOURCE / name
                require(path.is_file() and not path.is_symlink(), "Invalid source file: " + name)
                shutil.copyfile(path, Path(directory) / name)
            self.run("run", "deploy", SERVICE, self.location, "--source=" + directory,
                     f"--build-service-account=projects/{self.project}/serviceAccounts/{self.builder}",
                     "--service-account=" + self.runtime, "--update-labels=" + OWNER + "=true",
                     "--no-invoker-iam-check", "--ingress=all", "--scaling=auto",
                     "--min=0", "--max=1", "--cpu-throttling", "--no-cpu-boost",
                     "--cpu=1", "--memory=512Mi", "--concurrency=16", "--timeout=20s",
                     f"--set-env-vars=GOOGLE_CLOUD_PROJECT={self.project},DCHAT_DATABASE={DATABASE}",
                     f"--set-secrets=DCHAT_INVITE_KEY={KEY}:{version}")
        service = self.service()
        url = check_url(service["status"]["url"])
        require(service["status"]["latestReadyRevisionName"] == service["status"]["latestCreatedRevisionName"],
                "The new revision is not ready. Check Cloud Run.")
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
    parser.add_argument("action", choices=("deploy", "invite", "pause", "budget"))
    parser.add_argument("project")
    parser.add_argument("region", nargs="?", default="asia-northeast1")
    args = parser.parse_args()
    require(re.fullmatch(r"[a-z][a-z0-9-]{4,28}[a-z0-9]", args.project), "Invalid project ID.")
    require(re.fullmatch(r"[a-z]+-[a-z]+[0-9]+", args.region), "Invalid region.")
    cloud = Cloud(args.project, args.region)
    try:
        getattr(cloud, args.action)()
    except FileNotFoundError:
        raise SystemExit("Install Google Cloud CLI or use Cloud Shell.")
    except subprocess.CalledProcessError:
        raise SystemExit("gcloud failed. Check the error above. No automatic rollback was performed.")
    except (ValueError, KeyError, TypeError, IndexError):
        raise SystemExit("Unexpected gcloud response. Check the SDK version and project configuration.")


if __name__ == "__main__":
    main()
