# 账号管理方案（三角色与写入授权）

> 状态：已实施（代码与测试已落地，待部署并执行存量账号迁移）。
> 适用范围：窑炉生产记录小程序（微信云开发）。
> 关联文档：[生产管理使用与验收说明](production-guide.md)、[项目说明与云端初始化](../README.md)。

## 1. 设计背景

### 1.1 初始想法

账号体系调整为三个角色：

1. **一般工人**：默认只有只读权限；需要修改数据时，必须先获得账号权限升级，由管理者授权。
2. **管理者**：包括班长、小组长、经理等业务管理者，可管理生产业务并授权一般工人写入。
3. **系统管理员**：原始想法中未明确命名的第三角色。结合项目现状，`initCollections`、基础资料、模块开关、员工账号维护等能力必须有一个归属角色，因此本方案将第三角色落为**系统管理员**（`admin`）。

### 1.2 调研结论

现有项目使用“OpenID + `users` 集合 + 四级角色”的模型，角色为 `viewer`、`operator`、`leader`、`admin`。与初始想法相比，主要差异如下：

- 没有独立的“管理者”角色：当前 `leader` 只覆盖班长的一部分业务权限，而系统配置、员工账号、纠错他人记录等仍集中在 `admin`。
- 没有可独立授予的“写入权限”：工人要获得写入能力，现在只能被管理员改成 `operator`；这同时给了长期录入能力，也无法单独设置有效期或只收回写入能力。
- 写入授权目前只能由管理员操作；管理者没有授权入口。
- 角色判断分散在后端、共享规则和前端多个文件，新增或调整角色容易漏改。
- `staff` 集合中的“班组长名单”是生产记录里的 `leaderName` 选项，不是登录账号；两者不能合并。

## 2. 现状调研（代码事实）

### 2.1 现有鉴权链路

- 小程序通过微信静默身份进入；云函数从 `cloud.getWXContext().OPENID` 取得 OpenID，不信任前端传入的角色。
- `cloudfunctions/productionService/lib/access.js` 读取 `users/<OpenID>` 并计算访问上下文：
  - 命中环境变量 `KILN_ADMIN_OPENIDS` 时直接视为 `admin`；
  - 否则要求账号存在、`active !== false` 且角色合法；
  - 当前返回 `{ openId, role, canManage, canWrite }`；
  - 无角色或已停用账号返回 `ACCESS_PENDING`。
- `cloudfunctions/productionService/index.js` 用 `ACTION_HANDLERS` 路由表按 `identity`、`read`、`write`、`admin` 四档统一鉴权。`operate` 路由内部再按 `op` 校验业务权限。
- 所有业务写入通过 `runMutation` 在事务内完成，并同步写入 `audit_logs`；`mutation_requests` 负责 `clientRequestId` 幂等。
- 前端隐藏按钮不是安全边界；真正的拒绝发生在云函数和共享规则中。离线队列 `miniprogram/core/outbox.js` 在同步前也会重新确认账号一致性和 `canWrite`。

### 2.2 现有四级角色权限分布

| 能力 | viewer | operator | leader | admin |
| --- | --- | --- | --- | --- |
| 查看日常台账、看板、日报与导出 | ✓ | ✓ | ✓ | ✓ |
| 称重、测温、工艺、燃气录入与炉况切换 | — | ✓ | ✓ | ✓ |
| 日常台账（交接班、异常、质检、维保、库存） | 只读 | 录入 | 录入 | 录入 |
| 纠错/撤销普通记录 | — | 仅本人 | 仅本人 | 本人及他人 |
| 生产计划（查看 / 安排、取消） | 查看 / — | 查看 / — | 查看 / ✓ | 查看 / ✓ |
| 生产费用（查看、登记） | — | — | ✓ | ✓ |
| 操作日志 | — | — | 查看（不含 `employee` 授权记录） | 查看全部 |
| 员工账号（添加、调整、停用） | — | — | — | ✓ |
| 基础资料维护、模块开关、初始化 | — | — | — | ✓ |
| 交班与异常订阅提醒 | — | — | ✓ | ✓ |

补充事实：

- `shared/operations.js` 的 `requireManager` 判定条件是 `actor.canManage || actor.role === "leader"`；`plan`、`cost`、`cancelPlan` 等复用该判断。
- `employee` 命令只有 `canManage` 可以执行，且禁止修改本人和环境变量管理员；角色白名单硬编码为四个旧角色。
- `shared/analysis.js` 的费用统计条件为 `actor.canManage || actor.role === "leader"`；`shared/reportCalc.js` 的可删除判断依赖 `admin` 或本人 `canWrite`。
- 前端 `miniprogram/pages/book/books.js` 用 `admin`、`manager` 两个标记决定台账入口；`permitted` 中 `manager` 实际判断为 `canManage || role === "leader"`。
- `miniprogram/pages/settings/index.wxml`、`pages/record/index.js`、`pages/dashboard/index.js` 等也有按 `canWrite`、`canManage`、`role === "leader"` 的硬编码判断。
- 现有测试覆盖角色准入、删除白名单、模块开关和数据脱敏，但缺少写入授权有效期、管理者授权、最后一名管理员保护等用例。

### 2.3 需要解决的问题

1. **角色收敛**：把四个旧角色收敛为 `worker`、`manager`、`admin`，同时保证历史数据可迁移。
2. **写入能力独立**：一般工人的写入权限应是可授予、可收回、可过期的附加能力，不应通过把人提升为“管理者”实现。
3. **管理者授权**：班长、小组长、经理等管理者可以给一般工人授权写入，但不能借此获得系统配置或账号任免权。
4. **权限边界清晰**：区分“业务管理（manager）”与“系统管理（admin）”，避免把所有管理职责堆在唯一角色上。
5. **可追溯与防锁死**：写入授权、收回、账号变更和最后一名管理员保护都要在服务端校验并写入审计日志。

## 3. 账号模型

### 3.1 角色定义

| 角色键 | 展示名 | 职责 |
| --- | --- | --- |
| `worker` | 一般工人 | 默认只读；获得有效写入授权后，可进行日常生产数据录入和本人普通记录纠错。 |
| `manager` | 管理者 | 班长、小组长、经理等业务管理者；拥有全部日常业务读写、计划、费用、业务日志、纠错他人普通记录和写入授权能力。 |
| `admin` | 系统管理员 | 负责人账号开通/停用/角色任免、基础资料、模块开关和初始化；同时拥有管理者的业务权限。 |

说明：

- **角色与职务分离**：`users` 中可增加可选的 `title` 字段记录“班长 / 小组长 / 经理 / 其他”，它只用于展示和筛选，不参与权限判断。权限只由 `role` 和 `writeGrant` 决定。
- **`staff` 集合保持独立**：它继续表示生产记录里的“当班班组长名单”，不对应登录角色；记录里的 `leaderName` 与账号角色 `manager` 没有绑定关系。
- **环境管理员保留**：`KILN_ADMIN_OPENIDS` 中的 OpenID 继续直接按 `admin` 生效，作为应急入口，不能在应用内被停用或降权。

### 3.2 一般工人的写入授权

“权限升级”在方案中落地为**写入授权**，而不是把角色改成 `manager`。这样一般工人升级后仍只能录入业务数据，不会获得费用、计划、审计、授权和系统配置权限。

- 授权对象：启用中的 `worker` 账号。
- 授权人：`manager` 或 `admin`。
- 授权范围：生产录入（称重、测温、工艺、燃气）、炉况切换、日常台账录入、交接班签收、本人普通记录纠错/撤销。
- 不包含：生产计划、生产费用、操作日志、写入授权、员工账号管理、基础资料维护、模块开关、初始化。
- 授权记录字段：

```json
{
  "writeGrant": {
    "untilMs": 1790000000000,
    "grantedBy": "授权人 OpenID",
    "grantedAt": "2026-12-18 11:40:00",
    "reason": "夜班称重顶岗"
  }
}
```

- `untilMs` 使用服务端时间戳（毫秒）；`null` 表示长期有效，仅 `admin` 可以授予。
- **时限**：界面默认填写 1 天，管理者单次授权最长 7×24 小时；长期或超过 7 天由系统管理员授权。时限常量放在 `shared/constants.js`（`WRITE_GRANT_DEFAULT_MS`、`WRITE_GRANT_MANAGER_MAX_MS`），后续可按工厂制度调整。
- 授权必须填写原因（建议 2～100 字）；同一账号再次授权以新授权覆盖旧授权，并保留审计记录。
- 收回时写入 `writeGrant: null`，同时保留历史审计；管理者可收回任意一般工人的有效写入授权，安全优先，不需要等待原授权人。
- 授权到期后无需定时任务回收：每次云函数请求按服务端当前时间计算 `canWrite`，到期即自动恢复只读。授权、收回在下一次请求立即生效。
- 写入授权不改变账号的 `role`；要成为管理者，仍须由系统管理员显式调整角色。

### 3.3 权限矩阵

| 能力 | 一般工人（无有效授权） | 一般工人（写入授权有效） | 管理者 | 系统管理员 |
| --- | --- | --- | --- | --- |
| 查看台账、看板、报表与导出 | ✓ | ✓ | ✓ | ✓ |
| 称重、测温、工艺、燃气录入与炉况切换 | — | ✓ | ✓ | ✓ |
| 日常台账（交接班、异常、质检、维保、库存） | 只读 | 录入 | 录入 | 录入 |
| 纠错/撤销普通记录 | — | 仅本人 | 本人及他人 | 本人及他人 |
| 生产计划（查看 / 安排、取消） | 查看 / — | 查看 / — | 查看 / ✓ | 查看 / ✓ |
| 生产费用（查看、登记） | — | — | ✓ | ✓ |
| 操作日志 | — | — | 查看（不含 `employee` 账号管理记录） | 查看全部 |
| 写入授权（授权、收回一般工人） | — | — | ✓ | ✓ |
| 员工账号管理（开通、停用、角色任免） | — | — | — | ✓ |
| 基础资料维护、模块开关、初始化 | — | — | — | ✓ |
| 交班与异常订阅提醒 | — | — | ✓ | ✓ |

补充约束：

- 纠错/撤销仍只针对普通业务记录；炉况切换等状态类事件不可单独纠错或撤销。撤销继续采用软删除，不物理删除业务记录。
- 管理者可纠错/撤销他人的普通记录，须填写原因并进入审计日志；这是相较现有 `leader` 的扩展，便于现场管理者闭环处理错录。
- 交接班的交班人与签收人必须为不同 OpenID；双方都需要当前具备 `canWrite` 才能提交或签收。
- 导出属于读取能力，默认继续对只读账号开放；如后续需要单独限制导出，可增加独立权限点，不在本次角色拆分中改变。

### 3.4 访问上下文计算规则

由 `getAccess` 统一返回以下字段：

| 字段 | 含义 |
| --- | --- |
| `openId` | 当前微信用户 OpenID |
| `role` | `worker` / `manager` / `admin`；空字符串表示未开通或已停用 |
| `canWrite` | 是否可执行生产录入、炉况切换、日常台账写入、本人记录纠错 |
| `canManageBusiness` | 是否具备业务管理能力：管理者或系统管理员（计划、费用、审计、纠错他人、写入授权） |
| `canManage` | 是否具备系统管理能力：仅系统管理员（账号、基础资料、模块、初始化） |
| `writeGrant` | 当前生效的写入授权摘要；非一般工人或无有效授权时为 `null` |

核心判定：

```js
const activeGrant =
  role === "worker" && user.writeGrant &&
  (user.writeGrant.untilMs === null || user.writeGrant.untilMs > Date.now())
    ? user.writeGrant
    : null;

const canWrite = role === "manager" || role === "admin" || Boolean(activeGrant);
const canManageBusiness = role === "manager" || role === "admin";
const canManage = role === "admin";
```

实现位于 `shared/constants.js`（`normalizeRole`、`isBusinessManager`、`isSystemAdmin`）和 `cloudfunctions/productionService/lib/access.js`（`activeGrantFor`、`grantSummary`、`getAccess`）。`getAccess` 与 `getRecordContext` 下发的 `writeGrant` 只含 `untilMs`、`grantedAt`、`reason`，不向前端泄露 `grantedBy` OpenID。

关键点：

- 所有判断使用云函数服务端时间，不信任客户端时间或前端传入的 `canWrite`。
- 账号停用、角色变更、写入授权收回或到期，都会在下一次请求重新计算，不依赖重新登录。
- 离线队列在同步前重新拉取 `getAccess`；授权到期、被收回或账号被停用后，待同步记录不得以旧权限写入。
- 未开通或已停用账号只允许通过 `getAccess` 取得自身 OpenID 用于联系管理员，其余业务接口返回 `ACCESS_PENDING`。

## 4. 数据模型与接口

### 4.1 `users` 文档字段

| 字段 | 说明 |
| --- | --- |
| `_id` | 员工 OpenID，创建后不可修改 |
| `role` | 枚举：`worker` / `manager` / `admin` |
| `active` | `true` 启用；`false` 停用（缺省视为启用） |
| `name` | 姓名，最长 30 字 |
| `team` | 班组信息，可为空，仅作人员资料 |
| `title` | 职务展示，如班长、小组长、经理，可选，不参与鉴权 |
| `writeGrant` | 一般工人的写入授权对象，缺省或 `null` 表示无授权 |
| `revision` | 并发版本号；账号信息、角色和写入授权每次变更都递增 |
| `updatedAt` | 最近更新时间 |

`users` 以及 `service_settings`、`mutation_requests`、`work_orders`、`audit_logs` 和全部业务集合仍须保持“仅管理端可读写”，客户端不能直接读写数据库。

### 4.2 权限校验入口

| 能力/接口 | 目标校验 |
| --- | --- |
| `getAccess`（identity） | 返回 3.4 节访问上下文；`noticeTemplate` 对 `canManageBusiness` 可见 |
| 所有 `read` 路由（台账、看板、日报、历史、提示、导出） | 合法角色即可读取；具体台账入口按查询类型再校验 |
| 所有 `write` 路由（录入、炉况、日常台账） | `canWrite` |
| `queryBook` 查询中的 `costs`、`audit` | `canManageBusiness`（管理者审计不返回 `employee` 记录） |
| `queryBook` 查询中的 `employees` | `canManage` |
| 新增的 `queryBook` 查询 `workers`（写入授权列表） | `canManageBusiness`，只返回启用中的一般工人及授权摘要 |
| `operate` 中的 `cost`、`plan`、`cancelPlan`、`notice` | `canManageBusiness` |
| `operate` 中的 `grantWrite`、`revokeWrite` | `canManageBusiness`，并执行 3.2 节对象、时限、原因和并发校验 |
| `operate` 中的 `employee` | `canManage`，并执行本人/环境管理员/最后管理员保护 |
| `operate` 中的普通业务命令 | `canWrite`；`correct` 按本人或 `canManageBusiness` 判断 |
| `initCollections`、`manageMasterData`、`setPluginEnabled`、`migrateAccounts`（admin） | `canManage` |
| 订阅提醒发送前的身份复核（`handlers/operations.js` delivery.allowed） | `canManageBusiness` |

### 4.3 新增/调整的命令

**`grantWrite`**

- 入参：`openId`、`untilMs`（毫秒时间戳或 `null`）、`reason`、`revision`。
- 校验：目标账号存在且启用、`role === "worker"`；操作人具有 `canManageBusiness`；不允许给自己授权；原因 2～100 字；`untilMs` 为整数时间戳且必须晚于当前时间（服务端时钟）；管理者不能授予 `null` 或超过 7×24 小时，系统管理员可授予长期或更长期限；携带 `revision` 乐观锁。
- 结果：更新 `writeGrant`、递增 `revision`、写 `updatedAt`；写入 `audit_logs`，动作为 `grantWrite`，目标和前后内容完整保留。

**`revokeWrite`**

- 入参：`openId`、`reason`、`revision`。
- 校验：目标为一般工人；操作人具有 `canManageBusiness`；原因 2～100 字；版本号匹配。
- 结果：将 `writeGrant` 置为 `null`，递增 `revision`；写入 `audit_logs`，动作为 `revokeWrite`。

**`employee` 调整**

- 角色枚举改为 `worker`、`manager`、`admin`，增加可选的 `title`；
- 将账号停用或把角色从 `worker` 调整为其他角色时，清空 `writeGrant`；
- 保留原有 `team` 省略保留、显式空串清空、`revision` 乐观锁、禁止修改本人和环境管理员等规则；
- 增加最后一名管理员保护：若停用或降级后会使得 `users` 中启用状态的管理员为 0，且未配置 `KILN_ADMIN_OPENIDS`，则拒绝并返回 `LAST_ADMIN`。
- 账号变更通过 `service_settings/account_guard` 内部版本文档在事务内串行校验，冲突时重读 `users` 快照重试，避免多名管理员并发互相降级绕过最后管理员检查。
- 过渡期兼容旧角色入参：`viewer` → `worker` 且无授权，`operator` → `worker` 并在无授权时补长期授权，`leader` → `manager`；待旧客户端退出后可移除兼容分支。

**审计可见性**

- `employee` 账号管理记录仍仅系统管理员可见；
- `grantWrite`、`revokeWrite` 属于业务授权记录，管理者与系统管理员都可见；
- 业务写操作继续在 `runMutation` 事务内写入 `audit_logs`，不改变现有审计字段结构。

## 5. 账号生命周期与治理

### 5.1 开通账号

1. 新员工用本人微信进入小程序，在“配置 → 系统设置”复制自己的 OpenID 发给管理员。
2. 系统管理员核对姓名、班组和岗位，在“员工及权限”中添加账号，默认 `role = worker`、`active = true`，按需填写 `team` 和 `title`。
3. 新账号默认只读；员工无需管理员把自己设为 `operator`，需要录入时改走写入授权流程。
4. 账号开通后下一次请求生效；审计日志记录 `employee` 变更。

### 5.2 一般工人获得写入权限

1. 员工向班组长、小组长或经理提出临时录入/顶岗需求。
2. 管理者在“配置 → 系统设置 → 写入授权”选择启用中的一般工人，填写有效天数（默认 1 天，单次最长 7 天；系统管理员填 0 表示长期），填写原因并确认。
3. 服务端记录 `grantWrite` 并写审计；员工下一次请求即可写入，不需要重新登录。
4. 任务结束或人员离岗时，管理者点击“收回写入权限”；即使忘记收回，也会在到期后自动失效。
5. 长期需要固定录入权限的岗位，由系统管理员授予长期写入授权，并纳入定期复核。

管理者只负责写入授权，不能开通、停用账号或任免角色；需要新增人员或把员工提升为管理者时，仍由系统管理员处理。

### 5.3 管理者任免

- 系统管理员在“员工及权限”中把 `worker` 调整为 `manager`，可选填写 `title`（班长 / 小组长 / 经理）。
- 角色调整立即生效；若该员工原持有一般工人写入授权，调整时同步清空。
- 管理者可以有多名，均共享同一套业务管理权限；其具体班次/班组信息仍通过 `team`、`title` 展示，不用于后端鉴权。

### 5.4 停用、离职与复职

- 停用前检查该员工的离线待同步记录和未完成的交班/异常事项；停用后下一次请求即返回 `ACCESS_PENDING`，离线队列不能补写。
- 停用同时清空写入授权；账号不物理删除，历史记录和审计保留原 OpenID。
- 复职时由系统管理员重新启用账号并按岗位设置角色；需要写入时重新走授权流程。
- 管理员职责交接、离职时，应先增加新管理员，再停用旧管理员；`KILN_ADMIN_OPENIDS` 中的环境管理员由平台管理员同步维护。

### 5.5 首位管理员与防锁定

- 全新云环境仍按现有流程用控制台写入首位管理员文档，或配置 `KILN_ADMIN_OPENIDS`，然后在小程序“配置 → 系统设置”初始化云端集合。
- 保留“不能修改本人账号、不能修改环境管理员”的规则；任何管理员至少需要另一名管理员来停用或降权自己。
- 增加最后一名管理员保护，避免并发或误操作导致没有可用管理员；环境管理员作为最终找回入口，人数保持最少并受平台权限控制。

## 6. 旧账号迁移方案

### 6.1 角色映射

| 旧角色 | 新角色 | 迁移处理 |
| --- | --- | --- |
| `viewer` | `worker` | 无写入授权，保持只读 |
| `operator` | `worker` | 保留写入能力：增加长期 `writeGrant`（`untilMs: null`），`grantedBy` 记作 `migration`，`reason` 注明存量迁移，后续可改为限时授权 |
| `leader` | `manager` | 继承全部业务管理和授权权限，`title` 可留空或按人事资料补充 |
| `admin` | `admin` | 保留系统管理与业务管理权限 |
| `KILN_ADMIN_OPENIDS` | `admin` | 保持环境变量方式，无需迁移 |

### 6.2 上线步骤与兼容

1. 迁移前备份 `users` 集合。
2. 先部署兼容版云函数：`getAccess` 同时识别新旧角色并统一转换为目标语义；`employee` 临时接受旧角色入参并转换；新增写入授权命令与最后管理员校验。
3. 执行一次性迁移：系统管理员调用云函数 `migrateAccounts`（`{}`）。该命令仅管理员可用、幂等，按 6.1 更新 `role`、为旧 `operator` 写入长期授权、递增 `revision`，返回 `{ migrated, granted, total }`；迁移过程只更新相关字段，保留原有 `name`、`team`、`active` 和未知字段。
4. 发布新版前端，使用新的三角色枚举、写入授权入口和提示文案；待旧客户端退出后，移除服务端对旧角色值的兼容。
5. 若需回滚，先恢复 `users` 备份，再回滚云函数版本。企业业务集合、历史记录和审计日志不需要重写。

## 7. 前端与实现改动清单

### 7.1 后端与共享规则（已实现）

- `shared/constants.js`：新增 `ROLES`、`ROLE_VALUES`、`LEGACY_ROLE_MAP`、`WRITE_GRANT_DEFAULT_MS`、`WRITE_GRANT_MANAGER_MAX_MS`、`normalizeRole`、`isBusinessManager`、`isSystemAdmin`。
- `cloudfunctions/productionService/lib/access.js`：三角色访问上下文、旧角色兼容映射、写入授权有效期计算、`canManageBusiness`、新错误提示；`writeGrant` 下发时隐藏 `grantedBy`。
- `cloudfunctions/productionService/index.js`：`noticeTemplate` 改为 `canManageBusiness`；新增管理员路由 `migrateAccounts`。
- `cloudfunctions/productionService/handlers/operations.js`、`handlers/master.js`：提醒发送前身份复核改为 `canManageBusiness`；实现 `migrateAccounts` 幂等迁移；`store` 增加 `hasBootstrapAdmins`/`list` 支持最后管理员检查。
- `cloudfunctions/productionService/handlers/report.js`：`getRecordContext` 增加 `writeGrant` 摘要；`canWrite` 仍由服务端计算。
- `cloudfunctions/productionService/handlers/records.js`：`deleteRecord` 改为按 `isBusinessManager` 或记录归属判断撤销权限。
- `shared/operations.js`：`requireManager` 改用 `isBusinessManager`；新增 `grantWrite`、`revokeWrite`、`workers` 授权列表；调整 `employee` 角色枚举、`title`、授权清理、旧入参兼容与最后管理员保护；调整 `correct` 及审计过滤。
- `shared/reportCalc.js`、`shared/analysis.js`：将 `admin/leader` 判断替换为 `isBusinessManager`，避免遗漏旧的 `leader` 硬编码。
- 修改 `shared/*.js` 后已执行 `pwsh -NoProfile -File ./scripts/sync-shared.ps1` 同步三端副本。

### 7.2 小程序页面（已实现）

- `miniprogram/pages/book/books.js`：员工及权限继续仅管理员可见；新增“写入授权”入口供管理者/管理员使用；角色下拉改为 `worker/manager/admin` 并显示中文角色，新增 `title` 字段；授权表单支持有效天数与原因；`permitted` 改用 `canManage` 与 `canManageBusiness`；计划、费用、审计入口按新权限显示。
- `miniprogram/pages/book/index.js`、`index.wxml`：字段支持选项中文展示值；保存 `grantWrite` 时把天数转换为 `untilMs`（0 表示长期）。普通业务操作仍按 `canWrite` 放行，管理员专属操作按 `canManage` 放行。
- `miniprogram/pages/settings/index.js`、`index.wxml`：提醒卡条件改为 `canManageBusiness`；系统设置、模块开关、初始化仍仅 `canManage`；管理者显示“写入授权”页面；员工及权限页面仅系统管理员显示；未开通账号提示改为联系系统管理员。
- `miniprogram/pages/record/index.js`：无写入权限时提示“当前账号只有查看权限，如需录入请联系管理者授权写入”；有效限时授权展示“临时写入授权有效期至 …”；仍以服务端返回的 `canWrite` 为准。
- `miniprogram/pages/dashboard/index.js`：继续使用服务端 `canWrite` 控制快捷录入和切态，无需改口径。
- `miniprogram/core/outbox.js`：保留账号一致性和 `canWrite` 校验；授权到期或收回后同步失败并提示“账号变更或写入权限已失效，请联系管理者”。
- `miniprogram/core/storage/localAdapter.js`：演示管理员补齐 `canManageBusiness`；本地演示的授权仅模拟名单，不代表云端授权。

### 7.3 测试覆盖

已更新 `tests/security/authorization.test.js` 中的角色与撤销权限断言，并新增 `tests/security/three-role-accounts.test.js`，覆盖：

- 三角色访问上下文、停用账号无权限、旧角色迁移前兼容识别；
- 一般工人无授权只能读，写入返回 `FORBIDDEN`；管理者授权后可写，到期（测试时钟）和收回后立即不可写；
- 管理者不能授予超过 7 天或长期授权，不能给非一般工人/停用账号/本人授权；
- 管理者不能调用员工账号管理和系统配置接口，不能查看 `employee` 账号管理日志，但能查看 `grantWrite`/`revokeWrite` 日志；
- 管理者可纠错他人普通记录，一般工人只能处理本人记录；
- 系统管理员可授予长期授权，可维护账号；本人修改保护与最后一名管理员保护生效；
- `migrateAccounts` 迁移映射旧角色、原 `operator` 保留长期写入能力、原 `viewer` 保持只读，且迁移幂等；旧前端角色入参兼容；
- 授权到期或收回后，离线待同步记录不能补写。

验收命令沿用项目约定，提 PR 前执行：

```powershell
npm run verify
node ./scripts/verify.js
```

## 8. 已采用的默认取舍与后续可调项

以下默认已在本次实现中采用，如现场制度不同可按需调整：

| 事项 | 当前默认 | 备选 |
| --- | --- | --- |
| 第三角色定义 | 系统管理员 `admin`：负责账号与系统配置 | 若另设“超级管理员”，需明确其与系统配置权限的边界 |
| 管理者纠错权限 | 管理者可纠错/撤销他人普通记录（需原因） | 坚持仅系统管理员可纠错他人，可把该能力收回 `canManage` |
| 写入授权时限 | 界面默认 1 天；管理者最长 7 天；长期仅系统管理员 | 可按工厂实际调整 `WRITE_GRANT_MANAGER_MAX_MS` 或全部由管理员授予长期 |
| 管理者授权方式 | 管理者可查看启用中的一般工人列表（含授权状态）并操作 | 仅允许输入 OpenID 授权，不展示名单 |
| 账号开通权限 | 仅系统管理员可开通、停用和任免角色 | 允许管理者代为开通一般工人账号（不建议首期放开） |
| 只读账号导出 | 保留现有只读账号导出报表能力 | 如需限制导出，可增加独立的导出权限点 |

首期“三角色 + 写入授权 + 旧角色迁移”已在本分支完成。后续可根据现场反馈决定是否增加“写入申请-审批流”、临时授权到期提醒或更细的导出权限控制；上线顺序仍须遵循第 6.2 节：先部署兼容云函数，再执行 `migrateAccounts`，最后发布新版前端。
