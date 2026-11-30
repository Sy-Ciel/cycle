# 实机测试

在一个真正运行着的 SillyTavern 里测试扩展。主模型和解析模型的回复都由脚本拦截后伪造，不会真的请求任何接口。

1. 准备一个**测试用**的 SillyTavern（脚本会新建聊天、改连接设置、新建人设，不要用日常使用的那份），启动它。
2. 把本仓库放到 `data/default-user/extensions/cycle/`（要拷贝，酒馆不认软链接）。
3. 需要 Node 和 [Playwright](https://playwright.dev/)（`npm i -g playwright && npx playwright install chromium`）。
4. 运行：

```bash
ST_URL=http://127.0.0.1:8000/ node e2e/flow.cjs      # 完整流程：内联记录、分支、流式、未结算、重新解析、设置、刷新后恢复
ST_URL=http://127.0.0.1:8000/ node e2e/persona.cjs   # 切换 user，参数跟着换
ST_URL=http://127.0.0.1:8000/ node e2e/bar.cjs       # 输入框上方的按钮栏：六个按钮各点一遍
ST_URL=http://127.0.0.1:8000/ node e2e/items.cjs     # 药物与道具：受孕药、排卵药、设置里写死数值的药、下个周期恢复
```

几个脚本都会把结果打印成 JSON，最后一行是“页面错误: 无”。截图存在 `SHOT_DIR`（默认系统临时目录）。
