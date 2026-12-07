# Windows 映射盘工作区兼容

BISHENG 锁定的 `@deepseek-ai/dsh-workspace@0.2.3-alpha.3` 在注册、查找及关联工作区会话时使用原生 `realpath`。Windows 映射盘上的可用目录可能在该调用返回 `EPERM` 或 `UNKNOWN`，导致创建报 `workspace/invalid-path`。

版本补丁在 Windows 绝对盘符路径（含盘符根目录）上遇到 `EPERM`、`EACCES`、`UNKNOWN` 或 `ENOENT` 时，用 `stat` 确认目标是目录，再返回规范化的原盘符路径。含 `..` 的路径、UNC 输入和其他错误码继续按原规则处理。回退时按规范化后的路径字符串匹配，不解析映射盘、UNC 或 junction 别名。文件浏览、信任和权限校验由各自的实现负责。

在 BISHENG 安装包上使用真实 Windows 映射盘的根目录和子目录，验收工作区创建、重复打开、会话启动及重启恢复。自动回归在独立 Node 进程中注入原生路径调用失败，并执行实际安装的 Workspace 模块。

当锁定的 Harness 版本提供等价路径回退并通过 Windows 安装包验收后，移除此兼容改动及其精确文件覆盖条目，保留补丁里无关的会话删除行为。
