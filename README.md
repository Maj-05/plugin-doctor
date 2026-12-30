# Plugin Doctor · 插件体检器

零依赖、离线、只读。解压后进入 plugin-doctor 目录，使用 Node.js 22 或更新版本，无需 npm install。路径换成一个本地项目或 bundle 目录。

```sh
node doctor.mjs "/path/to/plugin"
node doctor.mjs --json "/path/to/plugin"
node --test
```

退出码 0 表示已检查项通过，1 表示只有提示，2 表示存在错误或参数有误。JSON 包含 projects、issues 和 exitCode。按 field 定位，exports #N 从 1 开始，按 JSON 键枚举顺序计数。修正后重新运行。无自动修改。

## 判断依据

仅参考 Maj-05 的公开包元数据，未打包外部源码。

- [Workflow Studio](https://github.com/Maj-05/dsh-workflow-studio/blob/HEAD/bundle/package.json) 的 dsh.bundle.patch 与 exports 可独立于 main 存在。
- [Insights](https://github.com/Maj-05/dsh-insights/blob/HEAD/bundle/package.json) 的 bundle 版本可以和根包不同。
- [update-radar](https://github.com/Maj-05/update-radar-plugin/blob/HEAD/package.json) 的 yunzai 关键词只提示可能的宿主。

只读取根下 package.json 和 bundle/package.json。无元数据时探测 index.js。损坏或非对象 JSON、空路径、明确目标缺失和边界违规报错。普通字符串导出须以 ./ 开头。缺 name、version、入口或 scripts.test 只提示。测试脚本声明不能证明测试存在或通过。未知字段忽略。模式、特殊字符路径、目录入口及隐式扩展名不完整解析。未验证最终打包结果、YAML 内容、宿主加载或 OneBot 兼容性。

## 安全范围

建议在静止的本地 POSIX 目录运行。以显式目录为信任边界。目标逐段检查，拒绝绝对路径、任何 .. 段及项目内符号链接，即使最终指向包内。元数据限单硬链接普通文件，最大 1 MiB。入口和补丁只查文件属性。工具不读取 .env、令牌文件、实际配置或源码，不输出元数据值，不启动插件或联网。请勿把秘密放进 package.json。检查与读取分开进行，无法防御并发替换、恶意挂载或被篡改的 Node 运行环境。

测试均使用临时合成项目。MIT 仅覆盖本仓原创内容。

## 0.2 条件导出

检查根级和子路径下的 import、require、node、default、types、node-addons、module-sync，可嵌套对象和数组。比如 {"import":"./esm.js","require":"./cjs.js"} 缺少后者时，报告 exports require，退出码 2。未知条件以编号显示，null 表示明确禁用。

数组索引从 0 开始。单个候选缺失只提示，全部候选可确认缺失才报错。自定义条件、default 后面的分支和模式不据此断言缺失。越界及符号链接即使在备选中也报错。静态检查不模拟 Node 的选择过程，不能保证运行时会自动跳过缺文件的候选。

每份清单最多遍历 128 个导出节点，深度最多 12 层。超过限制会提示并停止检查剩余导出。超过 4096 个字符或 128 个路径段的目标不探测。Windows 测试用目录 junction 验证链接边界。

## 0.3 分发清单

对根包和 bundle 各自的 package.json，按所在目录检查 files 前 128 项。例如 ["./index.js","dist/","locale/*.json"] 会检查前两项目标是否存在，最后一项只提示模式未解析。支持文件和目录，不遍历目录内容。files[0] 表示第一项。未声明 files 或空数组不推断分发范围。

非数组、非字符串项、空路径、绝对路径、上级目录段与直接路径中的符号链接报错。缺失项可能由构建生成，只提示复核。使用 / 分隔路径。否定、通配、反斜杠和特殊路径不展开，沿用 128 段和 4096 字符限制。不读取 .npmignore，不推断 npm 默认包含或排除项，不执行打包或构建。通过检查也不能保证入口会进入发布包。

## 0.4 命令、类型声明与浏览器入口

根包和 bundle 分别检查 bin 字符串或命令映射、types、typings 以及 browser 单文件入口。bin #1 表示按键枚举顺序的第一个命令，每份清单最多检查 128 个命令。报告不打印命令名和目标路径。

例如 {"bin":{"demo":"./cli"},"types":"dist/index.d.ts","browser":"./web.js"} 中，缺失的文件会提示核对构建产物（退出码 1）。无效类型、越界、链接或明确的文件目标指向目录会报错（退出码 2）。类型和浏览器字段中，裸模块名、作用域模块和无扩展名的非显式路径只提示未解析。浏览器替换映射整体跳过。检查文件属性，不检查执行权限、解释器、类型声明内容或实际模块解析结果。

## 0.5 包内导入

按 [Node.js 子路径导入规则](https://nodejs.org/api/packages.html#subpath-imports) 区分包内路径和外部目标。根包与 bundle 分别检查 imports 里的显式 ./ 文件路径。例如 {"#helper":{"node":{"import":"./helper.js"},"default":"helper-package"}} 缺少本地文件时会提示 imports #1 node import。编号从 1 开始，隐藏别名和目标值。

缺失的导入文件可能由构建生成，只提示复核。越界路径和符号链接仍报错。null 跳过，外部依赖和别名不跟随，通配符不展开。只检查常见 #name 形式，#/ 开头等未支持的键只提示。imports 与 exports 各限 128 个节点和 12 层深度。原有 exports 规则不变。未模拟运行时条件选择或验证发布包。
