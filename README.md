# 飞书螺丝柜管理

机械组成员可以按柜面位置查找螺丝，登记柜内和备用箱状态，并查看值日排班、巡检记录和库存变更。柜面按原表排列为 5 列 × 15 层，74 个已登记抽屉共 302 个规格，C15 是原表中的空白格。

**正式部署采用飞书企业自建应用的「网页应用 + 机器人」方案。** 网页应用用于从飞书工作台或柜体二维码打开柜面，应用机器人负责群周报和每日私信。正式网页通过飞书 OAuth 登录，库存和巡检接口只对 `roster.json` 中的成员开放。

## 过程一：运行本地测试

在 Windows 安装 Node.js 22.13 或以上版本，在项目目录打开 PowerShell。单独打开一个终端做演示，指定端口 `8791`，避免读到正式 `.env` 中的端口。

```powershell
node --version
$env:PORT = '8791'
npm run demo
```

打开 [本地演示](http://127.0.0.1:8791/)。选一个抽屉，分别修改柜内和备用箱状态，保存后查看「变更日志」。再打开「值日排班」，提交一次今日巡检。演示使用示例名单和独立的 `runtime/demo.sqlite`，请求和数据都留在本机，正式库存和飞书群不会收到这些测试记录。

另开一个终端运行 `npm test`，检查排班、时区、变更日志、编辑冲突、飞书 OAuth 回调和模拟消息请求。演示完成后按 `Ctrl+C` 停止服务并关闭演示终端，以免其中的 `PORT` 覆盖正式配置。

## 过程二：正式部署到飞书

### 1. 用测试网页验证 SakuraFrp

如果已用手机流量通过 SakuraFrp 域名看到 `SakuraFrp OK`，记录完整 HTTPS 地址和远程端口，直接进入下一步。第一次搭建时，在运行 SakuraFrp 的同一台 Windows 电脑打开 PowerShell，启动一个只返回测试文字的网页。

```powershell
node -e "require('node:http').createServer((req,res)=>{res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8'});res.end('SakuraFrp OK')}).listen(8792,'127.0.0.1',()=>console.log('Listening on http://127.0.0.1:8792'))"
```

1. 保持窗口开启，在本机访问 [测试页](http://127.0.0.1:8792/)，确认看到 `SakuraFrp OK`。
2. 在 SakuraFrp 管理面板创建 **TCP** 隧道，本地 IP 填 `127.0.0.1`，本地端口填 `8792`，远程端口留空让平台分配，「自动 HTTPS」选「自动」。这一步只映射测试页，「访问密码」可以留空。[SakuraFrp Web 穿透指南](https://doc.natfrp.com/app/http.html)
3. 在「子域绑定」选一个免费的 `nyat.app` 子域名并绑定该隧道。在 Windows 启动器启动或重启隧道，等待日志显示已加载子域名证书。[SakuraFrp 子域绑定指南](https://doc.natfrp.com/bestpractice/domain-bind.html)
4. 手机关闭 Wi-Fi、打开移动数据，访问启动器日志里的完整地址，例如 `https://abc.nyat.app:47303/`。显示 `SakuraFrp OK` 且无证书警告，就说明公网访问链路已通。

### 2. 准备飞书应用并启动正式服务

在[飞书开发者后台](https://open.feishu.cn/app)进入机械组所在组织的企业自建应用。在「添加应用能力」中添加**网页应用**和**机器人**。在「权限管理」开通用户身份权限 `contact:user.base:readonly`（获取用户基本信息）和应用身份权限 `im:message:send_as_bot`（以应用身份发消息）。在「凭证与基础信息」查看同一应用的 App ID 和 App Secret。[网页应用配置示例](https://open.feishu.cn/community/articles/7317091221654224898?lang=zh-CN) · [机器人发送消息文档](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message/create)

打开新的 PowerShell 窗口并进入项目目录。第一次配置时运行 `Copy-Item .env.example .env`。如果已有 `.env`，直接编辑现有文件。下面用 **8793** 作为正式服务端口，与演示和穿透测试端口分开。

```dotenv
HOST=127.0.0.1
PORT=8793
PUBLIC_BASE_URL=https://abc.nyat.app:47303
FEISHU_APP_ID=填写飞书应用的AppID
FEISHU_APP_SECRET=填写飞书应用的AppSecret
ENABLE_NOTIFICATIONS=0
```

`PUBLIC_BASE_URL` 换成第一步验证过的 HTTPS 域名和**远程端口**，App Secret 只保存在本机的 `.env`。运行 `npm start`，确认 [正式服务健康检查](http://127.0.0.1:8793/health) 返回 `{"ok":true}`。如果你选了其他本地端口，健康检查地址和隧道的本地端口也要一起改。

在 SakuraFrp 保留原隧道、子域名、远程端口和自动 HTTPS，将**本地端口**从测试用的 `8792` 改为 `8793`，然后重启隧道。用手机流量打开原公网地址，应看到「使用飞书登录」。此时可停止 `8792` 上的测试网页。

### 3. 配置飞书主页和回调

从 `npm start` 终端复制下面两项。域名和端口以你的 SakuraFrp 地址为准。

| 飞书后台位置 | 填写值 |
| --- | --- |
| 网页应用 → 桌面端主页、移动端主页 | 终端的「飞书网页主页」，例如 `https://abc.nyat.app:47303/` |
| 开发配置 → 安全设置 → 重定向 URL | 终端的「飞书 OAuth 回调」，例如 `https://abc.nyat.app:47303/auth/feishu/callback` |

协议、域名、端口和路径须完全一致。[飞书网页登录与回调配置](https://open.feishu.cn/document/server-docs/api-call-guide/calling-process/get-access-token?lang=zh-CN)

在「应用发布 → 版本管理与发布」创建版本，将可用范围设为机械组，按后台提示发布。[发布与审核自建应用](https://open.feishu.cn/document/best-practices/intro-to-custom-app-review?lang=zh-CN)

### 4. 加入名单并验证柜面

1. 用自己的飞书账号打开正式主页，点击「使用飞书登录」。如果页面显示「你已完成飞书登录」和 Open ID，说明公网回调和飞书身份验证都已通过，接下来只需把该账号加进名单。
2. 第一次配置时将 [roster.example.json](roster.example.json) 复制为 `roster.json`。按轮值顺序填写姓名和网页显示的 `ou_…` Open ID。Open ID 必须来自这个飞书应用。每天安排一人，包含周末。
3. 保存后，在正式服务终端按 `Ctrl+C`，再运行 `npm start`。从**主页**重新登录一次，进入柜面后试着保存一条库存变更，确认日志显示正确的规格和登记人。

已生效的当天排班和已生成周报中的排班会保留。如果正式名单还没准备齐，先测登录和库存，确认排班后再开启通知。

### 5. 验证通知、生成二维码

把应用机器人加入机械组群，确认它能发言。获取群聊的 `oc_…` ID，填入 `FEISHU_CHAT_ID`。确认名单、群聊和公网入口无误，再把 `ENABLE_NOTIFICATIONS` 改为 `1` 并重启。若已到当天的发送时间，服务可能立即补发通知。先验证一条值日私信和一条群消息，并打开消息中的入口链接。[群聊 ID 获取方式](https://open.feishu.cn/document/server-docs/group/chat/intro)

默认北京时间每天 09:00 私信当天值日人，每周一 09:00 在群里发送**下周一至周日的排班**和**上周一至周日的周报**。可分别通过 `DAILY_TIME` 和 `WEEKLY_TIME` 设置发送时间，格式为 `HH:MM`。

运行 `npm run qr`，使用终端输出的公网主页地址制作二维码，或按终端提示生成 PNG。打印前，让名单内成员用手机飞书扫一扫，确认能登录、找到抽屉和保存状态。

### 6. 保持服务运行

部署完成后，让电脑保持开机联网且不进入睡眠，并分别为 Node.js 和 SakuraFrp 配置开机自启。更换代码或更新布局前停止服务并备份 `runtime/cabinet.sqlite`。如果此时仍有对应的 `-wal` 和 `-shm` 文件，一起备份。[SakuraFrp 开机启动指南](https://doc.natfrp.com/launcher/usage.html)

## 常见问题

| 现象 | 处理方式 |
| --- | --- |
| 公网地址还显示 `SakuraFrp OK` | 隧道仍指向 `8792`。把本地端口改成正式 `.env` 中的 `PORT`，再重启隧道。 |
| 公网提示 `503` 或证书警告 | 先检查本机 `/health`，再核对隧道端口，并确认启动器日志显示已加载对应子域名的证书。 |
| 飞书提示授权成功，网页显示 Open ID | 登录已完成。把该账号加入 `roster.json`，重启服务并从主页重新登录。 |
| 旧版服务在 `/oauth/v3/token` 报 `20049` | 当前代码使用飞书 v2 接口换取登录凭证，并保留 PKCE 校验。用当前代码重启服务，从主页重新发起授权。回调链接中的授权码只使用一次。[飞书 SDK 问题记录](https://github.com/larksuite/oapi-sdk-go/issues/230) |
| Node.js 显示 SQLite 的 `ExperimentalWarning` | 这是该 Node.js 版本的提示。终端打印「服务已启动」且 `/health` 返回正常，就可以继续。 |

## 日常使用

- 点击抽屉或搜索规格、类型、抽屉号。柜内可标为充足、告急或已下单。备用箱状态和位置单独登记。初始状态显示待盘点。
- 日志记录抽屉、规格、变更前后、时间、登记人和备注。可以切换到上周日志。
- 当天值日人核对柜内和备用箱后提交巡检。本周值日表可查看完成状态和备注。

## 更新规格

修改原工作表的 A1:E15 区域后运行 `npm run import`（需要 Python 3），然后重启服务以加载新版布局。同一抽屉、同一类别和规格保留原状态。移到其他抽屉的规格会形成新记录。
