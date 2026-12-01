# LLM 设计树与无窗口编译

## 输入格式

- `fastlda.design-tree/v1`：严格交换树，保留正式 ID、参数、层级、关系、链接、资产和翼型。
- `fastlda.design-tree-gen/v1`：模型友好的生成树，节点、关系和链接使用短 `ref`；正式 ID、默认值和版本由宿主编译。
- 两种格式最终都转换为唯一的 `fastlda.design/v1`，不能绕过核心加载、几何干跑或用户确认。

生成树最小示例：

```json
{
  "schema": "fastlda.design-tree-gen/v1",
  "name": "单机身",
  "roots": [{
    "ref": "body",
    "type": "body",
    "geometry": { "templateId": "fastlda.body" },
    "params": { "length": 600, "width": 200, "height": 100 }
  }],
  "acceptance": [
    { "check": "component_count", "type": "body", "equals": 1 }
  ]
}
```

## 桌面操作

1. 新建空设计。
2. 在 Copilot 输入框粘贴原始 JSON、Markdown 围栏或带说明文字的模型输出。
3. 点击“解析并预览”。
4. 在卡片中分别检查结构、几何、需求状态和默认补齐；视口显示隔离候选。
5. 点击“确认创建设计”才提交；自动模式也不会自行接受整份新设计。
6. 接受后可一次撤销，保存和导出仍使用现有显式操作。

已有项目不会被整树隐式覆盖。候选生成模型可在支持时使用 `response_format.json_schema`；不支持时回退到纯文本。失败修复最多一次，修正结果仍需完整校验与人工确认。

## 无窗口 CLI

在仓库根目录运行：

```powershell
node scripts/fastlda-design.mjs compile --input candidate.txt --seed task-0001 --strict --document-out design.json --tree-out tree.json --schema-out schema.json --report-out report.json
node scripts/fastlda-design.mjs validate --input design.json --geometry --report-out validation.json
node scripts/fastlda-design.mjs schema --schema-out template-schema.json
```

`compile` 只在成功时写正式设计和树；诊断报告允许 `ok:false`。相同输入、seed、应用／模板／编译器版本下，规范化文档逐字节一致。

| 退出码 | 含义 |
|---:|---|
| 0 | 成功 |
| 2 | 用法错误 |
| 3 | 文本或 JSON 解析错误 |
| 4 | schema、参数、引用或编译错误 |
| 5 | 核心结构或不变量错误 |
| 6 | 几何失败、超时或取消 |
| 7 | 需求不满足 |
| 8 | 写盘失败 |
| 9 | 内部或资源错误 |

支持的验收检查：`component_count`、`component_exists`、`param_equals`、`param_range`、`position_equals`、`bbox_size`、`symmetry`、`rotor_clearance`、`airfoil_ref`。未知检查不会默认通过；没有验收条件时状态为 `skipped`。

## 安全与已知边界

- 输入默认限制 2 MiB、深度 32、512 个 JSON 节点；编译最多 512 个部件。
- 禁止模型提供正式 ID、revision、时间、事务、内容哈希和持久网格。
- 不执行任意代码，不下载远程资产，不信任模型自报“通过”。
- 首版完整候选只创建新设计；现有设计的局部修改继续使用命令计划。
- 当前交互预览在界面进程同步干跑；Worker 隔离、候选渲染 CLI 和大模型性能基准尚未纳入本版。
