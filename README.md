# 飞书螺丝柜管理

这是机械组用的飞书原生小程序。柜面按实物和原始表格排列，从左到右 A–E，从上到下 01–15。74 个已登记抽屉共 302 种规格，C15 在表格里是空白格。

## 本地体验

安装 Node.js 22.13 或以上版本。在项目目录运行：

```powershell
npm run demo
```

打开终端显示的地址（默认 http://127.0.0.1:8791）。演示使用示例名单和独立的 `runtime/demo.sqlite`，不会调用飞书或发送消息。更新状态和提交巡检会在本地保存。运行 `npm test` 可检查排班、时区、变更日志、冲突处理和飞书消息请求。

## 现场使用

- 点击抽屉或搜索抽屉号、规格、类型。柜内可标为充足、告急或已下单。备用箱单独记录状态和位置。没有盘点的数据初始显示待盘点。
- 保存后，日志会写入抽屉、规格、变更前后、时间、登记人和备注。可以切换到上周日志。
- 机械组成员都能更新库存。当天值日人确认柜内和备用箱后，提交一次今日巡检。相同日期重复提交只保留首次记录。
- 排班按名单顺序循环，每天一人，包含周末。每周一的群消息包含**下周一至周日**值班安排和**上周一至周日**周报。默认北京时间每天 09:00 发当日私信，周一 09:00 发群消息。

## 飞书发布

1. 在[飞书开发者后台](https://open.feishu.cn/app)创建企业自建应用，添加**小程序**和**机器人**能力。申请应用权限 `im:message:send_as_bot`，应用可用范围设为机械组。将发布后的应用机器人加入机械组群，确认能发言。[发送消息接口与权限](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message/create)
2. 将项目部署到有持久磁盘、能访问 `open.feishu.cn` 的常驻服务器。复制 `.env.example` 为 `.env`，填入同一应用的 App ID 和 App Secret。用 `npm start` 启动，默认仅监听回环地址。在反向代理上启用公网 HTTPS，代理到本地端口。服务使用单个常驻进程，保留并备份 `runtime/cabinet.sqlite`，可用 `GET /health` 检查进程。
3. 飞书开发者工具导入 `miniapp/`，选择该应用的 App ID（也可以填写 `miniapp/project.config.json` 的 `appid`）。将 `miniapp/config.js` 中的 `apiOrigin` 改为对外 HTTPS 地址。把该地址所属域名加到应用的小程序请求域名白名单中。上传代码，选中移动端代码包，配置可见范围并发布版本。如果需要桌面端，在小程序配置中选用移动端代码包。[飞书小程序免登](https://open.feishu.cn/document/uYjL24iN/ukjM04SOyQjL5IDN) · [配置桌面端小程序](https://open.feishu.cn/document/client-docs/gadget/introduction/-pc-gadget)
4. 复制 `roster.example.json` 为 `roster.json`，按轮值顺序填写姓名与 **同一个应用**下的 `ou_…` Open ID。成员初次打开小程序时，若未在名单里，页面会显示自己的 Open ID，可复制给管理员。保存 UTF-8 后重启服务。可在飞书 API 调试台查到机器人所在群的 `oc_…` 群聊 ID。
5. 确认名单和群聊后，在 `.env` 里填写 `FEISHU_CHAT_ID`，将 `ENABLE_NOTIFICATIONS` 设为 `1` 并重启。可分别设置 `DAILY_TIME`、`WEEKLY_TIME` 为北京时间 `HH:MM`。当天到达时间后启动服务会补跑当天通知，失败会在当天重试。成功的发送记录存入 SQLite。请先在测试群验证，收到消息并点开小程序后再切换正式群。

名单存放在服务器，更新后需重启。已生效的当天排班和已生成周报中的排班会保留，后续日期按新名单轮排。每次巡检可在本周值日表查看完成状态和备注。

## 柜体二维码

填写 `FEISHU_APP_ID` 后运行 `npm run qr`，终端会给出正式 AppLink 和生成 PNG 的命令。生成二维码的命令需要从 npm 获取 `qrcode`。也可以用飞书开发者后台提供的正式应用分享码。打印前，用名单内成员的手机在飞书中扫码，确认可直接进入柜面。[飞书 AppLink 打开小程序示例](https://open.feishu.cn/document/applink-protocol/supported-protocol/open-an-approval-page?lang=zh-CN)

## 更新规格

如需更新抽屉排布，在原工作表 A1:E15 修改后运行 `npm run import`（需 Python 3）。位置、类别和规格共同决定在系统中的记录。移到其他抽屉会形成新记录，同一位置和规格的状态保留。小程序重新打开即可读取服务器的新版布局。

