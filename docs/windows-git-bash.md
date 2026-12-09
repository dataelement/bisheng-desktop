# 可选的 Windows Git Bash 定制包

默认 Windows 安装包不携带 Git Bash，也不改变原有 PowerShell 行为。只有显式使用
`electron-builder.git-bash.cjs` 的 Windows x64 定制包，才携带锁定版本的官方 PortableGit。
当前用途是在 PowerShell 7 与 Windows PowerShell 5.1 可执行文件都缺失的环境中恢复命令与终端功能。

## 构建

在原生 Windows x64 构建机上执行：

```text
npm ci
npm run package:dev:win:git-bash
```

该命令保留 `verify-target`、桌面构建、Windows installer wrapper、签名配置与 after-pack 门禁；
定制产物名增加 `-git-bash`，避免与标准产物混淆；只选择专用配置，不修改普通 `package:win`、发布 workflow 或用户的系统 PATH。
仅准备输入可执行 `npm run git-bash:prepare`。Mac/Linux 不能执行此原生准备命令。

`scripts/git-bash/lock.json` 固定官方发布 URL、版本、目标和 SHA-256。
准备脚本先验证归档，再执行官方自解压程序，要求 PortableGit 的 post-install 完成；
保留完整目录（包括 UCRT/MSYS DLL、命令行工具、配置与许可文件），不只复制 bash.exe。
缓存、运行时及清单位于 `.build/`，不提交生成物。损坏的既有输入直接失败，不以旧资源冒充成功。
升级锁时必须重新核对上游目录结构与依赖闭包，并重新执行 Windows 验收。

定制配置只向 Windows 的 extraResources 增加 `git-bash/` 和 shell 覆盖层，
并在应用自身 package.json 写入 `dshDesktopGitBash` 描述。普通配置没有此描述。
组装后对所有载荷文件校验，再交给既有 runtime inventory 门禁。
载荷内部清单记录签名前输入；签名后的资源以既有最终 `.runtime.json` 清单为准。

## Host 选择与边界

Host 在加载 Profile 之前读取当前安装目录的应用描述；Profile 或环境变量不能单独启用此功能。
先沿 Harness 的 PowerShell 搜索路径检查 PowerShell 7、系统 5.1 以及 PATH 中的 PowerShell。
只要发现可执行文件，就保持 PowerShell；权限拒绝、脚本错误、超时或命令已开始执行，均不触发重跑。
显式配置了其它位置但未放入这些搜索位置的 PowerShell，不在此自动发现范围。

两者均缺失时，Host 检查本安装的 Git Bash 载荷并执行有时限的无业务副作用探测。
成功后只调整该 Host 的 PATH，将 PortableGit 的 ucrt64/bin、usr/bin、cmd 加在原路径之前。
继续保留真实的 Windows 平台、工作目录、用户 HOME、凭据与原有进程/权限管理。
不运行用户 Bash profile，不翻译 PowerShell 命令，不把已有 .ps1 当作 Bash 脚本执行。

运行时覆盖层同步启用现有 bash-sandbox/tool-bash，停用 pwsh-sandbox/tool-pwsh，并将终端默认 shell 设为 Git Bash。
执行器、后台任务、超时、取消及 Windows sandbox provider 都沿用 Harness；不会退回无沙箱执行。
维修模式也读取 Host 的选择。普通 Profile 与 Safe Mode 使用同一规则，用户 manifest/patch 文件不改写。
该覆盖层作为安装包拥有的运行时 overlay，每次配置重组继续生效。

## 验证与当前限制

跨平台回归覆盖默认包、PowerShell 存在/缺失、异常与缺包、旧版本载荷、PATH 大小写、
工具/执行器/终端组合及完整资源清单。归档校验与解包检查不代表 Windows 可执行文件已经运行。

原生 Windows 上准备载荷后，可运行不修改系统 PowerShell 的执行器回归：

```text
npm run git-bash:prepare
npx vitest run test/host/git-bash-windows.test.ts
```

该测试模拟探测不到 PowerShell，使用真实 PortableGit 与 Harness subprocess/Bash 执行器，
覆盖中文/空格路径、输出、后台完成、超时和取消；其它平台及未准备载荷时明确跳过。
它不替代完整安装包、PTY 和受限权限模式验收。定制包需要匹配的更新分发；普通更新包不会携带此能力。

交付 Windows 定制包前，必须在没有 PowerShell 的 Windows x64 测试环境中验收：

- 安装包资源完整，Host 探测通过；普通模式与 Safe Mode 均可启动。
- Agent 看到 Bash 工具，执行 git、ls、中文输出和含空格/中文工作目录；终端可交互。
- 后台任务读取、超时、取消与退出不会遗留进程；窗口不额外弹出控制台。
- read-only/workspace-write/danger-full-access 的行为符合原权限契约；无法建立沙箱时明确拒绝。
- 有 PowerShell 时仍选择 PowerShell；标准 Windows 包不带载荷；安装升级和最终签名/资源校验通过。

Mac 上通过的模拟与编译测试不能代替这些 Windows 验收；本地未完成原生验收时不得称为可发布。
