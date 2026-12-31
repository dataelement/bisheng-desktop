# 必晟更新与版本切换源

## 统一配置

历史 v1.2.0 / v1.3.0 使用 `https://dshdesktop.com/work/updates/latest/`。产品更新配置应与 electron-builder publish 保持一致：

```json
{
  "dshDesktopUpdates": {
    "updatesBaseUrl": "https://dshdesktop.com/work/updates/",
    "strategy": "feed"
  }
}
```

该配置同时存在于开发 manifest 和 build.extraMetadata，分别覆盖开发执行与安装包。依赖上游可配置更新源接缝合入后同步，单独增加元数据不会修复旧底座硬编码。不得在下游通过修改底座文件或运行时拦截请求绕过边界。

- 最新版本：`https://dshdesktop.com/work/updates/latest/`
- 可切换版本目录：`https://dshdesktop.com/work/updates/versions.json`
- 指定版本下载：`https://dshdesktop.com/work/updates/archive/<version>/`
- 对应 ModelScope 仓库：`alexyaojin/bisheng-work`，目录 `releases/latest`、`releases/versions.json`、`releases/archive/<version>`

`feed` 策略恢复历史必晟安装包直接读取产品 latest feed 的行为；不调用 upstream 的灰度策略接口，也不在 upstream crash 服务写发布规则。故障上报独立于产品更新，此次不修改其地址、用户确认或报告机制。开发模式不支持自动安装更新的规则保持不变。

## 发布与历史归档

正式发布和历史补档都调用企业 CI helper `bisheng_append_version_index.py`，读取已发布的必晟目录并保持其历史记录，新增版本后将各条 archiveUrl 规范化为必晟路径，修复旧生成器带入的 upstream 默认路径。任何下载/校验失败均中止，不能将空目录覆盖历史。补档 workflow 使用 `alexyaojin/bisheng-work`，不能上传到 `alexyaojin/dsh-desktop`。

未自动触发线上发布或回填。已有线上索引需在审核后执行下一次正式发布或为对应必晟 tag 手动补档；不把公共 upstream tag 批量导入必晟目录。

## V1.7.0 标准版

同一份安装包支持公网和企业内网。未登录时，手动检查通过包内的公网地址进行，不携带账号凭据。登录后按当前企业的 `/api/v1/dsh/update-settings` 响应选择来源。平台明确返回 `source: null` 或 `official` 时使用公网，返回 `local` 时仅访问该企业的更新目录。自动提醒遵循 `auto_check`。登录、退出、账号过期或切换企业后，前一身份取得的下载和安装确认失效。

用户已确认 HTTP 登录时，客户端可携带当前会话凭据向同一协议、主机、端口和部署路径下的更新设置接口发起请求。该请求不跟随重定向，HTTP 明文传输仍有被监听或篡改的风险。公网目录不携带企业凭据，版本目录和安装包始终要求 HTTPS。HTTP 平台指定 `local` 时，客户端停止本次更新，不改走公网。

保留旧平台首次明确缺少接口时的兼容行为。已识别支持更新的企业再出现路由异常、鉴权失败、网络故障、配置不完整或无匹配版本时，不自动改走公网。

### 内网交付

在 Release desktop installers 选择 `signed`、目标平台和三段正式版本号，勾选“生成内网交付 ZIP”。流水线用同一份签名安装包生成交付文件，跳过普通测试包分发。下载 Actions 的 `delivery-standard-*` 产物，解开最外层后，将内层 ZIP 原样上传到 BISHENG。日常测试打包不勾选，原有分发流程不变。

交付清单与平台接口沿用 `standard` 标识。流水线需要发布包签名私钥，平台需信任配套公钥。操作系统签名、清单验签和下载摘要检查照常执行。
