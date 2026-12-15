# 飞书螺丝柜管理

机械组成员可以按柜面位置查找螺丝，登记柜内库存状态，并查看值日排班、巡检记录和库存变更。柜面按原表排列为 5 列 × 15 层，74 个已登记抽屉共 302 个规格，C15 是原表中的空白格。

**正式部署采用飞书企业自建应用的「网页应用 + 机器人」方案。** 网页应用用于从飞书工作台或柜体二维码打开柜面，应用机器人负责群周报和每日私信。正式网页通过飞书 OAuth 登录，`roster.json` 中的成员按权限查看或更新柜面。

## 过程一：运行本地演示（8791）

在 Windows 安装 Node.js 22.13 或以上版本，在项目目录打开 PowerShell。

```powershell
node --version
npm run demo
```

打开 [本地演示](http://127.0.0.1:8791/)。默认使用示例管理员，点击右上角头像和权限可打开「设置」。用「本地演示身份」切换成员，检查各级权限。在「设置」的「账号」中点击「退出登录」后，可通过「进入本地演示」重新进入。选一个抽屉并保存后，可在「变更日志」核对。要测试巡检，切换到当天值日且至少具有「可写」权限的成员。

演示只监听 `127.0.0.1:8791`，使用示例名单和独立的 `runtime/demo.sqlite`。演示完成后可按 `Ctrl+C` 停止。正式服务使用另一个端口，可以与演示同时运行。

## 过程二：正式部署到飞书（8793）

### 1. 准备飞书应用和 SakuraFrp

在[飞书开发者后台](https://open.feishu.cn/app)进入机械组所在组织的企业自建应用。在「添加应用能力」中添加**网页应用**和**机器人**。在「权限管理」开通用户身份权限 `contact:user.base:readonly`（获取用户基本信息）和应用身份权限 `im:message:send_as_bot`（以应用身份发消息）。在「凭证与基础信息」查看同一应用的 App ID 和 App Secret。[网页应用配置示例](https://open.feishu.cn/community/articles/7317091221654224898?lang=zh-CN) · [机器人发送消息文档](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message/create)

在 SakuraFrp 创建 **TCP** 隧道，本地地址填写 `127.0.0.1:8793`，「自动 HTTPS」选择「自动」，绑定一个 `nyat.app` 子域名。已有隧道时，保留子域名和远程端口，核对本地端口为 **8793**。[SakuraFrp Web 穿透指南](https://doc.natfrp.com/app/http.html) · [子域绑定指南](https://doc.natfrp.com/bestpractice/domain-bind.html)

### 2. 启动正式服务

在项目目录打开 PowerShell。第一次配置时运行 `Copy-Item .env.example .env`。如果已有 `.env`，直接编辑现有文件。正式端口固定为 **8793**。

```dotenv
HOST=127.0.0.1
PUBLIC_BASE_URL=https://abc.nyat.app:47303
FEISHU_APP_ID=填写飞书应用的AppID
FEISHU_APP_SECRET=填写飞书应用的AppSecret
```

`PUBLIC_BASE_URL` 用 SakuraFrp 的 HTTPS 域名和**远程端口**，App Secret 只保存在本机的 `.env`。运行 `npm start`，确认 [正式服务健康检查](http://127.0.0.1:8793/health) 返回 `{"ok":true}`。启动 SakuraFrp 隧道，再用手机流量打开公网地址，应看到「使用飞书登录」。

### 3. 配置飞书主页和回调

从 `npm start` 终端复制下面两项。域名和端口以你的 SakuraFrp 地址为准。

| 飞书后台位置 | 填写值 |
| --- | --- |
| 网页应用 → 桌面端主页、移动端主页 | 终端的「飞书网页主页」，例如 `https://abc.nyat.app:47303/` |
| 开发配置 → 安全设置 → 重定向 URL | 终端的「飞书 OAuth 回调」，例如 `https://abc.nyat.app:47303/auth/feishu/callback` |

协议、域名、端口和路径须完全一致。[飞书网页登录与回调配置](https://open.feishu.cn/document/server-docs/api-call-guide/calling-process/get-access-token?lang=zh-CN)

在「应用发布 → 版本管理与发布」创建版本，将可用范围设为机械组，按后台提示发布。[发布与审核自建应用](https://open.feishu.cn/document/best-practices/intro-to-custom-app-review?lang=zh-CN)

### 4. 加入名单并验证柜面

1. 用自己的飞书账号打开正式主页，点击「使用飞书登录」。首次登录会自动写入成员名单，可在「设置 → 账号」中查看 Open ID 和当前权限。
2. 在 `roster.json` 中按轮值顺序填写姓名和网页显示的 `ou_…` Open ID，格式参考 [roster.example.json](roster.example.json)。Open ID 必须来自这个飞书应用。每天安排一人，包含周末。给负责管理权限的成员设置 `"role": "admin"`。要将自动登记的成员纳入轮值，可移除该记录中的 `"source": "feishu"`。手工配置中省略 `role` 的成员默认为「可写」。
3. 保存后，在正式服务终端按 `Ctrl+C`，再运行 `npm start`。从**主页**重新登录一次，进入柜面后试着保存一条库存变更，确认日志显示正确的规格和登记人。

已生效的当天排班和已生成周报中的排班会保留。如果正式名单还没准备齐，先测登录和库存，确认排班后再开启通知。

「今日值日」从本地头像库显示当天值日人的头像。头像会在该成员登录或管理员同步资料时下载。头像暂时不可用时，卡片显示「值」字占位。

### 成员权限

所有成员都可点击柜面右上角的飞书头像和权限进入「设置」（`/user`），在「账号」中查看自己的飞书 Open ID、当前权限或退出登录。维护和管理员可在「成员权限」中调整权限。点击左上角的螺丝柜图标或名称可回到柜面。

| 权限 | 可执行的操作 |
| --- | --- |
| 可读 `read` | 查看柜面、排班和变更日志。 |
| 可写 `write` | 在可读基础上更新库存。当值时可提交巡检。 |
| 维护 `maintenance` | 在可写基础上管理可读和可写成员，可以在这两档之间调整。 |
| 管理员 `admin` | 在可写基础上管理可读、可写和维护成员，可以在这三档之间调整。 |

正式服务在 `roster.json` 中保存成员的 `role`，并在每次校验权限时读取该文件。部门规则只用来填写首次登录登记时的 `role`。管理员身份通过手工修改 `roster.json` 设置或移除。「设置」中的权限修改保存后立即生效。手工保存名单后，下次请求即时使用新权限，已打开的页面大约在 5 秒内更新当前账号的权限显示。旧版本在 SQLite 中保存的权限仅在首次迁移时用于补全缺少 `role` 的记录。名单顺序继续决定轮值，若当天值日人为「可读」，需要给该成员可写权限后才能提交巡检。

#### 更新飞书成员信息

管理员可在「设置 → 成员权限」点击「更新飞书信息」。程序将 `roster.json` 中已有成员和成功通过本程序飞书登录的成员提交给通讯录批量查询接口，只同步飞书在应用通讯录权限范围内返回的资料。飞书后台需要开通应用身份的 `contact:contact.base:readonly` 和 `contact:user.base:readonly`，并将所需成员加入应用的通讯录数据范围。[飞书批量获取用户信息](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/user/batch)

每次成功完成飞书登录，或由管理员同步时，程序按 Open ID 把姓名和 Open ID 写入 `roster.json`，并把下载成功的头像保存在 `runtime/cabinet.sqlite`。网页从这两处读取成员资料。头像下载暂时失败时，已有的本地头像仍可使用。首次升级会把已有同步成员补入 `roster.json`。

需要预先登记一个飞书部门时，在项目根目录运行下面的命令，把 `od-xxxxxxxx` 换成目标部门 ID。

```powershell
python tools/feishu-department-roster.py od-xxxxxxxx -o roster-import.json
```

脚本使用项目 `.env` 中的飞书应用凭证，导出通讯录权限范围内的直属成员。需开通 `contact:contact.base:readonly` 和 `contact:user.base:readonly`，并将目标部门纳入应用的通讯录数据范围。[飞书获取部门直属用户列表](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/contact-v3/user/find_by_department)

导出记录的 `role` 为 `write`，`registeredOnLogin` 为 `true`，`source` 为 `feishu`。导出的成员按现有规则独立于自动轮值名单。按 `openId` 将新成员合并进 `roster.json`，已有成员保留原记录，避免重复和覆盖原有权限。

新成员首次登录即可访问柜面。初始权限由 [config.json](config.json) 的 `registration` 决定。填写「机械组」的部门 ID 并将该规则的 `role` 设为 `write`，即可给匹配的新成员可写权限。以后登录和同步只更新个人资料，已有成员的权限可在「设置 → 成员权限」中调整。自动登记的成员带有 `"source": "feishu"`，由配置的轮值名单决定谁参加巡检。仅通过旧同步流程加入的成员继续按飞书通讯录数据范围校验访问资格。

按部门分配权限需要应用身份的 `contact:user.department:readonly`（获取用户组织架构信息），且应用能在通讯录数据范围内读取该成员的所属部门。程序只匹配 Open Department ID（`od-…`）。配置了部门规则但无法核实时，新成员以可读权限登记。[查询用户部门](https://open.feishu.cn/document/server-docs/contact-v3/user/get)

#### 程序配置

编辑项目根目录的 [config.json](config.json)，保存后重启服务。时间均为北京时间，星期使用数字 `1` 到 `7` 表示周一到周日。

| 配置项 | 用途 |
| --- | --- |
| `project.version` | 「设置 → 关于」显示的版本。留空时读取 `package.json` 的版本。 |
| `project.favicon` | 浏览器标签页图标，相对于 `assets/`，默认 `ega-nebby-icon-white.svg`。 |
| `project.icon` | 网页左上角图标，相对于 `assets/`，默认 `ega-nebby-icon.svg`。 |
| `project.githubUrl` | 「设置 → 关于」中 GitHub 仓库按钮指向的 HTTPS 地址，默认使用 `alumls/Cabinet-Manager`。 |
| `project.feedbackContactOpenId` | 「设置 → 关于」的飞书反馈联系人 Open ID。应用从通讯录查询姓名和头像，留空时隐藏这行提示。 |
| `registration.defaultRole` | 没有配置部门规则，或者部门已核实且没有匹配规则时的初始权限。 |
| `registration.departmentRoles` | 按数组顺序匹配。每条规则填写 `departmentId` 及 `role`，缺少 ID 的规则会被跳过。初始权限可填 `read`、`write`、`maintenance`。 |
| `dutySchedule.enabled` | 是否自动生成值日安排。关闭后仍可查看已经生成的排班。 |
| `dutySchedule.weekdays` | 哪些星期几参加轮值。例如 `[1, 2, 3, 4, 5]` 只生成工作日的排班。 |
| `notifications.enabled`、`notifications.chatId` | 通知总开关，以及周报发送到的 `oc_…` 群聊 ID。 |
| `notifications.dailyReminder` | 值日私信开关 `enabled` 和发送时间 `time`。 |
| `notifications.weeklyReport` | 周报开关、发送星期 `weekday`、时间 `time`、是否附下周排班 `includeNextWeekDuty`、展开的变更条数 `maxChangeEntries`。 |

缺少 `config.json` 或其中的通知字段时，服务会使用旧的 `.env` 通知配置作为缺省值。`chatId` 留空时会读取 `FEISHU_CHAT_ID`。应用凭证和公网地址保存在 `.env`。

「设置 → 关于」显示 `config.json` 中配置的应用版本和 GitHub 仓库入口，修改配置后重启服务即可生效。

部署时保留根目录的 `assets/`。其中 `github_logo.svg` 用于「关于」页的仓库链接，`fonts/` 包含网页使用的霞鹜 975 黑 400 字重字体和许可文件。浏览器按需加载常规字库和扩展字库。

更换网页图标时，把 SVG、PNG、ICO 或 WebP 文件放进 `assets/`，在 `project.favicon` 或 `project.icon` 中填入相对路径，然后重启服务。

### 5. 验证通知、生成二维码

把应用机器人加入机械组群，确认它能发言。获取群聊的 `oc_…` ID，填入 `config.json` 的 `notifications.chatId`。确认名单、群聊和公网入口无误，再将 `notifications.enabled` 设为 `true` 并重启。若已到当天的发送时间，服务可能立即补发通知。先验证一条值日私信和一条群消息，并打开消息中的入口链接。[群聊 ID 获取方式](https://open.feishu.cn/document/server-docs/group/chat/intro)

默认北京时间 09:00 私信当天值日人，每周一 09:00 在群里发送**下周排班**和**上周周报**。在 `notifications.dailyReminder` 和 `notifications.weeklyReport` 中可分别设置发送时间。

运行 `npm run qr`，使用终端输出的公网主页地址制作二维码，或按终端提示生成 PNG。打印前，让名单内成员用手机飞书扫一扫，确认能登录、找到抽屉和保存状态。

### 6. 保持服务运行

部署完成后，让电脑保持开机联网且不进入睡眠，并分别为 Node.js 和 SakuraFrp 配置开机自启。更换代码或更新布局前停止服务并备份 `runtime/cabinet.sqlite`。如果此时仍有对应的 `-wal` 和 `-shm` 文件，一起备份。[SakuraFrp 开机启动指南](https://doc.natfrp.com/launcher/usage.html)

## 常见问题

| 现象 | 处理方式 |
| --- | --- |
| 提示「本地演示已运行」或「正式服务已运行」 | 直接使用已启动的服务。要重启时，在运行该服务的原终端按 `Ctrl+C`，再运行对应的启动命令。 |
| 提示「端口已被占用」 | 运行 `netstat -ano -p TCP`，找到 8791 或 8793 对应的监听进程，确认用途后关闭它，再启动螺丝柜。 |
| 公网提示 `503` 或证书警告 | 先检查本机 `http://127.0.0.1:8793/health`，再确认隧道指向 `127.0.0.1:8793`，启动器日志应显示已加载对应子域名的证书。 |
| 飞书提示授权成功，网页显示 Open ID | 登录已完成。此前仅通过旧同步流程加入的账号可能需要管理员核对访问权限。首次部署时，可手动在 `roster.json` 配置首位管理员并重启服务。 |
| 更新飞书信息时报 `99991672` | 在当前企业自建应用的「权限管理」中按页面提示开通缺少的应用身份权限。批量获取成员需要 `contact:contact.base:readonly`（获取通讯录基本信息）。在「版本管理与发布」提交新版本，待权限生效后再次同步。[飞书权限申请说明](https://open.feishu.cn/document/faq/trouble-shooting/how-to-fix-the-99991672-error?lang=zh-CN) |
| 旧版服务在 `/oauth/v3/token` 报 `20049` | 当前代码使用飞书 v2 接口换取登录凭证，并保留 PKCE 校验。用当前代码重启服务，从主页重新发起授权。回调链接中的授权码只使用一次。[飞书 SDK 问题记录](https://github.com/larksuite/oapi-sdk-go/issues/230) |
| Node.js 显示 SQLite 的 `ExperimentalWarning` | 这是该 Node.js 版本的提示。终端打印「服务已启动」且 `/health` 返回正常，就可以继续。 |

## 日常使用

- 点击抽屉或搜索规格、类型、抽屉号。柜内可标为充足、告急、无库存、已下单或待盘点。初始状态显示待盘点。
- 可写成员可点击规格列表上方的「抽屉状态」，选择「正常」「螺丝混在一起了QAQ」或「待盘点」，再点击「保存库存状态」。未设置的抽屉默认为灰色「待盘点」。柜面卡片保持白底，边框和圆点综合抽屉和螺丝状态，按红、黄、紫、灰、蓝的优先级显示。
- 日志记录抽屉、规格、变更前后、时间、登记人和备注。可以切换到上周日志。
- 值日人可在北京时间排班当天 00:00 至次日 04:00 前提交巡检。提交后可从首页「今日值日」编辑备注或撤回。撤回后变为待巡检，截止前可以重新提交，已保存的备注会预填。历史日历以灰点标记尚未截止的排班、红点标记已逾期、蓝点标记已完成。
- 维护和管理员可通过「值日排班」右上角的「调整排班」进入编辑状态，再点击今天至下周日的日期选择值日人。选「—」可留空。过去日期和已完成巡检的排班会锁定。

## 更新规格

修改原工作表的 A1:E15 区域后运行 `npm run import`（需要 Python 3），然后重启服务以加载新版布局。同一抽屉、同一类别和规格保留原状态。移到其他抽屉的规格会形成新记录。

## 修改网页模板

编辑 `server/web/cabinet.ttml` 后，运行 `npm run build`（需要 Python 3），再将源码和生成的 `server/web/cabinet-template.js` 一起提交。可以用 `python tools/build-view.py --check` 核对产物是否与模板一致。仓库自带编译产物，演示和正式部署照常用 `npm run demo` 和 `npm start` 启动。
