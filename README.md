# bohrium-bridge

将玻尔科学空间的模型网关接入 Magpie / OpenCode。供应商 ID 为 `bohrium`，插件使用个人 AccessKey，计费由玻尔按该密钥的付费方式结算。社区独立开发，零运行时依赖。

## 在 Mac 上开始使用

1. 登录[玻尔模型网关](https://token.bohrium.com)，选择或创建 AccessKey。若只想消耗光子，先确认门户里选择了「仅光子」。
2. 在解压后的项目目录执行下面两条命令。Mac 上如果没有 `magpie` 命令，将命令里的 `magpie` 换成 `/Applications/magpie.app/Contents/MacOS/magpie`。
3. 选「打开玻尔模型网关，粘贴并验证 AccessKey」，回到 Magpie 填写密钥。已有密钥也可以选「已有 AccessKey，直接填写」。第一种方式会用模型列表验证密钥，第二种由宿主保存后在请求时验证。
4. 在 Magpie 供应商里选「玻尔 · Bohrium」并重新获取模型。用量页提供模型与账单、每日任务和邀请活动三个官方入口。

```sh
magpie plugin add "$PWD"
magpie plugin login bohrium
```

本地安装引用当前目录，安装后请保留它。卸载时在同一目录运行 `magpie plugin rm "$PWD"`。

## 接入聊天客户端

在 Magpie「网关」复制地址和本地网关密钥。在 Cherry Studio 等客户端选择 OpenAI 兼容接口，填入上述两项，再选一个 `bohrium/` 开头的模型。玻尔 AccessKey 只需填进 Magpie。

| 选项 | 说明 |
| --- | --- |
| 默认模型 | 每个型号一行，按上游目录声明 Chat Completions、Responses、Anthropic Messages。实际转发协议由 Magpie 选择，部分非流式 Messages 会转成 Chat。 |
| 显示原生协议别名 | 在供应商的插件选项里开启，再重新获取模型。按需选择带 `@messages` 或 `@responses` 的型号来指定协议。 |
| 模型能力 | 从目录读取上下文与输出上限、图像输入、工具调用和思考档位。只展示上游声明的档位。 |
| 模型列表暂不可用 | 网络异常时保留宿主已有列表。首次加载展示 7 个预设型号，实际能否调用取决于密钥权限和额度。 |
| 光子和账户余额 | 通过玻尔账单接口读取。仅有模型权限时显示目录数量和门户入口。每日任务和邀请活动需在官方页面操作。 |

聊天请求支持 JSON 和 SSE，保留工具调用、工具结果和用量。插件会按目录识别图片、视频、语音、向量、重排和决策模型，并为这些请求提供转发路径。具体能力取决于 Magpie 版本和账号权限。

## 数据与故障排查

- 登录信息交给宿主管理。每次请求读取当前账号的密钥，模型请求只发往 `https://open.bohrium.com/openapi/model-gateway/v1`，余额查询使用同一域名下的 `/openapi/v1/billing/balance`。在浏览器里打开任务页时，请确认网页账号与所选密钥一致。
- 遇到 401 时重新登录，403 时检查模型权限，429 时查看额度和限速。余额接口单独拒绝时，插件会再次核对模型权限。
- 可通过 `magpie models` 查看可选型号，`magpie quota` 查看余额。首次使用请先选账户目录中实际显示的型号。

## 开发和验证

使用 Node.js 20.3+ 执行 `npm test`，或执行 `bun test test/*.test.mjs`。测试使用内存模拟响应。插件入口只导出 `BohriumBridgePlugin`。

首版在 Magpie 0.1.6631 上用模拟上游检查了三种聊天协议、流式与非流式工具往返、模型刷新和用量展示。真实玻尔服务验证到无效密钥被拒绝，付费模型调用、真实余额和多媒体生成仍需有效密钥实测。

## 参考

独立实现，参考以下项目的模型字段、推理兼容和协议设计。

- [aqiu817/magpie-bohr](https://github.com/aqiu817/magpie-bohr)（Apache-2.0）
- [sudojia/magpie-plugin-bohrium](https://github.com/sudojia/magpie-plugin-bohrium)（包清单声明 MIT）
- [Magpie 社区插件开发规范](https://github.com/magpie-community/plugins#writing-a-package)

## English

Install from the extracted project folder with `magpie plugin add "$PWD"`, then run `magpie plugin login bohrium`. Choose a personal AccessKey from the [Bohrium Model Gateway](https://token.bohrium.com). Check the key's payment method before use. The host stores the key. Select a model listed under `bohrium/`. Enable protocol aliases and refresh models to pin Messages or Responses. Billing data depends on key permissions. Daily tasks and invitations open the official website.
