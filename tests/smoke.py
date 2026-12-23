"""Test an unpaired launcher using only a temporary profile and local HTTP."""
import json, os, socket, subprocess, sys, tempfile, time
from http.client import HTTPConnection
from pathlib import Path

exe = Path(sys.argv[1]).resolve()
port = 17643
url = f'http://127.0.0.1:{port}'
def http(path, headers=None, body=None):
    conn = HTTPConnection("127.0.0.1", port, timeout=4)
    try:
        conn.request("GET" if body is None else "POST", path, body, headers or {})
        response = conn.getresponse()
        if response.status in (200, 204, 400):
            assert response.getheader("Cache-Control") == "no-store"
        if path == "/":
            policy = response.getheader("Content-Security-Policy", "")
            ancestors = [d.split()[1:] for d in policy.split(";")
                         if d.split()[:1] == ["frame-ancestors"]]
            assert len(ancestors) == 1 and set(ancestors[0]) == {
                "'self'", "http://127.0.0.1:*", "http://localhost:*", "dsh-app://app"
            }, policy
        return response.status, response.read()
    finally:
        conn.close()

def call(method, params):
    req = {'jsonrpc':'2.0','id':1, 'method':method, 'params':params}
    p.stdin.write(json.dumps(req)+'\n')
    p.stdin.flush()
    return json.loads(p.stdout.readline())

with socket.socket() as probe:
    assert probe.connect_ex(("127.0.0.1", port)) != 0, "Existing DChat instance detected"
with tempfile.TemporaryDirectory() as work:
    env = dict(os.environ, HOME=work, LOCALAPPDATA=work)
    env.pop("DCHAT_HUB_URL",None)
    p = subprocess.Popen([str(exe),"mcp"],stdin=subprocess.PIPE,stdout=subprocess.PIPE,encoding="utf-8",env=env)
    try:
        assert call("initialize",{"protocolVersion":"2025-06-18"})["result"]["protocolVersion"]=="2025-06-18"
        assert [t["name"] for t in call("tools/list",{})["result"]["tools"]]==["dchat_open"]
        assert "error" in call("tools/call",{"name":"dchat_open","arguments":{"text":"test"}})
        assert call("resources/list",{})["result"]["resources"]==[]
        res=call("tools/call",{"name":"dchat_open","arguments":{}})
        assert res["result"]["content"]==[{"text":"[打开私聊]("+url+"/)","type":"text"}],res
        assert subprocess.check_output([str(exe),'start'],env=env,encoding='utf-8').strip()==url+'/'
        for path in ("/","/app.js","/style.css"):assert http(path)[0]==200
        h={"X-DChat":"1"}
        assert http("/api/state")[0]==403
        assert http("/api/state",dict(h, Origin="https://example.invalid"))[0]==403
        # The desktop shell can embed the panel, but cannot read the API directly.
        assert http("/api/state",dict(h, Origin="dsh-app://app"))[0]==403
        data=json.loads(http("/api/state",h)[1])
        assert data["peer"] is None and len(data["me"])==64 and not data["messages"]
        assert data["pendingCount"] == 0 and data["queueError"] is None
        assert http("/api/state",dict(h,**{"X-DChat-Revision":data["revision"]}))[0]==204
        h.update({"Origin":url, "Content-Type":"application/json"})
        assert http("/api/pair",h,json.dumps({"peer":data["me"]}))[0]==400
        cancel = json.dumps({"peer":data["me"], "id":"unknown"})
        assert http("/api/cancel",dict(h, Origin="https://example.invalid"),cancel)[0]==403
        assert http("/api/cancel",h,cancel)[0]==400
        assert http("/api/clear",h,json.dumps({"peer":data["me"]}))[0]==400
        assert not (Path(work)/'.dchat-lite/outbox').exists()
        assert data["cloud"]["url"] is None and not data["cloud"]["busy"]
        assert http("/api/cloud/join", h, json.dumps({"invite":"invalid"}))[0]==400
        assert http("/api/cloud/leave", h,"{}")[0]==400
        assert http("/api/cloud/poll", h,"{}")[0]==400
        assert http("/api/cloud/join", dict(h, Origin="https://example.invalid"), "{}")[0]==403
        directory = data["directory"]
        assert directory["me"] is None and directory["active"] is None
        assert not any(directory[k] for k in ("friends","incoming","outgoing","devices","busy","synced",
                                             "revoked","emailPending","emailSession","emailUrl","emailMethod"))
        captcha = json.dumps({"url":"http://127.0.0.1:17643"})
        assert http("/api/contacts/email_captcha",dict(h,Origin="https://example.invalid"),captcha)[0]==403
        assert http("/api/contacts/email_captcha",{"Content-Type":"application/json"},captcha)[0]==403
        start = json.dumps({"url":"http://127.0.0.1:17643","email":"demo@example.test"})
        login = json.dumps({"session":"00000000-0000-4000-8000-000000000000", "name":"",
                            "link":"https://demo.firebaseapp.com/__/auth/action?mode=signIn&oobCode=example"})
        assert http("/api/contacts/email_start",dict(h,Origin="https://example.invalid"),start)[0]==403
        assert http("/api/contacts/email_login",dict(h,Origin="https://example.invalid"),login)[0]==403
        registration = json.dumps({"name":"测试", "invite":"invalid"})
        assert http("/api/contacts/register",dict(h, Origin="https://example.invalid"),registration)[0]==403
        assert http("/api/contacts/register",{"Content-Type":"application/json"},registration)[0]==403
        for action, payload in (
            ("register",registration), ("register", '{"name":" "}'),
            ("email_captcha",captcha),
            ("email_captcha",json.dumps({"url":"https://a.run.app","email":"demo@example.test"})),
            ("email_start",json.dumps({"url":"https://a.run.app","email":"demo@example.test","captcha":"a"*32,"answer":1234})),
            ("email_login",json.dumps({"session":json.loads(login)["session"], "code":"001234"})),
            ("email_start",start), ("email_start",json.dumps({"url":"https://a.run.app/evil","email":"demo@example.test"})),
            ("email_start",json.dumps({"url":"https://foo.run.app","email":"invalid"})),
            ("email_login",login), ("email_login",json.dumps(dict(json.loads(login),url="https://x.run.app"))),
            ("cancel_login",'{"session":"unknown"}'), ("revoke",json.dumps({"peer":data["me"]})),
            ("profile", json.dumps({"name":"a"*21})), ("profile",'{"name":"hi","admin":true}'),
            ("request",'{"code":"not-a-code"}'), ("request",'{"code":"1234567890abcdef"}'),
            ("open", '{}'), ("accept", '{}'), ("refresh",'{}'), ("unknown",'{}')
        ):
            assert http("/api/contacts/"+action,h,payload)[0]==400, action
        assert http("/api/contacts/cancel_login",h,'{}')[0]==200
        state=http("/api/state",h)[1]
        assert b"demo@example.test" not in state and b"oobCode" not in state
        assert json.loads(state)["directory"]["me"] is None
        assert not (Path(work)/'.dchat-lite/mailbox').exists()
        assert http("/api/clear",h,"{}")[0]==200
        assert http("/api/stop",h,"{}")[0]==403
        print("MCP, static page, shared service, loopback API, cache and lifecycle checks OK")
    finally:
        p.stdin.close()
        p.wait(3)
        if (Path(work)/'.dchat-lite/control').exists():
            subprocess.run([str(exe),"stop"],env=env,check=True)
            time.sleep(.4)
            with socket.socket() as s:assert s.connect_ex(("127.0.0.1",port))!=0
