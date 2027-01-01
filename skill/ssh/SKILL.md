---
name: sophia-ssh
description: "通过原生 SSH 连接 Sophia 已配对的远端执行环境。用于按环境名称或 ID 登录目标机，或在目标机执行用户指定的命令。"
metadata:
  requires:
    bins: ["sophia-cli", "ssh"]
  cliHelp: "sophia-cli ssh --help"
---

# Sophia 执行环境 SSH

用 `sophia-cli ssh environments --json` 将用户指定的机器解析为唯一的环境 ID。目标需在线且 `capabilities` 包含 `ssh`。同名环境先确认目标。SSH 登录账号用用户指定或已知的目标机系统账号，省略 `--user` 时 OpenSSH 使用默认账号。

如果本机有 `~/.config/sophia/ssh-hosts.md`，读取其中的机器别名、账号和工作目录约定。首次连接用交互式 SSH 按可信渠道核对并记录主机密钥，再使用 `--batch`。

```sh
sophia-cli ssh environments --json
sophia-cli ssh connect --env '<environment-id>' --user '<ssh-user>'
sophia-cli ssh connect --env '<environment-id>' --user '<ssh-user>' --batch -- 'pwd'
```

自动化调用使用 `--batch`，将整条远端命令作为 `--` 后的一个参数。项目操作直接在远端命令里指定目录，例如 `cd /path/to/project && git status --short`。默认以 `-F none` 启动 OpenSSH，需要读取本机配置时传 `--ssh-config ~/.ssh/config`，指定密钥时用 `--identity`。连接以 `sophia-<environment-id>` 作为主机密钥别名。

Sophia 登录通过 `sophia-cli auth login` 在交互终端建立。登录失效时请用户在终端重新登录。保留 OpenSSH 的错误和命令退出码。环境缺少 `ssh` 能力时核对 daemon 版本与端口设置，已支持时按实际错误检查目标机的 SSH 服务或账号。
