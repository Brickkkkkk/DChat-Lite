"""Package native binaries with the three host integrations."""
from pathlib import Path
from tempfile import TemporaryDirectory
import hashlib, shutil, sys, zipfile
base=Path(__file__).resolve().parents[1]
out=base/'release'
out.mkdir(exist_ok=True)
mac,win=(Path(x).resolve() for x in sys.argv[1:])
assert mac.read_bytes()[:4]==bytes.fromhex("cffaedfe") and win.read_bytes()[:2]==b'MZ'
def archive(dest,src):
    with zipfile.ZipFile(dest,'w',zipfile.ZIP_DEFLATED,compresslevel=6) as z:
        for item in sorted(src.rglob('*')):
            if item.is_file() and item.name not in ('.DS_Store','plugin.test.mjs'):
                z.write(item,item.relative_to(src.parent).as_posix())
    with zipfile.ZipFile(dest) as z:assert z.testzip() is None
digests=[]
for key,title,binary,target in (
 ('codex','Codex-Mac-arm64',mac,'plugins/dchat-lite/bin'),
 ('workbuddy','WorkBuddy-Windows-x64',win,'plugins/dchat-lite/skills/dchat-lite/bin'),
 ('dsh','DSH-Mac-arm64',mac,'bin'),
 ('dsh','DSH-Windows-x64',win,'bin')):
    with TemporaryDirectory() as tmp:
        name='DChat-Lite-'+title
        tree=Path(tmp)/name
        shutil.copytree(base/'plugins'/key,tree)
        if key == 'dsh':
            for item in ('index.js', 'client.js', 'cordis.patch.yml', 'package.json'):
                shutil.copyfile(base/item, tree/item)
            shutil.copytree(base/'locale', tree/'locale')
        bindir=tree/target
        bindir.mkdir(parents=True,exist_ok=True)
        shutil.copy2(binary,bindir/binary.name)
        (bindir/binary.name).chmod(0o755)
        shutil.copyfile(base/'USAGE.md',tree/'Usage.md')
        if key=='workbuddy':
            archive(tree/'DChat-Lite-Skill.zip',bindir.parent)
        if key=='dsh':
            (tree/('Install-Windows.cmd' if binary==mac else 'Install.command')).unlink()
        for cmd in tree.glob("*.cmd"):
            cmd.write_bytes(cmd.read_text().replace('\n','\r\n').encode('ascii'))
        dest=out/(name+'.zip')
        archive(dest,tree)
        digests.append(hashlib.sha256(dest.read_bytes()).hexdigest()+'  '+dest.name)
        print(dest.name,round(dest.stat().st_size/1048576,2),'MiB')
(out/'SHA256SUMS').write_text('\n'.join(digests)+'\n')
