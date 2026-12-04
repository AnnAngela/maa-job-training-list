# 萨拉托加作业练度分析与培养清单

这是一个纯静态的 GitHub Pages 站点，用于对比你的森空岛干员练度与作业站上传者「萨拉托加」（uploaderId=7661）的作业要求，输出一份从高到低的培养优先级清单。

页面标题与说明中的作者名取自作业站当前数据：作者改名后会自动跟随，静态文案中的「萨拉托加」只是加载前的占位符。

## 切换作业作者

默认分析萨拉托加的作业。在 URL 上加 `?uploaderId=<数字>` 可改为分析其他单一作者（作者 id 可在作业站作者主页地址中查看），例如：

```text
https://annangela.github.io/maa-job-training-list/?uploaderId=12345
```

- 语义为**替换**：只统计该作者的作业，不与默认作者混合，评分算法与默认视图完全一致。
- 参数只在页面初始化时读取一次，不做界面切换；把带参数的链接分享出去即可复现同一视图。
- 指定作者没有快照基线，每次打开页面都从作业站全量拉取（体量较大的作者约十几页、2MB 左右）。
- 参数为非数字时忽略并回退默认作者，页面会给出提示；id 不存在或该作者没有作业时同样会有提示。
- `?uploaderId=7661` 与不带参数等价，走默认的「快照 + 增量」路径。

## 在线使用

1. 打开页面，等待作业数据加载完成（默认实时拉取，失败时自动回退到仓库内快照）。
2. 登录森空岛官网后，按 F12 打开开发者工具，在 Console 中执行：

```js
copy(localStorage.getItem("SK_OAUTH_CRED_KEY")+","+localStorage.getItem("SK_TOKEN_CACHE_KEY"))
```

3. 将复制的 cred,token 粘贴到页面输入框，点击「获取账号列表」。
4. 选择你的明日方舟账号，页面会自动读取干员练度并生成清单。

也可以改用一图流渠道：先在[一图流「我的干员」页](https://ark.yituliu.cn/survey/operators)导入练度，再到[一图流个人中心](https://ark.yituliu.cn/account/home)的「第三方 API Token」卡片生成只读 Token，粘贴到页面「一图流获取」输入框并点击「获取练度」。注意该渠道读取的是一图流保存的练度快照（非实时，且取最近导入的游戏账号）。只读 Token 会保存在浏览器 localStorage，下次打开页面自动读取快照生成清单；与森空岛凭证同时缓存时优先使用一图流（此时不再自动请求森空岛账号列表）。

首次访问或超过 30 天未访问时，页面会弹出「清单开关怎么用」提示，说明「仅近6个月作业」与「标准练度」两个开关的含义与位置；关闭与否都会刷新访问时间，30 天内再次访问不再弹出。

也可以使用「手动导入 JSON」或「载入示例」体验。

## 手动导入格式

支持以下任意一种：

1. JSON 数组（字段与森空岛格式化后的干员数据一致：name、elite、level、skill1、skill2、skill3、maxModuleLevel）：

```json
[
  {
    "name": "阿米娅",
    "elite": 2,
    "level": 60,
    "skill1": 7,
    "skill2": 10,
    "skill3": 10,
    "maxModuleLevel": 1
  }
]
```

2. 包含 operators 数组的对象。

3. 森空岛 player/info 接口的原始响应（含 data.chars，干员字段为 charId、evolvePhase、level、mainSkillLvl、skills[].specializeLevel、equip[].level），例如 curl 或脚本直接保存的接口返回：

```json
{
  "code": 0,
  "message": "OK",
  "data": {
    "chars": [
      {
        "charId": "char_002_amiya",
        "evolvePhase": 2,
        "level": 60,
        "mainSkillLvl": 7,
        "skills": [{ "specializeLevel": 0 }],
        "equip": [{ "level": 1, "locked": false }]
      }
    ]
  }
}
```

4. 一图流 open-api `GET /open-api/operator/info` 接口的原始响应（含 data 数组，干员字段为 id、evolvePhase、level、mainSkillLevel、skills[].level 专精、equips[].level 模组）：

```json
{
  "code": 200,
  "msg": "操作成功",
  "data": [
    {
      "id": "char_002_amiya",
      "level": 60,
      "evolvePhase": 2,
      "mainSkillLevel": 7,
      "skills": [{ "id": "skchr_amiya_2", "level": 1 }],
      "equips": [{ "id": "uniequip_002_amiya", "type": "Y", "level": 1 }]
    }
  ]
}
```

## 判定规则

- 作业中的 opers 是必须满足的干员槽位；groups 是任选其一的干员组。
- 精英化要求会同时考虑显式 elite 与隐含要求：技能 2 至少精一、技能 3 至少精二；技能等级大于 7 或模组大于 0 时至少精二。
- 等级与技能等级按作业 requirements 比较；skill 为 0 时不检查技能等级。
- 模组默认不纳入「是否可抄」硬判定，只作为额外信息展示；可勾选「模组计入判定」。

## 优先级算法

对每个干员计算边际收益：

- coreGain：当前不可抄作业中，把该干员练满后变为可抄，且其作为必带干员出现的数量。
- groupGain：同上，但该干员只出现在组内。
- unsatisfiedCore：作为必带干员且未达标的不可抄作业数。
- recentCoreDemand：近 90 天作业中作为必带干员出现的次数。
- groupDemand：作为组内候选出现的次数。

分数为：

```text
score = coreGain * 1000 + groupGain * 100 + unsatisfiedCore * 50 + recentCoreDemand * 10 + groupDemand
```

分数从高到低排序，同分按缺口总量升序、再按干员名排序。

## 开发

要求 Node.js 26.13 及以上（`engines` 为 `^26.13`，与 `@annangela/eslint-config` 的 engines 保持一致）。

```bash
npm install
npm test              # 先跑 ESLint，再跑 Vitest 并强制 100% 覆盖率
npm run lint          # 只跑 ESLint
npm run lint:fix      # 自动修复可修复的 ESLint 问题
npm run test:watch    # 监听模式
npm run generate:data # 重新生成 data/ 下的数据文件
```

### 代码规范

ESLint 规则迁移自 [MoegirlPediaInterfaceCodes](https://github.com/MoegirlPediaInterfaceAdmins/MoegirlPediaInterfaceCodes)，使用同一套共享配置 `@annangela/eslint-config`，并在 eslint.config.js 中按本仓库结构分三类文件：

- `js/`、`lib/`：浏览器侧 ES 模块（`sourceType` 从共享配置的 `script` 改为 `module`）。
- `scripts/`、根目录配置文件：Node 侧脚本。
- `tests/`：跑在 Vitest + jsdom 下，额外给浏览器全局与测试夹具所需的例外。

代码风格为 4 空格缩进、双引号、分号、尾随逗号（沿用共享配置），提交前请确保 `npm run lint` 无告警（CI 的 `npm test` 会守门）。

### 持续集成

仓库包含 .github/workflows/ci.yml，每次 push 与 pull_request 都会自动运行 `npm test`（ESLint + Vitest 全量测试 + 100% 覆盖率守门），也可手动触发。

各 workflow 引用的 action 均钉在 commit SHA 上（行尾附 `# vX.Y.Z` 版本注释防供应链劫持），dependabot 会在新版本发布时自动更新 SHA 与注释。

## 数据自动更新

仓库包含 .github/workflows/update-data.yml，每天北京时间 05:00 自动重新生成 data/ 下的数据文件，无需人工干预：

- 生成后判断是否有实质变化；仅 `generatedAt`、作业的 `views`/`hotScore` 这类每次都变的字段不同时，视为无变化，不提交、不部署。
- 快照顶层记录作者当前名称；作者改名属于实质变化，会产生提交并重新部署，纯快照模式的页面文案随之更新。
- 有实质变化时先跑测试守门，通过后才提交到 master，并派发 pages.yml 重新部署；测试失败则中止，线上继续使用上一版数据。
- 重新部署必须显式派发：`GITHUB_TOKEN` 推送的提交不会触发 push 事件的工作流。

需要手动补跑（定时任务可能被延迟或丢弃）时执行：

```bash
gh workflow run update-data.yml
```

## 数据来源与隐私

- 作业数据：PRTS 作业站 API（https://prts.maa.plus）。
- 干员数据：森空岛（https://zonai.skland.com）实时读取；或一图流 open-api（https://backend.yituliu.cn）读取用户主动导入的练度快照（非实时）。两者均在浏览器内直连。
- 干员头像：PRTS 作业站静态资源（https://prts.plus）；技能图标：一图流 CDN（https://cos.yituliu.cn）。
- 森空岛 cred/token 与一图流只读 Token 均保存在浏览器 localStorage（仅本机），下次打开页面自动恢复：仅有森空岛凭证时恢复账号列表，有一图流 Token 时优先自动读取快照生成清单（此时森空岛只回填输入框、不自动请求账号列表）；不会上传到本站或其他第三方。
- 提示功能的访问时间戳保存在 localStorage（键 `maa-training-list.last-visit`），同样不会上传。

## GitHub Pages 部署

仓库包含 .github/workflows/pages.yml，push 到 master 后会自动运行测试并部署到 GitHub Pages。

也可以使用传统方式：仓库 Settings → Pages → Deploy from branch → master / (root)。
