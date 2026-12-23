# 动态能力挂载（Per-request Dynamic Mounting）

`dsh-rwkv-plugin` 支持在 `rwkv_lightning` / `RWKV-Infer4CUDA` 后端上按请求动态切换 `state_id` 与 `adapter_id`（基于一个常驻基模，按需热挂载几十 MB 的能力模块，无需重启服务）。

**默认关闭（零开销）**：未填写 `catalogPath` 时，动态挂载完全关闭，不拦截消息开头的 `@` 前缀，请求 100% 字节级走原有 `decideStep()` 路径。

---

## 工作流程

1. **路由（Route）**：当配置了 `catalogPath` 且需要重新决策时，先在裸基模（或可选的 `routerStateId` / `routerAdapterId`）上跑一次单步 `mount_capability` 工具调用，从当前服务端已就绪的能力卡片中挑一张（或选 `none` 保持裸基模）。
2. **挂载（Mount）**：把选中的 `state_id` / `adapter_id` / `adapter_scale` / `adapter_version` 作为单次请求覆盖传给 `LightningClient.generate()`；若路由弃权或遇到内部辅助请求（如生成会话标题），显式传空挂载 `{}` 以防模型静态配置泄漏。
3. **执行（Run）**：把用户原始 prompt 交给挂载后的模型完成工具循环或终答；若卡片声明了 `system`，该步系统提示词替换为卡片的 `system`。

---

## 能力卡片目录（`catalogPath`）

创建一个 JSON 文件（`version: 1`），并在「设置 → RWKV Agent → 动态能力挂载」中填入绝对路径：

```json
{
  "version": 1,
  "cards": [
    {
      "id": "svg-graphics",
      "name": "SVG graphics",
      "description": "当用户要求画图、绘制矢量图或图标时，输出合法的 <svg> 标记。",
      "tags": ["画图", "svg", "图标"],
      "mount": {
        "adapterId": "svg-g1m",
        "adapterScale": 1
      }
    }
  ]
}
```

- 卡片引用的 `stateId` / `adapterId` 会在运行时与服务端的 `/v1/state/list`、`/v1/adapters` 核对；缺失的卡片不会提供给路由器，设置页的「刷新状态」会列出具体原因。
- 预训练权重文件与训练/评测教程可参考 [dsh-RWKV-Mount](https://github.com/Nice0o0/dsh-RWKV-Mount)。

---

## 消息开头一次性指令

配置 `catalogPath` 启用动态挂载后，可在任意消息最前面使用指令覆盖当次挂载（仅对该条消息生效，不影响会话原挂载；指令本身会在送给模型前剥离）：

| 指令 | 作用 |
|---|---|
| `@mount:<card id>` | 挂指定能力卡，跳过路由 |
| `@state:<state id>` | 直接挂指定 state；`@state:` 表示清空 |
| `@adapter:<adapter id>` | 直接挂指定 adapter；`@adapter:` 表示清空 |
| `@scale:<number>` | 覆盖 `adapter_scale` |
| `@unmount` | 本条消息强制走裸基模 |

未知的 `@token`（例如 DSH 的 `@src/main.ts` 路径引用）不会被吞掉，原样保留在消息正文中。

---

## 路由策略配置项

| 配置项 | 默认值 | 说明 |
|---|---|---|
| `catalogPath` | `""` | 能力卡片 JSON 绝对路径；留空关闭自动路由 |
| `routeEveryMessage` | `false` | 每条用户消息都重新路由（会增加 1 次路由生成并可能使前缀缓存失效） |
| `routeOnTopicShift` | `true` | 基于内容 bigram Jaccard 相似度检测话题切换并重路由 |
| `topicShiftThreshold` | `0.05` | 低于该阈值视为话题切换 |
| `refreshEveryMessages` | `0` | 连续沿用 N 条消息后强制刷新一次路由（`0` 关闭） |
| `routerStateId` / `routerAdapterId` | `""` | 路由阶段自身可选挂载；留空走裸基模 |
