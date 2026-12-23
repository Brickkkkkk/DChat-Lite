---
name: dchat-lite
description: 用户明确要求打开、启动或关闭 DeepChat（原名 DChat Lite）消息与好友面板时使用。仅管理本地入口。
---

用户要打开私聊时，只调用本插件的 `dchat_open`。若只安装了技能或工具不可用，从本文件所在目录运行 `bin/dchat-lite.exe start`，Windows PowerShell 可用 `& ".\bin\dchat-lite.exe" start`。成功后仅回复 [打开私聊](http://127.0.0.1:17643/)，由用户在右侧内置浏览器打开，然后停止。失败时简述原因。

只有用户明确要求停止本机私聊服务时，才从同一目录运行 `bin/dchat-lite.exe stop`。这会停止本机各入口共享的服务。

不要自动访问网页、截图、读写消息、索要或处理设备码、信箱邀请。配对和聊天均由用户直接在页面操作。禁止用这个插件对话转述私信。
